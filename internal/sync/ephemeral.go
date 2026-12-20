package sync

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"regexp"
	"strings"
	"sync"
	"time"

	"sizheng/internal/cache"
)

var (
	codeRe    = regexp.MustCompile(`^\d{6}$`)
	dateRe    = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	weakCodes = map[string]struct{}{
		"123456": {},
		"654321": {},
		"012345": {},
		"543210": {},
	}
)

// EphemeralConfig tunes limits and anti-abuse thresholds for 6-digit burn-on-read sync.
type EphemeralConfig struct {
	TTLSec                     int
	MaxRawBytes                int
	MaxCompressedBytes         int
	MaxActiveSlots             int
	MaxTotalBytes              int
	UploadMinIntervalSec       int
	UploadLimitPerMin          int
	UploadLimitPerHour         int
	MaxActiveSlotsPerIP        int
	DownloadLimitPerMin        int
	MissDelayMinMs             int
	MissDelayMaxMs             int
	GlobalSprayWarnMissPerMin  int
	GlobalSprayHaltMissPerMin  int
	Salt                       string
	Clock                      func() time.Time
	Sleep                      func(time.Duration)
}

// DefaultEphemeralConfig returns production defaults matching legacy sync_engine.py.
func DefaultEphemeralConfig(salt string) EphemeralConfig {
	if salt == "" {
		buf := make([]byte, 16)
		_, _ = rand.Read(buf)
		salt = hex.EncodeToString(buf)
	}
	return EphemeralConfig{
		TTLSec:                    60,
		MaxRawBytes:               512 * 1024,
		MaxCompressedBytes:        128 * 1024,
		MaxActiveSlots:            256,
		MaxTotalBytes:             16 * 1024 * 1024,
		UploadMinIntervalSec:      5,
		UploadLimitPerMin:         3,
		UploadLimitPerHour:        15,
		MaxActiveSlotsPerIP:       2,
		DownloadLimitPerMin:       6,
		MissDelayMinMs:            120,
		MissDelayMaxMs:            180,
		GlobalSprayWarnMissPerMin: 120,
		GlobalSprayHaltMissPerMin: 400,
		Salt:                      salt,
		Clock:                     time.Now,
		Sleep:                     time.Sleep,
	}
}

type memorySlot struct {
	gzBytes   []byte
	size      int
	ipHash    string
	expiresAt time.Time
}

type windowCount struct {
	bucket int64
	count  int
}

type failState struct {
	count   int
	expires time.Time
}

// EphemeralError carries HTTP status and machine error code for ephemeral sync responses.
type EphemeralError struct {
	Status        int
	Code          string
	Message       string
	RetryAfterSec int
}

func (e *EphemeralError) Error() string { return e.Message }

// EphemeralUploadResult is returned on successful 6-digit slot creation.
type EphemeralUploadResult struct {
	Code            string `json:"code"`
	TTLSec          int    `json:"ttlSec"`
	ExpiresAt       int64  `json:"expiresAt"`
	RecordCount     int    `json:"recordCount"`
	ExamCount       int    `json:"examCount"`
	NoteCount       int    `json:"noteCount"`
	CompressedBytes int    `json:"compressedBytes"`
}

// EphemeralService implements 60s burn-on-read 6-digit sync with multi-layer anti-abuse.
// Supports both zero-dependency in-memory mode and distributed Redis Lua mode via cache.Cache.
type EphemeralService struct {
	cfg       EphemeralConfig
	distCache *cache.Cache

	mu           sync.Mutex
	slots        map[string]memorySlot
	uploadLastTS map[string]time.Time
	uploadMinWin map[string]windowCount
	uploadHrWin  map[string]windowCount
	dlMinWin     map[string]windowCount
	dlFails      map[string]failState
	dlLocks      map[string]time.Time
	globalMisses map[int64]int
}

// SetCache enables distributed Redis Lua atomic burn-on-read and rate limiting when c.Enabled() is true.
func (s *EphemeralService) SetCache(c *cache.Cache) {
	s.distCache = c
}

