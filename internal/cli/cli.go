package cli

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/httpx"
	"sizheng/internal/setup"
	"sizheng/internal/store"
	"sizheng/internal/vault"
)

// Run is the unified entrypoint for the `sizheng` CLI and server binary.
func Run(args []string) error {
	loadInstalledConfigEnv()
	if len(args) == 0 {
		printUsage(os.Stdout)
		return nil
	}
	cmd := strings.ToLower(strings.TrimSpace(args[0]))
	rest := args[1:]

	switch cmd {
	case "help", "-h", "--help":
		printUsage(os.Stdout)
		return nil
	case "version", "-v", "--version":
		fmt.Println(Version)
		return nil
	case "serve":
		return cmdServe(rest)
	case "user":
		return cmdUser(rest)
	case "vault":
		return cmdVault(rest)
	case "db":
		return cmdDB(rest)
	case "setup":
		return cmdSetup(rest)
	case "backup":
		return cmdBackup(rest)
	case "status":
		return cmdStatus(rest)
	case "update", "rollback", "logs", "port", "uninstall", "restart":
		return delegateOps(cmd, rest)
	default:
		return fmt.Errorf("未知命令 %q（运行 `sizheng help` 查看用法）", cmd)
	}
}

func defaultDBPath() string {
	if v := strings.TrimSpace(os.Getenv("SIZHENG_DB")); v != "" {
		return v
	}
	return filepath.Join("data", "sizheng.db")
}

func defaultMySQLDSN() string {
	return strings.TrimSpace(os.Getenv("SIZHENG_MYSQL_DSN"))
}

func defaultRedisAddr() string {
	return strings.TrimSpace(os.Getenv("SIZHENG_REDIS_ADDR"))
}

func defaultRedisPassword() string {
	return os.Getenv("SIZHENG_REDIS_PASSWORD")
}

func defaultRedisDB() int {
	return envIntAllowZero("SIZHENG_REDIS_DB", 0)
}

func defaultDBMaxOpen() int {
	return envIntOrDefault("SIZHENG_DB_MAX_OPEN", 64)
}

func openCLIStore(dbPath, mysqlDSN string, maxOpen int) (*store.Store, error) {
	return store.OpenConfig(store.Config{
		SQLitePath:   dbPath,
		MySQLDSN:     mysqlDSN,
		MaxOpenConns: maxOpen,
	})
}

func openOptionalCLICache() *cache.Cache {
	addr := defaultRedisAddr()
	if addr == "" {
		return nil
	}
	c, err := cache.New(cache.RedisConfig{
		Addr:     addr,
		Password: defaultRedisPassword(),
		DB:       defaultRedisDB(),
	})
	if err != nil {
		return nil
	}
	return c
}

// loadInstalledConfigEnv loads unset SIZHENG_* defaults from standard installed config.env paths
// so `sizheng user/vault/backup/db` invoked directly from any working directory targets the live install.
func loadInstalledConfigEnv() {
	if os.Getenv("SIZHENG_DB") != "" && os.Getenv("SIZHENG_ADMIN_SOCK") != "" {
		return
	}
	candidates := []string{"/opt/sizheng/config.env"}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		candidates = append(candidates, filepath.Join(home, ".local", "share", "sizheng", "config.env"))
	}
	for _, cfgPath := range candidates {
		raw, err := os.ReadFile(cfgPath)
		if err != nil {
			continue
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
			v = strings.TrimSpace(v)
			if len(v) >= 2 && v[0] == '\'' && v[len(v)-1] == '\'' {
				v = strings.ReplaceAll(v[1:len(v)-1], `'\''`, `'`)
			} else if len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"' {
				v = v[1 : len(v)-1]
			}
			if !strings.HasPrefix(k, "SIZHENG_") || v == "" {
				continue
			}
			if os.Getenv(k) == "" {
				_ = os.Setenv(k, v)
			}
		}
		return
	}
}

