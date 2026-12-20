package sync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"sizheng/internal/store"
)

const maxLegacyProxyRespBytes = 512 * 1024

var (
	ErrLegacySourceInvalid      = errors.New("来源科目仅支持 mayuan 或 xigai")
	ErrLegacyOriginNotConfigured = errors.New("管理员尚未配置该旧站的迁移服务地址，请改用 JSON 文件导入")
	ErrLegacyOriginInvalid      = errors.New("旧站迁移服务地址配置无效")
	ErrLegacyUpstreamFailed     = errors.New("从旧站拉取同步码失败")
)

// LegacyMigrator pulls 6-digit codes from admin-allowlisted legacy mayuan/xigai origins
// without allowing client-supplied URLs (zero SSRF surface).
type LegacyMigrator struct {
	store  *store.Store
	delta  *DeltaService
	client *http.Client
}

// NewLegacyMigrator constructs a LegacyMigrator.
func NewLegacyMigrator(st *store.Store, delta *DeltaService) *LegacyMigrator {
	return &LegacyMigrator{
		store: st,
		delta: delta,
		client: &http.Client{
			Timeout: 8 * time.Second,
			// Disable redirects to prevent redirect-based SSRF to internal endpoints.
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

// ValidateLegacyOrigin checks that an admin-configured origin URL is strictly http:// or https:// with a host and no path/query tricks.
func ValidateLegacyOrigin(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", ErrLegacyOriginInvalid
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", ErrLegacyOriginInvalid
	}
	cleanPath := strings.TrimRight(u.Path, "/")
	if cleanPath != "" {
		return "", ErrLegacyOriginInvalid
	}
	return u.Scheme + "://" + u.Host, nil
}

func isLoopbackHost(hostport string) bool {
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	}
	host = strings.Trim(strings.ToLower(host), "[]")
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// MigrationResult is returned by both legacy-code and legacy-json endpoints.
type MigrationResult struct {
	OK            bool                    `json:"ok"`
	Source        string                  `json:"source"`
	Summary       MigrationSummary        `json:"summary"`
	MergedToCloud bool                    `json:"mergedToCloud"`
	AckSeq        int64                   `json:"ackSeq,omitempty"`
	Normalized    *NormalizedLegacyBundle `json:"normalized"`
}

// MigrationSummary counts normalized records/exams/notes.
type MigrationSummary struct {
	RecordCount int `json:"recordCount"`
	ExamCount   int `json:"examCount"`
	NoteCount   int `json:"noteCount"`
}

// PullLegacyCode fetches a 6-digit sync payload from the admin-configured allowlisted legacy origin.
func (m *LegacyMigrator) PullLegacyCode(ctx context.Context, source, code, clientIP string, userID int64) (*MigrationResult, int, string, error) {
	source = strings.TrimSpace(strings.ToLower(source))
	code = strings.TrimSpace(code)
	if source != "mayuan" && source != "xigai" {
		return nil, http.StatusBadRequest, "invalid_source", ErrLegacySourceInvalid
	}
	if !codeRe.MatchString(code) {
		return nil, http.StatusBadRequest, "invalid_code", errors.New("请输入 6 位数字同步码")
	}

	settingKey := "legacy_" + source + "_origin"
	rawOrigin, err := m.store.GetSetting(ctx, settingKey, "")
	if err != nil {
		return nil, http.StatusInternalServerError, "internal_error", err
	}
	origin, err := ValidateLegacyOrigin(rawOrigin)
	if err != nil {
		return nil, http.StatusServiceUnavailable, "legacy_origin_invalid", ErrLegacyOriginInvalid
	}
	if origin == "" {
		return nil, http.StatusServiceUnavailable, "legacy_origin_not_configured", ErrLegacyOriginNotConfigured
	}

	bodyBytes, _ := json.Marshal(map[string]string{"code": code})
	targetURL := origin + "/api/sync/download"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, http.StatusInternalServerError, "internal_error", err
	}
	req.Header.Set("Content-Type", "application/json")
	// Forward client IP for loopback deployments so old serve.py's per-IP limiter tracks individual users.
	if u, err := url.Parse(origin); err == nil && isLoopbackHost(u.Host) && clientIP != "" {
		req.Header.Set("X-Forwarded-For", clientIP)
		req.Header.Set("X-Real-IP", clientIP)
	}

	resp, err := m.client.Do(req)
	if err != nil {
		return nil, http.StatusBadGateway, "upstream_unreachable", fmt.Errorf("%w: 无法连接旧站服务", ErrLegacyUpstreamFailed)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(io.LimitReader(resp.Body, maxLegacyProxyRespBytes+1))
	if err != nil || len(respBody) > maxLegacyProxyRespBytes {
		return nil, http.StatusBadGateway, "upstream_invalid", fmt.Errorf("%w: 旧站响应异常", ErrLegacyUpstreamFailed)
	}

	if resp.StatusCode != http.StatusOK {
		var upErr struct {
			Error   string `json:"error"`
			Message string `json:"message"`
		}
		_ = json.Unmarshal(respBody, &upErr)
		codeStr := upErr.Error
		if codeStr == "" {
			codeStr = "upstream_error"
		}
		msg := upErr.Message
		if msg == "" {
			if resp.StatusCode == http.StatusNotFound {
				msg = "旧站同步码不存在、已被使用或已过期"
			} else if resp.StatusCode == http.StatusTooManyRequests {
				msg = "旧站请求过于频繁，请稍后再试"
			} else {
				msg = "旧站返回错误，请稍后重试"
			}
		}
		status := resp.StatusCode
		if status < 400 || status >= 600 {
			status = http.StatusBadGateway
		}
		return nil, status, codeStr, errors.New(msg)
	}

	var envelope struct {
		OK      bool            `json:"ok"`
		Payload json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(respBody, &envelope); err != nil || !envelope.OK || len(envelope.Payload) == 0 {
		return nil, http.StatusBadGateway, "upstream_invalid", errors.New("旧站返回同步数据格式无效")
	}

	return m.finishMigration(ctx, source, envelope.Payload, userID)
}

// ImportLegacyJSON normalizes an uploaded legacy JSON backup and merges to cloud if logged in.
func (m *LegacyMigrator) ImportLegacyJSON(ctx context.Context, sourceHint string, payload json.RawMessage, userID int64) (*MigrationResult, int, string, error) {
	return m.finishMigration(ctx, sourceHint, payload, userID)
}

func (m *LegacyMigrator) finishMigration(ctx context.Context, sourceHint string, rawPayload []byte, userID int64) (*MigrationResult, int, string, error) {
	norm, err := NormalizeLegacyBackup(sourceHint, rawPayload)
	if err != nil {
		return nil, http.StatusBadRequest, "invalid_payload", err
	}

	res := &MigrationResult{
		OK:     true,
		Source: norm.Source,
		Summary: MigrationSummary{
			RecordCount: len(norm.Records),
			ExamCount:   len(norm.Exams),
			NoteCount:   len(norm.Notes),
		},
		Normalized: norm,
	}

	if userID > 0 && m.delta != nil {
		prefs := make([]DeltaPref, 0, 1)
		if norm.ExamDate != "" {
			pBytes, _ := json.Marshal(map[string]string{"examDate": norm.ExamDate})
			prefs = append(prefs, DeltaPref{
				CourseID:  norm.Source,
				Prefs:     pBytes,
				UpdatedAt: time.Now().UnixMilli(),
			})
		}
		deltaResp, err := m.delta.SyncDelta(ctx, userID, DeltaRequest{
			LastSyncSeq: 0,
			Records:     norm.Records,
			Exams:       norm.Exams,
			Notes:       norm.Notes,
			Prefs:       prefs,
		})
		if err != nil {
			return nil, http.StatusInternalServerError, "merge_failed", errors.New("合并旧版数据到云端失败")
		}
		res.MergedToCloud = true
		res.AckSeq = deltaResp.AckSeq
	}

	return res, http.StatusOK, "", nil
}
