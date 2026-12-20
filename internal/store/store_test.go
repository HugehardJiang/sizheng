package store

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"
)

func TestOpenPragmasAndMigrations(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "sizheng test.db")

	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer st.Close()

	ctx := context.Background()
	if err := st.Ping(ctx); err != nil {
		t.Fatalf("Ping failed: %v", err)
	}

	// Verify WriteDB PRAGMAs
	var journalMode string
	if err := st.WriteDB.QueryRowContext(ctx, `PRAGMA journal_mode`).Scan(&journalMode); err != nil {
		t.Fatalf("query journal_mode: %v", err)
	}
	if strings.ToLower(journalMode) != "wal" {
		t.Fatalf("expected journal_mode=wal, got %q", journalMode)
	}

	checkConnPragmas := func(name string, conn *sql.Conn, expectQueryOnly int) {
		t.Helper()
		var fk, busy, syncMode, queryOnly int
		var mmap int64
		if err := conn.QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&fk); err != nil {
			t.Fatalf("%s foreign_keys: %v", name, err)
		}
		if fk != 1 {
			t.Fatalf("%s expected foreign_keys=1, got %d", name, fk)
		}
		if err := conn.QueryRowContext(ctx, `PRAGMA busy_timeout`).Scan(&busy); err != nil {
			t.Fatalf("%s busy_timeout: %v", name, err)
		}
		if busy != 5000 {
			t.Fatalf("%s expected busy_timeout=5000, got %d", name, busy)
		}
		if err := conn.QueryRowContext(ctx, `PRAGMA synchronous`).Scan(&syncMode); err != nil {
			t.Fatalf("%s synchronous: %v", name, err)
		}
		if syncMode != 1 { // NORMAL = 1
			t.Fatalf("%s expected synchronous=1(NORMAL), got %d", name, syncMode)
		}
		if err := conn.QueryRowContext(ctx, `PRAGMA mmap_size`).Scan(&mmap); err != nil {
			t.Fatalf("%s mmap_size: %v", name, err)
		}
		if mmap != 268435456 {
			t.Fatalf("%s expected mmap_size=268435456, got %d", name, mmap)
		}
		if err := conn.QueryRowContext(ctx, `PRAGMA query_only`).Scan(&queryOnly); err != nil {
			t.Fatalf("%s query_only: %v", name, err)
		}
		if queryOnly != expectQueryOnly {
			t.Fatalf("%s expected query_only=%d, got %d", name, expectQueryOnly, queryOnly)
		}
	}

	wConn, err := st.WriteDB.Conn(ctx)
	if err != nil {
		t.Fatalf("write conn: %v", err)
	}
	checkConnPragmas("writeDB", wConn, 0)
	_ = wConn.Close()

	// Hold multiple simultaneous ReadDB connections to prove EVERY pooled connection gets PRAGMAs.
	conns := make([]*sql.Conn, 4)
	for i := range conns {
		c, err := st.ReadDB.Conn(ctx)
		if err != nil {
			t.Fatalf("read conn %d: %v", i, err)
		}
		conns[i] = c
	}
	for i, c := range conns {
		checkConnPragmas("readDB", c, 1)
		_ = c.Close()
		_ = i
	}

	// Verify ReadDB rejects writes due to query_only(ON)
	if _, err := st.ReadDB.ExecContext(ctx, `INSERT INTO app_settings (key, value, updated_at_ms) VALUES ('bad', '1', 1)`); err == nil {
		t.Fatalf("expected ReadDB write to fail under query_only=ON")
	}

	// Verify all 16 required tables exist
	expectedTables := []string{
		"users",
		"sessions",
		"user_question_records",
		"user_exam_records",
		"user_custom_notes",
		"user_course_prefs",
		"question_comments",
		"comment_likes",
		"question_reports",
		"question_patches",
		"vault_passcodes",
		"vault_keys",
		"user_vault_unlocks",
		"telemetry_question_stats",
		"telemetry_rejection_stats",
		"app_settings",
		"user_course_snapshots",
		"user_community_meta",
		"comment_reports",
		"errata_report_votes",
	}
	for _, tbl := range expectedTables {
		var name string
		err := st.ReadDB.QueryRowContext(ctx, `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, tbl).Scan(&name)
		if err != nil {
			t.Fatalf("expected table %q to exist: %v", tbl, err)
		}
	}

	// Verify default settings seeded
	mode, err := st.GetSetting(ctx, "audit_mode", "")
	if err != nil || mode != "auto_trust" {
		t.Fatalf("expected audit_mode=auto_trust, got %q err=%v", mode, err)
	}

	// Re-opening must be idempotent
	if err := st.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	st2, err := Open(dbPath)
	if err != nil {
		t.Fatalf("second Open failed: %v", err)
	}
	defer st2.Close()
}

func TestForeignKeyCascadeAndBackup(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "main.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	ctx := context.Background()
	now := time.Now().UnixMilli()

	// Insert a user and a session via WithWriteTx
	var uid int64
	err = st.WithWriteTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO users (username, display_name, password_hash, role, created_at_ms)
			VALUES ('alice', 'Alice', 'hash', 'user', ?)
		`, now)
		if err != nil {
			return err
		}
		uid, err = res.LastInsertId()
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO sessions (token_hash, user_id, expires_at_ms, last_seen_at_ms)
			VALUES ('tok1', ?, ?, ?)
		`, uid, now+60000, now)
		return err
	})
	if err != nil {
		t.Fatalf("WithWriteTx: %v", err)
	}

	// BackupTo via VACUUM INTO (also test overwriting an existing backup file)
	backupPath := filepath.Join(dir, "backups", "snap.db")
	if err := st.BackupTo(ctx, backupPath); err != nil {
		t.Fatalf("BackupTo first: %v", err)
	}
	if err := st.BackupTo(ctx, backupPath); err != nil {
		t.Fatalf("BackupTo overwrite: %v", err)
	}

	// Verify backup contains the inserted user
	bk, err := Open(backupPath)
	if err != nil {
		t.Fatalf("open backup: %v", err)
	}
	defer bk.Close()
	var uname string
	if err := bk.ReadDB.QueryRowContext(ctx, `SELECT username FROM users WHERE id = ?`, uid).Scan(&uname); err != nil || uname != "alice" {
		t.Fatalf("expected alice in backup, got %q err=%v", uname, err)
	}

	// Verify foreign key ON DELETE CASCADE works
	if _, err := st.WriteDB.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, uid); err != nil {
		t.Fatalf("delete user: %v", err)
	}
	var cnt int
	if err := st.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM sessions WHERE user_id = ?`, uid).Scan(&cnt); err != nil {
		t.Fatalf("count sessions: %v", err)
	}
	if cnt != 0 {
		t.Fatalf("expected sessions cascade deleted, got %d", cnt)
	}
}