func defaultConfigPath() string {
	if v := strings.TrimSpace(os.Getenv("SIZHENG_CONFIG_FILE")); v != "" {
		return v
	}
	if dir := strings.TrimSpace(os.Getenv("SIZHENG_DIR")); dir != "" {
		return filepath.Join(dir, "config.env")
	}
	if _, err := os.Stat("/opt/sizheng/config.env"); err == nil {
		return "/opt/sizheng/config.env"
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		p := filepath.Join(home, ".local", "share", "sizheng", "config.env")
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return filepath.Join("data", "config.env")
}

func defaultAdminSock() string {
	if v := strings.TrimSpace(os.Getenv("SIZHENG_ADMIN_SOCK")); v != "" {
		return v
	}
	return filepath.Join("data", "admin.sock")
}

func defaultDataDir() string {
	if v := strings.TrimSpace(os.Getenv("SIZHENG_DATA_DIR")); v != "" {
		return v
	}
	return filepath.Join("data", "built")
}

func defaultWebDir() string {
	if v := strings.TrimSpace(os.Getenv("SIZHENG_WEB_DIR")); v != "" {
		return v
	}
	return filepath.Join("web", "dist")
}

func envOrDefault(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func envIntOrDefault(key string, def int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return def
}

func envIntAllowZero(key string, def int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			return n
		}
	}
	return def
}

// reorderFlags allows flags to appear after positional arguments (e.g. `sizheng user create alice --admin`).
func reorderFlags(args []string, boolFlags map[string]bool) []string {
	flags := make([]string, 0, len(args))
	pos := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if strings.HasPrefix(a, "-") && a != "-" {
			flags = append(flags, a)
			name := strings.TrimLeft(a, "-")
			if !strings.Contains(name, "=") && !boolFlags[name] && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
			continue
		}
		pos = append(pos, a)
	}
	return append(flags, pos...)
}

func cmdServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	host := fs.String("host", envOrDefault("SIZHENG_HOST", "0.0.0.0"), "listen host")
	port := fs.Int("port", envIntOrDefault("SIZHENG_PORT", 17890), "listen port")
	dbPath := fs.String("db", defaultDBPath(), "SQLite database path (used when --mysql-dsn is empty)")
	mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL 5.7/8.0 DSN (auto-selects MySQL when set)")
	dbMaxOpen := fs.Int("db-max-open", defaultDBMaxOpen(), "MySQL max open connections")
	redisAddr := fs.String("redis-addr", defaultRedisAddr(), "Redis address (e.g. 127.0.0.1:6379)")
	redisPassword := fs.String("redis-password", defaultRedisPassword(), "Redis password")
	redisDB := fs.Int("redis-db", defaultRedisDB(), "Redis DB index")
	dataDir := fs.String("data-dir", defaultDataDir(), "built course bundles directory")
	webDir := fs.String("web-dir", defaultWebDir(), "built frontend dist directory")
	adminSock := fs.String("admin-sock", defaultAdminSock(), "local admin control socket path")
	configPath := fs.String("config", defaultConfigPath(), "config.env persistence file path")
	setupOpen := fs.Bool("setup-open", false, "open first-run graphical setup wizard")
	skipSetup := fs.Bool("skip-setup", os.Getenv("SIZHENG_SKIP_SETUP") == "1", "force-lock setup wizard")
	origins := fs.String("allowed-origins", envOrDefault("SIZHENG_ALLOWED_ORIGINS", ""), "comma-separated CORS origins")
	proxies := fs.String("trusted-proxies", envOrDefault("SIZHENG_TRUSTED_PROXIES", ""), "comma-separated trusted proxy CIDRs")

	if err := fs.Parse(reorderFlags(args, map[string]bool{"setup-open": true, "skip-setup": true})); err != nil {
		return err
	}

	cfg := ServerConfig{
		Host:           *host,
		Port:           *port,
		DBPath:         *dbPath,
		MySQLDSN:       *mysqlDSN,
		DBMaxOpen:      *dbMaxOpen,
		RedisAddr:      *redisAddr,
		RedisPassword:  *redisPassword,
		RedisDB:        *redisDB,
		DataDir:        *dataDir,
		WebDir:         *webDir,
		AdminSock:      *adminSock,
		ConfigPath:     *configPath,
		SetupOpen:      *setupOpen,
		SkipSetup:      *skipSetup,
		SetupLockedEnv: os.Getenv("SIZHENG_SETUP_LOCKED"),
		AllowedOrigins: splitCSV(*origins),
		TrustedProxies: splitCSV(*proxies),
		VaultSecret:    os.Getenv("SIZHENG_VAULT_SECRET"),
		SyncSalt:       os.Getenv("SIZHENG_SYNC_SALT"),
	}
	return runServe(cfg)
}

