package main

import (
	"context"
	"errors"
	"image"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"hermes-mobile/companion/internal/opentunnel"
)

type App struct {
	mu     sync.Mutex
	phones *devices

	local                         gateway
	tunnel, relayMessage, problem string
	showCode, offline             bool
}

type Status struct {
	Problem string
	Online  bool
	Gateway bool
	Phones  []Device
	QR      image.Image
	Seconds int
}

func (a *App) State() Status {
	a.mu.Lock()
	defer a.mu.Unlock()
	state := Status{Online: a.tunnel != "", Gateway: a.local.token != "" && !a.offline, Problem: a.problem}
	if state.Problem == "" {
		state.Problem = a.relayMessage
	}
	state.Phones, state.QR, state.Seconds = a.phones.status()
	return state
}

func (a *App) NewCode() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.showCode = true
	a.issueIfReady()
}

func (a *App) hide() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.showCode = false
	a.phones.clearCode()
}

func (a *App) invalidateCode() {
	if a.phones.clearCode() {
		a.showCode = true
	}
}

func (a *App) issueIfReady() {
	if !a.showCode || a.tunnel == "" || a.local.token == "" || a.offline {
		return
	}
	a.showCode = false
	if err := a.phones.issue(a.tunnel); err != nil {
		a.problem = "Could not make the QR code. Try again."
	} else {
		a.problem = ""
	}
}

func (a *App) Revoke(id string) error {
	if a.phones.revoke(id) != nil {
		return errors.New("Could not save the change. Check access to the data folder.")
	}
	return nil
}

func (a *App) setRelay(origin, message string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.tunnel != origin {
		a.invalidateCode()
	}
	a.tunnel, a.relayMessage = origin, message
	a.issueIfReady()
}

func (a *App) current() gateway {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.offline {
		return gateway{}
	}
	return a.local
}

func (a *App) setGateway(g gateway, problem string) {
	a.mu.Lock()
	var stale []*session
	if a.local != g || problem != "" {
		a.invalidateCode()
	}
	if a.local != g {
		// A ticket or socket can outlive the credential used to obtain it.
		// A failed health check alone shouldn't interrupt an active reply.
		stale = a.phones.disconnectAll()
	}
	a.local, a.problem, a.offline = g, problem, problem != ""
	a.issueIfReady()
	a.mu.Unlock()
	for _, s := range stale {
		s.close()
	}
}

func (a *App) start(ctx context.Context) {
	port := 9120
	if value := os.Getenv("HERMES_MOBILE_PORT"); value != "" {
		var err error
		port, err = strconv.Atoi(value)
		if err != nil || port < 1 || port > 65535 {
			a.fail("Set HERMES_MOBILE_PORT to a valid Webapp port and restart.")
			return
		}
	}
	home := os.Getenv("HERMES_HOME")
	if home == "" {
		home = filepath.Join(os.Getenv("LOCALAPPDATA"), "hermes")
	}
	origin := "http://127.0.0.1:" + strconv.Itoa(port)
	var relay sync.Once
	for ctx.Err() == nil {
		g := gateway{origin, deploymentToken(home)}
		var problem string
		if g.token == "" {
			problem = "Set HERMES_DASHBOARD_SESSION_TOKEN in your Hermes .env file, then restart the gateway."
		} else if _, err := g.ticket(ctx); err != nil {
			problem = err.Error()
		}
		wait := 5 * time.Second
		if problem == "" {
			relay.Do(func() { go a.serve(ctx) })
			wait = time.Minute
		}
		a.setGateway(g, problem)
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

func (a *App) fail(message string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.problem = message
}

func (a *App) pairingText(qr image.Image) string {
	return a.phones.pairingText(qr)
}

func (a *App) serve(ctx context.Context) {
	listener, err := opentunnel.Listen(ctx, a.setRelay)
	if err != nil {
		a.setRelay("", err.Error())
		return
	}
	server := http.Server{
		Handler:           a,
		ReadHeaderTimeout: 8 * time.Second,
		ReadTimeout:       15 * time.Second,
		IdleTimeout:       30 * time.Second,
		MaxHeaderBytes:    8192,
	}
	defer server.Close()
	if err = server.Serve(listener); err != nil && ctx.Err() == nil {
		a.setRelay("", "Could not start the pairing server. Restart Hermes Mobile.")
	}
}
