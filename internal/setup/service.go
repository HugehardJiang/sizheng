package setup

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-sql-driver/mysql"

	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/store"
	syncsvc "sizheng/internal/sync"
)

// ApplyTarget holds the validated target configuration to hot-swap the running server to.
type ApplyTarget struct {
	DBDriver           string
	SQLitePath         string
	MySQLDSN           string
	DBMaxOpen          int
	RedisAddr          string
	RedisPassword      string
	RedisDB            int
	AllowedOrigins     []string
	AdminUsername      string
	AdminPassword      string
	InitialVaultCode   string
	InitialVaultScope  string
	LegacyMayuanOrigin string
	LegacyXigaiOrigin  string
}

// ApplyOutcome reports what the live runtime swap created/activated.
type ApplyOutcome struct {
	DBDriver             string
	RedisEnabled         bool
	AdminCreated         bool
	VaultPasscodeCreated bool
}

// CurrentConfigSnapshot describes active non-secret configuration for the setup UI.
type CurrentConfigSnapshot struct {
	DBDriver           string `json:"dbDriver"`
	SQLitePath         string `json:"sqlitePath"`
	MySQLHost          string `json:"mysqlHost"`
	MySQLPort          int    `json:"mysqlPort"`
	MySQLUser          string `json:"mysqlUser"`
	MySQLDatabase      string `json:"mysqlDatabase"`
	HasMySQLPassword   bool   `json:"hasMysqlPassword"`
	RedisEnabled       bool   `json:"redisEnabled"`
	RedisHost          string `json:"redisHost"`
	RedisPort          int    `json:"redisPort"`
	RedisDB            int    `json:"redisDb"`
	HasRedisPassword   bool   `json:"hasRedisPassword"`
	AllowedOrigins     string `json:"allowedOrigins"`
	LegacyMayuanOrigin string `json:"legacyMayuanOrigin"`
	LegacyXigaiOrigin  string `json:"legacyXigaiOrigin"`
	HasAdmin           bool   `json:"hasAdmin"`
}

// ProbeResult is the per-component result returned by POST /api/v1/setup/test.
type ProbeResult struct {
	OK        bool    `json:"ok"`
	LatencyMs float64 `json:"latencyMs"`
	Message   string  `json:"message"`
	HasAdmin  *bool   `json:"hasAdmin,omitempty"`
}

// SetupRequest is the shared request body for POST /api/v1/setup/test and /apply.
type SetupRequest struct {
	DBDriver           string `json:"dbDriver"`
	SQLitePath         string `json:"sqlitePath"`
	MySQLHost          string `json:"mysqlHost"`
	MySQLPort          int    `json:"mysqlPort"`
	MySQLUser          string `json:"mysqlUser"`
	MySQLPassword      string `json:"mysqlPassword"`
	MySQLDatabase      string `json:"mysqlDatabase"`
	MySQLDSN           string `json:"mysqlDsn"`
	DBMaxOpen          int    `json:"dbMaxOpen"`
	RedisEnabled       bool   `json:"redisEnabled"`
	RedisHost          string `json:"redisHost"`
	RedisPort          int    `json:"redisPort"`
	RedisPassword      string `json:"redisPassword"`
	RedisDB            int    `json:"redisDb"`
	AllowedOrigins     string `json:"allowedOrigins"`
	AdminUsername      string `json:"adminUsername"`
	AdminPassword      string `json:"adminPassword"`
	InitialVaultCode   string `json:"initialVaultCode"`
	InitialVaultScope  string `json:"initialVaultScope"`
	LegacyMayuanOrigin string `json:"legacyMayuanOrigin"`
	LegacyXigaiOrigin  string `json:"legacyXigaiOrigin"`
	SetupToken         string `json:"setupToken,omitempty"`
}