func splitCSV(s string) []string {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	parts := strings.Split(s, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func cmdSetup(args []string) error {
	if len(args) == 0 {
		return errors.New("用法: sizheng setup <status|reset|lock> [options]")
	}
	sub := strings.ToLower(args[0])
	rest := args[1:]

	switch sub {
	case "status":
		fs := flag.NewFlagSet("setup status", flag.ContinueOnError)
		cfgPath := fs.String("config", defaultConfigPath(), "config.env path")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		m, err := setup.ParseEnvFile(*cfgPath)
		if err != nil {
			return err
		}
		locked := m["SIZHENG_SETUP_LOCKED"] != "0"
		driver := "sqlite"
		if m["SIZHENG_MYSQL_DSN"] != "" {
			driver = "mysql"
		}
		redisEnabled := m["SIZHENG_REDIS_ADDR"] != ""
		fmt.Printf("配置文件: %s\n", *cfgPath)
		if locked {
			fmt.Println("向导状态: LOCKED (Web /api/v1/setup/* 返回 404)")
		} else {
			fmt.Println("向导状态: OPEN (访问站点首页将自动弹出图形化配置向导)")
			if tok := strings.TrimSpace(m["SIZHENG_SETUP_TOKEN"]); tok != "" {
				fmt.Printf("初始化凭证 (Setup Token): %s\n", tok)
			} else {
				fmt.Println("初始化凭证: 未写入配置文件（如已启用保护，请查看服务启动日志或执行 sizheng setup reset 生成新凭证）")
			}
		}
		fmt.Printf("存储引擎: %s | Redis: %v\n", driver, redisEnabled)
		return nil

	case "reset":
		fs := flag.NewFlagSet("setup reset", flag.ContinueOnError)
		cfgPath := fs.String("config", defaultConfigPath(), "config.env path")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		yes := fs.Bool("yes", false, "skip confirmation")
		yShort := fs.Bool("y", false, "skip confirmation")
		if err := fs.Parse(reorderFlags(rest, map[string]bool{"yes": true, "y": true})); err != nil {
			return err
		}
		_ = *yes || *yShort
		token := setup.GenerateSetupToken()
		if err := setup.UpdateEnvFile(*cfgPath, map[string]string{
			"SIZHENG_SETUP_LOCKED": "0",
			"SIZHENG_SETUP_TOKEN":  token,
		}); err != nil {
			return fmt.Errorf("更新配置文件失败: %w", err)
		}
		notified := NotifyControl(*adminSock, "/reload/setup-unlock") == nil
		fmt.Println("==========================================")
		fmt.Println("  图形化初始化配置向导已重新开放")
		fmt.Printf("  配置文件: %s (SIZHENG_SETUP_LOCKED=0)\n", *cfgPath)
		fmt.Printf("  一次性初始化凭证 (Setup Token): %s\n", token)
		if notified {
			fmt.Println("  在线服务: 已通过控制通道毫秒级热解锁，无需重启服务")
		} else {
			fmt.Println("  在线服务: 未检测到运行中的控制通道（下次启动服务时将自动开放）")
		}
		fmt.Println("  请打开站点首页并输入上方初始化凭证完成配置；保存后入口将再次自动锁定为 404。")
		fmt.Println("==========================================")
		return nil

	case "lock":
		fs := flag.NewFlagSet("setup lock", flag.ContinueOnError)
		cfgPath := fs.String("config", defaultConfigPath(), "config.env path")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		if err := setup.UpdateEnvFile(*cfgPath, map[string]string{
			"SIZHENG_SETUP_LOCKED": "1",
			"SIZHENG_SETUP_TOKEN":  "",
		}); err != nil {
			return fmt.Errorf("更新配置文件失败: %w", err)
		}
		_ = NotifyControl(*adminSock, "/reload/setup-lock")
		fmt.Printf("已锁定图形化初始化配置入口 (%s: SIZHENG_SETUP_LOCKED=1)\n", *cfgPath)
		return nil

	default:
		return fmt.Errorf("未知 setup 子命令 %q（支持 status|reset|lock）", sub)
	}
}

func cmdDB(args []string) error {
	if len(args) == 0 {
		return errors.New("用法: sizheng db <check|migrate-to-mysql> [options]")
	}
	sub := strings.ToLower(args[0])
	rest := args[1:]
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	switch sub {
	case "check":
		fs := flag.NewFlagSet("db check", flag.ContinueOnError)
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		dbMaxOpen := fs.Int("db-max-open", defaultDBMaxOpen(), "MySQL max open conns")
		redisAddr := fs.String("redis-addr", defaultRedisAddr(), "Redis address")
		redisPassword := fs.String("redis-password", defaultRedisPassword(), "Redis password")
		redisDB := fs.Int("redis-db", defaultRedisDB(), "Redis DB index")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}

		t0 := time.Now()
		st, err := openCLIStore(*dbPath, *mysqlDSN, *dbMaxOpen)
		if err != nil {
			return fmt.Errorf("数据库连接失败: %w", err)
		}
		defer st.Close()
		pingStart := time.Now()
		if err := st.Ping(ctx); err != nil {
			return fmt.Errorf("数据库 Ping 失败: %w", err)
		}
		dbPingMs := float64(time.Since(pingStart).Microseconds()) / 1000.0
		fmt.Printf("[OK] Database: driver=%s target=%s schema=v%d ping=%.2fms (init=%.1fms)\n",
			st.Driver(), st.MaskedTarget(), store.SchemaVersion, dbPingMs, float64(time.Since(t0).Milliseconds()))

		if strings.TrimSpace(*redisAddr) != "" {
			rStart := time.Now()
			c, err := cache.New(cache.RedisConfig{
				Addr:     *redisAddr,
				Password: *redisPassword,
				DB:       *redisDB,
			})
			if err != nil {
				return fmt.Errorf("Redis 连接失败: %w", err)
			}
			defer c.Close()
			if err := c.Ping(ctx); err != nil {
				return fmt.Errorf("Redis Ping 失败: %w", err)
			}
			fmt.Printf("[OK] Redis:    addr=%s db=%d ping=%.2fms\n",
				*redisAddr, *redisDB, float64(time.Since(rStart).Microseconds())/1000.0)
		} else {
			fmt.Println("[OK] Cache:    in-memory mode (Redis not configured)")
		}
		return nil

	case "migrate-to-mysql":
		fs := flag.NewFlagSet("db migrate-to-mysql", flag.ContinueOnError)
		sqliteSrc := fs.String("sqlite", defaultDBPath(), "source SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "target MySQL DSN")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		if strings.TrimSpace(*sqliteSrc) == "" || strings.TrimSpace(*mysqlDSN) == "" {
			return errors.New("用法: sizheng db migrate-to-mysql --sqlite <src.db> --mysql-dsn <user:pass@tcp(host:3306)/sizheng>")
		}
		return MigrateSQLiteToMySQL(ctx, *sqliteSrc, *mysqlDSN, os.Stdout)

	default:
		return fmt.Errorf("未知 db 子命令 %q（支持 check|migrate-to-mysql）", sub)
	}
}

func cmdUser(args []string) error {
	if len(args) == 0 {
		return errors.New("用法: sizheng user <create|list|role|passwd|ban|unban> [args...]")
	}
	sub := strings.ToLower(args[0])
	rest := args[1:]
	ctx := context.Background()

	switch sub {
	case "create":
		fs := flag.NewFlagSet("user create", flag.ContinueOnError)
		isAdmin := fs.Bool("admin", false, "create as admin role")
		role := fs.String("role", "", "explicit role (user|admin)")
		password := fs.String("password", "", "password (min 8 chars)")
		displayName := fs.String("display-name", "", "display name")
		email := fs.String("email", "", "optional email")
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		if err := fs.Parse(reorderFlags(rest, map[string]bool{"admin": true})); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return errors.New("用法: sizheng user create <username> [--password <pw>] [--admin]")
		}
		username := fs.Arg(0)
		pw := *password
		if pw == "" {
			var err error
			pw, err = promptLine("请输入新用户密码 (至少 8 位): ")
			if err != nil {
				return err
			}
		}
		targetRole := *role
		if targetRole == "" {
			if *isAdmin {
				targetRole = "admin"
			} else {
				targetRole = "user"
			}
		}
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc := auth.NewService(st, httpx.DefaultIPExtractor())
		if c := openOptionalCLICache(); c != nil {
			defer c.Close()
			svc.SetCache(c)
		}
		u, err := svc.CreateUserCLI(ctx, username, pw, *displayName, *email, targetRole)
		if err != nil {
			return err
		}
		_ = NotifyControl(*adminSock, "/reload/auth")
		fmt.Printf("已创建用户: id=%d username=%s role=%s\n", u.ID, u.Username, u.Role)
		return nil

	case "list":
		fs := flag.NewFlagSet("user list", flag.ContinueOnError)
		role := fs.String("role", "", "filter by role (admin|user)")
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc := auth.NewService(st, httpx.DefaultIPExtractor())
		users, err := svc.ListUsersCLI(ctx, *role)
		if err != nil {
			return err
		}
		tw := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(tw, "ID\tUSERNAME\tROLE\tBANNED\tTRUST\tSYNC_SEQ\tDISPLAY_NAME")
		for _, u := range users {
			fmt.Fprintf(tw, "%d\t%s\t%s\t%v\t%d\t%d\t%s\n", u.ID, u.Username, u.Role, u.Banned, u.TrustLevel, u.SyncSeq, u.DisplayName)
		}
		return tw.Flush()

	case "role":
		fs := flag.NewFlagSet("user role", flag.ContinueOnError)
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		if fs.NArg() < 2 {
			return errors.New("用法: sizheng user role <username> <admin|user>")
		}
		username, role := fs.Arg(0), strings.ToLower(fs.Arg(1))
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc := auth.NewService(st, httpx.DefaultIPExtractor())
		if c := openOptionalCLICache(); c != nil {
			defer c.Close()
			svc.SetCache(c)
		}
		uid, err := svc.SetRoleCLI(ctx, username, role)
		if err != nil {
			return err
		}
		_ = NotifyControl(*adminSock, fmt.Sprintf("/reload/auth?uid=%d", uid))
		fmt.Printf("已更新用户 %s 角色为 %s（已通知运行中服务刷新会话缓存）\n", username, role)
		return nil

	case "passwd":
		fs := flag.NewFlagSet("user passwd", flag.ContinueOnError)
		password := fs.String("password", "", "new password")
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return errors.New("用法: sizheng user passwd <username> [--password <newpw>]")
		}
		username := fs.Arg(0)
		pw := *password
		if pw == "" {
			var err error
			pw, err = promptLine("请输入新密码 (至少 8 位): ")
			if err != nil {
				return err
			}
		}
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc := auth.NewService(st, httpx.DefaultIPExtractor())
		if c := openOptionalCLICache(); c != nil {
			defer c.Close()
			svc.SetCache(c)
		}
		uid, err := svc.SetPasswordCLI(ctx, username, pw)
		if err != nil {
			return err
		}
		_ = NotifyControl(*adminSock, fmt.Sprintf("/reload/auth?uid=%d", uid))
		fmt.Printf("已重置用户 %s 密码并吊销全部在线会话\n", username)
		return nil

	case "ban", "unban":
		fs := flag.NewFlagSet("user "+sub, flag.ContinueOnError)
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return fmt.Errorf("用法: sizheng user %s <username>", sub)
		}
		username := fs.Arg(0)
		banned := sub == "ban"
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc := auth.NewService(st, httpx.DefaultIPExtractor())
		if c := openOptionalCLICache(); c != nil {
			defer c.Close()
			svc.SetCache(c)
		}
		uid, err := svc.SetBannedByUsernameCLI(ctx, username, banned)
		if err != nil {
			return err
		}
		_ = NotifyControl(*adminSock, fmt.Sprintf("/reload/auth?uid=%d", uid))
		if banned {
			fmt.Printf("已封禁用户 %s 并瞬时吊销在线会话\n", username)
		} else {
			fmt.Printf("已解封用户 %s\n", username)
		}
		return nil

	default:
		return fmt.Errorf("未知 user 子命令 %q（支持 create|list|role|passwd|ban|unban）", sub)
	}
}

