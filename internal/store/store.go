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

	_ "modernc.org/sqlite"
)

// Store wraps physically separated SQLite write and read connection pools.
// WriteDB enforces MaxOpenConns(1) to serialize write transactions and prevent
// SQLITE_BUSY contention, while ReadDB allows concurrent readers under WAL mode.
type Store struct {
	Path    string
	WriteDB *sql.DB
	ReadDB  *sql.DB
}

// Open initializes the SQLite database at dbPath, configures per-connection
// performance and safety PRAGMAs on both write and read pools, and runs all
// idempotent schema migrations.
func Open(dbPath string) (*Store, error) {
	if strings.TrimSpace(dbPath) == "" {
		return nil, errors.New("store: db path is required")
	}
	absPath, err := filepath.Abs(dbPath)
	if err != nil {
		return nil, fmt.Errorf("store: resolve path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return nil, fmt.Errorf("store: create parent dir: %w", err)
	}

	writeDSN := buildDSN(absPath, false)
	writeDB, err := sql.Open("sqlite", writeDSN)
	if err != nil {
		return nil, fmt.Errorf("store: open write db: %w", err)
	}
	writeDB.SetMaxOpenConns(1)
	writeDB.SetMaxIdleConns(1)
	writeDB.SetConnMaxLifetime(0)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	if err := writeDB.PingContext(ctx); err != nil {
		_ = writeDB.Close()
		return nil, fmt.Errorf("store: ping write db: %w", err)
	}

	if err := migrate(ctx, writeDB); err != nil {
		_ = writeDB.Close()
		return nil, fmt.Errorf("store: migrate: %w", err)
	}

	readDSN := buildDSN(absPath, true)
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
		Path:    absPath,
		WriteDB: writeDB,
		ReadDB:  readDB,
	}, nil
}

// buildDSN constructs a SQLite URI DSN with _pragma parameters so that every
// pooled connection opened by database/sql receives all PRAGMAs automatically.
func buildDSN(absPath string, readOnly bool) string {
	slashPath := filepath.ToSlash(absPath)
	// On Windows, absolute paths like C:/foo/bar need a leading slash in file: URIs
	// (file:///C:/foo/bar) so URL parsing does not misinterpret the drive letter.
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

func migrate(ctx context.Context, db *sql.DB) error {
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
		if err := seedDefaults(ctx, tx, nowMs); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("seed defaults: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %d: %w", m.version, err)
		}
	}
	return nil
}

func seedDefaults(ctx context.Context, tx *sql.Tx, nowMs int64) error {
	defaults := map[string]string{
		"audit_mode":           "auto_trust",
		"legacy_mayuan_origin": "",
		"legacy_xigai_origin":  "",
	}
	for k, v := range defaults {
		if _, err := tx.ExecContext(ctx,
			`INSERT OR IGNORE INTO app_settings (key, value, updated_at_ms) VALUES (?, ?, ?)`,
			k, v, nowMs,
		); err != nil {
			return err
		}
	}
	return nil
}

// Close closes both read and write connection pools.
func (s *Store) Close() error {
	var errs []error
	if s.ReadDB != nil {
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

// Ping verifies both read and write pools are responsive.
func (s *Store) Ping(ctx context.Context) error {
	if err := s.ReadDB.PingContext(ctx); err != nil {
		return fmt.Errorf("store: read ping: %w", err)
	}
	if err := s.WriteDB.PingContext(ctx); err != nil {
		return fmt.Errorf("store: write ping: %w", err)
	}
	return nil
}

// WithWriteTx runs fn inside an immediate write transaction on WriteDB,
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
	err := s.ReadDB.QueryRowContext(ctx, `SELECT value FROM app_settings WHERE key = ?`, key).Scan(&val)
	if errors.Is(err, sql.ErrNoRows) {
		return defaultVal, nil
	}
	if err != nil {
		return "", fmt.Errorf("store: get setting %q: %w", key, err)
	}
	return val, nil
}

// SetSetting upserts a key/value pair into app_settings.
func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.WriteDB.ExecContext(ctx, `
		INSERT INTO app_settings (key, value, updated_at_ms)
		VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms
	`, key, value, time.Now().UnixMilli())
	if err != nil {
		return fmt.Errorf("store: set setting %q: %w", key, err)
	}
	return nil
}

// BackupTo creates a consistent online snapshot of the database at dstPath using
// SQLite's VACUUM INTO into a sibling temporary file followed by an atomic rename.
func (s *Store) BackupTo(ctx context.Context, dstPath string) error {
	if strings.TrimSpace(dstPath) == "" {
		return errors.New("store: backup destination path is required")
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