// RuntimeCallbacks connects setup.Service with the live AppServer without import cycles.
type RuntimeCallbacks struct {
	// CurrentState returns the active runtime's config metadata and live Store for admin/settings inspection.
	CurrentState func(ctx context.Context) (cfg CurrentRawState, st *store.Store)
	// SwapRuntime builds and atomically activates a new ServerRuntime on the running server.
	SwapRuntime func(ctx context.Context, target ApplyTarget) (ApplyOutcome, error)
}

// CurrentRawState holds raw config values internally (passwords NEVER serialized to HTTP).
type CurrentRawState struct {
	DBDriver       string
	SQLitePath     string
	MySQLDSN       string
	DBMaxOpen      int
	RedisAddr      string
	RedisPassword  string
	RedisDB        int
	AllowedOrigins []string
}

// Service manages first-run setup state, connection probing, and atomic config locking.
type Service struct {
	configPath string
	locked     atomic.Bool
	tokenMu    sync.RWMutex
	setupToken string
	applyMu    sync.Mutex
	cb         RuntimeCallbacks
}

// GenerateSetupToken creates a random 16-character uppercase hex one-time setup token.
func GenerateSetupToken() string {
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return strings.ToUpper(fmt.Sprintf("%016X", time.Now().UnixNano()))
	}
	return strings.ToUpper(hex.EncodeToString(buf[:]))
}

// NewService creates a setup Service with initial lock state and persistence config path.
func NewService(configPath string, initiallyOpen bool, cb RuntimeCallbacks) *Service {
	s := &Service{
		configPath: strings.TrimSpace(configPath),
		cb:         cb,
	}
	s.locked.Store(!initiallyOpen)
	if initiallyOpen {
		tok := strings.TrimSpace(os.Getenv("SIZHENG_SETUP_TOKEN"))
		if tok == "" && s.configPath != "" {
			if m, err := ParseEnvFile(s.configPath); err == nil {
				tok = strings.TrimSpace(m["SIZHENG_SETUP_TOKEN"])
			}
		}
		if tok == "" {
			tok = GenerateSetupToken()
			if s.configPath != "" {
				_ = UpdateEnvFile(s.configPath, map[string]string{
					"SIZHENG_SETUP_TOKEN": tok,
				})
			}
		}
		s.setupToken = strings.ToUpper(tok)
	}
	return s
}

// SetToken replaces the active one-time setup token (empty disables token requirement).
func (s *Service) SetToken(token string) {
	if s == nil {
		return
	}
	s.tokenMu.Lock()
	s.setupToken = strings.ToUpper(strings.TrimSpace(token))
	s.tokenMu.Unlock()
}

// SetupToken returns the active one-time setup token (for startup banner logging only; never expose over HTTP).
func (s *Service) SetupToken() string {
	if s == nil {
		return ""
	}
	s.tokenMu.RLock()
	defer s.tokenMu.RUnlock()
	return s.setupToken
}

// RequiresToken reports whether setup endpoints currently require a one-time token.
func (s *Service) RequiresToken() bool {
	return s.SetupToken() != ""
}

// VerifyToken checks got against the active one-time setup token using constant-time comparison.
func (s *Service) VerifyToken(got string) bool {
	expected := s.SetupToken()
	if expected == "" {
		return true
	}
	cand := strings.ToUpper(strings.TrimSpace(got))
	if len(cand) != len(expected) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(cand), []byte(expected)) == 1
}

// ReloadTokenFromConfig loads SIZHENG_SETUP_TOKEN from configPath (generating a fresh token if missing).
func (s *Service) ReloadTokenFromConfig() {
	if s == nil {
		return
	}
	tok := ""
	if s.configPath != "" {
		if m, err := ParseEnvFile(s.configPath); err == nil {
			tok = strings.TrimSpace(m["SIZHENG_SETUP_TOKEN"])
		}
	}
	if tok == "" {
		tok = GenerateSetupToken()
		if s.configPath != "" {
			_ = UpdateEnvFile(s.configPath, map[string]string{
				"SIZHENG_SETUP_TOKEN": tok,
			})
		}
	}
	s.SetToken(tok)
}