func cmdVault(args []string) error {
	if len(args) == 0 {
		return errors.New("用法: sizheng vault <add|list|revoke|import-deks> [args...]")
	}
	sub := strings.ToLower(args[0])
	rest := args[1:]
	ctx := context.Background()

	switch sub {
	case "add":
		fs := flag.NewFlagSet("vault add", flag.ContinueOnError)
		scope := fs.String("scope", "all", "scope: all|mayuan|xigai")
		label := fs.String("label", "", "description label")
		maxUses := fs.Int("max-uses", 0, "max activations (0 = unlimited)")
		expires := fs.String("expires", "", "expiry date (YYYY-MM-DD or RFC3339)")
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return errors.New("用法: sizheng vault add <code> [--scope all|mayuan|xigai] [--label ...] [--max-uses N] [--expires YYYY-MM-DD]")
		}
		code := fs.Arg(0)
		var expPtr *int64
		if strings.TrimSpace(*expires) != "" {
			ts, err := parseExpiry(*expires)
			if err != nil {
				return err
			}
			expPtr = &ts
		}
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc, err := vault.NewService(ctx, st, os.Getenv("SIZHENG_VAULT_SECRET"))
		if err != nil {
			return err
		}
		p, err := svc.CreatePasscode(ctx, code, *scope, *label, *maxUses, expPtr, nil)
		if err != nil {
			return err
		}
		_ = NotifyControl(*adminSock, "/reload/vault")
		fmt.Printf("已添加冲刺口令: id=%d preview=%s scope=%s maxUses=%d\n", p.ID, p.CodePreview, p.Scope, p.MaxUses)
		return nil

	case "list":
		fs := flag.NewFlagSet("vault list", flag.ContinueOnError)
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc, err := vault.NewService(ctx, st, os.Getenv("SIZHENG_VAULT_SECRET"))
		if err != nil {
			return err
		}
		list, err := svc.ListPasscodes(ctx)
		if err != nil {
			return err
		}
		tw := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintln(tw, "ID\tPREVIEW\tSCOPE\tENABLED\tUSED/MAX\tEXPIRES\tLABEL")
		for _, p := range list {
			expStr := "never"
			if p.ExpiresAt != nil {
				expStr = time.UnixMilli(*p.ExpiresAt).Format("2006-01-02")
			}
			maxStr := "∞"
			if p.MaxUses > 0 {
				maxStr = strconv.Itoa(p.MaxUses)
			}
			fmt.Fprintf(tw, "%d\t%s\t%s\t%v\t%d/%s\t%s\t%s\n", p.ID, p.CodePreview, p.Scope, p.Enabled, p.UsedCount, maxStr, expStr, p.Label)
		}
		return tw.Flush()

	case "revoke":
		fs := flag.NewFlagSet("vault revoke", flag.ContinueOnError)
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return errors.New("用法: sizheng vault revoke <id>")
		}
		id, err := strconv.ParseInt(fs.Arg(0), 10, 64)
		if err != nil || id <= 0 {
			return errors.New("无效的口令 ID")
		}
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc, err := vault.NewService(ctx, st, os.Getenv("SIZHENG_VAULT_SECRET"))
		if err != nil {
			return err
		}
		if err := svc.RevokePasscode(ctx, id); err != nil {
			return err
		}
		_ = NotifyControl(*adminSock, "/reload/vault")
		fmt.Printf("已停用冲刺口令 id=%d\n", id)
		return nil

	case "import-deks":
		fs := flag.NewFlagSet("vault import-deks", flag.ContinueOnError)
		dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
		mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
		adminSock := fs.String("admin-sock", defaultAdminSock(), "admin control socket")
		if err := fs.Parse(reorderFlags(rest, nil)); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return errors.New("用法: sizheng vault import-deks <vault_deks.json> [--db <path>]")
		}
		dekPath := fs.Arg(0)
		if info, err := os.Stat(dekPath); err != nil || info.IsDir() {
			return fmt.Errorf("DEK 密钥文件不存在或无法读取: %s", dekPath)
		}
		st, err := openCLIStore(*dbPath, *mysqlDSN, 4)
		if err != nil {
			return err
		}
		defer st.Close()
		svc, err := vault.NewService(ctx, st, os.Getenv("SIZHENG_VAULT_SECRET"))
		if err != nil {
			return err
		}
		if c := openOptionalCLICache(); c != nil {
			defer c.Close()
			svc.SetCache(c)
		}
		if err := svc.SyncDEKsFromFile(ctx, dekPath); err != nil {
			return err
		}
		_ = NotifyControl(*adminSock, "/reload/vault")
		fmt.Printf("已成功导入冲刺资料 DEK 密钥至数据库 (%s)，并通知运行中服务热加载\n", st.MaskedTarget())
		return nil

	default:
		return fmt.Errorf("未知 vault 子命令 %q（支持 add|list|revoke|import-deks）", sub)
	}
}

