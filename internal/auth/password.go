package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/argon2"
)

const (
	// OWASP 2024 Argon2id baseline: 19 MiB, t=2, p=1.
	// VerifyPassword remains 100% compatible with legacy 64 MiB (m=65536,t=2,p=2) PHC hashes.
	argonMemory  uint32 = 19 * 1024 // 19456 KiB (19 MiB)
	argonTime    uint32 = 2
	argonThreads uint8  = 1
	argonKeyLen  uint32 = 32
	argonSaltLen        = 16

	argonAcquireTimeout = 3 * time.Second
)

var (
	usernameRe = regexp.MustCompile(`^[a-zA-Z0-9_\-]{3,32}$`)
	emailRe    = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)

	ErrInvalidUsername = errors.New("用户名需为 3-32 位字母、数字、下划线或连字符")
	ErrInvalidPassword = errors.New("密码长度需在 8-128 位之间")
	ErrInvalidEmail    = errors.New("邮箱格式无效")
	ErrAuthBusy        = errors.New("登录验证高峰期，请 2 秒后重试")
)

var (
	argonSemMu     sync.RWMutex
	argonSem       = make(chan struct{}, defaultArgonConcurrency())
	argonWaitLimit = argonAcquireTimeout
	argonActive    atomic.Int32
)

func defaultArgonConcurrency() int {
	n := runtime.NumCPU()
	if n < 2 {
		return 2
	}
	return n
}

// ArgonConcurrencyLimit returns the current bounded Argon2id concurrency slot count.
func ArgonConcurrencyLimit() int {
	argonSemMu.RLock()
	defer argonSemMu.RUnlock()
	return cap(argonSem)
}

// ActiveArgonCount returns the number of currently executing Argon2id operations.
func ActiveArgonCount() int32 {
	return argonActive.Load()
}

func acquireArgonSlot(ctx context.Context) (func(), error) {
	argonSemMu.RLock()
	sem := argonSem
	waitLimit := argonWaitLimit
	argonSemMu.RUnlock()

	if ctx == nil {
		ctx = context.Background()
	}
	waitCtx, cancel := context.WithTimeout(ctx, waitLimit)
	defer cancel()

	select {
	case sem <- struct{}{}:
		argonActive.Add(1)
		return func() {
			argonActive.Add(-1)
			<-sem
		}, nil
	case <-waitCtx.Done():
		return nil, ErrAuthBusy
	}
}

// ValidateUsername checks username format rules.
func ValidateUsername(u string) error {
	if !usernameRe.MatchString(u) {
		return ErrInvalidUsername
	}
	return nil
}

// ValidatePassword checks password length bounds.
func ValidatePassword(p string) error {
	if len(p) < 8 || len(p) > 128 {
		return ErrInvalidPassword
	}
	return nil
}

// ValidateEmail checks optional email format.
func ValidateEmail(e string) error {
	if e == "" {
		return nil
	}
	if len(e) > 120 || !emailRe.MatchString(e) {
		return ErrInvalidEmail
	}
	return nil
}

// HashPassword hashes a plaintext password with Argon2id in PHC string format.
func HashPassword(password string) (string, error) {
	return HashPasswordContext(context.Background(), password)
}

// HashPasswordContext hashes a plaintext password under the bounded Argon2id semaphore.
func HashPasswordContext(ctx context.Context, password string) (string, error) {
	return hashPasswordWithParamsContext(ctx, password, argonMemory, argonTime, argonThreads, argonKeyLen)
}

func hashPasswordWithParams(password string, memory, timeCost uint32, threads uint8, keyLen uint32) (string, error) {
	return hashPasswordWithParamsContext(context.Background(), password, memory, timeCost, threads, keyLen)
}