// NewEphemeralService initializes the in-memory ephemeral sync service.
func NewEphemeralService(cfg EphemeralConfig) *EphemeralService {
	if cfg.Clock == nil {
		cfg.Clock = time.Now
	}
	if cfg.Sleep == nil {
		cfg.Sleep = time.Sleep
	}
	if cfg.TTLSec <= 0 {
		cfg.TTLSec = 60
	}
	if cfg.MaxRawBytes <= 0 {
		cfg.MaxRawBytes = 512 * 1024
	}
	if cfg.MaxCompressedBytes <= 0 {
		cfg.MaxCompressedBytes = 128 * 1024
	}
	if cfg.MaxActiveSlots <= 0 {
		cfg.MaxActiveSlots = 256
	}
	if cfg.MaxTotalBytes <= 0 {
		cfg.MaxTotalBytes = 16 * 1024 * 1024
	}
	return &EphemeralService{
		cfg:          cfg,
		slots:        make(map[string]memorySlot),
		uploadLastTS: make(map[string]time.Time),
		uploadMinWin: make(map[string]windowCount),
		uploadHrWin:  make(map[string]windowCount),
		dlMinWin:     make(map[string]windowCount),
		dlFails:      make(map[string]failState),
		dlLocks:      make(map[string]time.Time),
		globalMisses: make(map[int64]int),
	}
}

func (s *EphemeralService) ipHash(clientIP string) string {
	raw := strings.TrimSpace(clientIP)
	if raw == "" {
		raw = "unknown"
	}
	mac := hmac.New(sha256.New, []byte(s.cfg.Salt))
	mac.Write([]byte(raw))
	return hex.EncodeToString(mac.Sum(nil))[:24]
}

// IsWeakSyncCode rejects trivial sequential or repeated 6-digit codes.
func IsWeakSyncCode(code string) bool {
	if len(code) != 6 {
		return true
	}
	if _, ok := weakCodes[code]; ok {
		return true
	}
	allSame := true
	asc := true
	desc := true
	for i := 1; i < 6; i++ {
		if code[i] != code[0] {
			allSame = false
		}
		if int(code[i])-int(code[i-1]) != 1 {
			asc = false
		}
		if int(code[i])-int(code[i-1]) != -1 {
			desc = false
		}
	}
	return allSame || asc || desc
}

func generateCandidateCode() string {
	max := big.NewInt(1_000_000)
	for i := 0; i < 32; i++ {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			continue
		}
		code := fmt.Sprintf("%06d", n.Int64())
		if !IsWeakSyncCode(code) {
			return code
		}
	}
	n, _ := rand.Int(rand.Reader, max)
	if n == nil {
		return "482917"
	}
	return fmt.Sprintf("%06d", n.Int64())
}

func (s *EphemeralService) purgeLocked(now time.Time) {
	for c, sl := range s.slots {
		if !sl.expiresAt.After(now) {
			delete(s.slots, c)
		}
	}
	curMin := now.Unix() / 60
	curHour := now.Unix() / 3600
	for k, ts := range s.uploadLastTS {
		if now.Sub(ts) >= 120*time.Second {
			delete(s.uploadLastTS, k)
		}
	}
	for k, w := range s.uploadMinWin {
		if w.bucket < curMin {
			delete(s.uploadMinWin, k)
		}
	}
	for k, w := range s.uploadHrWin {
		if w.bucket < curHour {
			delete(s.uploadHrWin, k)
		}
	}
	for k, w := range s.dlMinWin {
		if w.bucket < curMin {
			delete(s.dlMinWin, k)
		}
	}
	for k, fs := range s.dlFails {
		if !fs.expires.After(now) {
			delete(s.dlFails, k)
		}
	}
	for k, until := range s.dlLocks {
		if !until.After(now) {
			delete(s.dlLocks, k)
		}
	}
	for b := range s.globalMisses {
		if b < curMin-1 {
			delete(s.globalMisses, b)
		}
	}
}

// PurgeExpired removes expired slots and stale rate-limit windows.
func (s *EphemeralService) PurgeExpired() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	before := len(s.slots)
	s.purgeLocked(s.cfg.Clock())
	return before - len(s.slots)
}

// Upload validates, sanitizes, compresses, and stores a payload behind a 6-digit burn-on-read code.
func (s *EphemeralService) Upload(rawBody []byte, clientIP string) (*EphemeralUploadResult, *EphemeralError) {
	return s.UploadContext(context.Background(), rawBody, clientIP)
}

