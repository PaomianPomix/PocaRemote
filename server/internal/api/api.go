// Package api implements the PocaServer REST API and panel auth.
//
// Authorization model (ADR-011/012):
//   - panel users log in with name+password → in-memory bearer token
//   - admins manage users/groups/devices/capabilities/audit
//   - members may inspect their own devices and request sessions
//   - capability resolution: device > group > user > default-allow
package api

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/pocaremote/p2p/wire"
	"github.com/pocaremote/server/internal/caps"
	"github.com/pocaremote/server/internal/rendezvous"
	"github.com/pocaremote/server/internal/store"
	"github.com/pocaremote/server/internal/token"
	"github.com/pocaremote/server/internal/turn"
	"github.com/pocaremote/server/internal/ws"
)

// Version reported by /api/meta and logs. 与仓库根目录 VERSION 保持一致（发布 tag v<版本>）。
const Version = "0.1.0"

// SessionTTL is the validity of a control-session ticket.
const SessionTTL = 10 * time.Minute

// Server carries all API state.
type Server struct {
	db      *store.DB
	reg     *ws.Registry
	turnCfg turn.Config
	mu      sync.Mutex
	panel   map[string]*panelLogin // bearer token → login
}

type panelLogin struct {
	userID  int64
	expires time.Time
}

// New builds the API server.
func New(db *store.DB, reg *ws.Registry, turnCfg turn.Config) *Server {
	return &Server{db: db, reg: reg, turnCfg: turnCfg, panel: make(map[string]*panelLogin)}
}

// Routes exposes the API and signaling only. The management UI lives in the client.
func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]string{"status": "ok", "version": Version})
	})

	// auth
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", s.auth(s.handleLogout))

	// meta / me
	mux.HandleFunc("GET /api/meta", s.handleMeta)
	mux.HandleFunc("GET /api/me", s.auth(s.handleMe))

	// users (admin)
	mux.HandleFunc("GET /api/users", s.admin(s.handleUsersList))
	mux.HandleFunc("POST /api/users", s.admin(s.handleUserCreate))
	mux.HandleFunc("PATCH /api/users/{id}", s.admin(s.handleUserPatch))
	mux.HandleFunc("DELETE /api/users/{id}", s.admin(s.handleUserDelete))

	// groups (admin for writes)
	mux.HandleFunc("GET /api/groups", s.auth(s.handleGroupsList))
	mux.HandleFunc("POST /api/groups", s.admin(s.handleGroupCreate))
	mux.HandleFunc("PATCH /api/groups/{id}", s.admin(s.handleGroupPatch))
	mux.HandleFunc("DELETE /api/groups/{id}", s.admin(s.handleGroupDelete))

	// Client devices: owner-only even for panel administrators.
	mux.HandleFunc("GET /api/me/devices", s.auth(s.handleMyDevices))
	mux.HandleFunc("POST /api/me/devices", s.auth(s.handleEnrollDevice))
	mux.HandleFunc("DELETE /api/me/devices/{id}", s.auth(s.handleRemoveMyDevice))

	// Panel devices
	mux.HandleFunc("GET /api/devices", s.auth(s.handleDevicesList))
	mux.HandleFunc("POST /api/devices", s.admin(s.handleDeviceCreate))
	mux.HandleFunc("POST /api/devices/{id}/approve", s.admin(s.handleDeviceApprove(true)))
	mux.HandleFunc("POST /api/devices/{id}/revoke", s.admin(s.handleDeviceApprove(false)))
	mux.HandleFunc("DELETE /api/devices/{id}", s.admin(s.handleDeviceDelete))

	// capabilities matrix
	mux.HandleFunc("GET /api/capabilities", s.auth(s.handleCapsMatrix))
	mux.HandleFunc("PUT /api/capabilities/{kind}/{id}/{capKey}", s.admin(s.handleCapSet))

	// audit / sessions
	mux.HandleFunc("GET /api/audit", s.admin(s.handleAudit))
	mux.HandleFunc("GET /api/sessions/active", s.admin(s.handleSessionsActive))

	// control session
	mux.HandleFunc("POST /api/session/request", s.auth(s.handleSessionRequest))

	// device signaling websocket
	mux.HandleFunc("GET /api/ws", s.reg.HandleWS)

	// punch coordination websocket (client side, session-ticket auth)
	mux.HandleFunc("GET /api/client-ws", s.reg.HandleClientWS)

	return mux
}