func hashPasswordWithParamsContext(ctx context.Context, password string, memory, timeCost uint32, threads uint8, keyLen uint32) (string, error) {
	release, err := acquireArgonSlot(ctx)
	if err != nil {
		return "", err
	}
	defer release()

	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate salt: %w", err)
	}
	hash := argon2.IDKey([]byte(password), salt, timeCost, memory, threads, keyLen)
	b64Salt := base64.RawStdEncoding.EncodeToString(salt)
	b64Hash := base64.RawStdEncoding.EncodeToString(hash)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, memory, timeCost, threads, b64Salt, b64Hash), nil
}

type parsedPHC struct {
	memory   uint32
	timeCost uint32
	threads  uint8
	salt     []byte
	hash     []byte
}

func parseArgonPHC(encoded string) (parsedPHC, bool) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return parsedPHC{}, false
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return parsedPHC{}, false
	}
	var p parsedPHC
	for _, kv := range strings.Split(parts[3], ",") {
		pair := strings.SplitN(kv, "=", 2)
		if len(pair) != 2 {
			return parsedPHC{}, false
		}
		v, err := strconv.ParseUint(pair[1], 10, 32)
		if err != nil {
			return parsedPHC{}, false
		}
		switch pair[0] {
		case "m":
			p.memory = uint32(v)
		case "t":
			p.timeCost = uint32(v)
		case "p":
			p.threads = uint8(v)
		default:
			return parsedPHC{}, false
		}
	}
	// Safety cap against maliciously crafted absurd PHC memory/time values.
	if p.memory == 0 || p.memory > 256*1024 || p.timeCost == 0 || p.timeCost > 16 || p.threads == 0 || p.threads > 16 {
		return parsedPHC{}, false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) == 0 {
		return parsedPHC{}, false
	}
	expectedHash, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(expectedHash) == 0 {
		return parsedPHC{}, false
	}
	p.salt = salt
	p.hash = expectedHash
	return p, true
}

// VerifyPassword verifies a plaintext password against a PHC-formatted Argon2id hash.
func VerifyPassword(password, encoded string) bool {
	ok, err := VerifyPasswordContext(context.Background(), password, encoded)
	return err == nil && ok
}

// VerifyPasswordContext verifies a plaintext password under the bounded Argon2id semaphore.
// Supports both new 19 MiB hashes and legacy 64 MiB hashes seamlessly.
func VerifyPasswordContext(ctx context.Context, password, encoded string) (bool, error) {
	p, ok := parseArgonPHC(encoded)
	if !ok {
		return false, nil
	}
	release, err := acquireArgonSlot(ctx)
	if err != nil {
		return false, err
	}
	defer release()

	computed := argon2.IDKey([]byte(password), p.salt, p.timeCost, p.memory, p.threads, uint32(len(p.hash)))
	return subtle.ConstantTimeCompare(computed, p.hash) == 1, nil
}

// GenerateSessionToken returns a high-entropy opaque cookie token and its SHA-256 hex digest.
func GenerateSessionToken() (rawToken string, tokenHash string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", fmt.Errorf("generate session token: %w", err)
	}
	rawToken = base64.RawURLEncoding.EncodeToString(buf)
	tokenHash = HashSessionToken(rawToken)
	return rawToken, tokenHash, nil
}

// HashSessionToken returns the SHA-256 hex digest of an opaque session token.
func HashSessionToken(rawToken string) string {
	sum := sha256.Sum256([]byte(rawToken))
	return hex.EncodeToString(sum[:])
}

// IPPrefix masks an IP address to /24 (IPv4) or /48 (IPv6) for session display privacy.
func IPPrefix(ip string) string {
	ip = strings.TrimSpace(ip)
	if ip == "" {
		return ""
	}
	if strings.Contains(ip, ".") {
		parts := strings.Split(ip, ".")
		if len(parts) == 4 {
			return parts[0] + "." + parts[1] + "." + parts[2] + ".0/24"
		}
	}
	if strings.Contains(ip, ":") {
		parts := strings.Split(ip, ":")
		if len(parts) >= 3 {
			return parts[0] + ":" + parts[1] + ":" + parts[2] + "::/48"
		}
	}
	return ip
}
