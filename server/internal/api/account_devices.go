package api

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/pocaremote/server/internal/store"
	"github.com/pocaremote/server/internal/token"
)

func (s *Server) handleMyDevices(w http.ResponseWriter, _ *http.Request, u *store.User) {
	s.listDevices(w, u.ID)
}

func (s *Server) handleEnrollDevice(w http.ResponseWriter, r *http.Request, u *store.User) {
	var req struct {
		Name     string `json:"name"`
		Platform string `json:"platform"`
	}
	if err := readBody(r, &req); err != nil || strings.TrimSpace(req.Name) == "" || len(req.Name) > 128 || req.Platform != "windows" {
		writeErr(w, 400, "Windows host name and platform required")
		return
	}
	raw := token.NewRandom("pocad_", 32)
	id, err := s.db.CreateDevice(u.ID, strings.TrimSpace(req.Name), req.Platform, token.Hash(raw))
	if err != nil {
		writeErr(w, 500, "could not enroll device")
		return
	}
	s.db.Audit(u.ID, "device.enroll", req.Name, map[string]any{"id": id})
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 201, map[string]any{"id": id, "device_token": raw})
}

func (s *Server) handleRemoveMyDevice(w http.ResponseWriter, r *http.Request, u *store.User) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, 400, "invalid device id")
		return
	}
	d, err := s.db.DeviceByID(id)
	if err != nil {
		writeErr(w, 500, "internal")
		return
	}
	if d == nil || d.OwnerUserID != u.ID {
		writeErr(w, 404, "device not found")
		return
	}
	if err = s.db.DeleteDevice(id); err != nil {
		writeErr(w, 500, "could not remove device")
		return
	}
	s.reg.Disconnect(id)
	s.db.Audit(u.ID, "device.remove", fmt.Sprint(id), nil)
	w.WriteHeader(http.StatusNoContent)
}
