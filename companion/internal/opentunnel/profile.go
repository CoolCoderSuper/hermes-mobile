// Package opentunnel serves one HTTPS endpoint over the OpenTunnel v1 bridge.
// Wire format and shared profile: github.com/anomalyco/opentunnel/blob/v0.7.0/docs/protocol.md
package opentunnel

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

type metadata struct {
	ID       string     `json:"id"`
	Hostname string     `json:"hostname"`
	CSR      string     `json:"csr,omitempty"`
	Expiry   *time.Time `json:"certificateExpiry,omitempty"`
}

type profile struct {
	metadata
	api, dir, token string
	key             []byte
	cert            atomic.Pointer[tls.Certificate]
}

var errIncompleteProfile = errors.New("incomplete OpenTunnel profile")

func newProfile() (*profile, error) {
	api := os.Getenv("HERMES_MOBILE_RELAY")
	if api == "" {
		api = "https://opentunnel.xyz"
	}
	u, err := url.Parse(api)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("Set HERMES_MOBILE_RELAY to an HTTPS origin and restart Hermes Mobile.")
	}
	api = "https://" + strings.ToLower(u.Host)
	base := os.Getenv("XDG_DATA_HOME")
	if base == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, errors.New("Windows could not find your home folder.")
		}
		base = filepath.Join(home, ".local", "share")
	}
	// Keep the profile name used by earlier releases, including for custom relays.
	name := fmt.Sprintf("hermes-mobile-%.6x", sha256.Sum256([]byte(api)))
	return &profile{api: api, dir: filepath.Join(base, "opentunnel", name)}, nil
}

func (p *profile) request(ctx context.Context, path string, body any, result any) error {
	method := http.MethodGet
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		method = http.MethodPost
		reader = bytes.NewReader(b)
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, p.api+"/api/tunnel"+path, reader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if path != "" {
		req.Header.Set("Authorization", "Bearer "+p.token)
	}
	res, err := apiClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	// A resumed certificate request may already be in progress.
	if res.StatusCode == http.StatusConflict && body != nil && path != "" {
		return nil
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("OpenTunnel returned HTTP %d", res.StatusCode)
	}
	if result == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(res.Body, 128<<10)).Decode(result)
}

var apiClient = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func (p *profile) read(name string) ([]byte, error) { return os.ReadFile(filepath.Join(p.dir, name)) }

