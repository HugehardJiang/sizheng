package cli

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"sizheng/internal/admin"
	"sizheng/internal/assets"
	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/community"
	"sizheng/internal/errata"
	"sizheng/internal/httpx"
	"sizheng/internal/leaderboard"
	"sizheng/internal/setup"
	"sizheng/internal/store"
	syncsvc "sizheng/internal/sync"
	"sizheng/internal/telemetry"
	"sizheng/internal/vault"
)

// Version is overridden at link time via -ldflags "-X sizheng/internal/cli.Version=...".
var Version = "v1.2.0-dev"

// ServerConfig configures `sizheng serve`.
type ServerConfig struct {
	Host           string
	Port           int
	DBPath         string
	MySQLDSN       string
	DBMaxOpen      int
	RedisAddr      string
	RedisPassword  string
	RedisDB        int
	DataDir        string
	WebDir         string
	AdminSock      string
	ConfigPath     string
	SetupOpen      bool
	SkipSetup      bool
	SetupLockedEnv string // "0" | "1" | ""
	AllowedOrigins []string
	TrustedProxies []string
	VaultSecret    string
	SyncSalt       string
}

// ServerRuntime bundles all stateful DB/Cache/Business services so POST /api/v1/setup/apply
// can atomically hot-swap the active runtime via atomic.Pointer with zero downtime and zero 502s.
type ServerRuntime struct {
	Store          *store.Store
	Cache          *cache.Cache
	Auth           *auth.Service
	Sync           *syncsvc.Handler
	Vault          *vault.Service
	Community      *community.Service
	Errata         *errata.Service
	Leaderboard    *leaderboard.Service
	Telemetry      *telemetry.Engine
	Admin          *admin.Handler
	SQLitePath     string
	MySQLDSN       string
	DBMaxOpen      int
	RedisAddr      string
	RedisPassword  string
	RedisDB        int
	AllowedOrigins []string

	handler       http.Handler
	corsWrap      func(http.Handler) http.Handler
	sweeperCancel context.CancelFunc
	pubsubCancel  context.CancelFunc
}

func (rt *ServerRuntime) Close(ctx context.Context) error {
	if rt == nil {
		return nil
	}
	if rt.pubsubCancel != nil {
		rt.pubsubCancel()
	}
	if rt.sweeperCancel != nil {
		rt.sweeperCancel()
	}
	if rt.Telemetry != nil {
		_ = rt.Telemetry.Stop(ctx)
	}
	if rt.Cache != nil {
		_ = rt.Cache.Close()
	}
	if rt.Store != nil {
		return rt.Store.Close()
	}
	return nil
}

// AppServer holds immutable RAM assets, Setup Wizard state, local admin control channel,
// and an atomic.Pointer to the currently active ServerRuntime.
type AppServer struct {
	Cfg       ServerConfig
	Assets    *assets.Store
	Setup     *setup.Service
	Handler   http.Handler

	// Initial runtime convenience references (for backward compatibility with tests that read app.Auth, app.Vault, etc.).
	Store     *store.Store
	Cache     *cache.Cache
	Auth      *auth.Service
	Sync      *syncsvc.Handler
	Vault     *vault.Service
	Community   *community.Service
	Errata      *errata.Service
	Leaderboard *leaderboard.Service
	Telemetry   *telemetry.Engine

	activeRuntime  atomic.Pointer[ServerRuntime]
	ipEx           *httpx.IPExtractor
	initialCourses []string
	startedAt      time.Time
	baseManifest   map[string]any
	control        *controlServer
	bgWG           sync.WaitGroup
}

// Runtime returns the currently active ServerRuntime lock-free.
func (a *AppServer) Runtime() *ServerRuntime {
	return a.activeRuntime.Load()
}

func resolveInitiallyOpen(cfg ServerConfig) bool {
	if cfg.SkipSetup {
		return false
	}
	if cfg.SetupOpen {
		return true
	}
	switch strings.TrimSpace(cfg.SetupLockedEnv) {
	case "0":
		return true
	case "1":
		return false
	}
	if cfg.ConfigPath != "" {
		if m, err := setup.ParseEnvFile(cfg.ConfigPath); err == nil {
			if v, ok := m["SIZHENG_SETUP_LOCKED"]; ok {
				return strings.TrimSpace(v) == "0"
			}
		}
	}
	return false
}