func TestConcurrentReadWriteNoBusy(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "concurrent.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	ctx := context.Background()
	var wg sync.WaitGroup
	errCh := make(chan error, 64)

	// Writers
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 25; i++ {
				if err := st.SetSetting(ctx, "k", time.Now().String()); err != nil {
					errCh <- err
					return
				}
			}
		}(w)
	}
	// Concurrent readers
	for r := 0; r < 8; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				if _, err := st.GetSetting(ctx, "k", "def"); err != nil {
					errCh <- err
					return
				}
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent error: %v", err)
	}
}

func TestMySQLDSNNormalizationSchemaAuditAndUniqueHelper(t *testing.T) {
	dsn, masked, err := NormalizeMySQLDSN("sizheng:SuperSecretPass!@tcp(127.0.0.1:3306)/sizheng_prod")
	if err != nil {
		t.Fatalf("NormalizeMySQLDSN: %v", err)
	}
	if strings.Contains(masked, "SuperSecretPass") {
		t.Fatalf("MaskedTarget leaked password: %q", masked)
	}
	for _, want := range []string{"interpolateParams=true", "collation=utf8mb4_unicode_ci", "charset=utf8mb4"} {
		if !strings.Contains(dsn, want) {
			t.Fatalf("normalized DSN missing %q: %s", want, dsn)
		}
	}
	if strings.Contains(dsn, "multiStatements=true") || strings.Contains(dsn, "parseTime=true") {
		t.Fatalf("normalized DSN enabled unsafe flags: %s", dsn)
	}

	// URL-style mysql:// DSN must also parse cleanly and redact password
	urlDSN, urlMasked, err := NormalizeMySQLDSN("mysql://sizheng:UrlSecret99@db.internal/sizheng_prod?timeout=3s&tls=preferred")
	if err != nil {
		t.Fatalf("NormalizeMySQLDSN mysql:// URL: %v", err)
	}
	if strings.Contains(urlMasked, "UrlSecret99") || urlMasked != "mysql://sizheng@db.internal:3306/sizheng_prod" {
		t.Fatalf("unexpected urlMasked: %q", urlMasked)
	}
	for _, want := range []string{"tcp(db.internal:3306)/sizheng_prod", "interpolateParams=true", "collation=utf8mb4_unicode_ci", "timeout=3s", "tls=preferred"} {
		if !strings.Contains(urlDSN, want) {
			t.Fatalf("normalized URL DSN missing %q: %s", want, urlDSN)
		}
	}

	// Static audit of every MySQL DDL statement for strict MySQL 5.7 & 8.0 compatibility
	for _, m := range mysqlMigrations {
		for idx, stmt := range m.statements {
			upper := strings.ToUpper(stmt)
			for _, forbidden := range []string{"AUTOINCREMENT", "COLLATE NOCASE", "ON CONFLICT", "UTF8MB4_0900_AI_CI", "RETURNING"} {
				if strings.Contains(upper, forbidden) {
					t.Fatalf("mysql migration %d stmt %d contains forbidden token %q", m.version, idx, forbidden)
				}
			}
			if !strings.Contains(stmt, "COLLATE=utf8mb4_unicode_ci") {
				t.Fatalf("mysql migration %d stmt %d missing COLLATE=utf8mb4_unicode_ci", m.version, idx)
			}
			// MySQL 5.7 rejects DEFAULT on TEXT/MEDIUMTEXT/MEDIUMBLOB
			if strings.Contains(upper, "TEXT NOT NULL DEFAULT") || strings.Contains(upper, "BLOB NOT NULL DEFAULT") {
				t.Fatalf("mysql migration %d stmt %d has MySQL 5.7-illegal TEXT/BLOB DEFAULT", m.version, idx)
			}
		}
	}

	// Unique violation helper recognizes both MySQL 1062 and SQLite errors
	if !IsUniqueViolation(&mysql.MySQLError{Number: 1062, Message: "Duplicate entry"}) {
		t.Fatal("IsUniqueViolation should match MySQL 1062")
	}
	if IsUniqueViolation(&mysql.MySQLError{Number: 1054, Message: "Unknown column"}) {
		t.Fatal("IsUniqueViolation should not match MySQL 1054")
	}
	if !IsUniqueViolation(errors.New("constraint failed: UNIQUE constraint failed: users.username (2067)")) {
		t.Fatal("IsUniqueViolation should match SQLite UNIQUE constraint failed")
	}

	// Synthetic MySQL store rejects BackupTo cleanly
	mySt := &Store{driver: DriverMySQL}
	if err := mySt.BackupTo(context.Background(), "/tmp/x.db"); !errors.Is(err, ErrBackupNotSupportedMySQL) {
		t.Fatalf("expected ErrBackupNotSupportedMySQL, got %v", err)
	}
}