// ---------- helpers ----------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func readBody(r *http.Request, v any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	return dec.Decode(v)
}

func pathID(r *http.Request) (int64, error) {
	return strconv.ParseInt(r.PathValue("id"), 10, 64)
}

// auth resolves the panel or client account bearer token.
func (s *Server) auth(handler func(http.ResponseWriter, *http.Request, *store.User)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u := s.userOf(r)
		if u == nil {
			writeErr(w, 401, "unauthorized")
			return
		}
		handler(w, r, u)
	}
}

// admin requires an enabled admin.
func (s *Server) admin(handler func(http.ResponseWriter, *http.Request, *store.User)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u := s.userOf(r)
		if u == nil {
			writeErr(w, 401, "unauthorized")
			return
		}
		if u.Role != "admin" || u.Disabled {
			writeErr(w, 403, "admin only")
			return
		}
		handler(w, r, u)
	}
}

func (s *Server) userOf(r *http.Request) *store.User {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		return nil
	}
	tok := strings.TrimPrefix(h, "Bearer ")
	s.mu.Lock()
	pl, ok := s.panel[tok]
	s.mu.Unlock()
	if !ok || time.Now().After(pl.expires) {
		return nil
	}
	u, err := s.db.UserByID(pl.userID)
	if err != nil || u == nil || u.Disabled {
		return nil
	}
	return u
}