// UploadContext validates, sanitizes, compresses, and stores a payload behind a 6-digit burn-on-read code,
// using Redis SetNX + Lua rate limits when distributed cache is enabled.
func (s *EphemeralService) UploadContext(ctx context.Context, rawBody []byte, clientIP string) (*EphemeralUploadResult, *EphemeralError) {
	ipH := s.ipHash(clientIP)
	now := s.cfg.Clock()

	if s.distCache != nil && s.distCache.Enabled() {
		return s.uploadRedis(ctx, rawBody, ipH, now)
	}

	if err := s.uploadGate(ipH, now); err != nil {
		return nil, err
	}

	gzBytes, recCount, examCount, noteCount, vErr := sanitizeEphemeralPayload(rawBody, s.cfg.MaxRawBytes, s.cfg.MaxCompressedBytes)
	if vErr != nil {
		return nil, vErr
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked(now)

	totalBytes := 0
	for _, sl := range s.slots {
		totalBytes += sl.size
	}
	if len(s.slots) >= s.cfg.MaxActiveSlots || totalBytes+len(gzBytes) > s.cfg.MaxTotalBytes {
		return nil, &EphemeralError{Status: 503, Code: "service_busy", Message: "同步队列繁忙，请稍后再试", RetryAfterSec: 15}
	}

	var code string
	for i := 0; i < 16; i++ {
		cand := generateCandidateCode()
		if _, exists := s.slots[cand]; !exists {
			code = cand
			break
		}
	}
	if code == "" {
		return nil, &EphemeralError{Status: 503, Code: "service_busy", Message: "暂无法分配不重复同步码，请稍后再试", RetryAfterSec: 10}
	}

	exp := now.Add(time.Duration(s.cfg.TTLSec) * time.Second)
	s.slots[code] = memorySlot{
		gzBytes:   gzBytes,
		size:      len(gzBytes),
		ipHash:    ipH,
		expiresAt: exp,
	}
	s.uploadLastTS[ipH] = now
	curMin := now.Unix() / 60
	mw := s.uploadMinWin[ipH]
	if mw.bucket == curMin {
		mw.count++
	} else {
		mw = windowCount{bucket: curMin, count: 1}
	}
	s.uploadMinWin[ipH] = mw

	curHr := now.Unix() / 3600
	hw := s.uploadHrWin[ipH]
	if hw.bucket == curHr {
		hw.count++
	} else {
		hw = windowCount{bucket: curHr, count: 1}
	}
	s.uploadHrWin[ipH] = hw

	return &EphemeralUploadResult{
		Code:            code,
		TTLSec:          s.cfg.TTLSec,
		ExpiresAt:       exp.UnixMilli(),
		RecordCount:     recCount,
		ExamCount:       examCount,
		NoteCount:       noteCount,
		CompressedBytes: len(gzBytes),
	}, nil
}

func (s *EphemeralService) uploadGate(ipH string, now time.Time) *EphemeralError {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked(now)

	totalBytes := 0
	ipActive := 0
	var earliestExp time.Time
	for _, sl := range s.slots {
		totalBytes += sl.size
		if sl.ipHash == ipH {
			ipActive++
			if earliestExp.IsZero() || sl.expiresAt.Before(earliestExp) {
				earliestExp = sl.expiresAt
			}
		}
	}
	if len(s.slots) >= s.cfg.MaxActiveSlots {
		return &EphemeralError{Status: 503, Code: "service_busy", Message: "同步队列已满，请稍后再试", RetryAfterSec: 15}
	}
	if totalBytes >= s.cfg.MaxTotalBytes {
		return &EphemeralError{Status: 503, Code: "service_busy", Message: "云端临时缓存接近上限，请稍后再试", RetryAfterSec: 15}
	}
	if lastTS, ok := s.uploadLastTS[ipH]; ok {
		elapsed := now.Sub(lastTS)
		minInt := time.Duration(s.cfg.UploadMinIntervalSec) * time.Second
		if elapsed < minInt {
			retry := int((minInt - elapsed).Seconds()) + 1
			if retry < 1 {
				retry = 1
			}
			return &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("上传过于频繁，请 %d 秒后再试", retry), RetryAfterSec: retry}
		}
	}
	if ipActive >= s.cfg.MaxActiveSlotsPerIP {
		retry := int(earliestExp.Sub(now).Seconds()) + 1
		if retry < 1 {
			retry = 1
		}
		return &EphemeralError{Status: 429, Code: "rate_limited", Message: "同时保留的同步码数量已达上限（最多 2 个）", RetryAfterSec: retry}
	}
	curMin := now.Unix() / 60
	if mw, ok := s.uploadMinWin[ipH]; ok && mw.bucket == curMin && mw.count >= s.cfg.UploadLimitPerMin {
		retry := int((curMin+1)*60-now.Unix()) + 1
		return &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("1 分钟内上传次数已达上限，请 %d 秒后再试", retry), RetryAfterSec: retry}
	}
	curHr := now.Unix() / 3600
	if hw, ok := s.uploadHrWin[ipH]; ok && hw.bucket == curHr && hw.count >= s.cfg.UploadLimitPerHour {
		retry := int((curHr+1)*3600-now.Unix()) + 1
		if retry > 300 {
			retry = 300
		}
		return &EphemeralError{Status: 429, Code: "rate_limited", Message: "1 小时内上传次数已达上限，请稍后再试", RetryAfterSec: retry}
	}
	return nil
}

