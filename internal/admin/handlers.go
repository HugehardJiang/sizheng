package admin

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"sizheng/internal/auth"
	"sizheng/internal/cache"
	"sizheng/internal/community"
	"sizheng/internal/errata"
	"sizheng/internal/httpx"
	"sizheng/internal/store"
	syncsvc "sizheng/internal/sync"
	"sizheng/internal/vault"
)

// Handler exposes all /api/v1/admin/* endpoints strictly behind RequireAdmin.
// SECURITY INVARIANT: ZERO endpoints exist here to create an admin or promote any user's role.
type Handler struct {
	store     *store.Store
	distCache *cache.Cache
	auth      *auth.Service
	community *community.Service
	errata    *errata.Service
	vault     *vault.Service

	version   string
	startedAt time.Time

	statsMu      sync.Mutex
	statsCache   *DashboardStatsDTO
	statsCacheAt time.Time
}

// SetMeta records runtime version and server start time for /api/v1/admin/stats.
func (h *Handler) SetMeta(version string, startedAt time.Time) {
	h.version = version
	h.startedAt = startedAt
}

func writeStatsError(w http.ResponseWriter) {
	httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "统计数据计算失败")
}

func writeStatsOK(w http.ResponseWriter, stats *DashboardStatsDTO) {
	httpx.WriteOK(w, map[string]any{
		"ok":    true,
		"stats": stats,
	})
}

// SetCache attaches an optional distributed Cache for multi-node settings invalidation broadcasts.
func (h *Handler) SetCache(c *cache.Cache) {
	h.distCache = c
}

// NewHandler constructs the admin HTTP handler.
func NewHandler(st *store.Store, authSvc *auth.Service, commSvc *community.Service, errSvc *errata.Service, vaultSvc *vault.Service) *Handler {
	return &Handler{
		store:     st,
		auth:      authSvc,
		community: commSvc,
		errata:    errSvc,
		vault:     vaultSvc,
	}
}

// RegisterRoutes mounts all /api/v1/admin/* routes protected by auth.RequireAdmin.
func (h *Handler) RegisterRoutes(mux *http.ServeMux) {
	wrap := func(fn http.HandlerFunc) http.Handler {
		return h.auth.RequireAdmin(fn)
	}

	// Operations analytics dashboard
	mux.Handle("GET /api/v1/admin/stats", wrap(h.handleStats))

	// Comment moderation
	mux.Handle("GET /api/v1/admin/comments", wrap(h.handleListComments))
	mux.Handle("POST /api/v1/admin/comments", wrap(h.handleBatchModerateComments))
	mux.Handle("POST /api/v1/admin/comments/{id}/moderate", wrap(h.handleModerateComment))

	// Errata triage & live hot-patches
	mux.Handle("GET /api/v1/admin/reports", wrap(h.handleListReports))
	mux.Handle("POST /api/v1/admin/reports/{id}/resolve", wrap(h.handleResolveReport))
	mux.Handle("GET /api/v1/admin/patches", wrap(h.handleListPatches))
	mux.Handle("POST /api/v1/admin/patches", wrap(h.handleUpsertPatch))
	mux.Handle("POST /api/v1/admin/patches/prune", wrap(h.handlePrunePatches))
	mux.Handle("DELETE /api/v1/admin/patches/{qid}", wrap(h.handleDeletePatch))

	// Dynamic vault passcodes & DEK status/import
	mux.Handle("GET /api/v1/admin/vault/keys", wrap(h.handleListVaultKeys))
	mux.Handle("POST /api/v1/admin/vault/keys/import", wrap(h.handleImportVaultKeys))
	mux.Handle("GET /api/v1/admin/vault/passcodes", wrap(h.handleListPasscodes))
	mux.Handle("POST /api/v1/admin/vault/passcodes", wrap(h.handleCreatePasscode))
	mux.Handle("PATCH /api/v1/admin/vault/passcodes/{id}", wrap(h.handleUpdatePasscode))
	mux.Handle("DELETE /api/v1/admin/vault/passcodes/{id}", wrap(h.handleDeletePasscode))

	// Site settings (audit_mode + allowlisted legacy migration origins)
	mux.Handle("GET /api/v1/admin/settings", wrap(h.handleGetSettings))
	mux.Handle("PATCH /api/v1/admin/settings", wrap(h.handleUpdateSettings))

	// Regular user management (NEVER role elevation!)
	mux.Handle("GET /api/v1/admin/users", wrap(h.handleListUsers))
	mux.Handle("GET /api/v1/admin/users/{id}/stats", wrap(h.handleUserStats))
	mux.Handle("POST /api/v1/admin/users/{id}/ban", wrap(h.handleBanUser))
	mux.Handle("POST /api/v1/admin/users/{id}/reset-password", wrap(h.handleResetUserPassword))
}

