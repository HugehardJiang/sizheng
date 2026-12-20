package setup

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// ShQuote wraps v in POSIX single quotes escaping any embedded single quote as '\''.
// Safe under bash `source`, systemd `EnvironmentFile=`, and Go env parsers.
func ShQuote(v string) string {
	return "'" + strings.ReplaceAll(v, "'", `'\''`) + "'"
}

// ParseEnvFile parses a shell/systemd KEY=VALUE config file (handling single/double quotes and '\'' escapes).
// Returns an empty map (and nil error) if the file does not exist.
func ParseEnvFile(path string) (map[string]string, error) {
	out := make(map[string]string)
	if strings.TrimSpace(path) == "" {
		return out, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return out, nil
		}
		return nil, err
	}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(strings.TrimSuffix(v, "\r"))
		if len(v) >= 2 && v[0] == '\'' && v[len(v)-1] == '\'' {
			v = strings.ReplaceAll(v[1:len(v)-1], `'\''`, `'`)
		} else if len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"' {
			v = v[1 : len(v)-1]
		}
		if k != "" {
			out[k] = v
		}
	}
	return out, nil
}

// UpdateEnvFile atomically merges updates into path with chmod 0600 (temp file + rename),
// preserving all existing keys (such as PORT, HOST, REPO, GH_PROXY, SIZHENG_DIR, etc.).
func UpdateEnvFile(path string, updates map[string]string) error {
	if strings.TrimSpace(path) == "" {
		return nil
	}
	absPath, err := filepath.Abs(path)
	if err != nil {
		return fmt.Errorf("resolve config path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o750); err != nil {
		return fmt.Errorf("create config dir: %w", err)
	}

	merged, err := ParseEnvFile(absPath)
	if err != nil {
		return err
	}
	for k, v := range updates {
		merged[k] = v
	}

	// Deterministic key ordering (core ops keys first, then alphabetical).
	preferred := []string{
		"PORT", "HOST", "REPO", "GH_PROXY",
		"SIZHENG_DIR", "SIZHENG_DB", "SIZHENG_DATA_DIR", "SIZHENG_WEB_DIR", "SIZHENG_ADMIN_SOCK",
		"SIZHENG_MYSQL_DSN", "SIZHENG_REDIS_ADDR", "SIZHENG_REDIS_PASSWORD", "SIZHENG_REDIS_DB",
		"SIZHENG_DB_MAX_OPEN", "SIZHENG_ALLOWED_ORIGINS", "SIZHENG_SETUP_LOCKED",
	}
	seen := make(map[string]bool, len(merged))
	var b strings.Builder

	writeKey := func(k string) {
		v, ok := merged[k]
		if !ok {
			return
		}
		seen[k] = true
		switch k {
		case "PORT", "HOST", "REPO", "SIZHENG_REDIS_DB", "SIZHENG_DB_MAX_OPEN", "SIZHENG_SETUP_LOCKED":
			b.WriteString(k)
			b.WriteByte('=')
			b.WriteString(v)
			b.WriteByte('\n')
		default:
			b.WriteString(k)
			b.WriteByte('=')
			b.WriteString(ShQuote(v))
			b.WriteByte('\n')
		}
	}

	for _, k := range preferred {
		writeKey(k)
	}
	var extra []string
	for k := range merged {
		if !seen[k] {
			extra = append(extra, k)
		}
	}
	sort.Strings(extra)
	for _, k := range extra {
		writeKey(k)
	}

	tmpPath := fmt.Sprintf("%s.tmp-%d", absPath, time.Now().UnixNano())
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return fmt.Errorf("create temp config: %w", err)
	}
	if _, err := f.WriteString(b.String()); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	_ = os.Chmod(tmpPath, 0o600)
	if err := os.Rename(tmpPath, absPath); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("rename config.env: %w", err)
	}
	return nil
}
