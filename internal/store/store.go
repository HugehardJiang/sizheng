package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
	_ "modernc.org/sqlite"
)

const (
	// DriverSQLite selects embedded SQLite 3 (WAL mode).
	DriverSQLite = "sqlite"
	// DriverMySQL selects external MySQL 5.7+ / 8.0 (InnoDB utf8mb4_unicode_ci).
	DriverMySQL = "mysql"

	// MaxOnlineBackupBytes guards SQLite online VACUUM INTO from blocking giant DBs (> 2 GiB).
	MaxOnlineBackupBytes int64 = 2 << 30
)

var (
	// ErrBackupNotSupportedMySQL is returned by BackupTo when the store uses MySQL.
	ErrBackupNotSupportedMySQL = errors.New("store: online VACUUM INTO backup is not supported on MySQL; use mysqldump or xtrabackup")
	// ErrBackupTooLarge is returned by BackupTo when a SQLite DB exceeds MaxOnlineBackupBytes unless forced.
	ErrBackupTooLarge = errors.New("store: SQLite database exceeds 2 GiB online VACUUM INTO guard")
)

// Config configures the dual-engine Store (SQLite default or MySQL when MySQLDSN is set).
type Config struct {
	Driver       string // "", "sqlite", or "mysql"
	SQLitePath   string
	MySQLDSN     string
	MaxOpenConns int // default 64 for MySQL; SQLite WriteDB is always 1
	MaxIdleConns int // default 32 for MySQL
}

// Store wraps SQLite (split WriteDB/ReadDB) or MySQL (shared high-concurrency pool).
type Store struct {
	driver  string
	Path    string // SQLite absolute file path (empty on MySQL)
	target  string // Safe redacted display target (never includes password)
	WriteDB *sql.DB
	ReadDB  *sql.DB
}

// Open initializes an embedded SQLite database at dbPath with WAL tuning and migrations.
func Open(dbPath string) (*Store, error) {
	return OpenConfig(Config{
		Driver:     DriverSQLite,
		SQLitePath: dbPath,
	})
}

// OpenConfig initializes either SQLite WAL (default) or MySQL 5.7/8.0 (when Driver=="mysql" or MySQLDSN!="").
func OpenConfig(cfg Config) (*Store, error) {
	driver := strings.ToLower(strings.TrimSpace(cfg.Driver))
	if driver == "" {
		if strings.TrimSpace(cfg.MySQLDSN) != "" {
			driver = DriverMySQL
		} else {
			driver = DriverSQLite
		}
	}
	switch driver {
	case DriverSQLite:
		return openSQLite(cfg.SQLitePath)
	case DriverMySQL:
		return openMySQL(cfg)
	default:
		return nil, fmt.Errorf("store: unsupported driver %q (expected sqlite or mysql)", driver)
	}
}