func (h *Handler) handleListComments(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))
	comments, total, err := h.community.AdminListComments(r.Context(), q.Get("status"), q.Get("course"), q.Get("q"), limit, offset)
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取评论列表失败")
		return
	}
	auditMode, _ := h.store.GetSetting(r.Context(), "audit_mode", "auto_trust")
	httpx.WriteOK(w, map[string]any{
		"ok":        true,
		"total":     total,
		"auditMode": auditMode,
		"comments":  comments,
	})
}

func (h *Handler) handleModerateComment(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "评论 ID 无效")
		return
	}
	var req struct {
		Action string `json:"action"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 4096); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	n, err := h.community.AdminModerateComments(r.Context(), []int64{id}, req.Action)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	httpx.WriteOK(w, map[string]any{"ok": true, "updated": n})
}

func (h *Handler) handleBatchModerateComments(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IDs    []int64 `json:"ids"`
		Action string  `json:"action"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 32*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	n, err := h.community.AdminModerateComments(r.Context(), req.IDs, req.Action)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	httpx.WriteOK(w, map[string]any{"ok": true, "updated": n})
}

func (h *Handler) handleListReports(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	groups, err := h.errata.AdminListReportGroups(r.Context(), q.Get("status"), q.Get("course"))
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取纠错工单失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":     true,
		"groups": groups,
	})
}

func (h *Handler) handleResolveReport(w http.ResponseWriter, r *http.Request) {
	sess := auth.SessionFromContext(r.Context())
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "工单 ID 无效")
		return
	}
	var req struct {
		Status     string                      `json:"status"`
		AdminReply string                      `json:"adminReply"`
		ApplyPatch bool                        `json:"applyPatch"`
		Patch      *errata.QuestionPatchFields `json:"patch"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 64*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	patchVer, err := h.errata.ResolveReport(r.Context(), sess.User.ID, id, req.Status, req.AdminReply, req.ApplyPatch, req.Patch)
	if err != nil {
		if errors.Is(err, errata.ErrReportNotFound) {
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	resp := map[string]any{"ok": true}
	if patchVer > 0 {
		resp["patchVersion"] = patchVer
	}
	httpx.WriteOK(w, resp)
}

func (h *Handler) handleListPatches(w http.ResponseWriter, r *http.Request) {
	patches, err := h.errata.ListPatches(r.Context(), r.URL.Query().Get("course"))
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取热补丁列表失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":      true,
		"patches": patches,
	})
}

func (h *Handler) handleUpsertPatch(w http.ResponseWriter, r *http.Request) {
	sess := auth.SessionFromContext(r.Context())
	var req struct {
		CourseID           string                     `json:"courseId"`
		QuestionID         string                     `json:"questionId"`
		Fields             errata.QuestionPatchFields `json:"fields"`
		SourceReportID     *int64                     `json:"sourceReportId"`
		ResolveOpenReports bool                       `json:"resolveOpenReports"`
		AdminReply         string                     `json:"adminReply"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 64*1024); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	ver, err := h.errata.UpsertPatch(r.Context(), sess.User.ID, req.CourseID, req.QuestionID, req.Fields, req.SourceReportID, req.ResolveOpenReports, req.AdminReply)
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":           true,
		"patchVersion": ver,
	})
}

func (h *Handler) handleDeletePatch(w http.ResponseWriter, r *http.Request) {
	qid := r.PathValue("qid")
	if err := h.errata.DeletePatch(r.Context(), qid); err != nil {
		if errors.Is(err, errata.ErrPatchNotFound) {
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "撤销热补丁失败")
		return
	}
	httpx.WriteOK(w, map[string]any{"ok": true})
}

