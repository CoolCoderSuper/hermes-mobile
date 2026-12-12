package opentunnel

import (
	"context"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"net"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	maxConnections = 32
	maxPayload     = 32 << 10
)

type StatusFunc func(origin, message string)

// Listener hands TLS connections directly to net/http. There is no TCP port
// on the PC that could bypass the tunnel or receive unrelated local requests.
type Listener struct {
	ctx      context.Context
	cancel   context.CancelFunc
	incoming chan net.Conn
}

func Listen(parent context.Context, status StatusFunc) (*Listener, error) {
	p, err := newProfile()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(parent)
	l := &Listener{ctx: ctx, cancel: cancel, incoming: make(chan net.Conn, maxConnections)}
	go l.run(p, status)
	return l, nil
}

func (l *Listener) Accept() (net.Conn, error) {
	select {
	case c := <-l.incoming:
		return c, nil
	case <-l.ctx.Done():
		return nil, net.ErrClosed
	}
}
func (l *Listener) Close() error   { l.cancel(); return nil }
func (l *Listener) Addr() net.Addr { return &net.TCPAddr{Port: 443} }

func (l *Listener) run(p *profile, status StatusFunc) {
	ctx := l.ctx
	for ctx.Err() == nil {
		err := p.load(ctx)
		if err == nil {
			break
		}
		if errors.Is(err, errIncompleteProfile) {
			status("", "Incomplete OpenTunnel profile. Restore "+p.dir+" or move that folder aside to create a new tunnel and pair again.")
		} else {
			status("", "Could not load the OpenTunnel profile. Check your connection and profile folder. Retrying…")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
	if ctx.Err() != nil {
		return
	}
	go p.renew(ctx)
	delay := 250 * time.Millisecond
	for ctx.Err() == nil {
		err := l.connect(p, func() {
			delay = 250 * time.Millisecond
			status("https://"+p.Hostname, "")
		})
		if ctx.Err() != nil {
			return
		}
		message := "Reconnecting to OpenTunnel…"
		switch {
		case errors.Is(err, errConflict):
			message = "Another connector is using this address. Close it and we'll reconnect."
		case errors.Is(err, errAuth):
			message = "OpenTunnel rejected this profile. Check the tunnel credentials."
			delay = 30 * time.Second
		}
		status("", message)
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay/2 + rand.N(delay/2)):
		}
		delay = min(delay*2, 30*time.Second)
	}
}

var (
	errConflict = errors.New("route conflict")
	errAuth     = errors.New("invalid tunnel token")
)

type control struct {
	Type      string `json:"type"`
	Conn      uint32 `json:"conn"`
	SNI       string `json:"sni,omitempty"`
	Code      string `json:"code,omitempty"`
	Time      int64  `json:"time_sent,omitempty"`
	Heartbeat int64  `json:"heartbeat_ms,omitempty"`
	Idle      int64  `json:"idle_timeout_ms,omitempty"`
}

type bridge struct {
	*Listener
	ws       *websocket.Conn
	profile  *profile
	controls chan control
	data     chan []byte
	done     chan struct{}
	mu       sync.Mutex
	clients  map[uint32]*client
}

func (l *Listener) connect(p *profile, ready func()) error {
	dialer := websocket.Dialer{Subprotocols: []string{"opentunnel"}, HandshakeTimeout: 12 * time.Second}
	address := "wss" + strings.TrimPrefix(p.api, "https") + "/api/tunnel/" + url.PathEscape(p.ID) + "/connect"
	ws, _, err := dialer.DialContext(l.ctx, address, nil)
	if err != nil {
		return err
	}
	defer ws.Close()
	stop := context.AfterFunc(l.ctx, func() { ws.Close() })
	defer stop()
	ws.SetReadLimit(64 << 10)
	ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err = ws.WriteJSON(map[string]any{
		"type": "attach", "token": p.token, "transport": "ws", "routes": []string{"@"},
		"client": map[string]any{"version": "1.0.0", "max_conns": maxConnections},
	}); err != nil {
		return err
	}
	ws.SetReadDeadline(time.Now().Add(15 * time.Second))
	var reply control
	if err = ws.ReadJSON(&reply); err != nil {
		return err
	}
	if reply.Type != "attached" {
		switch reply.Code {
		case "route_conflict":
			return errConflict
		case "bad_token":
			return errAuth
		}
		return errors.New("OpenTunnel did not attach")
	}
	const maxMillis = int64((1<<63 - 1) / time.Millisecond)
	if reply.Heartbeat <= 0 || reply.Heartbeat > maxMillis || reply.Idle <= 0 || reply.Idle > maxMillis {
		return errors.New("invalid heartbeat")
	}
	heartbeat := max(time.Second, time.Duration(reply.Heartbeat)*time.Millisecond)
	idle := max(5*time.Second, time.Duration(reply.Idle)*time.Millisecond)
	b := &bridge{Listener: l, profile: p, ws: ws, controls: make(chan control, 64), data: make(chan []byte), done: make(chan struct{}), clients: make(map[uint32]*client)}
	defer b.close()
	ws.SetReadLimit(maxPayload + 4)
	go b.writeLoop(heartbeat)
	ready()
	for {
		ws.SetReadDeadline(time.Now().Add(idle))
		kind, data, err := ws.ReadMessage()
		if err != nil {
			return err
		}
		switch kind {
		case websocket.BinaryMessage:
			if len(data) < 4 {
				return errors.New("invalid OpenTunnel frame")
			}
			b.receive(binary.BigEndian.Uint32(data), data[4:])
		case websocket.TextMessage:
			var msg control
			if err = json.Unmarshal(data, &msg); err != nil {
				return err
			}
			switch msg.Type {
			case "open":
				b.open(msg)
			case "ping":
				b.send(control{Type: "pong", Time: msg.Time})
			case "reset":
				b.reset(msg.Conn, "")
			case "end":
				b.receive(msg.Conn, nil)
			case "drain":
				return nil
			}
		}
	}
}