func openSQLite(dbPath string) (*Store, error) {
	if strings.TrimSpace(dbPath) == "" {
		return nil, errors.New("store: sqlite db path is required")
	}
	absPath, err := filepath.Abs(dbPath)
	if err != nil {
		return nil, fmt.Errorf("store: resolve path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return nil, fmt.Errorf("store: create parent dir: %w", err)
	}

	writeDSN := buildSQLiteDSN(absPath, false)
	writeDB, err := sql.Open("sqlite", writeDSN)
	if err != nil {
		return nil, fmt.Errorf("store: open write db: %w", err)
	}
	writeDB.SetMaxOpenConns(1)
	writeDB.SetMaxIdleConns(1)
	writeDB.SetConnMaxLifetime(0)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	if err := writeDB.PingContext(ctx); err != nil {
		_ = writeDB.Close()
		return nil, fmt.Errorf("store: ping write db: %w", err)
	}

	if err := migrateSQLite(ctx, writeDB); err != nil {
		_ = writeDB.Close()
		return nil, fmt.Errorf("store: migrate sqlite: %w", err)
	}

	readDSN := buildSQLiteDSN(absPath, true)
	readDB, err := sql.Open("sqlite", readDSN)
	if err != nil {
		_ = writeDB.Close()
		return nil, fmt.Errorf("store: open read db: %w", err)
	}
	readConns := runtime.NumCPU() * 2
	if readConns < 2 {
		readConns = 2
	}
	readDB.SetMaxOpenConns(readConns)
	readDB.SetMaxIdleConns(readConns)
	readDB.SetConnMaxLifetime(0)

	if err := readDB.PingContext(ctx); err != nil {
		_ = readDB.Close()
		_ = writeDB.Close()
		return nil, fmt.Errorf("store: ping read db: %w", err)
	}

	return &Store{
		driver:  DriverSQLite,
		Path:    absPath,
		target:  absPath,
		WriteDB: writeDB,
		ReadDB:  readDB,
	}, nil
}

// NormalizeMySQLDSN parses either a go-sql-driver/mysql DSN or a mysql:// URL
// and enforces safe production parameters compatible with both MySQL 5.7 and 8.0.
func NormalizeMySQLDSN(rawDSN string) (dsn string, maskedTarget string, err error) {
	rawDSN = strings.TrimSpace(rawDSN)
	if rawDSN == "" {
		return "", "", errors.New("store: mysql dsn is required")
	}

	var parsed *mysql.Config
	if strings.HasPrefix(strings.ToLower(rawDSN), "mysql://") {
		parsed, err = parseMySQLURL(rawDSN)
		if err != nil {
			return "", "", fmt.Errorf("store: invalid mysql url: %w", err)
		}
	} else {
		parsed, err = mysql.ParseDSN(rawDSN)
		if err != nil {
			return "", "", fmt.Errorf("store: invalid mysql dsn: %w", err)
		}
	}

	parsed.InterpolateParams = true
	parsed.ParseTime = false
	parsed.MultiStatements = false
	parsed.Collation = "utf8mb4_unicode_ci"
	if parsed.Params == nil {
		parsed.Params = make(map[string]string)
	}
	parsed.Params["charset"] = "utf8mb4"
	if parsed.Timeout == 0 {
		parsed.Timeout = 5 * time.Second
	}
	if parsed.ReadTimeout == 0 {
		parsed.ReadTimeout = 10 * time.Second
	}
	if parsed.WriteTimeout == 0 {
		parsed.WriteTimeout = 10 * time.Second
	}

	addr := parsed.Addr
	if addr == "" {
		addr = "127.0.0.1:3306"
	}
	masked := fmt.Sprintf("mysql://%s@%s/%s", parsed.User, addr, parsed.DBName)
	return parsed.FormatDSN(), masked, nil
}

func parseMySQLURL(rawURL string) (*mysql.Config, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	if u.Host == "" {
		return nil, errors.New("missing host")
	}
	host := u.Host
	if u.Port() == "" {
		host = host + ":3306"
	}
	cfg := mysql.NewConfig()
	cfg.Net = "tcp"
	cfg.Addr = host
	if u.User != nil {
		cfg.User = u.User.Username()
		if pw, ok := u.User.Password(); ok {
			cfg.Passwd = pw
		}
	}
	cfg.DBName = strings.TrimPrefix(u.Path, "/")
	if q := u.Query(); len(q) > 0 {
		if t := q.Get("timeout"); t != "" {
			if d, err := time.ParseDuration(t); err == nil {
				cfg.Timeout = d
			}
		}
		if rt := q.Get("readTimeout"); rt != "" {
			if d, err := time.ParseDuration(rt); err == nil {
				cfg.ReadTimeout = d
			}
		}
		if wt := q.Get("writeTimeout"); wt != "" {
			if d, err := time.ParseDuration(wt); err == nil {
				cfg.WriteTimeout = d
			}
		}
		if tls := q.Get("tls"); tls != "" {
			cfg.TLSConfig = tls
		}
	}
	return cfg, nil
}

func openMySQL(cfg Config) (*Store, error) {
	dsn, masked, err := NormalizeMySQLDSN(cfg.MySQLDSN)
	if err != nil {
		return nil, err
	}

	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open mysql (%s): %w", masked, err)
	}

	maxOpen := cfg.MaxOpenConns
	if maxOpen <= 0 {
		maxOpen = 64
	}
	maxIdle := cfg.MaxIdleConns
	if maxIdle <= 0 {
		maxIdle = 32
	}
	if maxIdle > maxOpen {
		maxIdle = maxOpen
	}
	db.SetMaxOpenConns(maxOpen)
	db.SetMaxIdleConns(maxIdle)
	db.SetConnMaxLifetime(5 * time.Minute)
	db.SetConnMaxIdleTime(2 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("store: ping mysql (%s): %w", masked, err)
	}

	if err := migrateMySQL(ctx, db); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("store: migrate mysql (%s): %w", masked, err)
	}

	return &Store{
		driver:  DriverMySQL,
		Path:    "",
		target:  masked,
		WriteDB: db,
		ReadDB:  db,
	}, nil
}

