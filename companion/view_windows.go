package main

import (
	"fmt"
	"image"
	"image/color"
	"io"
	"strings"
	"time"
	"unsafe"

	"gioui.org/app"
	"gioui.org/font"
	"gioui.org/io/clipboard"
	"gioui.org/io/event"
	"gioui.org/layout"
	"gioui.org/op"
	"gioui.org/op/clip"
	"gioui.org/op/paint"
	"gioui.org/unit"
	"gioui.org/widget"
	"gioui.org/widget/material"
	"golang.org/x/sys/windows"
)

var (
	background = rgb(0x202020)
	line       = rgb(0x404040)
	foreground = rgb(0xf5f5f5)
	muted      = rgb(0xbcbcbc)
	accent     = rgb(0x99d6ff)
	danger     = rgb(0xffaaa5)
)

func rgb(v uint32) color.NRGBA {
	return color.NRGBA{R: byte(v >> 16), G: byte(v >> 8), B: byte(v), A: 255}
}

type pairingView struct {
	service                              *App
	theme                                *material.Theme
	qr                                   paint.ImageOp
	state                                Status
	managing, paired                     bool
	copiedUntil                          time.Time
	fresh, copy, manage, cancel, confirm widget.Clickable
	list                                 widget.List
	remove                               map[string]*widget.Clickable
	removing, problem                    string
}

func newPairingView(service *App) *pairingView {
	v := &pairingView{service: service, theme: material.NewTheme(), remove: make(map[string]*widget.Clickable)}
	v.theme.Face = "Segoe UI"
	v.list.Axis = layout.Vertical
	return v
}

func runWindow(w *app.Window, service *App, first event.Event, closed chan struct{}) {
	defer close(closed)
	defer service.hide()
	v := newPairingView(service)
	var ops op.Ops
	for e := first; ; e = w.Event() {
		switch e := e.(type) {
		case app.DestroyEvent:
			if e.Err != nil {
				reportError(e.Err)
			}
			return
		case app.Win32ViewEvent:
			if e.Valid() {
				darkTitleBar(e.HWND)
			}
		case app.FrameEvent:
			gtx := app.NewContext(&ops, e)
			v.update(gtx)
			v.layout(gtx)
			gtx.Execute(op.InvalidateCmd{At: gtx.Now.Add(time.Second)})
			e.Frame(gtx.Ops)
		}
	}
}

