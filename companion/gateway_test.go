package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestDeploymentToken(t *testing.T) {
	home := t.TempDir()
	const name = "HERMES_DASHBOARD_SESSION_TOKEN"
	t.Setenv(name, "")
	write := func(path, value string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(home, path), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(".env", name+"=file:session.txt\n")
	if deploymentToken(home) != "" {
		t.Fatal("accepted a missing token file")
	}
	write("session.txt", "first\r\n")
	if deploymentToken(home) != "first" {
		t.Fatal("could not read the token relative to the Hermes home folder")
	}
	write("session.txt", "two\nlines")
	if deploymentToken(home) != "" {
		t.Fatal("accepted a multiline token")
	}
	t.Setenv(name, "override")
	if deploymentToken(home) != "override" {
		t.Fatal("the environment should override .env")
	}
}

func TestGatewayRefusesRedirects(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.RequestURI != ticketPath {
			t.Error("followed a redirect while requesting a ticket")
			return
		}
		http.Redirect(w, r, "/elsewhere", http.StatusTemporaryRedirect)
	}))
	defer server.Close()
	g := gateway{origin: server.URL, token: "deployment"}
	if _, err := g.ticket(t.Context()); err == nil {
		t.Fatal("redirect was not reported as a gateway error")
	}
}
