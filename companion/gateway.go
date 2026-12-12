package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/joho/godotenv"
)

const ticketPath = "/api/webapp/socket-ticket?socket=gateway"

var validTicket = regexp.MustCompile(`^[A-Za-z0-9._~-]+$`)
var validToken = regexp.MustCompile(`^[!-~]+$`)

type gateway struct {
	origin string
	token  string
}

func deploymentToken(home string) string {
	token := os.Getenv("HERMES_DASHBOARD_SESSION_TOKEN")
	if token == "" {
		env, err := godotenv.Read(filepath.Join(home, ".env"))
		if err != nil {
			return ""
		}
		token = env["HERMES_DASHBOARD_SESSION_TOKEN"]
	}
	if path, ok := strings.CutPrefix(token, "file:"); ok {
		if !filepath.IsAbs(path) {
			path = filepath.Join(home, path)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return ""
		}
		token = string(data)
	}
	token = strings.TrimSpace(token)
	if !validToken.MatchString(token) {
		return ""
	}
	return token
}

var localClient = &http.Client{
	Timeout:       8 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (g gateway) ticket(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.origin+ticketPath, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+g.token)
	response, err := localClient.Do(req)
	if err != nil {
		return "", errors.New("Start the Hermes gateway and enable the Webapp at " + g.origin + ".")
	}
	defer response.Body.Close()
	if response.StatusCode == 401 || response.StatusCode == 403 {
		return "", errors.New("Hermes rejected the deployment token. Check your .env file and restart the gateway.")
	}
	var result struct{ Ticket string }
	if response.StatusCode != 200 || json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&result) != nil || len(result.Ticket) > 1024 || !validTicket.MatchString(result.Ticket) {
		return "", errors.New("Hermes could not issue a Webapp ticket. Check the Webapp port and gateway version.")
	}
	return result.Ticket, nil
}
