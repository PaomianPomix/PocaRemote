// Package store owns the SQLite schema and all persistence helpers.
// Driver: modernc.org/sqlite (pure Go — CGO-free, cross-compiles to
// windows/amd64 and linux/amd64 from any host).
package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	_ "modernc.org/sqlite"
)

// DB wraps the sqlite handle with our schema.
type DB struct {
	*sql.DB
}

// Open opens (creating if needed) the SQLite database at path and applies the schema.
func Open(path string) (*DB, error) {
	dsn := fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)", path)
	d, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	d.SetMaxOpenConns(1) // sqlite: single writer connection avoids SQLITE_BUSY
	db := &DB{d}
	if err := db.migrate(); err != nil {
		d.Close()
		return nil, err
	}
	return db, nil
}

func (db *DB) migrate() error {
	_, err := db.Exec(schema)
	return err
}

const schema = `
CREATE TABLE IF NOT EXISTS meta(
  k TEXT PRIMARY KEY, v TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS groups(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  parent_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS devices(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  pubkey_hash TEXT NOT NULL DEFAULT '',
  agent_version TEXT NOT NULL DEFAULT '',
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  candidates_json TEXT NOT NULL DEFAULT '[]',
  last_seen_at INTEGER NOT NULL DEFAULT 0,
  approved INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS device_tokens(
  device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS capability_overrides(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_kind TEXT NOT NULL CHECK(subject_kind IN ('user','group','device')),
  subject_id INTEGER NOT NULL,
  cap_key TEXT NOT NULL,
  allow INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_by INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE(subject_kind, subject_id, cap_key));

CREATE TABLE IF NOT EXISTS sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  client_device_id INTEGER,
  host_device_id INTEGER NOT NULL REFERENCES devices(id),
  scope_json TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT);

CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor_user_id INTEGER,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_active ON sessions(ended_at) WHERE ended_at IS NULL;
`

// ---- time ----

func now() int64 { return time.Now().Unix() }

// ---- audit ----

// Audit appends one audit record. detail may be nil.
func (db *DB) Audit(actor int64, action, target string, detail any) {
	var dj []byte
	if detail != nil {
		dj, _ = json.Marshal(detail)
	} else {
		dj = []byte("{}")
	}
	db.Exec(`INSERT INTO audit_log(ts, actor_user_id, action, target, detail_json) VALUES(?,?,?,?,?)`,
		now(), nullInt(actor), action, target, string(dj))
}

func nullInt(v int64) any {
	if v <= 0 {
		return nil
	}
	return v
}

// UserChangeAudit is an allowlist, not the user update request. Older servers
// saved the full request, so use the same allowlist on reads of legacy rows.
type UserChangeAudit struct {
	Role            *string `json:"role,omitempty"`
	GroupID         *int64  `json:"group_id,omitempty"`
	Disabled        *bool   `json:"disabled,omitempty"`
	PasswordChanged bool    `json:"password_changed,omitempty"`
}

// AuditRow is one audit entry as served by the API.
type AuditRow struct {
	ID     int64           `json:"id"`
	Ts     int64           `json:"ts"`
	Actor  sql.NullInt64   `json:"actor_user_id"`
	Action string          `json:"action"`
	Target string          `json:"target"`
	Detail json.RawMessage `json:"detail"`
	// joined
	ActorName string `json:"actor_name,omitempty"`
}