// IsOpen reports whether the web Setup Wizard is currently open (needsSetup == true).
func (s *Service) IsOpen() bool {
	if s == nil {
		return false
	}
	return !s.locked.Load()
}

// SetOpen toggles the live setup lock state (invoked via local admin socket on `sizheng setup reset|lock`).
func (s *Service) SetOpen(open bool) {
	if s == nil {
		return
	}
	s.locked.Store(!open)
}

// ConfigPath returns the config.env path managed by this setup service.
func (s *Service) ConfigPath() string {
	return s.configPath
}

// Status builds a sanitized CurrentConfigSnapshot (STRICTLY omitting mysqlPassword & redisPassword).
func (s *Service) Status(ctx context.Context) (CurrentConfigSnapshot, error) {
	snap := CurrentConfigSnapshot{
		DBDriver:      "sqlite",
		MySQLHost:     "127.0.0.1",
		MySQLPort:     3306,
		MySQLUser:     "sizheng",
		MySQLDatabase: "sizheng",
		RedisHost:     "127.0.0.1",
		RedisPort:     6379,
		RedisDB:       0,
	}
	if s.cb.CurrentState == nil {
		return snap, nil
	}
	raw, st := s.cb.CurrentState(ctx)
	snap.DBDriver = raw.DBDriver
	if snap.DBDriver == "" {
		snap.DBDriver = "sqlite"
	}
	snap.SQLitePath = raw.SQLitePath
	snap.AllowedOrigins = strings.Join(raw.AllowedOrigins, ",")

	if raw.MySQLDSN != "" {
		if host, port, user, dbName, hasPass, ok := parseMySQLDisplayParts(raw.MySQLDSN); ok {
			snap.MySQLHost = host
			snap.MySQLPort = port
			snap.MySQLUser = user
			snap.MySQLDatabase = dbName
			snap.HasMySQLPassword = hasPass
		}
	}
	if raw.RedisAddr != "" {
		snap.RedisEnabled = true
		if h, p, err := net.SplitHostPort(raw.RedisAddr); err == nil {
			snap.RedisHost = h
			if pn, err := strconv.Atoi(p); err == nil && pn > 0 {
				snap.RedisPort = pn
			}
		} else {
			snap.RedisHost = raw.RedisAddr
		}
		snap.RedisDB = raw.RedisDB
		snap.HasRedisPassword = raw.RedisPassword != ""
	}
	if st != nil {
		snap.HasAdmin = hasAnyAdmin(ctx, st)
		snap.LegacyMayuanOrigin, _ = st.GetSetting(ctx, "legacy_mayuan_origin", "")
		snap.LegacyXigaiOrigin, _ = st.GetSetting(ctx, "legacy_xigai_origin", "")
	}
	return snap, nil
}

