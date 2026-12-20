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
	"syscall"
	"time"

	"sizheng/internal/admin"
	"sizheng/internal/assets"
	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/community"
	"sizheng/internal/errata"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
	syncsvc "sizheng/internal/sync"
	"sizheng/internal/telemetry"
	"sizheng/internal/vault"
)

// Version is overridden at link time via -ldflags "-X sizheng/internal/cli.Version=...".
var Version = "v1.1.0-dev"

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
	AllowedOrigins []string
	TrustedProxies []string
	VaultSecret    string
	SyncSalt       string
}

// AppServer holds all wired services for `sizheng serve` (also used in integration tests).
type AppServer struct {
	Cfg       ServerConfig
	Store     *store.Store
	Cache     *cache.Cache
	Assets    *assets.Store
	Auth      *auth.Service
	Sync      *syncsvc.Handler
	Vault     *vault.Service
	Community *community.Service
	Errata    *errata.Service
	Telemetry *telemetry.Engine
	Handler   http.Handler

	startedAt     time.Time
	baseManifest  map[string]any
	control       *controlServer
	sweeperCancel context.CancelFunc
	pubsubCancel  context.CancelFunc
}

// NewAppServer wires SQLite/MySQL, optional Redis Cache + Pub/Sub, RAM assets, telemetry,
// auth, Zstd snapshot sync, vault, community, errata, and admin routes.
func NewAppServer(ctx context.Context, cfg ServerConfig) (*AppServer, error) {
	st, err := store.OpenConfig(store.Config{
		SQLitePath:   cfg.DBPath,
		MySQLDSN:     cfg.MySQLDSN,
		MaxOpenConns: cfg.DBMaxOpen,
	})
	if err != nil {
		return nil, fmt.Errorf("open store: %w", err)
	}

	distCache, err := cache.New(cache.RedisConfig{
		Addr:     cfg.RedisAddr,
		Password: cfg.RedisPassword,
		DB:       cfg.RedisDB,
	})
	if err != nil {
		_ = st.Close()
		return nil, fmt.Errorf("init cache: %w", err)
	}

	var ipEx *httpx.IPExtractor
	if len(cfg.TrustedProxies) > 0 {
		ipEx, err = httpx.NewIPExtractor(cfg.TrustedProxies)
		if err != nil {
			_ = distCache.Close()
			_ = st.Close()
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

	vaultSvc, err := vault.NewService(ctx, st, cfg.VaultSecret)
	if err != nil {
		_ = distCache.Close()
		_ = st.Close()
		return nil, fmt.Errorf("init vault: %w", err)
	}
	vaultSvc.SetCache(distCache)

	// Load vault_deks.json from <data-dir> and/or persistent <dir-of-db> (if present; missing files are ignored).
	dekCandidates := make([]string, 0, 2)
	if cfg.DataDir != "" {
		dekCandidates = append(dekCandidates, filepath.Join(cfg.DataDir, "vault_deks.json"))
	}
	if cfg.DBPath != "" {
		dbDEK := filepath.Join(filepath.Dir(cfg.DBPath), "vault_deks.json")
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
	if cfg.DataDir != "" {
		catPath := filepath.Join(cfg.DataDir, "telemetry_catalog.json")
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

	authSvc := auth.NewService(st, ipEx)
	authSvc.SetCache(distCache)

	ephCfg := syncsvc.DefaultEphemeralConfig(cfg.SyncSalt)
	syncHandler := syncsvc.NewHandler(st, authSvc, ipEx, ephCfg)
	syncHandler.SetCache(distCache)

	commSvc := community.NewService(st, community.NewDefaultFilter())
	commSvc.SetCache(distCache)
	commSvc.SetAnswerChecker(syncHandler.Delta)

	errataSvc, err := errata.NewService(ctx, st, initialCourses)
	if err != nil {
		if telEngine != nil {
			_ = telEngine.Stop(ctx)
		}
		_ = distCache.Close()
		_ = st.Close()
		return nil, fmt.Errorf("init errata: %w", err)
	}
	errataSvc.SetCache(distCache)

	adminHandler := admin.NewHandler(st, authSvc, commSvc, errataSvc, vaultSvc)
	adminHandler.SetCache(distCache)

	app := &AppServer{
		Cfg:          cfg,
		Store:        st,
		Cache:        distCache,
		Assets:       assetStore,
		Auth:         authSvc,
		Sync:         syncHandler,
		Vault:        vaultSvc,
		Community:    commSvc,
		Errata:       errataSvc,
		Telemetry:    telEngine,
		startedAt:    time.Now(),
		baseManifest: baseManifest,
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", app.handleHealthz)
	mux.HandleFunc("GET /api/v1/manifest", app.handleManifest)

	authSvc.RegisterRoutes(mux)
	syncHandler.RegisterRoutes(mux)
	vaultSvc.RegisterRoutes(mux, authSvc, ipEx)
	commSvc.RegisterRoutes(mux, authSvc)
	errataSvc.RegisterRoutes(mux, authSvc)
	adminHandler.RegisterRoutes(mux)
	if telEngine != nil {
		telEngine.RegisterRoutes(mux, ipEx)
	}

	// Unmatched /api/* returns structured 404 JSON instead of SPA index.html.
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, http.StatusNotFound, "not_found", "API 接口不存在")
	})

	// Static assets + /data/courses/* bundles + SPA fallback from RAM.
	mux.Handle("/", assetStore.Handler(true))

	app.Handler = httpx.Chain(
		mux,
		httpx.Recover,
		httpx.SecurityHeaders,
		httpx.CORS(httpx.CORSConfig{
			AllowedOrigins:   cfg.AllowedOrigins,
			AllowCredentials: true,
		}),
	)

	// Background sweeper for expired ephemeral 6-digit sync slots (in-memory mode).
	sweepCtx, sweepCancel := context.WithCancel(context.Background())
	app.sweeperCancel = sweepCancel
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
		app.pubsubCancel = psCancel
		if err := distCache.Subscribe(psCtx, func(_, payload string) {
			app.handlePubSubEvent(payload)
		}); err != nil {
			log.Printf("[WARN] redis pubsub subscribe failed: %v", err)
		}
	}

	// Local admin control socket / loopback control endpoint for zero-downtime CLI cache refreshes.
	if cfg.AdminSock != "" {
		cs, err := startControlServer(cfg.AdminSock, ControlHooks{
			ReloadAuth: func(uid int64) {
				if uid > 0 {
					authSvc.InvalidateUserCache(uid)
				} else {
					authSvc.InvalidateAllCache()
				}
			},
			ReloadVault: func(c context.Context) error {
				return vaultSvc.ReloadKeys(c)
			},
			ReloadPatches: func(c context.Context) error {
				return errataSvc.RefreshAll(c)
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

func (a *AppServer) handlePubSubEvent(payload string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	switch {
	case strings.HasPrefix(payload, "patches:"):
		course := strings.TrimPrefix(payload, "patches:")
		if course == "" {
			_ = a.Errata.RefreshAll(ctx)
		} else {
			_ = a.Errata.RefreshCourse(ctx, course)
		}
	case payload == "vault:reload":
		_ = a.Vault.ReloadKeys(ctx)
	case strings.HasPrefix(payload, "comments:"):
		course := strings.TrimPrefix(payload, "comments:")
		a.Community.InvalidateCourseCounts(course)
	case strings.HasPrefix(payload, "session:revoke:"):
		if uid, err := strconv.ParseInt(strings.TrimPrefix(payload, "session:revoke:"), 10, 64); err == nil && uid > 0 {
			a.Auth.InvalidateUserCache(uid)
		}
	case strings.HasPrefix(payload, "session:revoke_token:"):
		tok := strings.TrimPrefix(payload, "session:revoke_token:")
		if tok != "" {
			a.Auth.InvalidateTokenCache(tok)
		}
	}
}

// Close gracefully stops background workers, flushes telemetry, closes admin socket, cache, and DB pools.
func (a *AppServer) Close(ctx context.Context) error {
	if a.pubsubCancel != nil {
		a.pubsubCancel()
	}
	if a.sweeperCancel != nil {
		a.sweeperCancel()
	}
	if a.control != nil {
		a.control.Close(ctx)
	}
	if a.Telemetry != nil {
		_ = a.Telemetry.Stop(ctx)
	}
	if a.Cache != nil {
		_ = a.Cache.Close()
	}
	if a.Store != nil {
		return a.Store.Close()
	}
	return nil
}

func (a *AppServer) handleHealthz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if err := a.Store.Ping(r.Context()); err != nil {
		httpx.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status":       "degraded",
			"version":      Version,
			"dbDriver":     a.Store.Driver(),
			"redisEnabled": a.Cache != nil && a.Cache.Enabled(),
			"storageMode":  "zstd-snapshot",
			"error":        err.Error(),
		})
		return
	}
	redisOK := true
	if a.Cache != nil && a.Cache.Enabled() {
		if err := a.Cache.Ping(r.Context()); err != nil {
			redisOK = false
		}
	}
	assetCount, rawB, brB, _ := a.Assets.Stats()
	httpx.WriteOK(w, map[string]any{
		"status":       "ok",
		"version":      Version,
		"db":           "ok",
		"dbDriver":     a.Store.Driver(),
		"redisEnabled": a.Cache != nil && a.Cache.Enabled(),
		"redisOk":      redisOK,
		"storageMode":  "zstd-snapshot",
		"telemetry":    a.Telemetry != nil,
		"assets":       assetCount,
		"assetsRawB":   rawB,
		"assetsBrB":    brB,
		"uptimeSec":    int64(time.Since(a.startedAt).Seconds()),
	})
}

func (a *AppServer) handleManifest(w http.ResponseWriter, r *http.Request) {
	if a.baseManifest == nil {
		httpx.WriteOK(w, map[string]any{
			"version":     1,
			"generatedAt": a.startedAt.UTC().Format(time.RFC3339),
			"courses":     []any{},
		})
		return
	}

	out := make(map[string]any, len(a.baseManifest))
	for k, v := range a.baseManifest {
		out[k] = v
	}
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
			if cid, ok := cp["id"].(string); ok && cid != "" {
				cp["patchesVersion"] = a.Errata.CoursePatchVersion(cid)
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

	cnt, rawB, brB, _ := app.Assets.Stats()
	log.Printf("[INFO] sizheng %s listening on http://%s (db=%s [%s], redis=%v, storage=zstd-snapshot, assets=%d, raw=%.1fKiB, br=%.1fKiB)",
		Version, addr, app.Store.Driver(), app.Store.MaskedTarget(), app.Cache.Enabled(), cnt, float64(rawB)/1024, float64(brB)/1024)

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