func parseExpiry(raw string) (int64, error) {
	raw = strings.TrimSpace(raw)
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t.UnixMilli(), nil
	}
	if t, err := time.Parse("2006-01-02", raw); err == nil {
		return t.Add(24*time.Hour - time.Second).UnixMilli(), nil
	}
	return 0, fmt.Errorf("无效的过期时间格式 %q（请使用 YYYY-MM-DD 或 RFC3339）", raw)
}

func cmdBackup(args []string) error {
	fs := flag.NewFlagSet("backup", flag.ContinueOnError)
	dbPath := fs.String("db", defaultDBPath(), "SQLite database path")
	mysqlDSN := fs.String("mysql-dsn", defaultMySQLDSN(), "MySQL DSN")
	forceLarge := fs.Bool("force", false, "allow VACUUM INTO on SQLite DB > 2 GiB")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"force": true})); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("用法: sizheng backup <dest-path.db> [--db <src-db>]")
	}
	dst := fs.Arg(0)
	st, err := openCLIStore(*dbPath, *mysqlDSN, 2)
	if err != nil {
		return err
	}
	defer st.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if err := st.BackupToForce(ctx, dst, *forceLarge); err != nil {
		return err
	}
	fmt.Printf("已通过 VACUUM INTO 创建在线热备份: %s\n", dst)
	return nil
}