func hasAnyAdmin(ctx context.Context, st *store.Store) bool {
	if st == nil || st.ReadDB == nil {
		return false
	}
	var cnt int
	if err := st.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE role = 'admin'`).Scan(&cnt); err != nil {
		return false
	}
	return cnt > 0
}

func parseMySQLDisplayParts(rawDSN string) (host string, port int, user, dbName string, hasPass, ok bool) {
	norm, _, err := store.NormalizeMySQLDSN(rawDSN)
	if err != nil {
		return "", 0, "", "", false, false
	}
	cfg, err := mysql.ParseDSN(norm)
	if err != nil {
		return "", 0, "", "", false, false
	}
	host = "127.0.0.1"
	port = 3306
	if cfg.Addr != "" {
		if h, p, err := net.SplitHostPort(cfg.Addr); err == nil {
			if h != "" {
				host = h
			}
			if pn, err := strconv.Atoi(p); err == nil && pn > 0 {
				port = pn
			}
		} else {
			host = cfg.Addr
		}
	}
	return host, port, cfg.User, cfg.DBName, cfg.Passwd != "", true
}

func (s *Service) resolveTarget(ctx context.Context, req SetupRequest) (ApplyTarget, error) {
	var cur CurrentRawState
	if s.cb.CurrentState != nil {
		cur, _ = s.cb.CurrentState(ctx)
	}

	driver := strings.TrimSpace(strings.ToLower(req.DBDriver))
	if driver == "" {
		driver = "sqlite"
	}
	if driver != "sqlite" && driver != "mysql" {
		return ApplyTarget{}, errors.New("数据库类型仅支持 sqlite 或 mysql")
	}

	target := ApplyTarget{
		DBDriver:          driver,
		SQLitePath:        strings.TrimSpace(req.SQLitePath),
		DBMaxOpen:         req.DBMaxOpen,
		AdminUsername:     strings.TrimSpace(req.AdminUsername),
		AdminPassword:     req.AdminPassword,
		InitialVaultCode:  strings.TrimSpace(req.InitialVaultCode),
		InitialVaultScope: strings.TrimSpace(strings.ToLower(req.InitialVaultScope)),
	}
	if target.SQLitePath == "" {
		target.SQLitePath = cur.SQLitePath
	}
	if target.DBMaxOpen <= 0 {
		if cur.DBMaxOpen > 0 {
			target.DBMaxOpen = cur.DBMaxOpen
		} else {
			target.DBMaxOpen = 64
		}
	}
	if target.InitialVaultScope == "" {
		target.InitialVaultScope = "all"
	}

	// Validate optional legacy migration origins strictly (zero SSRF).
	if strings.TrimSpace(req.LegacyMayuanOrigin) != "" {
		norm, err := syncsvc.ValidateLegacyOrigin(req.LegacyMayuanOrigin)
		if err != nil {
			return ApplyTarget{}, errors.New("马原旧站地址仅支持 http(s)://host[:port]")
		}
		target.LegacyMayuanOrigin = norm
	}
	if strings.TrimSpace(req.LegacyXigaiOrigin) != "" {
		norm, err := syncsvc.ValidateLegacyOrigin(req.LegacyXigaiOrigin)
		if err != nil {
			return ApplyTarget{}, errors.New("习概旧站地址仅支持 http(s)://host[:port]")
		}
		target.LegacyXigaiOrigin = norm
	}

	if strings.TrimSpace(req.AllowedOrigins) != "" {
		for _, p := range strings.Split(req.AllowedOrigins, ",") {
			p = strings.TrimSpace(p)
			if p != "" {
				target.AllowedOrigins = append(target.AllowedOrigins, p)
			}
		}
	}

	if driver == "mysql" {
		rawDSN := strings.TrimSpace(req.MySQLDSN)
		if rawDSN != "" {
			norm, _, err := store.NormalizeMySQLDSN(rawDSN)
			if err != nil {
				return ApplyTarget{}, fmt.Errorf("MySQL DSN 格式无效: %w", err)
			}
			target.MySQLDSN = norm
		} else {
			host := strings.TrimSpace(req.MySQLHost)
			if host == "" {
				host = "127.0.0.1"
			}
			port := req.MySQLPort
			if port <= 0 {
				port = 3306
			}
			if port > 65535 {
				return ApplyTarget{}, errors.New("MySQL 端口号无效")
			}
			user := strings.TrimSpace(req.MySQLUser)
			dbName := strings.TrimSpace(req.MySQLDatabase)
			if user == "" || dbName == "" {
				return ApplyTarget{}, errors.New("请填写 MySQL 用户名和数据库名")
			}
			pass := req.MySQLPassword
			// After `sizheng setup reset`, allow blank password to reuse saved password if host/port/user/db match.
			if pass == "" && cur.MySQLDSN != "" {
				if ch, cp, cu, cd, hasP, ok := parseMySQLDisplayParts(cur.MySQLDSN); ok && hasP &&
					ch == host && cp == port && cu == user && cd == dbName {
					if parsed, err := mysql.ParseDSN(cur.MySQLDSN); err == nil {
						pass = parsed.Passwd
					}
				}
			}
			cfg := mysql.NewConfig()
			cfg.User = user
			cfg.Passwd = pass
			cfg.Net = "tcp"
			cfg.Addr = net.JoinHostPort(host, strconv.Itoa(port))
			cfg.DBName = dbName
			norm, _, err := store.NormalizeMySQLDSN(cfg.FormatDSN())
			if err != nil {
				return ApplyTarget{}, fmt.Errorf("构造 MySQL DSN 失败: %w", err)
			}
			target.MySQLDSN = norm
		}
	}

	if req.RedisEnabled {
		rHost := strings.TrimSpace(req.RedisHost)
		if rHost == "" {
			rHost = "127.0.0.1"
		}
		rPort := req.RedisPort
		if rPort <= 0 {
			rPort = 6379
		}
		if rPort > 65535 {
			return ApplyTarget{}, errors.New("Redis 端口号无效")
		}
		if req.RedisDB < 0 || req.RedisDB > 15 {
			return ApplyTarget{}, errors.New("Redis DB 编号需在 0-15 之间")
		}
		target.RedisAddr = net.JoinHostPort(rHost, strconv.Itoa(rPort))
		target.RedisDB = req.RedisDB
		rPass := req.RedisPassword
		if rPass == "" && cur.RedisAddr == target.RedisAddr && cur.RedisPassword != "" {
			rPass = cur.RedisPassword
		}
		target.RedisPassword = rPass
	}

	return target, nil
}

// TestConnection verifies database connectivity (and schema readiness) + Redis PING without mutating live config.
func (s *Service) TestConnection(ctx context.Context, req SetupRequest) (dbRes ProbeResult, redisRes ProbeResult) {
	target, err := s.resolveTarget(ctx, req)
	if err != nil {
		return ProbeResult{OK: false, Message: err.Error()}, ProbeResult{OK: !req.RedisEnabled, Message: "未测试"}
	}

	// 1. Probe DB
	t0 := time.Now()
	if target.DBDriver == "sqlite" {
		if target.SQLitePath == "" {
			dbRes = ProbeResult{OK: false, Message: "缺少 SQLite 文件路径"}
		} else {
			testSt, err := store.Open(target.SQLitePath)
			if err != nil {
				dbRes = ProbeResult{OK: false, Message: fmt.Sprintf("SQLite 打开失败: %v", err)}
			} else {
				defer testSt.Close()
				pingStart := time.Now()
				if err := testSt.Ping(ctx); err != nil {
					dbRes = ProbeResult{OK: false, Message: fmt.Sprintf("SQLite Ping 失败: %v", err)}
				} else {
					ha := hasAnyAdmin(ctx, testSt)
					dbRes = ProbeResult{
						OK:        true,
						LatencyMs: roundMs(time.Since(pingStart)),
						Message:   "SQLite WAL 连接与 Schema 校验通过",
						HasAdmin:  &ha,
					}
				}
			}
		}
	} else {
		// MySQL real TCP ping + privilege check (without leaving half-open pools).
		testDB, err := sql.Open("mysql", target.MySQLDSN)
		if err != nil {
			dbRes = ProbeResult{OK: false, Message: fmt.Sprintf("MySQL DSN 无效: %v", err)}
		} else {
			defer testDB.Close()
			testDB.SetMaxOpenConns(2)
			pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			if err := testDB.PingContext(pingCtx); err != nil {
				dbRes = ProbeResult{OK: false, Message: fmt.Sprintf("MySQL 连接失败: %v", err)}
			} else {
				lat := roundMs(time.Since(t0))
				// Check if users table already exists & has an admin (read-only probe).
				ha := false
				var cnt int
				if err := testDB.QueryRowContext(pingCtx, `SELECT COUNT(*) FROM users WHERE role = 'admin'`).Scan(&cnt); err == nil && cnt > 0 {
					ha = true
				}
				dbRes = ProbeResult{
					OK:        true,
					LatencyMs: lat,
					Message:   "MySQL 连接测试通过",
					HasAdmin:  &ha,
				}
			}
		}
	}

	// 2. Probe Redis (if enabled)
	if !req.RedisEnabled {
		redisRes = ProbeResult{OK: true, LatencyMs: 0, Message: "未启用 Redis（使用进程内高速内存模式）"}
	} else {
		rStart := time.Now()
		c, err := cache.New(cache.RedisConfig{
			Addr:     target.RedisAddr,
			Password: target.RedisPassword,
			DB:       target.RedisDB,
			PoolSize: 4,
		})
		if err != nil {
			redisRes = ProbeResult{OK: false, Message: fmt.Sprintf("Redis 连接失败: %v", err)}
		} else {
			defer c.Close()
			redisRes = ProbeResult{
				OK:        true,
				LatencyMs: roundMs(time.Since(rStart)),
				Message:   "Redis PING 测试通过",
			}
		}
	}

	return dbRes, redisRes
}

// Apply validates target DB + Redis, atomically hot-swaps the running ServerRuntime,
// writes config.env (chmod 0600, SIZHENG_SETUP_LOCKED=1), and locks all /api/v1/setup/* endpoints.
func (s *Service) Apply(ctx context.Context, req SetupRequest) (*ApplyOutcome, error) {
	s.applyMu.Lock()
	defer s.applyMu.Unlock()

	if !s.IsOpen() {
		return nil, ErrSetupLocked
	}

	target, err := s.resolveTarget(ctx, req)
	if err != nil {
		return nil, err
	}

	// Validate optional admin inputs upfront if provided.
	if target.AdminUsername != "" || target.AdminPassword != "" {
		if err := auth.ValidateUsername(target.AdminUsername); err != nil {
			return nil, err
		}
		if err := auth.ValidatePassword(target.AdminPassword); err != nil {
			return nil, err
		}
	}

	if s.cb.SwapRuntime == nil {
		return nil, errors.New("运行时热切换未注册")
	}

	outcome, err := s.cb.SwapRuntime(ctx, target)
	if err != nil {
		return nil, err
	}

	// Persist config.env atomically with chmod 0600 and SIZHENG_SETUP_LOCKED=1.
	if s.configPath != "" {
		updates := map[string]string{
			"SIZHENG_SETUP_LOCKED":    "1",
			"SIZHENG_SETUP_TOKEN":     "",
			"SIZHENG_DB":              target.SQLitePath,
			"SIZHENG_MYSQL_DSN":       "",
			"SIZHENG_DB_MAX_OPEN":     strconv.Itoa(target.DBMaxOpen),
			"SIZHENG_REDIS_ADDR":      "",
			"SIZHENG_REDIS_PASSWORD":  "",
			"SIZHENG_REDIS_DB":        strconv.Itoa(target.RedisDB),
			"SIZHENG_ALLOWED_ORIGINS": strings.Join(target.AllowedOrigins, ","),
		}
		if target.DBDriver == "mysql" {
			updates["SIZHENG_MYSQL_DSN"] = target.MySQLDSN
		}
		if target.RedisAddr != "" {
			updates["SIZHENG_REDIS_ADDR"] = target.RedisAddr
			updates["SIZHENG_REDIS_PASSWORD"] = target.RedisPassword
		}
		if err := UpdateEnvFile(s.configPath, updates); err != nil {
			return nil, fmt.Errorf("写入配置文件失败: %w", err)
		}
	}

	// Permanently lock web setup endpoints (until `sizheng setup reset` is run via CLI).
	s.SetToken("")
	s.locked.Store(true)
	return &outcome, nil
}

func roundMs(d time.Duration) float64 {
	return float64(int64(float64(d.Microseconds())/10.0)) / 100.0
}

// ErrSetupLocked is returned when setup endpoints are invoked while locked.
var ErrSetupLocked = errors.New("初始化配置已锁定")

// ErrInvalidSetupToken is returned when the one-time setup token is missing or invalid.
var ErrInvalidSetupToken = errors.New("初始化凭证无效或已过期，请在服务器终端运行 sizheng setup status 查看")
