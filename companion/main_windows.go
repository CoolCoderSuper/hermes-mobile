package main

import (
	"context"
	_ "embed"
	"os"
	"path/filepath"
	"runtime"
	"slices"

	"fyne.io/systray"
	"gioui.org/app"
	"gioui.org/io/system"
	"golang.org/x/sys/windows"
)

//go:embed hermes.ico
var icon []byte

const instanceID = "HermesMobile-56386cb3-2ec3-4cc5-8251-dccf4d931157"

func main() {
	go func() {
		if err := run(); err != nil {
			reportError(err)
			os.Exit(1)
		}
		os.Exit(0)
	}()
	app.Main()
}

func reportError(err error) {
	msg, _ := windows.UTF16PtrFromString(err.Error())
	title, _ := windows.UTF16PtrFromString("Hermes Mobile")
	windows.MessageBox(0, msg, title, windows.MB_ICONERROR)
}

func run() error {
	background := slices.Contains(os.Args, "--background")
	// An auto-reset event also works when the first instance has no open window.
	name, _ := windows.UTF16PtrFromString(instanceID + "-show")
	event, err := windows.CreateEvent(nil, 0, 0, name)
	if err != nil && err != windows.ERROR_ALREADY_EXISTS {
		return err
	}
	defer windows.CloseHandle(event)
	if err == windows.ERROR_ALREADY_EXISTS {
		if background {
			return nil
		}
		return windows.SetEvent(event)
	}
	mutexName, _ := windows.UTF16PtrFromString(instanceID)
	mutex, err := windows.CreateMutex(nil, false, mutexName)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(mutex)

	data := filepath.Join(os.Getenv("LOCALAPPDATA"), "Hermes Mobile")
	if err := os.MkdirAll(data, 0700); err != nil {
		return err
	}
	phones, err := loadDevices(filepath.Join(data, "devices.json"))
	if err != nil {
		return err
	}
	service := &App{phones: phones, problem: "Checking Hermes…", relayMessage: "Connecting to OpenTunnel…"}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go service.start(ctx)
	go tray(ctx, func() { windows.SetEvent(event) }, func() { cancel(); windows.SetEvent(event) })
	defer systray.Quit()

	// Destroy the Gio window on close. The tunnel and tray live independently.
	var window *app.Window
	var closed chan struct{}
	for {
		if background {
			if _, err := windows.WaitForSingleObject(event, windows.INFINITE); err != nil {
				return err
			}
		}
		background = true
		if ctx.Err() != nil {
			return nil
		}
		if window != nil {
			select {
			case <-closed:
			default:
				service.NewCode()
				window.Perform(system.ActionRaise)
				continue
			}
		}
		closed = make(chan struct{})
		window = new(app.Window)
		window.Option(app.Title("Hermes Mobile"), app.Size(556, 288), app.MinSize(528, 264))
		service.NewCode()
		first := window.Event()
		go runWindow(window, service, first, closed)
	}
}

func tray(ctx context.Context, show, quit func()) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	systray.Run(func() {
		systray.SetIcon(icon)
		systray.SetTooltip("Hermes Mobile")
		systray.SetOnTapped(show)
		pair := systray.AddMenuItem("Pair a phone", "Open Hermes Mobile")
		exit := systray.AddMenuItem("Quit", "Disconnect all phones")
		go func() {
			for {
				select {
				case <-pair.ClickedCh:
					show()
				case <-exit.ClickedCh:
					quit()
					return
				case <-ctx.Done():
					return
				}
			}
		}()
	}, func() {})
}
