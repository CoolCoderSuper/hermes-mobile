package main

import (
	"image"
	"testing"
	"time"

	"gioui.org/io/input"
	"gioui.org/layout"
	"gioui.org/op"
	"gioui.org/unit"
)

func TestGioPairing(t *testing.T) {
	phones, code := setup(t)
	a := &App{phones: phones, local: gateway{token: "deployment"}, tunnel: "https://example.org"}
	v := newPairingView(a)
	var router input.Router
	var ops op.Ops
	frame := func() {
		ops.Reset()
		gtx := layout.Context{
			Constraints: layout.Exact(image.Pt(528, 264)), Ops: &ops, Now: time.Now(),
			Metric: unit.Metric{PxPerDp: 1, PxPerSp: 1}, Source: router.Source(),
		}
		v.update(gtx)
		v.layout(gtx)
		router.Frame(&ops)
	}
	frame()
	original := v.state.QR
	if a.pairingText(original) == "" {
		t.Fatal("no pairing code")
	}
	key, err := phones.pair(code, "Android", "deployment")
	if err != nil {
		t.Fatal(err)
	}
	frame()
	if !v.managing || !v.paired || v.state.QR != nil || a.pairingText(original) != "" {
		t.Fatal("did not retire code after pairing")
	}
	v.fresh.Click()
	frame()
	second := v.state.QR
	if v.managing || v.paired || a.pairingText(second) == "" {
		t.Fatal("could not pair another phone")
	}
	v.manage.Click()
	frame()
	if !v.managing || v.state.QR != nil || a.pairingText(second) != "" {
		t.Fatal("device list left an invitation active")
	}
	id := phones.authenticate(key, "deployment")
	v.remove[id].Click()
	frame()
	if v.removing != id {
		t.Fatal("missing confirmation")
	}
	v.cancel.Click()
	frame()
	if v.removing != "" || phones.authenticate(key, "deployment") != id {
		t.Fatal("cancel did not preserve phone")
	}
	v.remove[id].Click()
	frame()
	v.confirm.Click()
	frame()
	if len(v.state.Phones) != 0 || phones.authenticate(key, "deployment") != "" {
		t.Fatal("remove did not revoke phone")
	}
	v.fresh.Click()
	frame()
	if v.state.QR == nil || v.state.QR == original {
		t.Fatal("new code missing")
	}
	a.hide()
	if a.pairingText(v.state.QR) != "" {
		t.Fatal("closed window left code active")
	}
}