// NewAppServer wires RAM assets, Setup Wizard, and the initial hot-swappable ServerRuntime.
func NewAppServer(ctx context.Context, cfg ServerConfig) (*AppServer, error) {
	var ipEx *httpx.IPExtractor
	var err error
	if len(cfg.TrustedProxies) > 0 {
		ipEx, err = httpx.NewIPExtractor(cfg.TrustedProxies)
		if err != nil {
			return nil, fmt.Errorf("parse trusted proxies: %w", err)
		}
	} else {
		ipEx = httpx.DefaultIPExtractor()
	}

	assetStore := assets.NewStore(assets.StaticCompression)
	if cfg.WebDir != "" {
		if info, err := os.Stat(cfg.WebDir); err == nil && info.IsDir() {
			if err := assetStore.LoadDir("/", cfg.WebDir); err != nil {
				log.Printf("[WARN] preload web dir %s: %v", cfg.WebDir, err)
			}
		}
	}
	if cfg.DataDir != "" {
		if info, err := os.Stat(cfg.DataDir); err == nil && info.IsDir() {
			if err := assetStore.LoadDir("/data", cfg.DataDir); err != nil {
				log.Printf("[WARN] preload data dir %s: %v", cfg.DataDir, err)
			}
		}
	}

	var baseManifest map[string]any
	initialCourses := []string{"mayuan", "xigai"}
	if cfg.DataDir != "" {
		mPath := filepath.Join(cfg.DataDir, "manifest.json")
		if raw, err := os.ReadFile(mPath); err == nil {
			if err := json.Unmarshal(raw, &baseManifest); err == nil {
				if cList, ok := baseManifest["courses"].([]any); ok && len(cList) > 0 {
					parsed := make([]string, 0, len(cList))
					for _, item := range cList {
						if m, ok := item.(map[string]any); ok {
							if id, ok := m["id"].(string); ok && id != "" {
								parsed = append(parsed, id)
							}
						}
					}
					if len(parsed) > 0 {
						initialCourses = parsed
					}
				}
			}
		}
	}

	app := &AppServer{
		Cfg:            cfg,
		Assets:         assetStore,
		ipEx:           ipEx,
		initialCourses: initialCourses,
		startedAt:      time.Now(),
		baseManifest:   baseManifest,
	}

	initRT, err := app.buildRuntime(ctx, runtimeBuildOpts{
		SQLitePath:     cfg.DBPath,
		MySQLDSN:       cfg.MySQLDSN,
		DBMaxOpen:      cfg.DBMaxOpen,
		RedisAddr:      cfg.RedisAddr,
		RedisPassword:  cfg.RedisPassword,
		RedisDB:        cfg.RedisDB,
		AllowedOrigins: cfg.AllowedOrigins,
	})
	if err != nil {
		return nil, err
	}
	app.activeRuntime.Store(initRT)
	app.syncConvenienceFields(initRT)

	initiallyOpen := resolveInitiallyOpen(cfg)
	app.Setup = setup.NewService(cfg.ConfigPath, initiallyOpen, setup.RuntimeCallbacks{
		CurrentState: func(c context.Context) (setup.CurrentRawState, *store.Store) {
			rt := app.Runtime()
			if rt == nil {
				return setup.CurrentRawState{}, nil
			}
			return setup.CurrentRawState{
				DBDriver:       rt.Store.Driver(),
				SQLitePath:     rt.SQLitePath,
				MySQLDSN:       rt.MySQLDSN,
				DBMaxOpen:      rt.DBMaxOpen,
				RedisAddr:      rt.RedisAddr,
				RedisPassword:  rt.RedisPassword,
				RedisDB:        rt.RedisDB,
				AllowedOrigins: append([]string(nil), rt.AllowedOrigins...),
			}, rt.Store
		},
		SwapRuntime: app.swapRuntime,
	})

	// Top-level router dispatches /healthz, /api/v1/manifest, /api/v1/setup/*,
	// delegates /api/v1/* lock-free to activeRuntime.Load(), and serves static/SPA from RAM.
	rootMux := http.NewServeMux()
	rootMux.HandleFunc("GET /healthz", app.handleHealthz)
	rootMux.HandleFunc("GET /api/v1/manifest", app.handleManifest)
	app.Setup.RegisterRoutes(rootMux)
	rootMux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		rt := app.activeRuntime.Load()
		if rt == nil {
			httpx.WriteError(w, http.StatusServiceUnavailable, "starting", "服务初始化中")
			return
		}
		rt.handler.ServeHTTP(w, r)
	})
	rootMux.Handle("/", assetStore.Handler(true))

	app.Handler = httpx.Chain(
		rootMux,
		httpx.Recover,
		httpx.SecurityHeaders,
		func(next http.Handler) http.Handler {
			// Apply prebuilt live CORS middleware from the active runtime (zero per-request map alloc).
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if rt := app.activeRuntime.Load(); rt != nil && rt.corsWrap != nil {
					rt.corsWrap(next).ServeHTTP(w, r)
					return
				}
				next.ServeHTTP(w, r)
			})
		},
	)

	// Local admin control socket / loopback control endpoint for zero-downtime CLI cache refreshes.
	if cfg.AdminSock != "" {
		cs, err := startControlServer(cfg.AdminSock, ControlHooks{
			ReloadAuth: func(uid int64) {
				rt := app.activeRuntime.Load()
				if rt == nil {
					return
				}
				if uid > 0 {
					rt.Auth.InvalidateUserCache(uid)
				} else {
					rt.Auth.InvalidateAllCache()
				}
			},
			ReloadVault: func(c context.Context) error {
				rt := app.activeRuntime.Load()
				if rt == nil {
					return nil
				}
				return rt.Vault.ReloadKeys(c)
			},
			ReloadPatches: func(c context.Context) error {
				rt := app.activeRuntime.Load()
				if rt == nil {
					return nil
				}
				return rt.Errata.RefreshAll(c)
			},
			SetSetupOpen: func(open bool) {
				if open {
					app.Setup.ReloadTokenFromConfig()
					app.Setup.SetOpen(true)
				} else {
					app.Setup.SetOpen(false)
					app.Setup.SetToken("")
				}
			},
		})
		if err != nil {
			log.Printf("[WARN] admin control listener disabled (%s): %v", cfg.AdminSock, err)
		} else {
			app.control = cs
		}
	}

	return app, nil
}