// Never let one blocked visitor stall the bridge reader or its heartbeats.
func (b *bridge) send(msg control) {
	select {
	case b.controls <- msg:
	default:
		b.ws.Close()
	}
}

func (b *bridge) writeLoop(period time.Duration) {
	defer b.ws.Close()
	timer := time.NewTicker(period)
	defer timer.Stop()
	for {
		var msg control
		var data []byte
		select {
		case <-b.done:
			return
		case msg = <-b.controls:
		default:
			select {
			case <-b.done:
				return
			case msg = <-b.controls:
			case <-timer.C:
				msg = control{Type: "ping", Time: time.Now().UnixMilli()}
			case data = <-b.data:
			}
		}
		b.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if data != nil {
			if b.ws.WriteMessage(websocket.BinaryMessage, data) != nil {
				return
			}
		} else if b.ws.WriteJSON(msg) != nil {
			return
		}
	}
}

func (b *bridge) close() {
	close(b.done)
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, c := range b.clients {
		c.pipe.Close()
	}
}

type client struct {
	id       uint32
	pipe     stream
	incoming chan []byte
	done     chan struct{}
}

// OpenTunnel's "end" closes only the sender's half. A single net.Pipe
// closes both directions and can discard the response to the last request.
type stream struct {
	net.Conn
	writer net.Conn
}

func streamPair() (stream, stream) {
	request, sendRequest := net.Pipe()
	response, sendResponse := net.Pipe()
	return stream{request, sendResponse}, stream{response, sendRequest}
}

func (s stream) Write(p []byte) (int, error)        { return s.writer.Write(p) }
func (s stream) SetWriteDeadline(t time.Time) error { return s.writer.SetWriteDeadline(t) }
func (s stream) SetDeadline(t time.Time) error {
	return errors.Join(s.SetReadDeadline(t), s.SetWriteDeadline(t))
}
func (s stream) Close() error { return errors.Join(s.Conn.Close(), s.writer.Close()) }

func (b *bridge) open(msg control) {
	if !strings.EqualFold(msg.SNI, b.profile.Hostname) {
		b.send(control{Type: "reset", Conn: msg.Conn, Code: "unknown_route"})
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.clients[msg.Conn] != nil || len(b.clients) >= maxConnections {
		b.send(control{Type: "reset", Conn: msg.Conn, Code: "too_many_connections"})
		return
	}
	local, remote := streamPair()
	cfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
		NextProtos: []string{"http/1.1"},
		GetCertificate: func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
			if !strings.EqualFold(hello.ServerName, b.profile.Hostname) {
				return nil, errors.New("unexpected hostname")
			}
			return b.profile.cert.Load(), nil
		},
	}
	select {
	case b.incoming <- tls.Server(local, cfg):
	default:
		local.Close()
		remote.Close()
		b.send(control{Type: "reset", Conn: msg.Conn, Code: "too_many_connections"})
		return
	}
	c := &client{id: msg.Conn, pipe: remote, incoming: make(chan []byte, 32), done: make(chan struct{})}
	b.clients[c.id] = c
	go c.writeInbound()
	go b.outbound(c)
}

func (b *bridge) reset(id uint32, code string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if c := b.clients[id]; c != nil {
		delete(b.clients, id)
		c.pipe.Close()
		if code != "" {
			b.send(control{Type: "reset", Conn: id, Code: code})
		}
	}
}

func (b *bridge) receive(id uint32, payload []byte) {
	b.mu.Lock()
	c := b.clients[id]
	b.mu.Unlock()
	if c == nil {
		return
	}
	select {
	case c.incoming <- payload:
	default:
		b.reset(id, "upstream_io_error")
	}
}

func (c *client) writeInbound() {
	defer c.pipe.writer.Close()
	for {
		select {
		case <-c.done:
			return
		case chunk := <-c.incoming:
			if chunk == nil {
				return
			}
			if _, err := c.pipe.Write(chunk); err != nil {
				return
			}
		}
	}
}

func (b *bridge) outbound(c *client) {
	defer func() {
		c.pipe.Close()
		close(c.done)
		b.mu.Lock()
		defer b.mu.Unlock()
		if b.clients[c.id] == c {
			delete(b.clients, c.id)
			b.send(control{Type: "end", Conn: c.id})
		}
	}()
	var buf [maxPayload]byte
	for {
		n, err := c.pipe.Read(buf[:])
		if err != nil {
			return
		}
		frame := make([]byte, n+4)
		binary.BigEndian.PutUint32(frame, c.id)
		copy(frame[4:], buf[:n])
		select {
		case <-b.done:
			return
		case b.data <- frame:
		}
	}
}
