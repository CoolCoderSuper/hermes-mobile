package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func setup(t *testing.T) (*devices, string) {
	t.Helper()
	d, err := loadDevices(filepath.Join(t.TempDir(), "devices.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err = d.issue("https://example.org"); err != nil {
		t.Fatal(err)
	}
	return d, d.invite.secret
}

func TestPairOnce(t *testing.T) {
	d, code := setup(t)
	if strings.Contains(d.invite.text, "deployment") {
		t.Fatal("deployment credential in QR")
	}
	var count atomic.Int32
	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			key, err := d.pair(code, "Android", "deployment")
			if err != nil {
				t.Error(err)
			}
			if key != "" {
				count.Add(1)
			}
		})
	}
	wg.Wait()
	if count.Load() != 1 {
		t.Fatal("code must work exactly once")
	}
}

func TestInvalidCodes(t *testing.T) {
	d, first := setup(t)
	d.issue("https://example.org")
	for _, code := range []string{first, "", "deployment"} {
		if key, _ := d.pair(code, "Android", "deployment"); key != "" {
			t.Fatal("accepted invalid code")
		}
	}
	d.invite.expires = time.Now()
	if key, _ := d.pair(d.invite.secret, "Android", "deployment"); key != "" {
		t.Fatal("accepted expired code")
	}
}

func TestPairPersistence(t *testing.T) {
	d, code := setup(t)
	key, err := d.pair(code, "Android", "deployment")
	if err != nil || key == "" {
		t.Fatal("pairing failed")
	}
	data, err := os.ReadFile(d.path)
	if err != nil || bytes.Contains(data, []byte(key)) || bytes.Contains(data, []byte("deployment")) {
		t.Fatal("invalid on-disk credential storage")
	}
	restored, err := loadDevices(d.path)
	if err != nil || restored.authenticate(key, "deployment") == "" || restored.authenticate(key, "rotated") != "" {
		t.Fatal("wrong credential after restart")
	}
	if err = restored.revoke(restored.records[0].ID); err != nil {
		t.Fatal(err)
	}
	after, err := loadDevices(d.path)
	if err != nil || after.authenticate(key, "deployment") != "" {
		t.Fatal("revoked device authenticated")
	}
}

func TestCorruptDevicesStayUntouched(t *testing.T) {
	path := filepath.Join(t.TempDir(), "devices.json")
	for _, data := range []string{
		"[", "null", "[{}]",
		`[{"id":"device","name":"Android","paired":1,"verifier":"bad"}]`,
	} {
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadDevices(path); err == nil || !strings.Contains(err.Error(), path) {
			t.Fatal("corrupt data was accepted or the error omitted the affected path")
		}
		if after, err := os.ReadFile(path); err != nil || string(after) != data {
			t.Fatal("corrupt data overwritten")
		}
	}
}