type runtimeBuildOpts struct {
	SQLitePath     string
	MySQLDSN       string
	DBMaxOpen      int
	RedisAddr      string
	RedisPassword  string
	RedisDB        int
	AllowedOrigins []string
}

func (a *AppServer) buildRuntime(ctx context.Context, opts runtimeBuildOpts) (*ServerRuntime, error) {
	st, err := store.OpenConfig(store.Config{
		SQLitePath:   opts.SQLitePath,
		MySQLDSN:     opts.MySQLDSN,
		MaxOpenConns: opts.DBMaxOpen,
	})
	if err != nil {
		return nil, fmt.Errorf("open store: %w", err)
	}

	distCache, err := cache.New(cache.RedisConfig{
		Addr:     opts.RedisAddr,
		Password: opts.RedisPassword,
		DB:       opts.RedisDB,
	})
	if err != nil {
		_ = st.Close()
		return nil, fmt.Errorf("init cache: %w", err)
	}

	vaultSvc, err := vault.NewService(ctx, st, a.Cfg.VaultSecret)
	if err != nil {
		_ = distCache.Close()
		_ = st.Close()
		return nil, fmt.Errorf("init vault: %w", err)
	}
	vaultSvc.SetCache(distCache)

	// Load vault_deks.json from <data-dir> and/or persistent <dir-of-db> (missing files ignored).
	dekCandidates := make([]string, 0, 2)
	if a.Cfg.DataDir != "" {
		dekCandidates = append(dekCandidates, filepath.Join(a.Cfg.DataDir, "vault_deks.json"))
	}
	if opts.SQLitePath != "" {
		dbDEK := filepath.Join(filepath.Dir(opts.SQLitePath), "vault_deks.json")
		if len(dekCandidates) == 0 || filepath.Clean(dbDEK) != filepath.Clean(dekCandidates[0]) {
			dekCandidates = append(dekCandidates, dbDEK)
		}
	}
	for _, dekPath := range dekCandidates {
		if err := vaultSvc.SyncDEKsFromFile(ctx, dekPath); err != nil {
			log.Printf("[WARN] load %s: %v", dekPath, err)
		}
	}

	var telEngine *telemetry.Engine
	if a.Cfg.DataDir != "" {
		catPath := filepath.Join(a.Cfg.DataDir, "telemetry_catalog.json")
		if cat, err := telemetry.LoadCatalogFile(catPath); err == nil {
			telEngine = telemetry.NewEngine(telemetry.Config{}, st, cat)
			if err := telEngine.LoadFromStore(ctx); err != nil {
				log.Printf("[WARN] hydrate telemetry from store: %v", err)
			}
			telEngine.Start(ctx)
		} else if !os.IsNotExist(err) {
			log.Printf("[WARN] load telemetry_catalog.json: %v", err)
		}
	}

	authSvc := auth.NewService(st, a.ipEx)
	authSvc.SetCache(distCache)

	ephCfg := syncsvc.DefaultEphemeralConfig(a.Cfg.SyncSalt)
	syncHandler := syncsvc.NewHandler(st, authSvc, a.ipEx, ephCfg)
	syncHandler.SetCache(distCache)

	commSvc := community.NewService(st, community.NewDefaultFilter())
	commSvc.SetCache(distCache)
	commSvc.SetIPExtractor(a.ipEx)
	commSvc.SetAnswerChecker(syncHandler.Delta)

	errataSvc, err := errata.NewService(ctx, st, a.initialCourses)
	if err != nil {
		if telEngine != nil {
			_ = telEngine.Stop(ctx)
		}
		_ = distCache.Close()
		_ = st.Close()
		return nil, fmt.Errorf("init errata: %w", err)
	}
	errataSvc.SetCache(distCache)
	errataSvc.SetIPExtractor(a.ipEx)
	errataSvc.SetAnswerChecker(syncHandler.Delta)
	errataSvc.SetFilter(community.NewDefaultFilter())

	lbSvc := leaderboard.NewService(st)
	lbSvc.SetCache(distCache)
	syncHandler.Delta.SetOnStatsUpdated(func(int64) {
		lbSvc.InvalidateCache(context.Background())
	})

	adminHandler := admin.NewHandler(st, authSvc, commSvc, errataSvc, vaultSvc)
	adminHandler.SetCache(distCache)
	adminHandler.SetMeta(Version, a.startedAt)

	apiMux := http.NewServeMux()
	authSvc.RegisterRoutes(apiMux)
	syncHandler.RegisterRoutes(apiMux)
	vaultSvc.RegisterRoutes(apiMux, authSvc, a.ipEx)
	commSvc.RegisterRoutes(apiMux, authSvc)
	errataSvc.RegisterRoutes(apiMux, authSvc)
	lbSvc.RegisterRoutes(apiMux, authSvc)
	adminHandler.RegisterRoutes(apiMux)
	if telEngine != nil {
		telEngine.RegisterRoutes(apiMux, a.ipEx)
	}
	apiMux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, http.StatusNotFound, "not_found", "API 接口不存在")
	})

	rt := &ServerRuntime{
		Store:          st,
		Cache:          distCache,
		Auth:           authSvc,
		Sync:           syncHandler,
		Vault:          vaultSvc,
		Community:      commSvc,
		Errata:         errataSvc,
		Leaderboard:    lbSvc,
		Telemetry:      telEngine,
		Admin:          adminHandler,
		SQLitePath:     opts.SQLitePath,
		MySQLDSN:       opts.MySQLDSN,
		DBMaxOpen:      opts.DBMaxOpen,
		RedisAddr:      opts.RedisAddr,
		RedisPassword:  opts.RedisPassword,
		RedisDB:        opts.RedisDB,
		AllowedOrigins: append([]string(nil), opts.AllowedOrigins...),
		handler:        apiMux,
		corsWrap: httpx.CORS(httpx.CORSConfig{
			AllowedOrigins:   opts.AllowedOrigins,
			AllowCredentials: true,
		}),
	}

	// Background sweeper for expired ephemeral 6-digit sync slots (in-memory mode).
	sweepCtx, sweepCancel := context.WithCancel(context.Background())
	rt.sweeperCancel = sweepCancel
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-sweepCtx.Done():
				return
			case <-ticker.C:
				syncHandler.Ephemeral.PurgeExpired()
			}
		}
	}()

	// Multi-node Redis Pub/Sub subscriber for instant <1ms cross-instance invalidation.
	if distCache.Enabled() {
		psCtx, psCancel := context.WithCancel(context.Background())
		rt.pubsubCancel = psCancel
		if err := distCache.Subscribe(psCtx, func(_, payload string) {
			handleRuntimePubSubEvent(rt, payload)
		}); err != nil {
			log.Printf("[WARN] redis pubsub subscribe failed: %v", err)
		}
	}

	return rt, nil
}

