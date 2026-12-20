package main

import (
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"golang.org/x/crypto/pbkdf2"
)

const (
	vaultDEKSize = 64 // 32-byte AES-256-CTR key + 32-byte HMAC-SHA256 key
	vaultIVSize  = 16
)

// generateVaultDEK creates a cryptographically random 64-byte DEK.
func generateVaultDEK() ([]byte, error) {
	dek := make([]byte, vaultDEKSize)
	if _, err := rand.Read(dek); err != nil {
		return nil, fmt.Errorf("generate vault DEK: %w", err)
	}
	return dek, nil
}

// encryptVaultWithDEK encrypts payload using AES-256-CTR + HMAC-SHA256 + gzip
// in exact compatibility with web/src/utils/vaultCrypto.ts decryptVaultWithRawKey.
func encryptVaultWithDEK(payload *VaultPayload, rawKey []byte) (*VaultEnvelope, error) {
	if len(rawKey) != vaultDEKSize {
		return nil, fmt.Errorf("invalid DEK length: got %d, want %d", len(rawKey), vaultDEKSize)
	}
	rawJSON, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal vault payload: %w", err)
	}

	var gzBuf bytes.Buffer
	gzw, err := gzip.NewWriterLevel(&gzBuf, gzip.BestCompression)
	if err != nil {
		return nil, fmt.Errorf("init gzip writer: %w", err)
	}
	if _, err := gzw.Write(rawJSON); err != nil {
		_ = gzw.Close()
		return nil, fmt.Errorf("gzip write: %w", err)
	}
	if err := gzw.Close(); err != nil {
		return nil, fmt.Errorf("gzip close: %w", err)
	}
	compressed := gzBuf.Bytes()

	iv := make([]byte, vaultIVSize)
	if _, err := rand.Read(iv); err != nil {
		return nil, fmt.Errorf("generate IV: %w", err)
	}
	// Clear the top bit of the lower 64-bit counter word so Go's 128-bit CTR
	// counter increment and WebCrypto's 64-bit counter increment never diverge.
	iv[8] &= 0x7f

	encKey := rawKey[:32]
	macKey := rawKey[32:64]

	block, err := aes.NewCipher(encKey)
	if err != nil {
		return nil, fmt.Errorf("aes cipher: %w", err)
	}
	ct := make([]byte, len(compressed))
	cipher.NewCTR(block, iv).XORKeyStream(ct, compressed)

	macH := hmac.New(sha256.New, macKey)
	macH.Write(iv)
	macH.Write(ct)
	mac := macH.Sum(nil)

	return &VaultEnvelope{
		V:    1,
		Alg:  "DEK/AES-256-CTR+HMAC-SHA256",
		Enc:  "gzip",
		Iter: 0,
		Salt: "",
		IV:   base64.StdEncoding.EncodeToString(iv),
		MAC:  base64.StdEncoding.EncodeToString(mac),
		CT:   base64.StdEncoding.EncodeToString(ct),
	}, nil
}

// decryptVaultWithDEK verifies HMAC-SHA256, decrypts AES-256-CTR, and gunzips into VaultPayload.
func decryptVaultWithDEK(env *VaultEnvelope, rawKey []byte) (*VaultPayload, error) {
	if env == nil || env.V != 1 || env.Enc != "gzip" || len(rawKey) != vaultDEKSize {
		return nil, errors.New("invalid vault envelope or key")
	}
	iv, err := base64.StdEncoding.DecodeString(env.IV)
	if err != nil || len(iv) != vaultIVSize {
		return nil, errors.New("invalid vault IV")
	}
	mac, err := base64.StdEncoding.DecodeString(env.MAC)
	if err != nil || len(mac) != sha256.Size {
		return nil, errors.New("invalid vault MAC")
	}
	ct, err := base64.StdEncoding.DecodeString(env.CT)
	if err != nil {
		return nil, errors.New("invalid vault CT")
	}

	encKey := rawKey[:32]
	macKey := rawKey[32:64]

	macH := hmac.New(sha256.New, macKey)
	macH.Write(iv)
	macH.Write(ct)
	expectedMAC := macH.Sum(nil)
	if !hmac.Equal(mac, expectedMAC) {
		return nil, errors.New("vault MAC verification failed")
	}

	block, err := aes.NewCipher(encKey)
	if err != nil {
		return nil, err
	}
	compressed := make([]byte, len(ct))
	cipher.NewCTR(block, iv).XORKeyStream(compressed, ct)

	gzr, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil, fmt.Errorf("gunzip init: %w", err)
	}
	defer gzr.Close()
	rawJSON, err := io.ReadAll(gzr)
	if err != nil {
		return nil, fmt.Errorf("gunzip read: %w", err)
	}

	var payload VaultPayload
	if err := json.Unmarshal(rawJSON, &payload); err != nil {
		return nil, fmt.Errorf("unmarshal vault payload: %w", err)
	}
	return &payload, nil
}

// decryptLegacyVaultWithPasscode decrypts an old PBKDF2-based vault.enc.json when a legacy passcode is explicitly supplied.
func decryptLegacyVaultWithPasscode(env *VaultEnvelope, passcode string) (*VaultPayload, error) {
	if env == nil || env.Salt == "" || env.Iter <= 0 {
		return nil, errors.New("invalid legacy PBKDF2 vault envelope")
	}
	salt, err := base64.StdEncoding.DecodeString(env.Salt)
	if err != nil {
		return nil, fmt.Errorf("decode legacy salt: %w", err)
	}
	rawKey := pbkdf2.Key([]byte(passcode), salt, env.Iter, vaultDEKSize, sha256.New)
	return decryptVaultWithDEK(env, rawKey)
}
