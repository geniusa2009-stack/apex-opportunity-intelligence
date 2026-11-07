package main

import (
	"crypto/rand"
	"encoding/base64"
	"testing"
)

func testCipher(t *testing.T) *dataCipher {
	t.Helper()
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	c, err := newDataCipher(base64.StdEncoding.EncodeToString(key))
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestEncryptDecryptRoundTrip(t *testing.T) {
	c := testCipher(t)
	input := "demo message — مرحبًا"
	enc, err := c.encrypt(input)
	if err != nil {
		t.Fatal(err)
	}
	if enc == input || enc[:len(encryptedPrefix)] != encryptedPrefix {
		t.Fatal("stored value is not an encrypted envelope")
	}
	got, err := c.decrypt(enc)
	if err != nil {
		t.Fatal(err)
	}
	if got != input {
		t.Fatalf("round trip mismatch: %q != %q", got, input)
	}
}

func TestTamperingIsRejected(t *testing.T) {
	c := testCipher(t)
	enc, err := c.encrypt("payload")
	if err != nil {
		t.Fatal(err)
	}
	blob, err := base64.StdEncoding.DecodeString(enc[len(encryptedPrefix):])
	if err != nil {
		t.Fatal(err)
	}
	blob[len(blob)-1] ^= 0x01
	tampered := encryptedPrefix + base64.StdEncoding.EncodeToString(blob)
	if _, err := c.decrypt(tampered); err == nil {
		t.Fatal("tampered ciphertext should fail authentication")
	}
}

func TestWrongKeyIsRejected(t *testing.T) {
	c1, c2 := testCipher(t), testCipher(t)
	enc, err := c1.encrypt("secret")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c2.decrypt(enc); err == nil {
		t.Fatal("decrypting with wrong key should fail")
	}
}

func TestEmptyPayload(t *testing.T) {
	c := testCipher(t)
	enc, err := c.encrypt("")
	if err != nil || enc != "" {
		t.Fatalf("empty payload: got %q, err %v", enc, err)
	}
	got, err := c.decrypt("")
	if err != nil || got != "" {
		t.Fatalf("empty decrypt: got %q, err %v", got, err)
	}
}