func (h *Handler) handlePrunePatches(w http.ResponseWriter, r *http.Request) {
	var req struct {
		MaxPatchVersion int64  `json:"maxPatchVersion"`
		CourseID        string `json:"courseId"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 4096); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	if req.MaxPatchVersion <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "validation_error", "maxPatchVersion 必须为正整数")
		return
	}
	deleted, err := h.errata.PrunePatchesUpTo(r.Context(), req.MaxPatchVersion, strings.TrimSpace(req.CourseID))
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":              true,
		"deleted":         deleted,
		"maxPatchVersion": req.MaxPatchVersion,
	})
}

func (h *Handler) handleListVaultKeys(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	keys, err := h.vault.ListKeyStatus(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取冲刺密钥状态失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":   true,
		"keys": keys,
	})
}

func (h *Handler) handleImportVaultKeys(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	const maxBody = 64 * 1024
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			httpx.WriteError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "密钥文件体积超过限制（64 KiB）")
			return
		}
		httpx.WriteError(w, http.StatusBadRequest, "invalid_body", "读取密钥文件失败")
		return
	}
	imported, err := h.vault.ImportDEKsJSON(r.Context(), raw)
	if err != nil {
		if errors.Is(err, vault.ErrInvalidDEKPayload) {
			httpx.WriteError(w, http.StatusBadRequest, "invalid_dek_payload", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "导入冲刺密钥失败")
		return
	}
	keys, err := h.vault.ListKeyStatus(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取冲刺密钥状态失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":              true,
		"importedCourses": imported,
		"keys":            keys,
	})
}

func (h *Handler) handleListPasscodes(w http.ResponseWriter, r *http.Request) {
	list, err := h.vault.ListPasscodes(r.Context())
	if err != nil {
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "读取冲刺口令失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":        true,
		"passcodes": list,
	})
}

func (h *Handler) handleCreatePasscode(w http.ResponseWriter, r *http.Request) {
	sess := auth.SessionFromContext(r.Context())
	var req struct {
		Code      string `json:"code"`
		Scope     string `json:"scope"`
		Label     string `json:"label"`
		MaxUses   int    `json:"maxUses"`
		ExpiresAt *int64 `json:"expiresAt"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 8192); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	uid := sess.User.ID
	p, err := h.vault.CreatePasscode(r.Context(), req.Code, req.Scope, req.Label, req.MaxUses, req.ExpiresAt, &uid)
	if err != nil {
		switch {
		case errors.Is(err, vault.ErrPasscodeDuplicate):
			httpx.WriteError(w, http.StatusConflict, "duplicate_passcode", err.Error())
		case errors.Is(err, vault.ErrEmptyPasscode), errors.Is(err, vault.ErrInvalidScope):
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "创建冲刺口令失败")
		}
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{
		"ok":       true,
		"passcode": p,
	})
}

func (h *Handler) handleUpdatePasscode(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "口令 ID 无效")
		return
	}
	var raw map[string]json.RawMessage
	if err := httpx.DecodeJSON(w, r, &raw, 8192); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	var enabled *bool
	var label *string
	var maxUses *int
	var expiresAt **int64

	if v, ok := raw["enabled"]; ok {
		var b bool
		if json.Unmarshal(v, &b) == nil {
			enabled = &b
		}
	}
	if v, ok := raw["label"]; ok {
		var s string
		if json.Unmarshal(v, &s) == nil {
			label = &s
		}
	}
	if v, ok := raw["maxUses"]; ok {
		var m int
		if json.Unmarshal(v, &m) == nil {
			maxUses = &m
		}
	}
	if v, ok := raw["expiresAt"]; ok {
		var ptr *int64
		if strings.TrimSpace(string(v)) != "null" {
			var ts int64
			if json.Unmarshal(v, &ts) == nil {
				ptr = &ts
			}
		}
		expiresAt = &ptr
	}

	p, err := h.vault.UpdatePasscode(r.Context(), id, enabled, label, maxUses, expiresAt)
	if err != nil {
		if errors.Is(err, vault.ErrPasscodeNotFound) {
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "更新口令失败")
		return
	}
	httpx.WriteOK(w, map[string]any{
		"ok":       true,
		"passcode": p,
	})
}

func (h *Handler) handleDeletePasscode(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "口令 ID 无效")
		return
	}
	if err := h.vault.DeletePasscode(r.Context(), id); err != nil {
		if errors.Is(err, vault.ErrPasscodeNotFound) {
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
			return
		}
		httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "删除口令失败")
		return
	}
	httpx.WriteOK(w, map[string]any{"ok": true})
}

func normalizeSeasonalTheme(raw string) (string, bool) {
	v := strings.TrimSpace(strings.ToLower(raw))
	if v == "" || v == "none" {
		return "none", true
	}
	if v == "christmas" || v == "newyear2027" {
		return v, true
	}
	return "", false
}