// buildSQLiteDSN constructs a SQLite URI DSN with _pragma parameters so that every
// pooled connection opened by database/sql receives all PRAGMAs automatically.
func buildSQLiteDSN(absPath string, readOnly bool) string {
	slashPath := filepath.ToSlash(absPath)
	if !strings.HasPrefix(slashPath, "/") {
		slashPath = "/" + slashPath
	}
	u := url.URL{
		Scheme: "file",
		Path:   slashPath,
	}
	q := url.Values{}
	if !readOnly {
		q.Add("_pragma", "journal_mode(WAL)")
	} else {
		q.Add("_pragma", "query_only(ON)")
	}
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Add("_pragma", "mmap_size(268435456)")
	q.Add("_pragma", "cache_size(-65536)")
	q.Add("_pragma", "temp_store(MEMORY)")
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "foreign_keys(ON)")
	q.Set("_txlock", "immediate")
	if readOnly {
		q.Set("_txlock", "deferred")
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func migrateSQLite(ctx context.Context, db *sql.DB) error {
	if _, err := db.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			applied_at_ms INTEGER NOT NULL
		)
	`); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	for _, m := range migrations {
		var exists int
		err := db.QueryRowContext(ctx, `SELECT 1 FROM schema_migrations WHERE version = ?`, m.version).Scan(&exists)
		if err == nil {
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("check migration %d: %w", m.version, err)
		}

		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("begin migration %d: %w", m.version, err)
		}
		if _, err := tx.ExecContext(ctx, m.sql); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("exec migration %d (%s): %w", m.version, m.name, err)
		}
		nowMs := time.Now().UnixMilli()
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO schema_migrations (version, name, applied_at_ms) VALUES (?, ?, ?)`,
			m.version, m.name, nowMs,
		); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("record migration %d: %w", m.version, err)
		}
		if m.version == 1 {
			if err := seedDefaultsSQLite(ctx, tx, nowMs); err != nil {
				_ = tx.Rollback()
				return fmt.Errorf("seed defaults: %w", err)
			}
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %d: %w", m.version, err)
		}
	}
	return nil
}

