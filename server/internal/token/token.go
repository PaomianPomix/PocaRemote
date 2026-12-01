// Package token provides credential helpers: panel session tokens,
// device long-term tokens, control-session tokens, and coturn-compatible
// REST-style TURN credentials (time-limited HMAC-SHA1).
package token

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"time"
)

// NewRandom returns a URL-safe random token of nBytes entropy
// (hex-encoded, prefixed).
func NewRandom(prefix string, nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	return prefix + hex.EncodeToString(b)
}

// Hash returns the hex SHA-256 of a token (what we store).
func Hash(tok string) string {
	h := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(h[:])
}

// ---- panel auth tokens (in-memory in api package) ----

// PanelTokenExpiry is how long a panel login stays valid.
const PanelTokenExpiry = 12 * time.Hour

// ---- coturn-compatible TURN REST credentials ----
// username = unix expiry seconds; password = base64(HMAC-SHA1(secret, username)).
// This is the standard coturn "TURN REST API" scheme, so a standalone coturn
// deployment can validate the same credentials if users prefer it.

// TurnCredentials is one issued TURN credential set.
type TurnCredentials struct {
	Username string `json:"username"` // unix expiry
	Password string `json:"password"`
	Expires  int64  `json:"expires_at"`
}

// IssueTurn mints time-limited TURN credentials.
func IssueTurn(secret []byte, ttl time.Duration) TurnCredentials {
	exp := time.Now().Add(ttl).Unix()
	user := fmt.Sprintf("%d", exp)
	return TurnCredentials{
		Username: user,
		Password: base64.StdEncoding.EncodeToString(hmacSHA1(secret, user)),
		Expires:  exp,
	}
}

// PasswordFor recomputes the REST-style password for a username (which is a
// unix expiry). Returns ok=false when malformed or expired.
func PasswordFor(secret []byte, username string) (string, bool) {
	var exp int64
	if _, err := fmt.Sscanf(username, "%d", &exp); err != nil {
		return "", false
	}
	if time.Now().Unix() > exp {
		return "", false
	}
	return base64.StdEncoding.EncodeToString(hmacSHA1(secret, username)), true
}

// CheckTurn validates username/password against the secret.
func CheckTurn(secret []byte, username, password string) bool {
	pw, ok := PasswordFor(secret, username)
	if !ok {
		return false
	}
	return hmac.Equal([]byte(pw), []byte(password))
}

func hmacSHA1(secret []byte, msg string) []byte {
	m := hmac.New(sha1.New, secret)
	m.Write([]byte(msg))
	return m.Sum(nil)
}
