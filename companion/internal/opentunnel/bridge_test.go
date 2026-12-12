package opentunnel

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"io"
	"net"
	"net/http/httptest"
	"testing"
	"time"
)

func TestBridgeEndAllowsFinalResponse(t *testing.T) {
	local, remote := streamPair()
	defer local.Close()
	defer remote.Close()
	deadline := time.Now().Add(3 * time.Second)
	local.SetDeadline(deadline)
	remote.SetDeadline(deadline)
	c := &client{pipe: remote, incoming: make(chan []byte, 2), done: make(chan struct{})}
	defer close(c.done)
	go c.writeInbound()
	c.incoming <- []byte("request")
	c.incoming <- nil // OpenTunnel end frame
	if request, err := io.ReadAll(local); err != nil || string(request) != "request" {
		t.Fatalf("reading the request: %q, %v", request, err)
	}
	go func() {
		defer local.Close()
		local.Write([]byte("response"))
	}()
	if response, err := io.ReadAll(remote); err != nil || string(response) != "response" {
		t.Fatalf("reading the final response: %q, %v", response, err)
	}
}

// Simulate a visitor through the relay. Only the two endpoints see plaintext.
func TestBridgeTLS(t *testing.T) {
	test := httptest.NewTLSServer(nil)
	defer test.Close()
	roots := x509.NewCertPool()
	roots.AddCert(test.Certificate())
	p := &profile{metadata: metadata{Hostname: "example.com"}}
	p.cert.Store(&test.TLS.Certificates[0])
	b := &bridge{Listener: &Listener{ctx: t.Context(), incoming: make(chan net.Conn, 1)}, profile: p, clients: make(map[uint32]*client), data: make(chan []byte), controls: make(chan control, 4), done: make(chan struct{})}
	defer b.close()
	b.open(control{SNI: "unrelated.example.com", Conn: 3})
	if msg := <-b.controls; msg.Type != "reset" || msg.Code != "unknown_route" {
		t.Fatal("unexpected route accepted")
	}
	b.open(control{SNI: p.Hostname, Conn: 23})
	server, err := b.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	wire, other := net.Pipe()
	defer wire.Close()
	defer other.Close()
	deadline := time.Now().Add(5 * time.Second)
	server.SetDeadline(deadline)
	wire.SetDeadline(deadline)
	go func() {
		for {
			buf := make([]byte, maxPayload)
			n, err := other.Read(buf)
			if err != nil {
				return
			}
			b.receive(23, buf[:n])
		}
	}()
	go func() {
		for {
			select {
			case frame := <-b.data:
				if len(frame) > maxPayload+4 || binary.BigEndian.Uint32(frame) != 23 {
					other.Close()
					return
				}
				if _, err := other.Write(frame[4:]); err != nil {
					return
				}
			case <-b.done:
				return
			}
		}
	}()
	visitor := tls.Client(wire, &tls.Config{ServerName: p.Hostname, RootCAs: roots})
	data := bytes.Repeat([]byte("phone"), 22000)
	result := make(chan error, 1)
	go func() {
		_, err := io.CopyN(server, server, int64(len(data)))
		result <- err
	}()
	if _, err := visitor.Write(data); err != nil {
		t.Fatal(err)
	}
	echo := make([]byte, len(data))
	if _, err := io.ReadFull(visitor, echo); err != nil {
		t.Fatal(err)
	}
	if err := <-result; err != nil || !bytes.Equal(echo, data) {
		t.Fatal("TLS round trip failed", err)
	}
}