// Download consumes a 6-digit sync code (burn-on-read) and returns the decompressed raw JSON payload.
func (s *EphemeralService) Download(code string, clientIP string) (json.RawMessage, *EphemeralError) {
	return s.DownloadContext(context.Background(), code, clientIP)
}

// DownloadContext consumes a 6-digit sync code (burn-on-read) using Redis Lua GET+DEL when enabled.
func (s *EphemeralService) DownloadContext(ctx context.Context, code string, clientIP string) (json.RawMessage, *EphemeralError) {
	code = strings.TrimSpace(code)
	ipH := s.ipHash(clientIP)
	now := s.cfg.Clock()

	if s.distCache != nil && s.distCache.Enabled() {
		return s.downloadRedis(ctx, code, ipH, now)
	}

	if err := s.downloadGate(ipH, now); err != nil {
		return nil, err
	}

	if !codeRe.MatchString(code) {
		lockSec := s.recordMiss(ipH, now)
		s.sleepMissJitter()
		if lockSec > 0 {
			return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("错误次数过多，请 %d 秒后再试", lockSec), RetryAfterSec: lockSec}
		}
		return nil, &EphemeralError{Status: 400, Code: "invalid_code", Message: "请输入 6 位数字同步码"}
	}

	gzBytes := s.consumeSlot(code, ipH, now)
	if gzBytes == nil {
		lockSec := s.recordMiss(ipH, now)
		s.sleepMissJitter()
		if lockSec > 0 {
			return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("尝试次数过多，已触发临时冷却，请 %d 秒后再试", lockSec), RetryAfterSec: lockSec}
		}
		return nil, &EphemeralError{Status: 404, Code: "not_found", Message: "同步码不存在、已被接收或已过期失效"}
	}

	gr, err := gzip.NewReader(bytes.NewReader(gzBytes))
	if err != nil {
		return nil, &EphemeralError{Status: 500, Code: "corrupt_payload", Message: "云端同步数据损坏，请发送端重新上传"}
	}
	defer gr.Close()
	raw, err := io.ReadAll(io.LimitReader(gr, int64(s.cfg.MaxRawBytes)+1))
	if err != nil || len(raw) > s.cfg.MaxRawBytes {
		return nil, &EphemeralError{Status: 500, Code: "corrupt_payload", Message: "云端同步数据损坏，请发送端重新上传"}
	}
	return json.RawMessage(raw), nil
}

func (s *EphemeralService) downloadGate(ipH string, now time.Time) *EphemeralError {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked(now)

	curMin := now.Unix() / 60
	gMiss := s.globalMisses[curMin]
	if gMiss >= s.cfg.GlobalSprayHaltMissPerMin {
		return &EphemeralError{Status: 503, Code: "service_busy", Message: "同步校验防护已启动，请 15 秒后再试", RetryAfterSec: 15}
	}
	if lockUntil, ok := s.dlLocks[ipH]; ok && lockUntil.After(now) {
		retry := int(lockUntil.Sub(now).Seconds()) + 1
		if retry < 1 {
			retry = 1
		}
		return &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("操作过于频繁，请 %d 秒后再试", retry), RetryAfterSec: retry}
	}

	strict := gMiss >= s.cfg.GlobalSprayWarnMissPerMin
	limit := s.cfg.DownloadLimitPerMin
	if strict {
		limit = 2
	}
	w := s.dlMinWin[ipH]
	nextCnt := 1
	if w.bucket == curMin {
		nextCnt = w.count + 1
	}
	if nextCnt > limit {
		retry := int((curMin+1)*60-now.Unix()) + 1
		return &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("请求过于频繁，请 %d 秒后再试", retry), RetryAfterSec: retry}
	}
	s.dlMinWin[ipH] = windowCount{bucket: curMin, count: nextCnt}
	return nil
}

