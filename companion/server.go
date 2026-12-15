package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

const (
	protocol     = "hermes-gateway-v1"
	ticketPrefix = "hermes-gateway-ticket."
)

// Only explicitly supported requests cross the tunnel. No HTTP headers from
// the phone are forwarded to the local Webapp.
func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
		w.WriteHeader(400)
		return
	}
	if r.Method == "GET" && r.RequestURI == "/api/ws" {
		a.socket(w, r)
		return
	}
	read := r.Method == "GET" && (r.URL.Path == "/mobile/sidebar" || r.URL.Path == "/mobile/delivery")
	if !read && (r.Method != "POST" || (r.RequestURI != "/pair" && r.RequestURI != ticketPath)) {
		http.NotFound(w, r)
		return
	}
	auth, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(auth) != 43 {
		w.WriteHeader(401)
		return
	}
	g := a.current()
	if g.token == "" {
		w.WriteHeader(503)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if r.RequestURI == "/pair" {
		name := "Android"
		if r.Header.Get("X-Hermes-Platform") == "ios" {
			name = "iPhone or iPad"
		}
		key, err := a.phones.pair(auth, name, g.token)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if key == "" {
			w.WriteHeader(401)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"token": key})
		return
	}
	owner := a.phones.authenticate(auth, g.token)
	if owner == "" {
		w.WriteHeader(401)
		return
	}
	if read {
		a.readMobile(w, r, g, owner)
		return
	}
	ticket, err := g.ticket(r.Context())
	if err != nil {
		w.WriteHeader(502)
		return
	}
	key, status := a.issueTicket(g, owner, ticket)
	if status != http.StatusOK {
		w.WriteHeader(status)
		return
	}
	json.NewEncoder(w).Encode(map[string]string{"ticket": key})
}

// The gateway or paired device may have changed during the local HTTP call.
func (a *App) issueTicket(g gateway, owner, upstream string) (string, int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if g != a.local {
		return "", http.StatusUnauthorized
	}
	return a.phones.issueTicket(owner, upstream)
}

type session struct{ phone, local *websocket.Conn }

func (s *session) close() {
	s.phone.Close()
	s.local.Close()
}

func (a *App) registerSession(g gateway, owner string, s *session) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return g == a.local && a.phones.register(owner, s)
}

func (a *App) socket(w http.ResponseWriter, r *http.Request) {
	protocols := websocket.Subprotocols(r)
	if !websocket.IsWebSocketUpgrade(r) || len(protocols) != 2 || protocols[0] != protocol || !strings.HasPrefix(protocols[1], ticketPrefix) {
		w.WriteHeader(400)
		return
	}
	key := strings.TrimPrefix(protocols[1], ticketPrefix)
	g := a.current()
	if g.token == "" {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	ticket, ok := a.phones.takeTicket(key)
	if !ok {
		w.WriteHeader(401)
		return
	}

	dialer := websocket.Dialer{HandshakeTimeout: 8 * time.Second, Subprotocols: []string{protocol, ticketPrefix + ticket.upstream}}
	local, _, err := dialer.DialContext(r.Context(), "ws"+strings.TrimPrefix(g.origin, "http")+"/api/ws", http.Header{"Origin": {g.origin}})
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer local.Close()
	// Native clients can supply their own Origin. The single-use ticket authorizes the upgrade.
	upgrade := websocket.Upgrader{Subprotocols: []string{protocol}, HandshakeTimeout: 8 * time.Second, CheckOrigin: func(*http.Request) bool { return true }}
	phone, err := upgrade.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer phone.Close()
	s := &session{phone, local}
	if !a.registerSession(g, ticket.owner, s) {
		return
	}
	defer a.phones.unregister(s)
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	s.forward(ticker.C)
}

// Track chunks, not just complete messages. Uploading one attachment can take
// longer than the idle timeout on a mobile connection.
type phoneReader struct {
	io.Reader
	active *atomic.Bool
}

func (r phoneReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	if n > 0 {
		r.active.Store(true)
	}
	return n, err
}

func (s *session) forward(ticks <-chan time.Time) {
	var active atomic.Bool
	s.phone.SetPongHandler(func(string) error {
		active.Store(true)
		return nil
	})
	done := make(chan struct{}, 2)
	go func() {
		relayMessages(s.phone, s.local, nil)
		done <- struct{}{}
	}()
	go func() {
		relayMessages(s.local, s.phone, &active)
		done <- struct{}{}
	}()

	// A native WebSocket pong works even when Android pauses JS timers.
	// Return on the first failed direction so the handler closes both sockets.
	missed := 0
	for {
		select {
		case <-done:
			return
		case <-ticks:
			if active.Swap(false) {
				missed = 0
				continue
			}
			if missed == 3 || s.phone.WriteControl(websocket.PingMessage, nil, time.Now().Add(10*time.Second)) != nil {
				return
			}
			missed++
		}
	}
}

func relayMessages(dst, src *websocket.Conn, active *atomic.Bool) {
	for {
		kind, reader, err := src.NextReader()
		if err != nil {
			return
		}
		if active != nil {
			reader = phoneReader{reader, active}
		}
		writer, err := dst.NextWriter(kind)
		if err != nil {
			return
		}
		if _, err = io.Copy(writer, reader); err != nil {
			return
		}
		if writer.Close() != nil {
			return
		}
	}
}