func TestMySQLIntegration(t *testing.T) {
	dsn := os.Getenv("TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("TEST_MYSQL_DSN not set; skipping live MySQL integration test")
	}
	st, err := OpenConfig(Config{
		MySQLDSN:     dsn,
		MaxOpenConns: 16,
		MaxIdleConns: 8,
	})
	if err != nil {
		t.Fatalf("OpenConfig mysql: %v", err)
	}
	defer st.Close()

	if !st.IsMySQL() || st.Driver() != DriverMySQL {
		t.Fatalf("expected mysql driver, got %q", st.Driver())
	}

	ctx := context.Background()
	if err := st.Ping(ctx); err != nil {
		t.Fatalf("mysql Ping: %v", err)
	}

	// Verify all 17 tables exist
	expectedTables := []string{
		"users", "sessions", "user_question_records", "user_exam_records",
		"user_custom_notes", "user_course_prefs", "question_comments", "comment_likes",
		"question_reports", "question_patches", "vault_passcodes", "vault_keys",
		"user_vault_unlocks", "telemetry_question_stats", "telemetry_rejection_stats",
		"app_settings", "user_course_snapshots",
	}
	for _, tbl := range expectedTables {
		var name string
		err := st.ReadDB.QueryRowContext(ctx,
			`SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, tbl,
		).Scan(&name)
		if err != nil {
			t.Fatalf("expected mysql table %q: %v", tbl, err)
		}
	}

	// UpsertSetting & InsertSettingIfAbsent
	if err := st.UpsertSetting(ctx, "test_v11_key", "val1"); err != nil {
		t.Fatalf("UpsertSetting 1: %v", err)
	}
	if err := st.UpsertSetting(ctx, "test_v11_key", "val2"); err != nil {
		t.Fatalf("UpsertSetting 2: %v", err)
	}
	if err := st.InsertSettingIfAbsent(ctx, "test_v11_key", "val3"); err != nil {
		t.Fatalf("InsertSettingIfAbsent: %v", err)
	}
	gotVal, err := st.GetSetting(ctx, "test_v11_key", "")
	if err != nil || gotVal != "val2" {
		t.Fatalf("expected val2, got %q err=%v", gotVal, err)
	}

	// Insert user, check duplicate IsUniqueViolation, insert user_course_snapshots blob, test FK cascade
	uname := "mysql_it_" + time.Now().Format("150405.000")
	now := time.Now().UnixMilli()
	res, err := st.WriteDB.ExecContext(ctx,
		`INSERT INTO users (username, display_name, password_hash, role, created_at_ms) VALUES (?, ?, ?, 'user', ?)`,
		uname, "Test", "hash", now,
	)
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}
	uid, _ := res.LastInsertId()

	_, dupErr := st.WriteDB.ExecContext(ctx,
		`INSERT INTO users (username, display_name, password_hash, role, created_at_ms) VALUES (?, ?, ?, 'user', ?)`,
		uname, "Test2", "hash", now,
	)
	if !IsUniqueViolation(dupErr) {
		t.Fatalf("expected IsUniqueViolation on duplicate username, got %v", dupErr)
	}

	if _, err := st.WriteDB.ExecContext(ctx,
		`INSERT INTO user_course_snapshots (user_id, course_id, records_zstd, record_count, sync_seq, updated_at_ms)
		 VALUES (?, 'mayuan', ?, 3, 1, ?)
		 ON DUPLICATE KEY UPDATE records_zstd = VALUES(records_zstd), record_count = VALUES(record_count), sync_seq = VALUES(sync_seq), updated_at_ms = VALUES(updated_at_ms)`,
		uid, []byte{0x28, 0xb5, 0x2f, 0xfd}, now,
	); err != nil {
		t.Fatalf("insert snapshot: %v", err)
	}

	// BackupTo must return ErrBackupNotSupportedMySQL
	if err := st.BackupTo(ctx, "/tmp/mysql-bk.db"); !errors.Is(err, ErrBackupNotSupportedMySQL) {
		t.Fatalf("expected ErrBackupNotSupportedMySQL, got %v", err)
	}

	// Clean up user -> cascades snapshot
	if _, err := st.WriteDB.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, uid); err != nil {
		t.Fatalf("delete user: %v", err)
	}
	var snapCnt int
	if err := st.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_course_snapshots WHERE user_id = ?`, uid).Scan(&snapCnt); err != nil || snapCnt != 0 {
		t.Fatalf("expected snapshot cascade deleted, got cnt=%d err=%v", snapCnt, err)
	}
}