func (s *EphemeralService) consumeSlot(code, ipH string, now time.Time) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purgeLocked(now)
	sl, ok := s.slots[code]
	if !ok {
		return nil
	}
	delete(s.slots, code)
	if !sl.expiresAt.After(now) {
		return nil
	}
	delete(s.dlFails, ipH)
	return sl.gzBytes
}

func lockDurationForFails(fails int, strict bool) int {
	if strict {
		if fails >= 2 {
			return 120
		}
		return 0
	}
	switch {
	case fails >= 9:
		return 900
	case fails >= 6:
		return 180
	case fails >= 4:
		return 30
	default:
		return 0
	}
}

func (s *EphemeralService) recordMiss(ipH string, now time.Time) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	curMin := now.Unix() / 60
	gMiss := s.globalMisses[curMin] + 1
	s.globalMisses[curMin] = gMiss
	strict := gMiss >= s.cfg.GlobalSprayWarnMissPerMin

	prev := s.dlFails[ipH]
	fails := 1
	if prev.expires.After(now) {
		fails = prev.count + 1
	}
	s.dlFails[ipH] = failState{count: fails, expires: now.Add(600 * time.Second)}

	lockSec := lockDurationForFails(fails, strict)
	if lockSec > 0 {
		s.dlLocks[ipH] = now.Add(time.Duration(lockSec) * time.Second)
	}
	return lockSec
}

func (s *EphemeralService) sleepMissJitter() {
	if s.cfg.MissDelayMaxMs <= 0 {
		return
	}
	delay := s.cfg.MissDelayMinMs
	if s.cfg.MissDelayMaxMs > s.cfg.MissDelayMinMs {
		span := big.NewInt(int64(s.cfg.MissDelayMaxMs - s.cfg.MissDelayMinMs + 1))
		if n, err := rand.Int(rand.Reader, span); err == nil {
			delay += int(n.Int64())
		}
	}
	if delay > 0 {
		s.cfg.Sleep(time.Duration(delay) * time.Millisecond)
	}
}

func sanitizeEphemeralPayload(rawBytes []byte, maxRaw, maxCompressed int) ([]byte, int, int, int, *EphemeralError) {
	if len(rawBytes) > maxRaw {
		return nil, 0, 0, 0, &EphemeralError{Status: 413, Code: "payload_too_large", Message: "进度文件体积超过 512 KiB 限制"}
	}
	var parsed map[string]any
	if err := json.Unmarshal(rawBytes, &parsed); err != nil {
		return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "JSON 格式解析失败"}
	}
	appName, _ := parsed["app"].(string)
	switch appName {
	case "sizheng", "xigai-exam-prep", "mayuan-exam-prep":
	default:
		return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "无效的备考通同步数据（缺少 app 标识）"}
	}

	recordsMap, ok := parsed["records"].(map[string]any)
	if !ok {
		return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "同步数据缺少有效的做题记录字段 (records)"}
	}
	if len(recordsMap) > 10000 {
		return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "做题记录条数超出单次同步上限 (10000)"}
	}

	var examSlice []any
	if rawExams, exists := parsed["examHistory"]; exists && rawExams != nil {
		s, ok := rawExams.([]any)
		if !ok {
			return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "模考记录格式无效"}
		}
		if len(s) > 200 {
			return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "模考记录条数超出上限 (200)"}
		}
		examSlice = s
	} else {
		examSlice = []any{}
	}

	notesMap := map[string]any{}
	if rawNotes, exists := parsed["customNotes"]; exists && rawNotes != nil {
		m, ok := rawNotes.(map[string]any)
		if !ok {
			return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "自定义笔记格式无效"}
		}
		if len(m) > 80 {
			return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "自定义笔记节数超出上限 (80)"}
		}
		notesMap = m
	}

	exportedAt, _ := parsed["exportedAt"].(string)
	if len(exportedAt) > 40 {
		exportedAt = exportedAt[:40]
	}
	examDate, _ := parsed["examDate"].(string)
	if !dateRe.MatchString(examDate) {
		examDate = "2027-01-01"
	}

	canonical := map[string]any{
		"app":         appName,
		"version":     1,
		"exportedAt":  exportedAt,
		"examDate":    examDate,
		"records":     recordsMap,
		"examHistory": examSlice,
		"customNotes": notesMap,
	}
	if cp, ok := parsed["coursePrefs"].(map[string]any); ok {
		canonical["coursePrefs"] = cp
	}

	rawCanonical, err := json.Marshal(canonical)
	if err != nil {
		return nil, 0, 0, 0, &EphemeralError{Status: 400, Code: "invalid_payload", Message: "同步数据序列化失败"}
	}
	var gzBuf bytes.Buffer
	gw, err := gzip.NewWriterLevel(&gzBuf, 6)
	if err != nil {
		return nil, 0, 0, 0, &EphemeralError{Status: 500, Code: "compress_error", Message: "压缩同步数据失败"}
	}
	if _, err := gw.Write(rawCanonical); err != nil {
		return nil, 0, 0, 0, &EphemeralError{Status: 500, Code: "compress_error", Message: "压缩同步数据失败"}
	}
	if err := gw.Close(); err != nil {
		return nil, 0, 0, 0, &EphemeralError{Status: 500, Code: "compress_error", Message: "压缩同步数据失败"}
	}
	gzBytes := gzBuf.Bytes()
	if len(gzBytes) > maxCompressed {
		return nil, 0, 0, 0, &EphemeralError{Status: 413, Code: "payload_too_large", Message: "压缩后进度体积仍超过 128 KiB 上限"}
	}
	return gzBytes, len(recordsMap), len(examSlice), len(notesMap), nil
}