func (p *profile) save(name string, b []byte) error {
	f, err := os.CreateTemp(p.dir, ".pending-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.Write(b)
	if writeErr == nil {
		writeErr = f.Sync()
	}
	if err = f.Close(); err != nil {
		return err
	}
	if writeErr != nil {
		return writeErr
	}
	return os.Rename(f.Name(), filepath.Join(p.dir, name))
}

func (p *profile) saveMetadata(name string) error {
	b, err := json.Marshal(p.metadata)
	if err != nil {
		return err
	}
	return p.save(name, b)
}

func (p *profile) load(ctx context.Context) error {
	data, err := p.read("tunnel.json")
	if errors.Is(err, os.ErrNotExist) {
		data, err = p.read("pending.json")
		if errors.Is(err, os.ErrNotExist) {
			return p.provision(ctx)
		}
	}
	if err != nil {
		return err
	}
	var m metadata
	if err = json.Unmarshal(data, &m); err != nil {
		return err
	}
	if m.ID == "" || m.Hostname == "" || strings.ContainsAny(m.ID, "/\\?#") || m.ID == ".." || m.ID == "." {
		return errors.New("invalid tunnel profile")
	}
	p.metadata = m
	secret, err := p.read("token")
	if errors.Is(err, os.ErrNotExist) {
		return errIncompleteProfile
	}
	if err != nil {
		return err
	}
	p.token = strings.TrimSpace(string(secret))
	if p.token == "" {
		return errIncompleteProfile
	}
	p.key, err = p.read("private-key.pem")
	if errors.Is(err, os.ErrNotExist) {
		return errIncompleteProfile
	}
	if err != nil {
		return err
	}
	if p.CSR != "" {
		return p.finish(ctx)
	}
	// The relay can renew the certificate while the PC is switched off.
	// Don't advertise an unusable address while waiting for that renewal.
	cert, certErr := p.read("certificate.pem")
	chain, chainErr := p.read("chain.pem")
	if certErr == nil && chainErr == nil {
		if pair, err := p.parse(cert, chain); err == nil {
			p.cert.Store(pair)
			return nil
		}
	}
	if err := p.refresh(ctx); err != nil {
		return err
	}
	if p.cert.Load() == nil {
		return errors.New("no current OpenTunnel certificate")
	}
	return nil
}

func (p *profile) provision(ctx context.Context) error {
	if err := os.MkdirAll(p.dir, 0700); err != nil {
		return err
	}
	// Never overwrite a previous key when a profile is incomplete.
	for _, file := range []string{"token", "private-key.pem"} {
		if _, err := os.Stat(filepath.Join(p.dir, file)); err == nil {
			return errIncompleteProfile
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	var created struct {
		Tunnel metadata
		Token  string
	}
	if err := p.request(ctx, "", struct{}{}, &created); err != nil {
		return err
	}
	if created.Token == "" || created.Tunnel.ID == "" || created.Tunnel.Hostname == "" {
		return errors.New("incomplete OpenTunnel response")
	}
	p.metadata, p.token = created.Tunnel, created.Token
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return err
	}
	p.key = pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{
		Subject: pkix.Name{CommonName: p.Hostname}, DNSNames: []string{p.Hostname, "*." + p.Hostname},
	}, key)
	if err != nil {
		return err
	}
	p.CSR = string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE REQUEST", Bytes: csr}))
	if err = p.save("token", []byte(p.token+"\n")); err != nil {
		return err
	}
	if err = p.save("private-key.pem", p.key); err != nil {
		return err
	}
	if err = p.saveMetadata("pending.json"); err != nil {
		return err
	}
	return p.finish(ctx)
}

func (p *profile) finish(ctx context.Context) error {
	path := "/" + url.PathEscape(p.ID) + "/certificate"
	if err := p.request(ctx, path, map[string]string{"csr": p.CSR}, nil); err != nil {
		return err
	}
	for {
		if err := p.refresh(ctx); err != nil {
			return err
		}
		if p.cert.Load() != nil {
			os.Remove(filepath.Join(p.dir, "pending.json"))
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
}

func (p *profile) parse(cert, chain []byte) (*tls.Certificate, error) {
	pair, err := tls.X509KeyPair(bytes.Join([][]byte{cert, chain}, []byte("\n")), p.key)
	if err != nil {
		return nil, err
	}
	if pair.Leaf == nil {
		pair.Leaf, err = x509.ParseCertificate(pair.Certificate[0])
		if err != nil {
			return nil, err
		}
	}
	if now := time.Now(); now.Before(pair.Leaf.NotBefore) || !now.Before(pair.Leaf.NotAfter) {
		return nil, errors.New("OpenTunnel certificate is outside its validity period")
	}
	if err = pair.Leaf.VerifyHostname(p.Hostname); err != nil {
		return nil, err
	}
	return &pair, nil
}

func (p *profile) refresh(ctx context.Context) error {
	var response struct {
		State struct{ Type, Certificate, Chain string }
	}
	if err := p.request(ctx, "/"+url.PathEscape(p.ID)+"/certificate", nil, &response); err != nil {
		return err
	}
	state := response.State
	if state.Type == "failed" {
		return errors.New("certificate issuance failed")
	}
	if state.Type != "ready" {
		return nil
	}
	cert, chain := []byte(state.Certificate), []byte(state.Chain)
	pair, err := p.parse(cert, chain)
	if err != nil {
		return err
	}
	if current := p.cert.Load(); current != nil && !pair.Leaf.NotAfter.After(current.Leaf.NotAfter) {
		return nil
	}
	if err = p.save("certificate.pem", cert); err != nil {
		return err
	}
	if err = p.save("chain.pem", chain); err != nil {
		return err
	}
	p.Expiry = &pair.Leaf.NotAfter
	p.CSR = ""
	if err = p.saveMetadata("tunnel.json"); err != nil {
		return err
	}
	p.cert.Store(pair)
	return nil
}

// OpenTunnel renews the certificate using the original CSR. Existing TLS
// connections keep their keys while new handshakes pick up the refreshed pair.
func (p *profile) renew(ctx context.Context) {
	for ctx.Err() == nil {
		err := p.refresh(ctx)
		delay := 12 * time.Hour
		if err != nil || time.Until(p.cert.Load().Leaf.NotAfter) < 30*24*time.Hour {
			delay = time.Minute
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}