// ---------- auth handlers ----------

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if err := readBody(r, &req); err != nil || req.Name == "" {
		writeErr(w, 400, "bad request")
		return
	}
	u, err := s.db.UserByName(req.Name)
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	if u == nil || u.Disabled || bcrypt.CompareHashAndPassword([]byte(u.PasswordHash()), []byte(req.Password)) != nil {
		s.db.Audit(0, "login.fail", req.Name, nil)
		writeErr(w, 401, "invalid credentials")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	tok := token.NewRandom("poca_", 32)
	s.mu.Lock()
	s.panel[tok] = &panelLogin{userID: u.ID, expires: time.Now().Add(token.PanelTokenExpiry)}
	s.mu.Unlock()
	s.db.Audit(u.ID, "login", u.Name, nil)
	writeJSON(w, 200, map[string]any{
		"token":      tok,
		"expires_at": time.Now().Add(token.PanelTokenExpiry).Unix(),
		"user":       map[string]any{"id": u.ID, "name": u.Name, "role": u.Role, "group_id": u.GroupID},
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request, u *store.User) {
	h := r.Header.Get("Authorization")
	tok := strings.TrimPrefix(h, "Bearer ")
	s.mu.Lock()
	delete(s.panel, tok)
	s.mu.Unlock()
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

func (s *Server) handleMe(w http.ResponseWriter, _ *http.Request, u *store.User) {
	writeJSON(w, 200, map[string]any{
		"id": u.ID, "name": u.Name, "role": u.Role, "group_id": u.GroupID,
		"group_name": u.GroupName, "disabled": u.Disabled,
	})
}

func (s *Server) handleMeta(w http.ResponseWriter, _ *http.Request) {
	keys := make([]caps.Key, len(caps.Registry))
	copy(keys, caps.Registry)
	writeJSON(w, 200, map[string]any{
		"version":  Version,
		"cap_keys": keys,
		"turn": map[string]any{
			"enabled": s.turnCfg.Port != 0,
			"port":    s.turnCfg.Port,
			"realm":   s.turnCfg.Realm,
		},
		"online_devices": s.reg.OnlineCount(),
	})
}

// ---------- users ----------

func (s *Server) handleUsersList(w http.ResponseWriter, _ *http.Request, _ *store.User) {
	us, err := s.db.Users()
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	writeJSON(w, 200, us)
}

func (s *Server) handleUserCreate(w http.ResponseWriter, r *http.Request, actor *store.User) {
	var req struct {
		Name     string `json:"name"`
		Password string `json:"password"`
		Role     string `json:"role"`
		GroupID  *int64 `json:"group_id"`
	}
	if err := readBody(r, &req); err != nil || req.Name == "" || req.Password == "" {
		writeErr(w, 400, "name and password required")
		return
	}
	if req.Role == "" {
		req.Role = "member"
	}
	if req.Role != "member" && req.Role != "admin" {
		writeErr(w, 400, "role must be member|admin")
		return
	}
	if req.GroupID != nil && *req.GroupID > 0 {
		if ok, _ := s.db.GroupExists(*req.GroupID); !ok {
			writeErr(w, 400, "group not found")
			return
		}
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	id, err := s.db.CreateUser(req.Name, string(hash), req.Role, req.GroupID)
	if err != nil {
		writeErr(w, 409, "user exists or db error")
		return
	}
	s.db.Audit(actor.ID, "user.create", req.Name, map[string]any{"role": req.Role, "group_id": req.GroupID})
	writeJSON(w, 201, map[string]any{"id": id, "name": req.Name, "role": req.Role})
}

func (s *Server) handleUserPatch(w http.ResponseWriter, r *http.Request, actor *store.User) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, 400, "bad id")
		return
	}
	var req struct {
		Role     *string `json:"role"`
		GroupID  *int64  `json:"group_id"`
		Disabled *bool   `json:"disabled"`
		Password *string `json:"password"`
	}
	if err := readBody(r, &req); err != nil {
		writeErr(w, 400, "bad request")
		return
	}
	if req.Role != nil && *req.Role != "member" && *req.Role != "admin" {
		writeErr(w, 400, "role must be member|admin")
		return
	}
	// last-admin protection evaluated BEFORE applying a demote/disable
	target, _ := s.db.UserByID(id)
	if target == nil {
		writeErr(w, 404, "user not found")
		return
	}
	demotesAdmin := target.Role == "admin" &&
		((req.Role != nil && *req.Role != "admin") ||
			(req.Disabled != nil && *req.Disabled))
	if demotesAdmin {
		if n, _ := s.db.CountAdmins(); n < 2 {
			writeErr(w, 409, "cannot demote/disable the last admin")
			return
		}
	}
	var newHash *string
	if req.Password != nil && *req.Password != "" {
		h, err := bcrypt.GenerateFromPassword([]byte(*req.Password), bcrypt.DefaultCost)
		if err != nil {
			writeErr(w, 500, "internal")
			return
		}
		hs := string(h)
		newHash = &hs
	}
	if err := s.db.PatchUser(id, req.Role, req.GroupID, req.Disabled, newHash); err != nil {
		writeErr(w, 500, "internal")
		return
	}
	s.db.Audit(actor.ID, "user.patch", fmt.Sprintf("id=%d", id), store.UserChangeAudit{
		Role: req.Role, GroupID: req.GroupID, Disabled: req.Disabled, PasswordChanged: newHash != nil,
	})
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

func (s *Server) handleUserDelete(w http.ResponseWriter, r *http.Request, actor *store.User) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, 400, "bad id")
		return
	}
	if id == actor.ID {
		writeErr(w, 400, "cannot delete yourself")
		return
	}
	target, _ := s.db.UserByID(id)
	if target == nil {
		writeErr(w, 404, "user not found")
		return
	}
	if target.Role == "admin" {
		if n, _ := s.db.CountAdmins(); n < 2 {
			writeErr(w, 409, "cannot delete the last admin")
			return
		}
	}
	if err := s.db.DeleteUser(id); err != nil {
		writeErr(w, 500, "internal")
		return
	}
	s.db.Audit(actor.ID, "user.delete", target.Name, nil)
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

// ---------- groups ----------

func (s *Server) handleGroupsList(w http.ResponseWriter, _ *http.Request, _ *store.User) {
	gs, err := s.db.Groups()
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	if gs == nil {
		gs = []store.Group{}
	}
	writeJSON(w, 200, gs)
}

func (s *Server) handleGroupCreate(w http.ResponseWriter, r *http.Request, actor *store.User) {
	var req struct {
		Name     string `json:"name"`
		ParentID *int64 `json:"parent_id"`
	}
	if err := readBody(r, &req); err != nil || req.Name == "" {
		writeErr(w, 400, "name required")
		return
	}
	id, err := s.db.CreateGroup(req.Name, req.ParentID)
	if err != nil {
		writeErr(w, 409, "group exists or db error")
		return
	}
	s.db.Audit(actor.ID, "group.create", req.Name, map[string]any{"id": id})
	writeJSON(w, 201, map[string]any{"id": id, "name": req.Name})
}