// AuditList returns the latest n audit rows.
func (db *DB) AuditList(limit int) ([]AuditRow, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	rows, err := db.Query(`
		SELECT a.id, a.ts, a.actor_user_id, a.action, a.target, a.detail_json,
		       COALESCE(u.name,'') FROM audit_log a
		LEFT JOIN users u ON u.id = a.actor_user_id
		ORDER BY a.id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AuditRow
	for rows.Next() {
		var r AuditRow
		var detail string
		if err := rows.Scan(&r.ID, &r.Ts, &r.Actor, &r.Action, &r.Target, &detail, &r.ActorName); err != nil {
			return nil, err
		}
		r.Detail = json.RawMessage(detail)
		if r.Action == "user.patch" {
			var safe UserChangeAudit
			if json.Unmarshal(r.Detail, &safe) != nil {
				safe = UserChangeAudit{}
			}
			r.Detail, _ = json.Marshal(safe)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ---- users ----

type User struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Role      string `json:"role"`
	GroupID   *int64 `json:"group_id"`
	GroupName string `json:"group_name,omitempty"`
	Disabled  bool   `json:"disabled"`
	CreatedAt int64  `json:"created_at"`
	// never exposed:
	passwordHash string
}

func (u *User) PasswordHash() string { return u.passwordHash }

// UserByName looks a user up by name.
func (db *DB) UserByName(name string) (*User, error) {
	return db.scanUser(`SELECT id,name,password_hash,role,group_id,disabled,created_at,
		COALESCE((SELECT name FROM groups WHERE id=group_id),'') FROM users WHERE name=?`, name)
}

// UserByID looks a user up by id.
func (db *DB) UserByID(id int64) (*User, error) {
	return db.scanUser(`SELECT id,name,password_hash,role,group_id,disabled,created_at,
		COALESCE((SELECT name FROM groups WHERE id=group_id),'') FROM users WHERE id=?`, id)
}

func (db *DB) scanUser(q string, args ...any) (*User, error) {
	row := db.QueryRow(q, args...)
	var u User
	var gid sql.NullInt64
	var dis int
	err := row.Scan(&u.ID, &u.Name, &u.passwordHash, &u.Role, &gid, &dis, &u.CreatedAt, &u.GroupName)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if gid.Valid {
		v := gid.Int64
		u.GroupID = &v
	}
	u.Disabled = dis != 0
	return &u, nil
}

// Users lists all users with group names.
func (db *DB) Users() ([]User, error) {
	rows, err := db.Query(`SELECT u.id,u.name,u.role,u.group_id,u.disabled,u.created_at,
		COALESCE(g.name,'') FROM users u LEFT JOIN groups g ON g.id=u.group_id ORDER BY u.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []User
	for rows.Next() {
		var u User
		var gid sql.NullInt64
		var dis int
		if err := rows.Scan(&u.ID, &u.Name, &u.Role, &gid, &dis, &u.CreatedAt, &u.GroupName); err != nil {
			return nil, err
		}
		if gid.Valid {
			v := gid.Int64
			u.GroupID = &v
		}
		u.Disabled = dis != 0
		out = append(out, u)
	}
	return out, rows.Err()
}

// CreateUser inserts a user with a bcrypt hash.
func (db *DB) CreateUser(name, hash, role string, groupID *int64) (int64, error) {
	var gid any
	if groupID != nil {
		gid = *groupID
	}
	res, err := db.Exec(`INSERT INTO users(name,password_hash,role,group_id,created_at) VALUES(?,?,?,?,?)`,
		name, hash, role, gid, now())
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

// PatchUser applies a partial update; nil fields are skipped.
func (db *DB) PatchUser(id int64, role *string, groupID *int64, disabled *bool, newHash *string) error {
	u, err := db.UserByID(id)
	if err != nil || u == nil {
		if err == nil {
			err = errors.New("user not found")
		}
		return err
	}
	if role != nil {
		if _, err := db.Exec(`UPDATE users SET role=? WHERE id=?`, *role, id); err != nil {
			return err
		}
	}
	if groupID != nil {
		var gid any
		if *groupID > 0 {
			gid = *groupID
		}
		if _, err := db.Exec(`UPDATE users SET group_id=? WHERE id=?`, gid, id); err != nil {
			return err
		}
	}
	if disabled != nil {
		v := 0
		if *disabled {
			v = 1
		}
		if _, err := db.Exec(`UPDATE users SET disabled=? WHERE id=?`, v, id); err != nil {
			return err
		}
	}
	if newHash != nil {
		if _, err := db.Exec(`UPDATE users SET password_hash=? WHERE id=?`, *newHash, id); err != nil {
			return err
		}
	}
	return nil
}

// DeleteUser removes a user (their devices cascade-delete).
func (db *DB) DeleteUser(id int64) error {
	_, err := db.Exec(`DELETE FROM users WHERE id=?`, id)
	return err
}

// CountAdmins returns the number of enabled admin users.
func (db *DB) CountAdmins() (int, error) {
	var n int
	err := db.QueryRow(`SELECT COUNT(*) FROM users WHERE role='admin' AND disabled=0`).Scan(&n)
	return n, err
}

// ---- groups ----

type Group struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	ParentID *int64 `json:"parent_id"`
	Count    int    `json:"user_count"`
}

func (db *DB) Groups() ([]Group, error) {
	rows, err := db.Query(`SELECT g.id, g.name, g.parent_id,
		(SELECT COUNT(*) FROM users u WHERE u.group_id=g.id) FROM groups g ORDER BY g.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Group
	for rows.Next() {
		var g Group
		var pid sql.NullInt64
		if err := rows.Scan(&g.ID, &g.Name, &pid, &g.Count); err != nil {
			return nil, err
		}
		if pid.Valid {
			v := pid.Int64
			g.ParentID = &v
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func (db *DB) CreateGroup(name string, parentID *int64) (int64, error) {
	var pid any
	if parentID != nil && *parentID > 0 {
		pid = *parentID
	}
	res, err := db.Exec(`INSERT INTO groups(name,parent_id,created_at) VALUES(?,?,?)`, name, pid, now())
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (db *DB) PatchGroup(id int64, name *string, parentID *int64) error {
	if name != nil {
		if _, err := db.Exec(`UPDATE groups SET name=? WHERE id=?`, *name, id); err != nil {
			return err
		}
	}
	if parentID != nil {
		var pid any
		if *parentID > 0 {
			pid = *parentID
		}
		if _, err := db.Exec(`UPDATE groups SET parent_id=? WHERE id=?`, pid, id); err != nil {
			return err
		}
	}
	return nil
}

func (db *DB) DeleteGroup(id int64) error {
	_, err := db.Exec(`DELETE FROM groups WHERE id=?`, id)
	return err
}

// GroupExists checks group existence (for validation).
func (db *DB) GroupExists(id int64) (bool, error) {
	var n int
	err := db.QueryRow(`SELECT COUNT(*) FROM groups WHERE id=?`, id).Scan(&n)
	return n > 0, err
}

// ---- devices ----

type Device struct {
	ID           int64           `json:"id"`
	OwnerUserID  int64           `json:"owner_user_id"`
	OwnerName    string          `json:"owner_name,omitempty"`
	Name         string          `json:"name"`
	Platform     string          `json:"platform"`
	AgentVersion string          `json:"agent_version"`
	Capabilities json.RawMessage `json:"capabilities"`
	Candidates   json.RawMessage `json:"candidates"`
	LastSeenAt   int64           `json:"last_seen_at"`
	Approved     bool            `json:"approved"`
	CreatedAt    int64           `json:"created_at"`
	Online       bool            `json:"online"` // filled by ws registry, not DB
}

const deviceCols = `id, owner_user_id, name, platform, agent_version, capabilities_json,
	candidates_json, last_seen_at, approved, created_at,
	COALESCE((SELECT name FROM users WHERE id=owner_user_id),'')`

func scanDevice(rows *sql.Rows) (*Device, error) {
	var d Device
	var capJ, candJ string
	var appr int
	if err := rows.Scan(&d.ID, &d.OwnerUserID, &d.Name, &d.Platform, &d.AgentVersion,
		&capJ, &candJ, &d.LastSeenAt, &appr, &d.CreatedAt, &d.OwnerName); err != nil {
		return nil, err
	}
	d.Approved = appr != 0
	d.Capabilities = json.RawMessage(capJ)
	d.Candidates = json.RawMessage(candJ)
	return &d, nil
}

// Devices lists devices; when ownerID > 0, only that owner's devices.
func (db *DB) Devices(ownerID int64) ([]*Device, error) {
	q := `SELECT ` + deviceCols + ` FROM devices`
	var args []any
	if ownerID > 0 {
		q += ` WHERE owner_user_id=?`
		args = append(args, ownerID)
	}
	q += ` ORDER BY id`
	rows, err := db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Device
	for rows.Next() {
		d, err := scanDevice(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// DeviceByID fetches one device.
func (db *DB) DeviceByID(id int64) (*Device, error) {
	rows, err := db.Query(`SELECT `+deviceCols+` FROM devices WHERE id=?`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !rows.Next() {
		return nil, nil
	}
	return scanDevice(rows)
}

// CreateDevice registers a device and returns its long-lived token.
func (db *DB) CreateDevice(ownerID int64, name, platform string, tokenHash string) (int64, error) {
	tx, err := db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`INSERT INTO devices(owner_user_id,name,platform,created_at) VALUES(?,?,?,?)`,
		ownerID, name, platform, now())
	if err != nil {
		return 0, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	if _, err := tx.Exec(`INSERT INTO device_tokens(device_id, token_hash, created_at) VALUES(?,?,?)`,
		id, tokenHash, now()); err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

// SetDeviceApproved flips approval.
func (db *DB) SetDeviceApproved(id int64, approved bool) error {
	v := 0
	if approved {
		v = 1
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`UPDATE devices SET approved=? WHERE id=?`, v, id); err != nil {
		return err
	}
	if !approved {
		if _, err = tx.Exec(`UPDATE sessions SET ended_at=?,end_reason='device revoked' WHERE host_device_id=? AND ended_at IS NULL`, now(), id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// DeleteDevice removes a device and its token.
func (db *DB) DeleteDevice(id int64) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// The original schema has a restrictive host FK. Keep the audit log, not
	// live tickets, credentials or orphaned policy for a removed device.
	for _, q := range []string{
		`DELETE FROM sessions WHERE host_device_id=?`,
		`DELETE FROM capability_overrides WHERE subject_kind='device' AND subject_id=?`,
		`DELETE FROM devices WHERE id=?`,
	} {
		if _, err = tx.Exec(q, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// DeviceOwner returns the owner user id of a device (used by session request).
func (db *DB) DeviceOwner(deviceID int64) (int64, *int64, bool, error) {
	var owner int64
	var gid sql.NullInt64
	var appr int
	err := db.QueryRow(`SELECT owner_user_id, group_id, approved FROM devices d
		JOIN users u ON u.id=d.owner_user_id WHERE d.id=?`, deviceID).Scan(&owner, &gid, &appr)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil, false, nil
	}
	if err != nil {
		return 0, nil, false, err
	}
	var groupID *int64
	if gid.Valid {
		v := gid.Int64
		groupID = &v
	}
	return owner, groupID, appr != 0, nil
}

// UpdateDeviceStatus is called from the WS layer on register/heartbeat.
func (db *DB) UpdateDeviceStatus(id int64, agentVersion string, capabilities, candidates string) error {
	_, err := db.Exec(`UPDATE devices SET last_seen_at=?, agent_version=?,
		capabilities_json=CASE WHEN ?<>'' THEN ? ELSE capabilities_json END,
		candidates_json=CASE WHEN ?<>'' THEN ? ELSE candidates_json END WHERE id=?`,
		now(), agentVersion,
		capabilities, capabilities,
		candidates, candidates,
		id)
	return err
}

// TouchDevice refreshes last_seen only (heartbeat).
func (db *DB) TouchDevice(id int64) error {
	_, err := db.Exec(`UPDATE devices SET last_seen_at=? WHERE id=?`, now(), id)
	return err
}

// DeviceByToken resolves a device long-token to the device row.
func (db *DB) DeviceByToken(tokenHash string) (*Device, error) {
	var id int64
	err := db.QueryRow(`SELECT t.device_id FROM device_tokens t JOIN devices d ON t.device_id=d.id JOIN users u ON u.id=d.owner_user_id WHERE t.token_hash=? AND u.disabled=0`, tokenHash).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return db.DeviceByID(id)
}

// ---- capability overrides ----

type OverrideRow struct {
	SubjectKind string `json:"subject_kind"`
	SubjectID   int64  `json:"subject_id"`
	CapKey      string `json:"cap_key"`
	Allow       bool   `json:"allow"`
	Note        string `json:"note"`
	UpdatedBy   int64  `json:"updated_by"`
	UpdatedAt   int64  `json:"updated_at"`
}

// Overrides returns all override rows for one subject.
func (db *DB) Overrides(kind string, id int64) ([]OverrideRow, error) {
	rows, err := db.Query(`SELECT subject_kind, subject_id, cap_key, allow, note, updated_by, updated_at
		FROM capability_overrides WHERE subject_kind=? AND subject_id=?`, kind, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []OverrideRow
	for rows.Next() {
		var o OverrideRow
		var allow int
		if err := rows.Scan(&o.SubjectKind, &o.SubjectID, &o.CapKey, &allow, &o.Note, &o.UpdatedBy, &o.UpdatedAt); err != nil {
			return nil, err
		}
		o.Allow = allow != 0
		out = append(out, o)
	}
	return out, rows.Err()
}

// SetOverride upserts one override.
func (db *DB) SetOverride(kind string, id int64, capKey string, allow bool, updatedBy int64, note string) error {
	_, err := db.Exec(`INSERT INTO capability_overrides(subject_kind,subject_id,cap_key,allow,note,updated_by,updated_at)
		VALUES(?,?,?,?,?,?,?)
		ON CONFLICT(subject_kind,subject_id,cap_key)
		DO UPDATE SET allow=excluded.allow, note=excluded.note,
			updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
		kind, id, capKey, allowInt(allow), note, nullInt(updatedBy), now())
	return err
}

// ClearOverride removes one override (back to default-all-open).
func (db *DB) ClearOverride(kind string, id int64, capKey string) error {
	_, err := db.Exec(`DELETE FROM capability_overrides WHERE subject_kind=? AND subject_id=? AND cap_key=?`,
		kind, id, capKey)
	return err
}

func allowInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ---- sessions ----

type Session struct {
	ID             int64           `json:"id"`
	UserID         int64           `json:"user_id"`
	UserName       string          `json:"user_name,omitempty"`
	ClientDeviceID *int64          `json:"client_device_id"`
	HostDeviceID   int64           `json:"host_device_id"`
	Scope          json.RawMessage `json:"scope"`
	TokenHash      string          `json:"-"`
	ExpiresAt      int64           `json:"expires_at"`
	CreatedAt      int64           `json:"created_at"`
	EndedAt        *int64          `json:"ended_at"`
	EndReason      string          `json:"end_reason,omitempty"`
}

// CreateSession stores a new control session.
func (db *DB) CreateSession(userID int64, clientDev *int64, hostDev int64, scopeJSON, tokenHash string, ttl time.Duration) (int64, int64, error) {
	exp := time.Now().Add(ttl).Unix()
	res, err := db.Exec(`INSERT INTO sessions(user_id,client_device_id,host_device_id,scope_json,token_hash,expires_at,created_at)
		VALUES(?,?,?,?,?,?,?)`, userID, nullableInt(clientDev), hostDev, scopeJSON, tokenHash, exp, now())
	if err != nil {
		return 0, 0, err
	}
	id, err := res.LastInsertId()
	return id, exp, err
}

// SessionByToken resolves an active session by its token hash.
func (db *DB) SessionByToken(tokenHash string) (*Session, error) {
	row := db.QueryRow(`SELECT s.id,s.user_id,s.client_device_id,s.host_device_id,s.scope_json,s.expires_at,s.created_at
		FROM sessions s JOIN devices d ON d.id=s.host_device_id JOIN users u ON u.id=s.user_id
		WHERE s.token_hash=? AND s.ended_at IS NULL AND s.expires_at>? AND d.approved=1 AND d.owner_user_id=u.id AND u.disabled=0`,
		tokenHash, now())
	var s Session
	var cd sql.NullInt64
	var scope string
	err := row.Scan(&s.ID, &s.UserID, &cd, &s.HostDeviceID, &scope, &s.ExpiresAt, &s.CreatedAt)
	s.Scope = json.RawMessage(scope)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if cd.Valid {
		v := cd.Int64
		s.ClientDeviceID = &v
	}
	return &s, nil
}

// ActiveSessions lists currently open sessions with names.
func (db *DB) ActiveSessions() ([]Session, error) {
	rows, err := db.Query(`SELECT s.id, s.user_id, s.host_device_id, s.scope_json, s.expires_at, s.created_at,
		u.name FROM sessions s JOIN users u ON u.id=s.user_id
		WHERE s.ended_at IS NULL AND s.expires_at>? ORDER BY s.id DESC`, now())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Session
	for rows.Next() {
		var s Session
		var scope string
		if err := rows.Scan(&s.ID, &s.UserID, &s.HostDeviceID, &scope, &s.ExpiresAt, &s.CreatedAt, &s.UserName); err != nil {
			return nil, err
		}
		s.Scope = json.RawMessage(scope)
		out = append(out, s)
	}
	return out, rows.Err()
}

// EndSession closes a session by id.
func (db *DB) EndSession(id int64, reason string) error {
	_, err := db.Exec(`UPDATE sessions SET ended_at=?, end_reason=? WHERE id=? AND ended_at IS NULL`, now(), reason, id)
	return err
}

func nullableInt(p *int64) any {
	if p == nil {
		return nil
	}
	return *p
}