func migrateMySQL(ctx context.Context, db *sql.DB) error {
	if _, err := db.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version INT NOT NULL,
			name VARCHAR(128) NOT NULL,
			applied_at_ms BIGINT NOT NULL,
			PRIMARY KEY (version)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
	`); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	for _, m := range mysqlMigrations {
		var exists int
		err := db.QueryRowContext(ctx, `SELECT 1 FROM schema_migrations WHERE version = ?`, m.version).Scan(&exists)
		if err == nil {
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("check migration %d: %w", m.version, err)
		}

		// DDL statements cause implicit commit in MySQL, so run each CREATE TABLE IF NOT EXISTS
		// idempotently before recording the migration version row.
		for idx, stmt := range m.statements {
			if _, err := db.ExecContext(ctx, stmt); err != nil {
				return fmt.Errorf("exec mysql migration %d (%s) stmt %d: %w", m.version, m.name, idx, err)
			}
		}
		nowMs := time.Now().UnixMilli()
		if m.version == 1 {
			if err := seedDefaultsMySQL(ctx, db, nowMs); err != nil {
				return fmt.Errorf("seed mysql defaults: %w", err)
			}
		}
		if _, err := db.ExecContext(ctx,
			`INSERT IGNORE INTO schema_migrations (version, name, applied_at_ms) VALUES (?, ?, ?)`,
			m.version, m.name, nowMs,
		); err != nil {
			return fmt.Errorf("record mysql migration %d: %w", m.version, err)
		}
	}
	return nil
}

func seedDefaultsSQLite(ctx context.Context, tx *sql.Tx, nowMs int64) error {
	for k, v := range defaultSettings {
		if _, err := tx.ExecContext(ctx,
			`INSERT OR IGNORE INTO app_settings (`+"`key`"+`, value, updated_at_ms) VALUES (?, ?, ?)`,
			k, v, nowMs,
		); err != nil {
			return err
		}
	}
	return nil
}

func seedDefaultsMySQL(ctx context.Context, db *sql.DB, nowMs int64) error {
	for k, v := range defaultSettings {
		if _, err := db.ExecContext(ctx,
			`INSERT IGNORE INTO app_settings (`+"`key`"+`, value, updated_at_ms) VALUES (?, ?, ?)`,
			k, v, nowMs,
		); err != nil {
			return err
		}
	}
	return nil
}

var defaultSettings = map[string]string{
	"audit_mode":           "auto_trust",
	"legacy_mayuan_origin": "",
	"legacy_xigai_origin":  "",
}

// Driver returns "sqlite" or "mysql".
func (s *Store) Driver() string {
	return s.driver
}

// IsMySQL reports whether the store is backed by MySQL.
func (s *Store) IsMySQL() bool {
	return s.driver == DriverMySQL
}

// IsSQLite reports whether the store is backed by embedded SQLite.
func (s *Store) IsSQLite() bool {
	return s.driver == DriverSQLite
}

// MaskedTarget returns a password-free display string for logs and CLI status output.
func (s *Store) MaskedTarget() string {
	return s.target
}

// Close closes the underlying connection pool(s).
func (s *Store) Close() error {
	var errs []error
	if s.ReadDB != nil && s.ReadDB != s.WriteDB {
		if err := s.ReadDB.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	if s.WriteDB != nil {
		if err := s.WriteDB.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// Ping verifies database connectivity.
func (s *Store) Ping(ctx context.Context) error {
	if err := s.ReadDB.PingContext(ctx); err != nil {
		return fmt.Errorf("store: read ping: %w", err)
	}
	if s.WriteDB != s.ReadDB {
		if err := s.WriteDB.PingContext(ctx); err != nil {
			return fmt.Errorf("store: write ping: %w", err)
		}
	}
	return nil
}

// WithWriteTx runs fn inside a write transaction on WriteDB,
// rolling back automatically if fn returns an error or panics.
func (s *Store) WithWriteTx(ctx context.Context, fn func(tx *sql.Tx) error) (err error) {
	tx, err := s.WriteDB.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: begin tx: %w", err)
	}
	defer func() {
		if p := recover(); p != nil {
			_ = tx.Rollback()
			panic(p)
		}
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	if err = fn(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("store: commit tx: %w", err)
	}
	return nil
}

// GetSetting reads a key from app_settings, returning defaultVal if absent.
func (s *Store) GetSetting(ctx context.Context, key, defaultVal string) (string, error) {
	var val string
	err := s.ReadDB.QueryRowContext(ctx, `SELECT value FROM app_settings WHERE `+"`key`"+` = ?`, key).Scan(&val)
	if errors.Is(err, sql.ErrNoRows) {
		return defaultVal, nil
	}
	if err != nil {
		return "", fmt.Errorf("store: get setting %q: %w", key, err)
	}
	return val, nil
}

// SetSetting upserts a key/value pair into app_settings (dialect-aware for SQLite & MySQL).
func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	return s.UpsertSetting(ctx, key, value)
}

// UpsertSetting upserts a key/value pair into app_settings across both SQLite and MySQL.
func (s *Store) UpsertSetting(ctx context.Context, key, value string) error {
	nowMs := time.Now().UnixMilli()
	var q string
	if s.IsMySQL() {
		q = `INSERT INTO app_settings (` + "`key`" + `, value, updated_at_ms)
			VALUES (?, ?, ?)
			ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at_ms = VALUES(updated_at_ms)`
	} else {
		q = `INSERT INTO app_settings (` + "`key`" + `, value, updated_at_ms)
			VALUES (?, ?, ?)
			ON CONFLICT(` + "`key`" + `) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`
	}
	if _, err := s.WriteDB.ExecContext(ctx, q, key, value, nowMs); err != nil {
		return fmt.Errorf("store: upsert setting %q: %w", key, err)
	}
	return nil
}

// InsertSettingIfAbsent inserts key/value into app_settings only if key does not yet exist.
func (s *Store) InsertSettingIfAbsent(ctx context.Context, key, value string) error {
	nowMs := time.Now().UnixMilli()
	var q string
	if s.IsMySQL() {
		q = `INSERT IGNORE INTO app_settings (` + "`key`" + `, value, updated_at_ms) VALUES (?, ?, ?)`
	} else {
		q = `INSERT OR IGNORE INTO app_settings (` + "`key`" + `, value, updated_at_ms) VALUES (?, ?, ?)`
	}
	if _, err := s.WriteDB.ExecContext(ctx, q, key, value, nowMs); err != nil {
		return fmt.Errorf("store: insert setting if absent %q: %w", key, err)
	}
	return nil
}

// IsUniqueViolation reports whether err represents a unique/primary-key constraint violation
// under either SQLite or MySQL (error 1062).
func IsUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	var myErr *mysql.MySQLError
	if errors.As(err, &myErr) && myErr.Number == 1062 {
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "UNIQUE constraint failed") ||
		strings.Contains(msg, "PRIMARY KEY constraint failed") ||
		strings.Contains(msg, "Error 1062")
}

// BackupTo creates a consistent online snapshot of a SQLite database at dstPath using
// SQLite's VACUUM INTO into a sibling temporary file followed by an atomic rename.
// Returns ErrBackupNotSupportedMySQL on MySQL and ErrBackupTooLarge if SQLite DB > 2 GiB.
func (s *Store) BackupTo(ctx context.Context, dstPath string) error {
	return s.BackupToForce(ctx, dstPath, false)
}

// BackupToForce creates an online SQLite snapshot, optionally bypassing the 2 GiB guard when forceLarge is true.
func (s *Store) BackupToForce(ctx context.Context, dstPath string, forceLarge bool) error {
	if s.IsMySQL() {
		return ErrBackupNotSupportedMySQL
	}
	if strings.TrimSpace(dstPath) == "" {
		return errors.New("store: backup destination path is required")
	}
	if !forceLarge {
		if fi, err := os.Stat(s.Path); err == nil && fi.Size() > MaxOnlineBackupBytes {
			return fmt.Errorf("%w: size=%d bytes", ErrBackupTooLarge, fi.Size())
		}
	}
	absDst, err := filepath.Abs(dstPath)
	if err != nil {
		return fmt.Errorf("store: resolve backup path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absDst), 0o755); err != nil {
		return fmt.Errorf("store: create backup dir: %w", err)
	}

	tmpPath := fmt.Sprintf("%s.tmp-%d", absDst, time.Now().UnixNano())
	_ = os.Remove(tmpPath)

	if _, err := s.WriteDB.ExecContext(ctx, `VACUUM INTO ?`, tmpPath); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("store: vacuum into: %w", err)
	}

	if err := os.Rename(tmpPath, absDst); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("store: rename backup: %w", err)
	}
	return nil
}