func (s *Server) handleGroupPatch(w http.ResponseWriter, r *http.Request, actor *store.User) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, 400, "bad id")
		return
	}
	var req struct {
		Name     *string `json:"name"`
		ParentID *int64  `json:"parent_id"`
	}
	if err := readBody(r, &req); err != nil {
		writeErr(w, 400, "bad request")
		return
	}
	if err := s.db.PatchGroup(id, req.Name, req.ParentID); err != nil {
		writeErr(w, 500, "internal")
		return
	}
	s.db.Audit(actor.ID, "group.patch", fmt.Sprintf("id=%d", id), req)
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

func (s *Server) handleGroupDelete(w http.ResponseWriter, r *http.Request, actor *store.User) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, 400, "bad id")
		return
	}
	if err := s.db.DeleteGroup(id); err != nil {
		writeErr(w, 500, "internal")
		return
	}
	s.db.Audit(actor.ID, "group.delete", fmt.Sprintf("id=%d", id), nil)
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

// ---------- devices ----------

func (s *Server) handleDevicesList(w http.ResponseWriter, _ *http.Request, u *store.User) {
	var owner int64
	if u.Role != "admin" {
		owner = u.ID
	}
	s.listDevices(w, owner)
}

func (s *Server) listDevices(w http.ResponseWriter, owner int64) {
	ds, err := s.db.Devices(owner)
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	for _, d := range ds {
		d.Online = s.reg.Online(d.ID)
	}
	if ds == nil {
		ds = []*store.Device{}
	}
	writeJSON(w, 200, ds)
}

func (s *Server) handleDeviceCreate(w http.ResponseWriter, r *http.Request, actor *store.User) {
	var req struct {
		Name        string `json:"name"`
		Platform    string `json:"platform"`
		OwnerUserID int64  `json:"owner_user_id"`
	}
	if err := readBody(r, &req); err != nil || req.Name == "" {
		writeErr(w, 400, "name required")
		return
	}
	if req.OwnerUserID <= 0 {
		req.OwnerUserID = actor.ID
	}
	if _, err := s.db.UserByID(req.OwnerUserID); err != nil {
		writeErr(w, 500, "internal")
		return
	}
	devToken := token.NewRandom("pocad_", 32)
	id, err := s.db.CreateDevice(req.OwnerUserID, req.Name, req.Platform, token.Hash(devToken))
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	s.db.Audit(actor.ID, "device.create", req.Name,
		map[string]any{"id": id, "platform": req.Platform, "owner": req.OwnerUserID})
	writeJSON(w, 201, map[string]any{
		"id": id, "name": req.Name,
		// long-lived device token — shown exactly once; configure it on the host agent:
		"device_token": devToken,
		"ws_url":       "/api/ws?token=" + devToken,
	})
}

func (s *Server) handleDeviceApprove(approve bool) func(http.ResponseWriter, *http.Request, *store.User) {
	return func(w http.ResponseWriter, r *http.Request, actor *store.User) {
		id, err := pathID(r)
		if err != nil {
			writeErr(w, 400, "bad id")
			return
		}
		if err := s.db.SetDeviceApproved(id, approve); err != nil {
			writeErr(w, 500, "internal")
			return
		}
		action := "device.approve"
		if !approve {
			s.reg.Disconnect(id)
			action = "device.revoke"
		}
		s.db.Audit(actor.ID, action, fmt.Sprintf("id=%d", id), nil)
		writeJSON(w, 200, map[string]any{"id": id, "approved": approve})
	}
}

func (s *Server) handleDeviceDelete(w http.ResponseWriter, r *http.Request, actor *store.User) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, 400, "bad id")
		return
	}
	d, _ := s.db.DeviceByID(id)
	if d == nil {
		writeErr(w, 404, "device not found")
		return
	}
	if actor.Role != "admin" && d.OwnerUserID != actor.ID {
		writeErr(w, 403, "not your device")
		return
	}
	if err := s.db.DeleteDevice(id); err != nil {
		writeErr(w, 500, "internal")
		return
	}
	s.reg.Disconnect(id)
	s.db.Audit(actor.ID, "device.delete", d.Name, map[string]any{"id": id})
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