// Windows 11 supports a dark title bar independently of the system theme.
func darkTitleBar(hwnd uintptr) {
	attr := windows.NewLazySystemDLL("dwmapi.dll").NewProc("DwmSetWindowAttribute")
	dark := int32(1)
	attr.Call(hwnd, 20, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
}

func (v *pairingView) update(gtx layout.Context) {
	if v.manage.Clicked(gtx) {
		v.service.hide()
		v.managing = true
	}
	if v.fresh.Clicked(gtx) {
		v.managing, v.paired = false, false
		v.removing, v.problem = "", ""
		v.service.NewCode()
	}
	if v.copy.Clicked(gtx) {
		if code := v.service.pairingText(v.state.QR); code != "" {
			gtx.Execute(clipboard.WriteCmd{Type: "text/plain", Data: io.NopCloser(strings.NewReader(code))})
			v.copiedUntil = gtx.Now.Add(2 * time.Second)
		}
	}
	if v.cancel.Clicked(gtx) {
		v.removing = ""
	}
	if v.confirm.Clicked(gtx) && v.removing != "" {
		if err := v.service.Revoke(v.removing); err != nil {
			v.problem = err.Error()
		} else {
			delete(v.remove, v.removing)
			v.problem = ""
			v.paired = false
		}
		v.removing = ""
	}
	state := v.service.State()
	if v.state.QR != nil && len(state.Phones) > len(v.state.Phones) {
		v.managing, v.paired = true, true
	}
	if state.QR != v.state.QR {
		v.qr = paint.ImageOp{}
		v.copiedUntil = time.Time{}
		if state.QR != nil {
			v.managing, v.paired = false, false
			v.removing, v.problem = "", ""
			v.qr = paint.NewImageOp(state.QR)
			v.qr.Filter = paint.FilterNearest
		}
	}
	v.state = state
}

type C = layout.Context
type D = layout.Dimensions

func gap(n unit.Dp) layout.FlexChild { return layout.Rigid(layout.Spacer{Width: n, Height: n}.Layout) }

func flexSpace() layout.FlexChild {
	return layout.Flexed(1, func(gtx C) D { return D{Size: gtx.Constraints.Min} })
}

func row(gtx C, children ...layout.FlexChild) D {
	return layout.Flex{Alignment: layout.Middle}.Layout(gtx, children...)
}

func (v *pairingView) label(value string, size unit.Sp, c color.NRGBA, weight font.Weight) layout.Widget {
	l := material.Label(v.theme, size, value)
	l.Color = c
	l.Font.Weight = weight
	return l.Layout
}

func (v *pairingView) button(click *widget.Clickable, value string, fg color.NRGBA) layout.Widget {
	b := material.Button(v.theme, click, value)
	b.Color, b.Background = fg, rgb(0x333333)
	if click.Hovered() {
		b.Background = rgb(0x424242)
	}
	b.TextSize, b.CornerRadius = 14, 4
	b.Inset = layout.Inset{Top: 7, Bottom: 7, Left: 14, Right: 14}
	return b.Layout
}

func rule(gtx C) D {
	size := image.Pt(gtx.Constraints.Max.X, 1)
	paint.FillShape(gtx.Ops, line, clip.Rect{Max: size}.Op())
	return D{Size: size}
}

func (v *pairingView) layout(gtx C) {
	paint.Fill(gtx.Ops, background)
	layout.Center.Layout(gtx, func(gtx C) D {
		gtx.Constraints.Max.X = min(gtx.Constraints.Max.X, gtx.Dp(680))
		gtx.Constraints.Max.Y = min(gtx.Constraints.Max.Y, gtx.Dp(420))
		gtx.Constraints.Min = gtx.Constraints.Max
		return layout.UniformInset(22).Layout(gtx, func(gtx C) D {
			if v.managing {
				return v.devices(gtx)
			}
			if v.state.QR == nil {
				return layout.Center.Layout(gtx, v.instructions)
			}
			return row(gtx, layout.Rigid(v.code), gap(26), layout.Flexed(1, v.instructions))
		})
	})
}

// Each QR module must cover an integer number of pixels, including at fractional DPI.
func (v *pairingView) code(gtx C) D {
	side := min(gtx.Constraints.Max.Y, gtx.Constraints.Max.X-gtx.Dp(250))
	modules := v.qr.Size().X
	pixels := max(1, side/modules) * modules
	gtx.Constraints = layout.Exact(image.Pt(pixels, pixels))
	return widget.Image{Src: v.qr, Fit: widget.Contain}.Layout(gtx)
}

func (v *pairingView) instructions(gtx C) D {
	title, hint := "Pair your phone", "Open Hermes Mobile on your phone and tap Scan QR code."
	var actions []layout.FlexChild
	switch {
	case v.state.Problem != "":
		title, hint = "Waiting for Hermes", v.state.Problem
		if v.state.Gateway && !v.state.Online {
			title = "Waiting for OpenTunnel"
		} else if v.state.Gateway {
			title = "Pairing unavailable"
			actions = append(actions, layout.Rigid(v.button(&v.fresh, "Try again", foreground)))
		}
	case v.state.QR == nil:
		title, hint = "Code expired", "Pairing codes last three minutes."
		actions = append(actions, layout.Rigid(v.button(&v.fresh, "Show new code", foreground)))
	default:
		timer := fmt.Sprintf("Expires in %d:%02d", v.state.Seconds/60, v.state.Seconds%60)
		copyLabel := "Copy code"
		if gtx.Now.Before(v.copiedUntil) {
			copyLabel = "Copied"
		}
		actions = append(actions, layout.Rigid(func(gtx C) D {
			return row(gtx, layout.Rigid(v.button(&v.copy, copyLabel, foreground)), gap(14),
				layout.Rigid(v.label(timer, 13, muted, font.Normal)))
		}))
	}
	if count := len(v.state.Phones); count > 0 {
		actions = append(actions, gap(20), layout.Rigid(func(gtx C) D {
			col := accent
			if v.manage.Hovered() {
				col = foreground
			}
			return v.manage.Layout(gtx, v.label(fmt.Sprintf("Paired phones (%d)", count), 14, col, font.Normal))
		}))
	}
	content := []layout.FlexChild{
		layout.Rigid(v.label(title, 21, foreground, font.SemiBold)), gap(8),
		layout.Rigid(v.label(hint, 15, muted, font.Normal)), gap(20),
	}
	return layout.Flex{Axis: layout.Vertical, Spacing: layout.SpaceSides}.Layout(gtx, append(content, actions...)...)
}

func (v *pairingView) devices(gtx C) D {
	message, col := "You can close this window and keep using Hermes on your phone.", muted
	switch {
	case v.problem != "":
		message, col = v.problem, danger
	case v.state.Problem != "":
		message = v.state.Problem
	case len(v.state.Phones) == 0:
		message = "No phones have access to this PC."
	case v.paired:
		message = "Phone paired. You can close this window."
	}
	return layout.Flex{Axis: layout.Vertical}.Layout(gtx,
		layout.Rigid(func(gtx C) D {
			return row(gtx, layout.Rigid(v.label("Paired phones", 20, foreground, font.SemiBold)),
				flexSpace(), layout.Rigid(v.button(&v.fresh, "Pair a phone", foreground)))
		}), gap(14), layout.Rigid(rule),
		layout.Flexed(1, func(gtx C) D {
			return material.List(v.theme, &v.list).Layout(gtx, len(v.state.Phones), v.device)
		}),
		gap(10), layout.Rigid(v.label(message, 14, col, font.Normal)))
}

func (v *pairingView) device(gtx C, index int) D {
	d := v.state.Phones[len(v.state.Phones)-1-index]
	remove := v.remove[d.ID]
	if remove == nil {
		remove = new(widget.Clickable)
		v.remove[d.ID] = remove
	}
	if remove.Clicked(gtx) {
		v.removing = d.ID
	}
	return layout.Inset{Top: 10, Bottom: 8}.Layout(gtx, func(gtx C) D {
		if v.removing == d.ID {
			return row(gtx, layout.Flexed(1, v.label("Disconnect "+d.Name+"?", 14, foreground, font.Medium)),
				layout.Rigid(v.button(&v.cancel, "Cancel", foreground)), gap(8), layout.Rigid(v.button(&v.confirm, "Remove", danger)))
		}
		date := time.UnixMilli(d.Paired).Format("Jan 2, 2006 · 3:04 PM")
		return row(gtx, layout.Flexed(1, func(gtx C) D {
			return layout.Flex{Axis: layout.Vertical}.Layout(gtx,
				layout.Rigid(v.label(d.Name, 15, foreground, font.SemiBold)), gap(3), layout.Rigid(v.label(date, 13, muted, font.Normal)))
		}), layout.Rigid(v.button(remove, "Remove", foreground)))
	})
}
