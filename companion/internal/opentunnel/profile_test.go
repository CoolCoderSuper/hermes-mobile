package opentunnel

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestInterruptedSetupPreservesCredentials(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"token", "private-key.pem"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	l := &Listener{ctx: ctx}
	l.run(&profile{dir: dir}, func(origin, message string) {
		cancel()
		if origin != "" || !strings.Contains(message, dir) || !strings.Contains(message, "Restore") {
			t.Fatal("missing profile recovery instructions")
		}
	})
	for _, name := range []string{"token", "private-key.pem"} {
		if current, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(current) != name {
			t.Fatal("partial credentials overwritten")
		}
	}
}

func TestProfilePath(t *testing.T) {
	t.Setenv("XDG_DATA_HOME", t.TempDir())
	t.Setenv("HERMES_MOBILE_RELAY", "")
	p, err := newProfile()
	if err != nil || filepath.Base(p.dir) != "hermes-mobile-5a7d33801548" {
		t.Fatal("profile name changed")
	}
	t.Setenv("HERMES_MOBILE_RELAY", "http://example.org")
	if _, err = newProfile(); err == nil {
		t.Fatal("accepted non-TLS relay")
	}
}

func TestProvisionResumeAndRenew(t *testing.T) {
	ca, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var creates, requests, days atomic.Int32
	days.Store(30)
	var csr atomic.Pointer[x509.CertificateRequest]
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" && r.URL.Path == "/api/tunnel" {
			creates.Add(1)
			w.WriteHeader(201)
			w.Write([]byte(`{"tunnel":{"id":"sample","hostname":"sample.example.org"},"token":"token"}`))
			return
		}
		if r.URL.Path != "/api/tunnel/sample/certificate" || r.Header.Get("Authorization") != "Bearer token" {
			t.Error("invalid certificate request")
			w.WriteHeader(401)
			return
		}
		if r.Method == "POST" {
			if requests.Add(1) == 1 {
				w.WriteHeader(503)
				return
			}
			var data struct{ CSR string }
			json.NewDecoder(r.Body).Decode(&data)
			block, _ := pem.Decode([]byte(data.CSR))
			if block == nil {
				t.Error("missing CSR")
				w.WriteHeader(400)
				return
			}
			req, err := x509.ParseCertificateRequest(block.Bytes)
			if err != nil || req.CheckSignature() != nil || len(req.DNSNames) != 2 || req.DNSNames[1] != "*.sample.example.org" {
				t.Error("bad CSR")
				w.WriteHeader(400)
				return
			}
			csr.Store(req)
			w.WriteHeader(202)
			return
		}
		req := csr.Load()
		leaf := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: req.DNSNames, NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().AddDate(0, 0, int(days.Load()))}
		der, err := x509.CreateCertificate(rand.Reader, leaf, &x509.Certificate{SerialNumber: big.NewInt(2)}, req.PublicKey, ca)
		if err != nil {
			t.Error(err)
			w.WriteHeader(500)
			return
		}
		cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
		json.NewEncoder(w).Encode(map[string]any{"state": map[string]string{"type": "ready", "certificate": string(cert)}})
	}))
	defer api.Close()
	dir := t.TempDir()
	first := &profile{api: api.URL, dir: dir}
	if err := first.load(t.Context()); err == nil {
		t.Fatal("expected simulated failure")
	}
	resumed := &profile{api: api.URL, dir: dir}
	if err := resumed.load(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err = resumed.read("pending.json"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("pending record left behind")
	}
	previous := resumed.cert.Load()
	days.Store(90)
	if err := resumed.refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	reloaded := &profile{api: api.URL, dir: dir}
	if err := reloaded.load(t.Context()); err != nil {
		t.Fatal(err)
	}
	if creates.Load() != 1 || !reloaded.cert.Load().Leaf.NotAfter.After(previous.Leaf.NotAfter) {
		t.Fatal("did not preserve renewed tunnel across restart")
	}

	// A stale cache and a relay still returning an expired certificate
	// must not make the companion report that it is ready to pair.
	req := csr.Load()
	expired := &x509.Certificate{
		SerialNumber: big.NewInt(3), DNSNames: req.DNSNames,
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(-time.Minute),
	}
	der, err := x509.CreateCertificate(rand.Reader, expired, expired, req.PublicKey, ca)
	if err != nil {
		t.Fatal(err)
	}
	if err = reloaded.save("certificate.pem", pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})); err != nil {
		t.Fatal(err)
	}
	days.Store(0)
	restarted := &profile{api: api.URL, dir: dir}
	if err = restarted.load(t.Context()); err == nil || restarted.cert.Load() != nil {
		t.Fatal("accepted an expired certificate")
	}
	days.Store(60)
	if err = restarted.load(t.Context()); err != nil {
		t.Fatal(err)
	}
	if creates.Load() != 1 || requests.Load() != 2 || restarted.cert.Load() == nil {
		t.Fatal("did not recover the existing tunnel")
	}
}
