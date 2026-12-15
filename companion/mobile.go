package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// Use fixed upstream routes and return only the fields needed by the phone.
// Managed downloads stay subject to Hermes' own file policy.
func (a *App) readMobile(w http.ResponseWriter, r *http.Request, g gateway, owner string) {
	q := r.URL.Query()
	sidebar := r.URL.Path == "/mobile/sidebar"
	var endpoint string
	if sidebar {
		offset, err := strconv.Atoi(q.Get("offset"))
		if err != nil || offset < 0 || len(q) != 1 {
			w.WriteHeader(400)
			return
		}
		endpoint = "/api/sessions?order=recent&limit=100&exclude_sources=cron,kanban,tool,oneshot,api_server,subagent&offset=" + strconv.Itoa(offset)
	} else {
		path := q.Get("path")
		if len(q) != 1 || len(path) == 0 || len(path) > 4096 || strings.ContainsAny(path, "\r\n\x00") {
			w.WriteHeader(400)
			return
		}
		endpoint = "/api/files/download?path=" + url.QueryEscape(path)
	}
	req, err := http.NewRequestWithContext(r.Context(), "GET", g.origin+endpoint, nil)
	if err != nil {
		w.WriteHeader(502)
		return
	}
	req.Header.Set("Authorization", "Bearer "+g.token)
	resp, err := localClient.Do(req)
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		w.WriteHeader(502)
		return
	}
	const limit = 16 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		w.WriteHeader(502)
		return
	}
	if len(data) > limit {
		w.WriteHeader(413)
		return
	}
	if g != a.current() || a.phones.authenticate(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), g.token) != owner {
		w.WriteHeader(401)
		return
	}
	if !sidebar {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", "attachment")
		w.Write(data)
		return
	}
	var page struct {
		Sessions []map[string]json.RawMessage `json:"sessions"`
		Total    int                          `json:"total"`
	}
	if json.Unmarshal(data, &page) != nil || page.Sessions == nil {
		w.WriteHeader(502)
		return
	}
	for i, row := range page.Sessions {
		selected := make(map[string]json.RawMessage)
		for _, key := range []string{"id", "_lineage_ids", "_lineage_root_id", "title", "source", "created_source", "message_count", "hidden", "archived", "started_at", "last_active", "last_read_at", "unread", "pinned", "runtime_revision"} {
			if val, ok := row[key]; ok {
				selected[key] = val
			}
		}
		page.Sessions[i] = selected
	}
	json.NewEncoder(w).Encode(page)
}