func (h *Handler) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	auditMode, _ := h.store.GetSetting(ctx, "audit_mode", "auto_trust")
	mayuanURL, _ := h.store.GetSetting(ctx, "legacy_mayuan_origin", "")
	xigaiURL, _ := h.store.GetSetting(ctx, "legacy_xigai_origin", "")
	rawTheme, _ := h.store.GetSetting(ctx, "seasonal_theme", "none")
	seasonalTheme, ok := normalizeSeasonalTheme(rawTheme)
	if !ok {
		seasonalTheme = "none"
	}
	httpx.WriteOK(w, map[string]any{
		"ok": true,
		"settings": map[string]any{
			"auditMode":       auditMode,
			"legacyMayuanUrl": mayuanURL,
			"legacyXigaiUrl":  xigaiURL,
			"seasonalTheme":   seasonalTheme,
		},
	})
}

func (h *Handler) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	var req struct {
		AuditMode       *string `json:"auditMode"`
		LegacyMayuanURL *string `json:"legacyMayuanUrl"`
		LegacyXigaiURL  *string `json:"legacyXigaiUrl"`
		SeasonalTheme   *string `json:"seasonalTheme"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 8192); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	ctx := r.Context()
	if req.AuditMode != nil {
		m := strings.TrimSpace(*req.AuditMode)
		if m != "auto_trust" && m != "strict" {
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", "auditMode 仅支持 auto_trust 或 strict")
			return
		}
		if err := h.store.SetSetting(ctx, "audit_mode", m); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "保存审核模式失败")
			return
		}
	}
	if req.LegacyMayuanURL != nil {
		norm, err := syncsvc.ValidateLegacyOrigin(*req.LegacyMayuanURL)
		if err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", "马原旧站 URL 仅支持 http(s)://host[:port]")
			return
		}
		if err := h.store.SetSetting(ctx, "legacy_mayuan_origin", norm); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "保存马原旧站地址失败")
			return
		}
	}
	if req.LegacyXigaiURL != nil {
		norm, err := syncsvc.ValidateLegacyOrigin(*req.LegacyXigaiURL)
		if err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", "习概旧站 URL 仅支持 http(s)://host[:port]")
			return
		}
		if err := h.store.SetSetting(ctx, "legacy_xigai_origin", norm); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "保存习概旧站地址失败")
			return
		}
	}
	if req.SeasonalTheme != nil {
		norm, ok := normalizeSeasonalTheme(*req.SeasonalTheme)
		if !ok {
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", "seasonalTheme 仅支持 none、christmas 或 newyear2027")
			return
		}
		if err := h.store.SetSetting(ctx, "seasonal_theme", norm); err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "保存节日主题配置失败")
			return
		}
	}
	if h.distCache != nil {
		_ = h.distCache.PublishEvent(ctx, "settings:reload")
	}
	h.handleGetSettings(w, r)
}

func (h *Handler) handleBanUser(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "用户 ID 无效")
		return
	}
	var req struct {
		Banned bool `json:"banned"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 4096); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	if err := h.auth.AdminSetBanned(r.Context(), id, req.Banned); err != nil {
		switch {
		case errors.Is(err, auth.ErrUserNotFound):
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
		case errors.Is(err, auth.ErrForbiddenAdminOp):
			httpx.WriteError(w, http.StatusForbidden, "forbidden", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "更新用户封禁状态失败")
		}
		return
	}
	httpx.WriteOK(w, map[string]any{"ok": true})
}

func (h *Handler) handleResetUserPassword(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		httpx.WriteError(w, http.StatusBadRequest, "invalid_id", "用户 ID 无效")
		return
	}
	var req struct {
		NewPassword string `json:"newPassword"`
	}
	if err := httpx.DecodeJSON(w, r, &req, 4096); err != nil {
		httpx.WriteDecodeError(w, err)
		return
	}
	if err := h.auth.AdminResetPassword(r.Context(), id, req.NewPassword); err != nil {
		switch {
		case errors.Is(err, auth.ErrUserNotFound):
			httpx.WriteError(w, http.StatusNotFound, "not_found", err.Error())
		case errors.Is(err, auth.ErrForbiddenAdminOp):
			httpx.WriteError(w, http.StatusForbidden, "forbidden", err.Error())
		case errors.Is(err, auth.ErrInvalidPassword):
			httpx.WriteError(w, http.StatusBadRequest, "validation_error", err.Error())
		default:
			httpx.WriteError(w, http.StatusInternalServerError, "internal_error", "重置用户密码失败")
		}
		return
	}
	httpx.WriteOK(w, map[string]any{"ok": true})
}