func (s *EphemeralService) uploadRedis(ctx context.Context, rawBody []byte, ipH string, now time.Time) (*EphemeralUploadResult, *EphemeralError) {
	if ok, retry := s.distCache.AllowRateLimit(ctx, "eph_upcd", ipH, 1, time.Duration(s.cfg.UploadMinIntervalSec)*time.Second); !ok {
		return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("上传过于频繁，请 %d 秒后再试", retry), RetryAfterSec: retry}
	}
	if ok, retry := s.distCache.AllowRateLimit(ctx, "eph_upm", ipH, s.cfg.UploadLimitPerMin, time.Minute); !ok {
		return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("1 分钟内上传次数已达上限，请 %d 秒后再试", retry), RetryAfterSec: retry}
	}
	if ok, retry := s.distCache.AllowRateLimit(ctx, "eph_uph", ipH, s.cfg.UploadLimitPerHour, time.Hour); !ok {
		if retry > 300 {
			retry = 300
		}
		return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: "1 小时内上传次数已达上限，请稍后再试", RetryAfterSec: retry}
	}

	gzBytes, recCount, examCount, noteCount, vErr := sanitizeEphemeralPayload(rawBody, s.cfg.MaxRawBytes, s.cfg.MaxCompressedBytes)
	if vErr != nil {
		return nil, vErr
	}

	ttl := time.Duration(s.cfg.TTLSec) * time.Second
	var code string
	for i := 0; i < 16; i++ {
		cand := generateCandidateCode()
		stored, err := s.distCache.PutEphemeral(ctx, cand, gzBytes, ttl)
		if err != nil {
			return nil, &EphemeralError{Status: 503, Code: "service_busy", Message: "临时同步服务繁忙，请稍后再试", RetryAfterSec: 10}
		}
		if stored {
			code = cand
			break
		}
	}
	if code == "" {
		return nil, &EphemeralError{Status: 503, Code: "service_busy", Message: "暂无法分配不重复同步码，请稍后再试", RetryAfterSec: 10}
	}

	return &EphemeralUploadResult{
		Code:            code,
		TTLSec:          s.cfg.TTLSec,
		ExpiresAt:       now.Add(ttl).UnixMilli(),
		RecordCount:     recCount,
		ExamCount:       examCount,
		NoteCount:       noteCount,
		CompressedBytes: len(gzBytes),
	}, nil
}

