package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"strings"
)

const encryptedPrefix = "enc:v1:"

// dataCipher encrypts message bodies before they are written to the application table.
// The 32-byte key must be supplied out-of-band via WHATSAPP_BRIDGE_DATA_KEY.
type dataCipher struct {
	aead cipher.AEAD
}

func newDataCipher(encodedKey string) (*dataCipher, error) {
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encodedKey))
	if err != nil {
		return nil, fmt.Errorf("WHATSAPP_BRIDGE_DATA_KEY must be base64: %w", err)
	}
	if len(key) != 32 {
		return nil, errors.New("WHATSAPP_BRIDGE_DATA_KEY must decode to exactly 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("create AES cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("create AES-GCM: %w", err)
	}
	return &dataCipher{aead: aead}, nil
}

func (c *dataCipher) encrypt(plaintext string) (string, error) {
	if plaintext == "" {
		return "", nil
	}
	nonce := make([]byte, c.aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", fmt.Errorf("generate nonce: %w", err)
	}
	// Prefix is authenticated as additional data, preventing format confusion.
	ciphertext := c.aead.Seal(nil, nonce, []byte(plaintext), []byte(encryptedPrefix))
	blob := append(nonce, ciphertext...)
	return encryptedPrefix + base64.StdEncoding.EncodeToString(blob), nil
}

func (c *dataCipher) decrypt(stored string) (string, error) {
	if stored == "" {
		return "", nil
	}
	if !strings.HasPrefix(stored, encryptedPrefix) {
		return "", errors.New("legacy plaintext row; migration required")
	}
	blob, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, encryptedPrefix))
	if err != nil {
		return "", errors.New("invalid encrypted payload encoding")
	}
	n := c.aead.NonceSize()
	if len(blob) < n+c.aead.Overhead() {
		return "", errors.New("encrypted payload is truncated")
	}
	plaintext, err := c.aead.Open(nil, blob[:n], blob[n:], []byte(encryptedPrefix))
	if err != nil {
		return "", errors.New("authentication failed: wrong key or modified payload")
	}
	return string(plaintext), nil
}
