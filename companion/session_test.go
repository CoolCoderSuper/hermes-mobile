package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func socketPair(t *testing.T) (server, client *websocket.Conn) {
	t.Helper()
	upgraded := make(chan *websocket.Conn, 1)
	httpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var upgrader websocket.Upgrader
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		upgraded <- ws
	}))
	defer httpServer.Close()
	client, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(httpServer.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	server = <-upgraded
	t.Cleanup(func() { server.Close(); client.Close() })
	return server, client
}

func TestPhoneWatchdog(t *testing.T) {
	phone, handset := socketPair(t)
	local, gateway := socketPair(t)
	s := &session{phone: phone, local: local}
	ticks := make(chan time.Time)
	done := make(chan struct{})
	// A ping after our pong lets the test wait until the server has processed
	// both frames, without relying on sleeps.
	received := make(chan struct{}, 1)
	phone.SetPingHandler(func(string) error {
		received <- struct{}{}
		return nil
	})
	go func() {
		s.forward(ticks)
		s.close()
		close(done)
	}()
	timeout := time.After(5 * time.Second)
	tick := func() {
		t.Helper()
		select {
		case ticks <- time.Now():
		case <-done:
			t.Fatal("disconnected a responsive phone")
		case <-timeout:
			t.Fatal("watchdog stalled")
		}
	}
	// Respond to the first two probes, then simulate a lost phone.
	pings := 0
	handset.SetPingHandler(func(string) error {
		pings++
		if pings > 2 {
			return nil
		}
		deadline := time.Now().Add(time.Second)
		if err := handset.WriteControl(websocket.PongMessage, nil, deadline); err != nil {
			return err
		}
		return handset.WriteControl(websocket.PingMessage, nil, deadline)
	})
	go handset.ReadMessage()
	for range 2 {
		tick()
		select {
		case <-received:
		case <-timeout:
			t.Fatal("phone did not receive the heartbeat")
		}
		tick()
	}
	for range 4 {
		tick()
	}
	select {
	case <-done:
	case <-timeout:
		t.Fatal("lost phone kept the session open")
	}
	gateway.SetReadDeadline(time.Now().Add(time.Second))
	if _, _, err := gateway.ReadMessage(); err == nil || strings.Contains(err.Error(), "timeout") {
		t.Fatal("gateway connection remained open")
	}
}

func TestUploadCountsAsPhoneActivity(t *testing.T) {
	var active atomic.Bool
	reader := phoneReader{strings.NewReader("still uploading"), &active}
	for range 6 {
		if _, err := reader.Read(make([]byte, 1)); err != nil || !active.Swap(false) {
			t.Fatal("partial message did not count as phone activity")
		}
	}
}