func (s *EphemeralService) downloadRedis(ctx context.Context, code, ipH string, now time.Time) (json.RawMessage, *EphemeralError) {
	// Check distributed per-IP lockout first.
	if rdb := s.distCache.Client(); rdb != nil {
		lockKey := s.distCache.KeyPrefix() + "ephlock:" + ipH
		if d, err := rdb.TTL(ctx, lockKey).Result(); err == nil && d > 0 {
			sec := int(d.Seconds()) + 1
			return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("操作过于频繁，请 %d 秒后再试", sec), RetryAfterSec: sec}
		}
		gKey := s.distCache.KeyPrefix() + fmt.Sprintf("cnt:eph_gmiss:%d", now.Unix()/60)
		gMiss, _ := rdb.Get(ctx, gKey).Int()
		if gMiss >= s.cfg.GlobalSprayHaltMissPerMin {
			return nil, &EphemeralError{Status: 503, Code: "service_busy", Message: "同步校验防护已启动，请 15 秒后再试", RetryAfterSec: 15}
		}
		limit := s.cfg.DownloadLimitPerMin
		if gMiss >= s.cfg.GlobalSprayWarnMissPerMin {
			limit = 2
		}
		if ok, retry := s.distCache.AllowRateLimit(ctx, "eph_dlm", ipH, limit, time.Minute); !ok {
			return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("请求过于频繁，请 %d 秒后再试", retry), RetryAfterSec: retry}
		}
	}

	recordRedisMiss := func() int {
		curMin := fmt.Sprintf("%d", now.Unix()/60)
		gMiss, _, _ := s.distCache.IncrCounterWindow(ctx, "eph_gmiss", curMin, 2*time.Minute)
		fails, _, _ := s.distCache.IncrCounterWindow(ctx, "eph_fails", ipH, 10*time.Minute)
		strict := int(gMiss) >= s.cfg.GlobalSprayWarnMissPerMin
		lockSec := lockDurationForFails(int(fails), strict)
		if lockSec > 0 && s.distCache.Client() != nil {
			lockKey := s.distCache.KeyPrefix() + "ephlock:" + ipH
			_ = s.distCache.Client().Set(ctx, lockKey, "1", time.Duration(lockSec)*time.Second).Err()
		}
		return lockSec
	}

	if !codeRe.MatchString(code) {
		lockSec := recordRedisMiss()
		s.sleepMissJitter()
		if lockSec > 0 {
			return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("错误次数过多，请 %d 秒后再试", lockSec), RetryAfterSec: lockSec}
		}
		return nil, &EphemeralError{Status: 400, Code: "invalid_code", Message: "请输入 6 位数字同步码"}
	}

	gzBytes, found, err := s.distCache.TakeEphemeral(ctx, code)
	if err != nil {
		return nil, &EphemeralError{Status: 503, Code: "service_busy", Message: "同步服务暂不可用，请稍后再试", RetryAfterSec: 5}
	}
	if !found || len(gzBytes) == 0 {
		lockSec := recordRedisMiss()
		s.sleepMissJitter()
		if lockSec > 0 {
			return nil, &EphemeralError{Status: 429, Code: "rate_limited", Message: fmt.Sprintf("尝试次数过多，已触发临时冷却，请 %d 秒后再试", lockSec), RetryAfterSec: lockSec}
		}
		return nil, &EphemeralError{Status: 404, Code: "not_found", Message: "同步码不存在、已被接收或已过期失效"}
	}
	if rdb := s.distCache.Client(); rdb != nil {
		_ = rdb.Del(ctx, s.distCache.KeyPrefix()+"cnt:eph_fails:"+ipH).Err()
	}

	gr, err := gzip.NewReader(bytes.NewReader(gzBytes))
	if err != nil {
		return nil, &EphemeralError{Status: 500, Code: "corrupt_payload", Message: "云端同步数据损坏，请发送端重新上传"}
	}
	defer gr.Close()
	raw, err := io.ReadAll(io.LimitReader(gr, int64(s.cfg.MaxRawBytes)+1))
	if err != nil || len(raw) > s.cfg.MaxRawBytes {
		return nil, &EphemeralError{Status: 500, Code: "corrupt_payload", Message: "云端同步数据损坏，请发送端重新上传"}
	}
	return json.RawMessage(raw), nil
}

// ErrInvalidLegacyPayload indicates malformed legacy backup JSON.
var ErrInvalidLegacyPayload = errors.New("无效的旧版备份数据")
