package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestMobileReads(t *testing.T) {
	phones, code := setup(t)
	key, err := phones.pair(code, "Android", "deployment")
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer deployment" {
			t.Error("invalid upstream credentials")
		}
		switch r.URL.Path {
		case "/api/sessions":
			if r.URL.Query().Get("offset") != "100" || r.URL.Query().Has("full") {
				t.Error("invalid projection")
			}
			w.Write([]byte(`{"total":101,"sessions":[{"id":"s","unread":false,"runtime_revision":7,"model_config":"private","user_id":"hidden"}]}`))
		case "/api/files/download":
			if r.URL.Query().Get("path") != "/demo a.pdf" {
				t.Error("wrong path")
			}
			w.Write([]byte("demo"))
		default:
			t.Errorf("unexpected route %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	app := App{phones: phones, local: gateway{origin: upstream.URL, token: "deployment"}}
	get := func(path, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		return rec
	}
	const path = "/mobile/sidebar?offset=100"
	if get(path, "").Code != 401 {
		t.Error("unauthorized read")
	}
	if get(path+"&full=true", key).Code != 400 {
		t.Error("unapproved parameter")
	}
	response := get(path, key)
	var result struct{ Sessions []map[string]any }
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil || len(result.Sessions) != 1 ||
		len(result.Sessions[0]) != 3 || result.Sessions[0]["unread"] != false || result.Sessions[0]["runtime_revision"] != float64(7) {
		t.Fatal(response.Body.String())
	}
	if get("/mobile/delivery?path=%2Fdemo+a.pdf", key).Body.String() != "demo" {
		t.Error("delivery failed")
	}
	if err := phones.revoke(phones.records[0].ID); err != nil {
		t.Fatal(err)
	}
	if get(path, key).Code != 401 {
		t.Error("revoked device can still read")
	}
}