func cmdStatus(args []string) error {
	if opsPath := findOpsScript(); opsPath != "" {
		return runOpsScript(opsPath, append([]string{"status"}, args...))
	}
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	port := fs.Int("port", envIntOrDefault("SIZHENG_PORT", 17890), "server port")
	if err := fs.Parse(reorderFlags(args, nil)); err != nil {
		return err
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/healthz", *port)
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		fmt.Printf("sizheng %s: 未检测到监听于 %s (%v)\n", Version, url, err)
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	fmt.Printf("sizheng %s: HTTP %d %s\n", Version, resp.StatusCode, strings.TrimSpace(string(body)))
	return nil
}

func delegateOps(cmd string, args []string) error {
	opsPath := findOpsScript()
	if opsPath == "" {
		return fmt.Errorf("未找到 Linux 运维管理脚本 sizheng-ops；请使用 deploy/install.sh 执行 %s", cmd)
	}
	return runOpsScript(opsPath, append([]string{cmd}, args...))
}

func findOpsScript() string {
	candidates := []string{
		"/usr/local/bin/sizheng-ops",
		"/opt/sizheng/bin/sizheng-ops",
	}
	if home, err := os.UserHomeDir(); err == nil {
		candidates = append(candidates,
			filepath.Join(home, ".local", "bin", "sizheng-ops"),
			filepath.Join(home, ".local", "share", "sizheng", "bin", "sizheng-ops"),
		)
	}
	for _, p := range candidates {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}

func runOpsScript(opsPath string, args []string) error {
	c := exec.Command(opsPath, args...)
	c.Stdin = os.Stdin
	c.Stdout = os.Stdout
	c.Stderr = os.Stderr
	return c.Run()
}

func promptLine(prompt string) (string, error) {
	fmt.Fprint(os.Stderr, prompt)
	rd := bufio.NewReader(os.Stdin)
	line, err := rd.ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	return strings.TrimSpace(line), nil
}

func printUsage(w io.Writer) {
	fmt.Fprintf(w, `布谷思政通 (sizheng %s) 统一服务与管理 CLI

用法:
  sizheng serve [options]                              启动 HTTP/1.1+HTTP/2 一体化服务 (默认 SQLite WAL，配置 --mysql-dsn/--redis-addr 自动切换生产引擎)
  sizheng setup <status|reset|lock>                    查看/重新开放/锁定首次访问图形化初始化向导 (无需重启在线服务)
  sizheng db check [options]                           检测 SQLite/MySQL 与 Redis 连通性及延迟
  sizheng db migrate-to-mysql --sqlite P --mysql-dsn D 一键将 SQLite 数据无损迁移至 MySQL 5.7/8.0 (自动 Zstd 压缩)
  sizheng user create <user> [--password P] [--admin]  创建用户或管理员账号 (CLI 独占提权)
  sizheng user list [--role admin|user]                列出用户
  sizheng user role <user> <admin|user>                赋予或撤销管理员角色 (CLI 独占)
  sizheng user passwd <user> [--password P]            重置密码并吊销在线会话
  sizheng user ban|unban <user>                        封禁/解封用户并实时踢下线
  sizheng vault add <code> [--scope all|mayuan|xigai]  新增动态冲刺口令
  sizheng vault list                                   列出冲刺口令与激活次数
  sizheng vault revoke <id>                            停用冲刺口令
  sizheng vault import-deks <vault_deks.json>          导入私有冲刺资料 DEK 密钥至数据库
  sizheng backup <dest.db>                             SQLite 在线热备份 (VACUUM INTO)
  sizheng status|logs|port|update|rollback|uninstall   Linux 运维生命周期管理
  sizheng version                                      查看当前版本
`, Version)
}