// ---------- capabilities ----------

func (s *Server) handleCapsMatrix(w http.ResponseWriter, r *http.Request, u *store.User) {
	kind := r.URL.Query().Get("kind")
	idStr := r.URL.Query().Get("id")
	if kind == "" || idStr == "" {
		// default: the calling user's own view
		kind, idStr = "user", strconv.FormatInt(u.ID, 10)
	}
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || (kind != "user" && kind != "group" && kind != "device") {
		writeErr(w, 400, "kind must be user|group|device")
		return
	}
	if u.Role != "admin" {
		visible := (kind == "user" && id == u.ID) || (kind == "group" && u.GroupID != nil && id == *u.GroupID)
		if kind == "device" {
			owner, _, _, err := s.db.DeviceOwner(id)
			if err != nil {
				writeErr(w, 500, "internal")
				return
			}
			visible = owner == u.ID
		}
		if !visible {
			writeErr(w, 404, "subject not found")
			return
		}
	}
	dev, grp, usr, found, err := s.loadLayers(kind, id)
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	if !found {
		writeErr(w, 404, "subject not found")
		return
	}
	entries, _ := caps.Evaluate(dev, grp, usr)
	if entries == nil {
		entries = []caps.Entry{}
	}
	writeJSON(w, 200, map[string]any{
		"subject_kind": kind,
		"subject_id":   id,
		"entries":      entries,
	})
}

// loadLayers resolves the three override layers for a subject and reports
// whether the subject itself exists (independent of any override records).
func (s *Server) loadLayers(kind string, id int64) (caps.OverrideLayer, caps.OverrideLayer, caps.OverrideLayer, bool, error) {
	// figures out the subject chain: device → owner user → its group
	var devID, userID, groupID *int64
	switch kind {
	case "device":
		owner, grp, _, err := s.db.DeviceOwner(id)
		if err != nil {
			return nil, nil, nil, false, err
		}
		if owner == 0 {
			return nil, nil, nil, false, nil
		}
		devID = &id
		userID = &owner
		groupID = grp
	case "user":
		u, err := s.db.UserByID(id)
		if err != nil {
			return nil, nil, nil, false, err
		}
		if u == nil {
			return nil, nil, nil, false, nil
		}
		userID = &id
		groupID = u.GroupID
	case "group":
		ok, err := s.db.GroupExists(id)
		if err != nil {
			return nil, nil, nil, false, err
		}
		if !ok {
			return nil, nil, nil, false, nil
		}
		groupID = &id
	default:
		return nil, nil, nil, false, nil
	}
	dev, grp, usr, err := s.layersFor(devID, userID, groupID)
	if err != nil {
		return nil, nil, nil, false, err
	}
	return dev, grp, usr, true, nil
}

func (s *Server) layersFor(devID, userID, groupID *int64) (caps.OverrideLayer, caps.OverrideLayer, caps.OverrideLayer, error) {
	var dev, grp, usr caps.OverrideLayer
	if devID != nil {
		rows, err := s.db.Overrides("device", *devID)
		if err != nil {
			return nil, nil, nil, err
		}
		dev = layerOf(rows)
	}
	if groupID != nil {
		rows, err := s.db.Overrides("group", *groupID)
		if err != nil {
			return nil, nil, nil, err
		}
		grp = layerOf(rows)
	}
	if userID != nil {
		rows, err := s.db.Overrides("user", *userID)
		if err != nil {
			return nil, nil, nil, err
		}
		usr = layerOf(rows)
	}
	return dev, grp, usr, nil
}

func layerOf(rows []store.OverrideRow) caps.OverrideLayer {
	if len(rows) == 0 {
		return nil
	}
	l := make(caps.OverrideLayer, len(rows))
	for _, o := range rows {
		l[o.CapKey] = o.Allow
	}
	return l
}

