package sync

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
)

// Handler bundles CRDT Delta Sync, Ephemeral 6-digit Sync, and Legacy Migration HTTP handlers.
type Handler struct {
	Delta     *DeltaService
	Ephemeral *EphemeralService
	Migrator  *LegacyMigrator
	Auth      *auth.Service
	IP        *httpx.IPExtractor
	distCache *cache.Cache
	migrateRL *httpx.SlidingWindowLimiter
}

// SetCache attaches an optional distributed Redis/Memory cache to ephemeral sync and migration rate limits.
func (h *Handler) SetCache(c *cache.Cache) {
	h.distCache = c
	if h.Ephemeral != nil {
		h.Ephemeral.SetCache(c)
	}
}

// NewHandler creates the combined sync & migration HTTP handler set.
func NewHandler(st *store.Store, authSvc *auth.Service, ipEx *httpx.IPExtractor, ephCfg EphemeralConfig) *Handler {
	if ipEx == nil {
		ipEx = httpx.DefaultIPExtractor()
	}
	delta := NewDeltaService(st)
	return &Handler{
		Delta:     delta,
		Ephemeral: NewEphemeralService(ephCfg),
		Migrator:  NewLegacyMigrator(st, delta),
		Auth:      authSvc,
		IP:        ipEx,
		migrateRL: httpx.NewSlidingWindowLimiter(10, time.Minute, 65536),
	}
}

// RegisterRoutes mounts sync and legacy migration endpoints on mux.
func (h *Handler) RegisterRoutes(mux *http.ServeMux) {
	mux.Handle("POST /api/v1/sync/delta", h.Auth.RequireAuth(http.HandlerFunc(h.handleSyncDelta)))
	mux.HandleFunc("POST /api/v1/sync/ephemeral/upload", h.handleEphemeralUpload)
	mux.HandleFunc("POST /api/v1/sync/ephemeral/download", h.handleEphemeralDownload)
	mux.Handle("POST /api/v1/migrate/legacy-code", h.Auth.OptionalAuth(http.HandlerFunc(h.handleMigrateLegacyCode)))
	mux.Handle("POST /api/v1/migrate/legacy-json", h.Auth.OptionalAuth(http.HandlerFunc(h.handleMigrateLegacyJSON)))
}

func (h *Handler) handleSyncDelta(w http.ResponseWriter, r *http.Request) {
	sess := auth.SessionFromContext(r.Context())
	var req DeltaRequest
	if err := httpx.DecodeJSON(w, r, &req, 4*1024*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	resp, err := h.Delta.SyncDelta(r.Context(), sess.User.ID, req)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "sync_failed", err.Error())
		return
	}
	httpx.WriteOK(w, resp)
}

func (h *Handler) handleEphemeralUpload(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, int64(h.Ephemeral.cfg.MaxRawBytes)+1))
	if err != nil {
		httpx.WriteError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "进度文件体积超过 512 KiB 限制")
		return
	}
	res, eErr := h.Ephemeral.UploadContext(r.Context(), raw, h.IP.ClientIP(r))
	if eErr != nil {
		writeEphemeralErr(w, eErr)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"ok":              true,
		"code":            res.Code,
		"ttlSec":          res.TTLSec,
		"expiresAt":       res.ExpiresAt,
		"recordCount":     res.RecordCount,
		"examCount":       res.ExamCount,
		"noteCount":       res.NoteCount,
		"compressedBytes": res.CompressedBytes,
	})
}

func (h *Handler) handleEphemeralDownload(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Code string `json:"code"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	payload, eErr := h.Ephemeral.DownloadContext(r.Context(), req.Code, h.IP.ClientIP(r))
	if eErr != nil {
		writeEphemeralErr(w, eErr)
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":      true,
		"payload": payload,
	})
}

func writeEphemeralErr(w http.ResponseWriter, eErr *EphemeralError) {
	body := map[string]any{
		"ok":      false,
		"error":   eErr.Code,
		"message": eErr.Message,
	}
	if eErr.RetryAfterSec > 0 && (eErr.Status == http.StatusTooManyRequests || eErr.Status == http.StatusServiceUnavailable) {
		w.Header().Set("Retry-After", strconv.Itoa(eErr.RetryAfterSec))
		body["retryAfterSec"] = eErr.RetryAfterSec
	}
	httpx.WriteJSON(w, eErr.Status, body)
}

func (h *Handler) allowMigrateRate(r *http.Request, key string) (bool, int) {
	if h.distCache != nil {
		return h.distCache.AllowRateLimit(r.Context(), "migrate", key, 10, time.Minute)
	}
	if ok, _, retry := h.migrateRL.Allow(key); !ok {
		sec := int(retry.Seconds()) + 1
		if sec < 1 {
			sec = 1
		}
		return false, sec
	}
	return true, 0
}

func (h *Handler) handleMigrateLegacyCode(w http.ResponseWriter, r *http.Request) {
	ip := h.IP.ClientIP(r)
	if ok, sec := h.allowMigrateRate(r, "code:"+ip); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(sec))
		httpx.WriteJSON(w, http.StatusTooManyRequests, map[string]any{
			"ok": false, "error": "rate_limited", "message": "迁移请求过于频繁，请稍后再试", "retryAfterSec": sec,
		})
		return
	}
	var req struct {
		Source string `json:"source"`
		Code   string `json:"code"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 2048); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	var userID int64
	if sess := auth.SessionFromContext(r.Context()); sess != nil {
		userID = sess.User.ID
	}
	res, status, errCode, err := h.Migrator.PullLegacyCode(r.Context(), req.Source, req.Code, ip, userID)
	if err != nil {
		httpx.WriteError(w, status, errCode, err.Error())
		return
	}
	httpx.WriteOK(w, res)
}

func (h *Handler) handleMigrateLegacyJSON(w http.ResponseWriter, r *http.Request) {
	ip := h.IP.ClientIP(r)
	if ok, sec := h.allowMigrateRate(r, "json:"+ip); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(sec))
		httpx.WriteJSON(w, http.StatusTooManyRequests, map[string]any{
			"ok": false, "error": "rate_limited", "message": "导入过于频繁，请稍后再试", "retryAfterSec": sec,
		})
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2*1024*1024))
	if err != nil {
		httpx.WriteError(w, http.StatusRequestEntityTooLarge, "body_too_large", "备份文件超出 2 MiB 限制")
		return
	}
	var wrapper struct {
		Source  string          `json:"source"`
		Payload json.RawMessage `json:"payload"`
	}
	var sourceHint string
	var payloadBytes json.RawMessage
	if err := json.Unmarshal(raw, &wrapper); err == nil && len(wrapper.Payload) > 0 {
		sourceHint = wrapper.Source
		payloadBytes = wrapper.Payload
	} else {
		payloadBytes = raw
	}

	var userID int64
	if sess := auth.SessionFromContext(r.Context()); sess != nil {
		userID = sess.User.ID
	}
	res, status, errCode, err := h.Migrator.ImportLegacyJSON(r.Context(), sourceHint, payloadBytes, userID)
	if err != nil {
		httpx.WriteError(w, status, errCode, err.Error())
		return
	}
	httpx.WriteOK(w, res)
}