func TestGatewayFlow(t *testing.T) {
	d, code := setup(t)
	var upstream *httptest.Server
	upstream = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.RequestURI {
		case ticketPath:
			if r.Header.Get("Authorization") != "Bearer deployment" || r.Header.Get("Cookie") != "" {
				t.Error("incorrect gateway credentials")
			}
			io.WriteString(w, `{"ticket":"local-ticket"}`)
		case "/api/ws":
			if r.Header.Get("Origin") != upstream.URL || !strings.Contains(r.Header.Get("Sec-WebSocket-Protocol"), ticketPrefix+"local-ticket") {
				t.Error("invalid upgrade")
			}
			u := websocket.Upgrader{Subprotocols: []string{protocol}}
			ws, err := u.Upgrade(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer ws.Close()
			kind, data, err := ws.ReadMessage()
			if err == nil {
				ws.WriteMessage(kind, data)
			}
			ws.ReadMessage()
		default:
			t.Error("unexpected upstream request")
		}
	}))
	defer upstream.Close()
	app := &App{phones: d, local: gateway{upstream.URL, "deployment"}}
	server := httptest.NewServer(app)
	defer server.Close()
	post := func(path, auth string, status int) map[string]string {
		t.Helper()
		r, _ := http.NewRequest("POST", server.URL+path, nil)
		r.Header.Set("Authorization", "Bearer "+auth)
		r.Header.Set("Cookie", "never-forward")
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != status {
			t.Fatalf("%s returned %d, expected %d", path, res.StatusCode, status)
		}
		var result map[string]string
		if status == 200 {
			if err = json.NewDecoder(res.Body).Decode(&result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
	post("/api/status", code, 404)
	post(ticketPath, "deployment", 401)
	post(ticketPath, code, 401)
	key := post("/pair", code, 200)["token"]
	post("/pair", code, 401)
	ticket := post(ticketPath, key, 200)["ticket"]
	if ticket == "local-ticket" {
		t.Fatal("returned upstream ticket")
	}
	dialer := websocket.Dialer{Subprotocols: []string{protocol, ticketPrefix + ticket}}
	url := "ws" + strings.TrimPrefix(server.URL, "http") + "/api/ws"
	ws, _, err := dialer.Dial(url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	ws.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, res, err := dialer.Dial(url, nil); err == nil || res.StatusCode != 401 {
		t.Fatal("ticket reuse")
	}
	ws.WriteMessage(websocket.TextMessage, []byte("hello"))
	_, data, err := ws.ReadMessage()
	if err != nil || string(data) != "hello" {
		t.Fatal("WebSocket forwarding failed")
	}
	if err = d.revoke(d.records[0].ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ws.ReadMessage(); err == nil || strings.Contains(err.Error(), "timeout") {
		t.Fatal("revocation did not disconnect the socket")
	}
	post(ticketPath, key, 401)

	// Rotate during the next session, with a second ticket still outstanding.
	app.setRelay("https://example.org", "")
	app.NewCode()
	key = post("/pair", d.invite.secret, 200)["token"]
	old := app.current()
	owner := d.authenticate(key, old.token)
	dialer.Subprotocols[1] = ticketPrefix + post(ticketPath, key, 200)["ticket"]
	ws, _, err = dialer.Dial(url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	ws.SetReadDeadline(time.Now().Add(3 * time.Second))
	dialer.Subprotocols[1] = ticketPrefix + post(ticketPath, key, 200)["ticket"]
	app.setGateway(old, "Gateway timed out")
	post(ticketPath, key, 503)
	ws.WriteMessage(websocket.TextMessage, []byte("still here"))
	if _, msg, err := ws.ReadMessage(); err != nil || string(msg) != "still here" {
		t.Fatal("failed health check interrupted an existing session", err)
	}
	app.setGateway(gateway{upstream.URL, "rotated"}, "")
	if _, _, err := ws.ReadMessage(); err == nil || strings.Contains(err.Error(), "timeout") {
		t.Fatal("rotation did not disconnect the socket")
	}
	if _, res, err := dialer.Dial(url, nil); err == nil || res.StatusCode != 401 {
		t.Fatal("accepted a ticket from the previous gateway")
	}
	if _, status := app.issueTicket(old, owner, "late"); status != 401 {
		t.Fatal("issued a ticket for a stale request")
	}
	if app.registerSession(old, owner, &session{}) {
		t.Fatal("registered a stale WebSocket after rotation")
	}
	post(ticketPath, key, 401)
}

func TestInvitationFollowsGatewayAvailability(t *testing.T) {
	d, code := setup(t)
	g := gateway{token: "deployment"}
	app := &App{phones: d, local: g, tunnel: "https://example.org"}
	app.setGateway(g, "Gateway timed out")
	if state := app.State(); state.Gateway || state.QR != nil {
		t.Fatal("offline gateway still offers pairing")
	}
	app.setGateway(g, "")
	if app.State().QR == nil || d.invite.secret == code {
		t.Fatal("expected a fresh invitation after reconnecting")
	}
	app.setRelay("", "Reconnecting")
	app.hide()
	app.setRelay("https://example.org", "")
	if app.State().QR != nil {
		t.Fatal("reconnecting reopened a hidden invitation")
	}
}