func (a *AppServer) syncConvenienceFields(rt *ServerRuntime) {
	a.Store = rt.Store
	a.Cache = rt.Cache
	a.Auth = rt.Auth
	a.Sync = rt.Sync
	a.Vault = rt.Vault
	a.Community = rt.Community
	a.Errata = rt.Errata
	a.Leaderboard = rt.Leaderboard
	a.Telemetry = rt.Telemetry
}

// swapRuntime builds a brand-new ServerRuntime, optionally bootstraps the FIRST admin
// (strictly refused if COUNT(admin) > 0), atomically swaps activeRuntime, and retires oldRT gracefully.
func (a *AppServer) swapRuntime(ctx context.Context, target setup.ApplyTarget) (setup.ApplyOutcome, error) {
	opts := runtimeBuildOpts{
		SQLitePath:     target.SQLitePath,
		MySQLDSN:       "",
		DBMaxOpen:      target.DBMaxOpen,
		RedisAddr:      target.RedisAddr,
		RedisPassword:  target.RedisPassword,
		RedisDB:        target.RedisDB,
		AllowedOrigins: target.AllowedOrigins,
	}
	if target.DBDriver == "mysql" {
		opts.MySQLDSN = target.MySQLDSN
	}

	newRT, err := a.buildRuntime(ctx, opts)
	if err != nil {
		return setup.ApplyOutcome{}, err
	}

	outcome := setup.ApplyOutcome{
		DBDriver:     newRT.Store.Driver(),
		RedisEnabled: newRT.Cache.Enabled(),
	}

	// SECURITY INVARIANT: Bootstrap initial admin ONLY when target DB has zero existing admins!
	if target.AdminUsername != "" && target.AdminPassword != "" {
		var adminCount int
		if err := newRT.Store.ReadDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE role = 'admin'`).Scan(&adminCount); err != nil {
			_ = newRT.Close(context.Background())
			return setup.ApplyOutcome{}, fmt.Errorf("检查管理员状态失败: %w", err)
		}
		if adminCount == 0 {
			if _, err := newRT.Auth.CreateUserCLI(ctx, target.AdminUsername, target.AdminPassword, target.AdminUsername, "", "admin"); err != nil {
				_ = newRT.Close(context.Background())
				return setup.ApplyOutcome{}, fmt.Errorf("创建初始管理员失败: %w", err)
			}
			outcome.AdminCreated = true
		}
	}

	// Optional initial Vault passcode
	if target.InitialVaultCode != "" {
		if _, err := newRT.Vault.CreatePasscode(ctx, target.InitialVaultCode, target.InitialVaultScope, "初始化向导创建", 0, nil, nil); err == nil {
			outcome.VaultPasscodeCreated = true
		}
	}

	// Optional legacy upstream allowlist settings
	if target.LegacyMayuanOrigin != "" {
		_ = newRT.Store.SetSetting(ctx, "legacy_mayuan_origin", target.LegacyMayuanOrigin)
	}
	if target.LegacyXigaiOrigin != "" {
		_ = newRT.Store.SetSetting(ctx, "legacy_xigai_origin", target.LegacyXigaiOrigin)
	}

	// Atomic lock-free runtime hot-swap!
	oldRT := a.activeRuntime.Swap(newRT)
	log.Printf("[INFO] live runtime hot-swapped: db=%s [%s], redis=%v, adminCreated=%v",
		newRT.Store.Driver(), newRT.Store.MaskedTarget(), newRT.Cache.Enabled(), outcome.AdminCreated)

	if oldRT != nil {
		a.bgWG.Add(1)
		go func() {
			defer a.bgWG.Done()
			time.Sleep(1500 * time.Millisecond)
			cCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = oldRT.Close(cCtx)
		}()
	}

	return outcome, nil
}

func handleRuntimePubSubEvent(rt *ServerRuntime, payload string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	switch {
	case strings.HasPrefix(payload, "patches:"):
		course := strings.TrimPrefix(payload, "patches:")
		if course == "" {
			_ = rt.Errata.RefreshAll(ctx)
		} else {
			_ = rt.Errata.RefreshCourse(ctx, course)
		}
	case payload == "vault:reload":
		_ = rt.Vault.ReloadKeys(ctx)
	case payload == "leaderboard:invalidate":
		if rt.Leaderboard != nil {
			rt.Leaderboard.InvalidateLocalCache()
		}
	case strings.HasPrefix(payload, "comments:"):
		course := strings.TrimPrefix(payload, "comments:")
		rt.Community.InvalidateCourseCounts(course)
	case strings.HasPrefix(payload, "session:revoke:"):
		if uid, err := strconv.ParseInt(strings.TrimPrefix(payload, "session:revoke:"), 10, 64); err == nil && uid > 0 {
			rt.Auth.InvalidateLocalUserCache(uid)
		}
	case strings.HasPrefix(payload, "session:revoke_token:"):
		tok := strings.TrimPrefix(payload, "session:revoke_token:")
		if tok != "" {
			rt.Auth.InvalidateLocalTokenCache(tok)
		}
	}
}

// Close gracefully stops control socket, waits for retiring runtimes, and closes the active runtime.
func (a *AppServer) Close(ctx context.Context) error {
	if a.control != nil {
		a.control.Close(ctx)
	}
	a.bgWG.Wait()
	if rt := a.activeRuntime.Load(); rt != nil {
		return rt.Close(ctx)
	}
	return nil
}

func (a *AppServer) handleHealthz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	rt := a.activeRuntime.Load()
	if rt == nil {
		httpx.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status":     "starting",
			"version":    Version,
			"needsSetup": a.Setup.IsOpen(),
		})
		return
	}
	if err := rt.Store.Ping(r.Context()); err != nil {
		httpx.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status":       "degraded",
			"version":      Version,
			"dbDriver":     rt.Store.Driver(),
			"redisEnabled": rt.Cache != nil && rt.Cache.Enabled(),
			"storageMode":  "zstd-snapshot",
			"needsSetup":   a.Setup.IsOpen(),
			"error":        err.Error(),
		})
		return
	}
	redisOK := true
	if rt.Cache != nil && rt.Cache.Enabled() {
		if err := rt.Cache.Ping(r.Context()); err != nil {
			redisOK = false
		}
	}
	assetCount, rawB, brB, _ := a.Assets.Stats()
	httpx.WriteOK(w, map[string]any{
		"status":       "ok",
		"version":      Version,
		"db":           "ok",
		"dbDriver":     rt.Store.Driver(),
		"redisEnabled": rt.Cache != nil && rt.Cache.Enabled(),
		"redisOk":      redisOK,
		"storageMode":  "zstd-snapshot",
		"needsSetup":   a.Setup.IsOpen(),
		"telemetry":    rt.Telemetry != nil,
		"assets":       assetCount,
		"assetsRawB":   rawB,
		"assetsBrB":    brB,
		"uptimeSec":    int64(time.Since(a.startedAt).Seconds()),
	})
}

func (a *AppServer) handleManifest(w http.ResponseWriter, r *http.Request) {
	needsSetup := a.Setup.IsOpen()
	rt := a.activeRuntime.Load()
	seasonalTheme := "none"
	if rt != nil && rt.Store != nil {
		if raw, err := rt.Store.GetSetting(r.Context(), "seasonal_theme", "none"); err == nil {
			v := strings.TrimSpace(strings.ToLower(raw))
			if v == "christmas" || v == "newyear2027" {
				seasonalTheme = v
			}
		}
	}

	if a.baseManifest == nil {
		httpx.WriteOK(w, map[string]any{
			"version":       1,
			"generatedAt":   a.startedAt.UTC().Format(time.RFC3339),
			"needsSetup":    needsSetup,
			"seasonalTheme": seasonalTheme,
			"courses":       []any{},
		})
		return
	}

	out := make(map[string]any, len(a.baseManifest)+2)
	for k, v := range a.baseManifest {
		out[k] = v
	}
	out["needsSetup"] = needsSetup
	out["seasonalTheme"] = seasonalTheme
	if rawCourses, ok := a.baseManifest["courses"].([]any); ok {
		courses := make([]any, 0, len(rawCourses))
		for _, item := range rawCourses {
			cm, ok := item.(map[string]any)
			if !ok {
				continue
			}
			cp := make(map[string]any, len(cm)+2)
			for k, v := range cm {
				cp[k] = v
			}
			if cid, ok := cp["id"].(string); ok && cid != "" && rt != nil {
				cp["patchesVersion"] = rt.Errata.CoursePatchVersion(cid)
			}
			if u, ok := cp["bundleUrl"].(string); ok && u != "" {
				cp["bundlePath"] = u
			}
			if u, ok := cp["vaultUrl"].(string); ok && u != "" {
				cp["vaultPath"] = u
			}
			courses = append(courses, cp)
		}
		out["courses"] = courses
	}

	payload, err := json.Marshal(out)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "encode_error", "生成 manifest 失败")
		return
	}
	sum := sha256.Sum256(payload)
	etag := `"` + hex.EncodeToString(sum[:8]) + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-cache")
	if inm := strings.TrimSpace(r.Header.Get("If-None-Match")); inm != "" && (inm == "*" || strings.Contains(inm, etag)) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func runServe(cfg ServerConfig) error {
	ctx := context.Background()
	app, err := NewAppServer(ctx, cfg)
	if err != nil {
		return err
	}

	addr := fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	var protos http.Protocols
	protos.SetHTTP1(true)
	protos.SetUnencryptedHTTP2(true)

	srv := &http.Server{
		Addr:              addr,
		Handler:           app.Handler,
		Protocols:         &protos,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		_ = app.Close(context.Background())
		return fmt.Errorf("listen %s: %w", addr, err)
	}

	rt := app.Runtime()
	cnt, rawB, brB, _ := app.Assets.Stats()
	log.Printf("[INFO] sizheng %s listening on http://%s (db=%s [%s], redis=%v, needsSetup=%v, storage=zstd-snapshot, assets=%d, raw=%.1fKiB, br=%.1fKiB)",
		Version, addr, rt.Store.Driver(), rt.Store.MaskedTarget(), rt.Cache.Enabled(), app.Setup.IsOpen(), cnt, float64(rawB)/1024, float64(brB)/1024)
	if app.Setup.IsOpen() && app.Setup.RequiresToken() {
		log.Printf("[SETUP] 图形化配置向导已开放，一次性初始化凭证 (Setup Token): %s", app.Setup.SetupToken())
	}

	errCh := make(chan error, 1)
	go func() {
		if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
		close(errCh)
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case err := <-errCh:
		_ = app.Close(context.Background())
		return err
	case sig := <-sigCh:
		log.Printf("[INFO] received signal %s, shutting down gracefully...", sig)
		shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
		return app.Close(shutCtx)
	}
}
