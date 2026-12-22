package cli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"sizheng/internal/store"
)

func TestMigrateSQLiteToMySQLCoversAllSchemaTables(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "schema_check.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	migrateSrc, err := os.ReadFile("migrate.go")
	if err != nil {
		t.Fatalf("read migrate.go: %v", err)
	}
	src := string(migrateSrc)

	rows, err := st.ReadDB.Query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'`)
	if err != nil {
		t.Fatalf("query tables: %v", err)
	}
	defer rows.Close()

	checked := 0
	for rows.Next() {
		var tbl string
		if err := rows.Scan(&tbl); err != nil {
			t.Fatal(err)
		}
		checked++
		// user_question_records is intentionally converted into user_course_snapshots.
		if !strings.Contains(src, `"`+tbl+`"`) && tbl != "user_question_records" {
			t.Errorf("schema table %q is missing from internal/cli/migrate.go!", tbl)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if checked == 0 {
		t.Fatal("expected at least one schema table")
	}
}