func (s *Server) handleCapSet(w http.ResponseWriter, r *http.Request, actor *store.User) {
	kind := r.PathValue("kind")
	id, err := pathID(r)
	if err != nil {
		writeErr(w, 400, "bad id")
		return
	}
	capKey := r.PathValue("capKey")
	if kind != "user" && kind != "group" && kind != "device" {
		writeErr(w, 400, "kind must be user|group|device")
		return
	}
	if !caps.Valid(capKey) {
		writeErr(w, 400, "unknown capability key")
		return
	}
	var req struct {
		Allow *bool  `json:"allow"` // nil → clear (back to default all-open)
		Note  string `json:"note"`
	}
	if err := readBody(r, &req); err != nil {
		writeErr(w, 400, "bad request")
		return
	}
	if req.Allow == nil {
		if err := s.db.ClearOverride(kind, id, capKey); err != nil {
			writeErr(w, 500, "internal")
			return
		}
		s.db.Audit(actor.ID, "cap.clear", fmt.Sprintf("%s=%d %s", kind, id, capKey), nil)
		writeJSON(w, 200, map[string]string{"status": "cleared", "state": caps.StateDefault})
		return
	}
	if err := s.db.SetOverride(kind, id, capKey, *req.Allow, actor.ID, req.Note); err != nil {
		writeErr(w, 500, "internal")
		return
	}
	state := caps.StateAllow
	if !*req.Allow {
		state = caps.StateDeny
	}
	s.db.Audit(actor.ID, "cap.set", fmt.Sprintf("%s=%d %s", kind, id, capKey),
		map[string]any{"allow": *req.Allow, "note": req.Note})
	writeJSON(w, 200, map[string]string{"status": "ok", "state": state})
}

// ---------- audit / sessions ----------

func (s *Server) handleAudit(w http.ResponseWriter, r *http.Request, _ *store.User) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	rows, err := s.db.AuditList(limit)
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	if rows == nil {
		rows = []store.AuditRow{}
	}
	writeJSON(w, 200, rows)
}

func (s *Server) handleSessionsActive(w http.ResponseWriter, _ *http.Request, _ *store.User) {
	ss, err := s.db.ActiveSessions()
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	if ss == nil {
		ss = []store.Session{}
	}
	writeJSON(w, 200, ss)
}

// ---------- control session ----------

