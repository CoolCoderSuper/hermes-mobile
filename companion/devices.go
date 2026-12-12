package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/skip2/go-qrcode"
)

type Device struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Paired int64  `json:"paired"`
}

type deviceRecord struct {
	Device
	Verifier string `json:"verifier"`
}

type invitation struct {
	secret  string
	expires time.Time
	qr      image.Image
	text    string
}

type socketTicket struct {
	owner, upstream string
	expires         time.Time
}

// App may hold its lock while calling these methods to keep the gateway
// unchanged. Device operations never call back into App.
type devices struct {
	mu      sync.Mutex
	path    string
	records []deviceRecord
	invite  invitation
	sockets map[*session]string
	tickets map[string]socketTicket
}

func loadDevices(path string) (*devices, error) {
	d := &devices{path: path, sockets: make(map[*session]string), tickets: make(map[string]socketTicket)}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return d, nil
	}
	if err != nil {
		return nil, errors.New("Cannot read " + path + ". Check file permissions and restart Hermes Mobile.")
	}
	if json.Unmarshal(data, &d.records) != nil || !validRecords(d.records) {
		return nil, errors.New("Invalid paired phone data in " + path + ". Restore a valid backup or move the file aside, restart Hermes Mobile and pair your phones again.")
	}
	return d, nil
}

func validRecords(records []deviceRecord) bool {
	if records == nil {
		return false
	}
	seen := make(map[string]bool, len(records))
	for _, r := range records {
		digest, err := base64.RawURLEncoding.Strict().DecodeString(r.Verifier)
		if r.ID == "" || seen[r.ID] || r.Name == "" || r.Paired <= 0 || err != nil || len(digest) != sha256.Size {
			return false
		}
		seen[r.ID] = true
	}
	return true
}

// Replace the file only after the new record set has been written successfully.
func (d *devices) save(records []deviceRecord) error {
	data, err := json.Marshal(records)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(d.path), ".devices-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	closeErr := tmp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(tmp.Name(), d.path); err != nil {
		return err
	}
	d.records = records
	return nil
}

func randomKey() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

// Rotating the gateway token also invalidates every phone credential.
func verifier(token, key string) string {
	mac := hmac.New(sha256.New, []byte(token))
	mac.Write([]byte(key))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (d *devices) issue(origin string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	code := invitation{secret: randomKey(), expires: time.Now().Add(3 * time.Minute)}
	payload, err := json.Marshal(map[string]any{"version": 2, "url": origin, "code": code.secret, "expiresAt": code.expires.UnixMilli()})
	if err != nil {
		return err
	}
	code.text = "hermes-mobile:" + string(payload)
	qr, err := qrcode.New(code.text, qrcode.Medium)
	if err != nil {
		return err
	}
	code.qr = qr.Image(-1)
	d.invite = code
	return nil
}

func (d *devices) status() ([]Device, image.Image, int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	var phones []Device
	for _, r := range d.records {
		phones = append(phones, r.Device)
	}
	if left := time.Until(d.invite.expires); left > 0 {
		return phones, d.invite.qr, int(left.Seconds()) + 1
	}
	d.invite = invitation{}
	return phones, nil, 0
}

func (d *devices) pairingText(qr image.Image) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.invite.qr != qr || !time.Now().Before(d.invite.expires) {
		return ""
	}
	return d.invite.text
}

func (d *devices) clearCode() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	live := time.Now().Before(d.invite.expires)
	d.invite = invitation{}
	return live
}

func (d *devices) pair(code, name, token string) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !time.Now().Before(d.invite.expires) || !hmac.Equal([]byte(code), []byte(d.invite.secret)) {
		return "", nil
	}
	key := randomKey()
	device := Device{ID: randomKey()[:16], Name: name, Paired: time.Now().UnixMilli()}
	record := deviceRecord{Device: device, Verifier: verifier(token, key)}
	if err := d.save(append(slices.Clone(d.records), record)); err != nil {
		return "", err
	}
	d.invite = invitation{}
	return key, nil
}

func (d *devices) authenticate(key, token string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	want := verifier(token, key)
	for _, record := range d.records {
		if hmac.Equal([]byte(want), []byte(record.Verifier)) {
			return record.ID
		}
	}
	return ""
}

func (d *devices) revoke(id string) error {
	d.mu.Lock()
	if id == "" || !d.has(id) {
		d.mu.Unlock()
		return nil
	}
	records := slices.DeleteFunc(slices.Clone(d.records), func(r deviceRecord) bool { return r.ID == id })
	if err := d.save(records); err != nil {
		d.mu.Unlock()
		return err
	}
	stale := d.detach(id)
	d.mu.Unlock()
	for _, s := range stale {
		s.close()
	}
	return nil
}

func (d *devices) issueTicket(owner, upstream string) (string, int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.has(owner) {
		return "", http.StatusUnauthorized
	}
	now := time.Now()
	for id, t := range d.tickets {
		if !now.Before(t.expires) {
			delete(d.tickets, id)
		}
	}
	if len(d.tickets) >= 64 {
		return "", http.StatusTooManyRequests
	}
	key := randomKey()
	d.tickets[key] = socketTicket{owner, upstream, now.Add(30 * time.Second)}
	return key, http.StatusOK
}

func (d *devices) takeTicket(key string) (socketTicket, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	ticket, ok := d.tickets[key]
	delete(d.tickets, key)
	return ticket, ok && time.Now().Before(ticket.expires)
}

func (d *devices) register(owner string, s *session) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.has(owner) {
		return false
	}
	d.sockets[s] = owner
	return true
}

func (d *devices) unregister(s *session) {
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.sockets, s)
}

func (d *devices) disconnectAll() []*session {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.detach("")
}

// Call with d.mu held. Close the sockets after releasing the lock because a
// TLS close can block on the relay. An empty ID detaches every phone.
func (d *devices) detach(id string) []*session {
	var stale []*session
	for s, owner := range d.sockets {
		if id == "" || owner == id {
			delete(d.sockets, s)
			stale = append(stale, s)
		}
	}
	for key, t := range d.tickets {
		if id == "" || t.owner == id {
			delete(d.tickets, key)
		}
	}
	return stale
}

func (d *devices) has(id string) bool {
	return slices.ContainsFunc(d.records, func(r deviceRecord) bool { return r.ID == id })
}