func (s *Server) handleSessionRequest(w http.ResponseWriter, r *http.Request, u *store.User) {
	var req struct {
		Transport        string `json:"transport"` // omitted for LAN and legacy clients
		HostDeviceID     int64  `json:"host_device_id"`
		ClientCertSHA256 string `json:"client_cert_sha256"`
		ClientDeviceID   *int64 `json:"client_device_id"`
	}
	if err := readBody(r, &req); err != nil || req.HostDeviceID <= 0 {
		writeErr(w, 400, "host_device_id required")
		return
	}
	host, err := s.db.DeviceByID(req.HostDeviceID)
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	if host == nil || host.OwnerUserID != u.ID {
		writeErr(w, 404, "host not found")
		return
	}
	if !host.Approved {
		writeErr(w, 403, "host not approved")
		return
	}
	if req.ClientDeviceID != nil {
		client, err := s.db.DeviceByID(*req.ClientDeviceID)
		if err != nil {
			writeErr(w, 500, "internal")
			return
		}
		if client == nil || client.OwnerUserID != u.ID || !client.Approved {
			writeErr(w, 404, "client device not found")
			return
		}
	}
	if !s.reg.Online(host.ID) {
		writeErr(w, 409, "host offline")
		return
	}

	var advertised struct {
		P2P        string `json:"account_p2p"`
		ServerCert string `json:"server_cert_der"`
		HTTPSPort  int    `json:"https_port"`
	}
	_ = json.Unmarshal(host.Capabilities, &advertised)
	account := req.ClientCertSHA256 != "" || advertised.ServerCert != ""
	if account {
		if advertised.ServerCert == "" || advertised.HTTPSPort < 1 || advertised.HTTPSPort > 65535 {
			writeErr(w, 409, "host does not support account sessions")
			return
		}
		digest, err := hex.DecodeString(req.ClientCertSHA256)
		if err != nil || len(digest) != 32 {
			writeErr(w, 400, "client certificate SHA-256 required")
			return
		}
		req.ClientCertSHA256 = hex.EncodeToString(digest)
	}
	dev, grp, usr, found, err := s.loadLayers("device", host.ID)
	if err != nil || !found {
		writeErr(w, 500, "internal")
		return
	}
	_, scope := caps.Evaluate(dev, grp, usr)
	if account {
		scope["use_turn_relay"] = false
	}

	canP2P := account && advertised.P2P == wire.Protocol && s.reg.P2PPort() != 0
	var route *rendezvous.Route
	if req.Transport != "" {
		if !canP2P || req.Transport != wire.Protocol {
			writeErr(w, 409, "requested direct transport unavailable")
			return
		}
		c, h, e := wire.Pair(s.reg.P2PPort())
		if e != nil {
			writeErr(w, 500, "internal")
			return
		}
		// Optional broker relay (operator flag + per-device capability) and the
		// local mapping probe ports. Both are per-session; neither changes the
		// rendezvous, the TLS pin or the ticket lifetime.
		relay := s.reg.P2PRelay() && scope["use_p2p_relay"]
		probes := s.reg.P2PProbePorts()
		for _, g := range []*wire.Grant{&c, &h} {
			g.Relay = relay
			if len(probes) > 0 {
				g.Probes = append([]int(nil), probes...)
			}
		}
		route = &rendezvous.Route{Client: c, Host: h}
	}
	tok := token.NewRandom("pocas_", 32)
	scopeJSON, _ := json.Marshal(scope)
	sid, expires, err := s.db.CreateSession(u.ID, req.ClientDeviceID, host.ID, string(scopeJSON), token.Hash(tok), SessionTTL)
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}

	// push to host over WS; the host gates features by scope
	grant := map[string]any{
		"type":       "session",
		"session_id": sid,
		"token":      tok,
		"scope":      scope,
		"user":       map[string]any{"id": u.ID, "name": u.Name},
		"expires_at": expires,
	}
	var pushed bool
	if account {
		grant["client_cert_sha256"] = req.ClientCertSHA256
		if route != nil {
			route.Expires = time.Unix(expires, 0)
			grant["p2p"] = route.Host
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		pushed = s.reg.DeliverSession(ctx, host.ID, sid, grant, route)
	} else {
		pushed = s.reg.PushToHost(host.ID, grant)
	}
	if !pushed {
		s.db.EndSession(sid, "host not ready")
		writeErr(w, 409, "host did not accept session")
		return
	}
	// Removal/revocation can race the agent acknowledgement. Do not return a
	// seemingly successful grant which is no longer authorized at the server.
	if active, err := s.db.SessionByToken(token.Hash(tok)); err != nil || active == nil {
		writeErr(w, 409, "session no longer authorized")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	resp := map[string]any{
		"session_id":  sid,
		"token":       tok,
		"scope":       scope,
		"host":        map[string]any{"id": host.ID, "name": host.Name},
		"candidates":  json.RawMessage(host.Candidates),
		"expires_at":  expires,
		"host_pushed": pushed,
	}
	if account {
		resp["server_cert_der"] = advertised.ServerCert
		resp["https_port"] = advertised.HTTPSPort
		if canP2P {
			resp["account_p2p"] = wire.Protocol
		}
		if route != nil {
			resp["p2p"] = route.Client
		}
	}
	if s.turnCfg.Port != 0 && scope["use_turn_relay"] {
		cred := turn.Issue(s.turnCfg.Secret, SessionTTL)
		resp["turn"] = map[string]any{
			"server":   fmt.Sprintf("%s:%d", s.turnCfg.PublicIP, s.turnCfg.Port),
			"username": cred.Username,
			"password": cred.Password,
			"expires":  cred.Expires,
		}
	}
	s.db.Audit(u.ID, "session.request", host.Name,
		map[string]any{"session_id": sid, "host": host.ID, "pushed": pushed, "p2p_requested": route != nil})
	writeJSON(w, 201, resp)
}

// BootstrapAdmin creates the initial admin when none exists.
func (s *Server) BootstrapAdmin(name, password string) error {
	n, err := s.db.CountAdmins()
	if err != nil {
		return err
	}
	if n > 0 {
		return errors.New("admin already exists")
	}
	if name == "" || password == "" {
		return errors.New("bootstrap requires name:password")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	if _, err := s.db.CreateUser(name, string(hash), "admin", nil); err != nil {
		return err
	}
	s.db.Audit(0, "bootstrap.admin", name, nil)
	return nil
}
