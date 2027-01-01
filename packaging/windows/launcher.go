// Windows launcher for the per-user Zoar QA installer.
package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

const (
	browserMutex = `Local\ZoarBrowserRunning`
	setupMutex   = `Local\ZoarBrowserSetup`
	appUserModel = "ZoarBrowser.PureFocus"
)

var (
	kernel32               = syscall.NewLazyDLL("kernel32.dll")
	createMutex            = kernel32.NewProc("CreateMutexW")
	openMutex              = kernel32.NewProc("OpenMutexW")
	getFileAttributes      = kernel32.NewProc("GetFileAttributesW")
	messageBox             = syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
	setProcessExplicitAUMID = syscall.NewLazyDLL("shell32.dll").NewProc("SetCurrentProcessExplicitAppUserModelID")
)

func main() {
	if err := launch(); err != nil {
		message := utf16("Could not launch Zoar Browser.\n\n" + err.Error())
		messageBox.Call(0, uintptr(unsafe.Pointer(message)), uintptr(unsafe.Pointer(utf16("Zoar Browser"))), 0x10)
		os.Exit(1)
	}
}

func utf16(text string) *uint16 {
	pointer, _ := syscall.UTF16PtrFromString(text)
	return pointer
}

func launch() error {
	setProcessExplicitAUMID.Call(uintptr(unsafe.Pointer(utf16(appUserModel))))
	// Hold a reference until the browser exits. Setup checks this mutex;
	// checking Setup's mutex here also covers simultaneous launches.
	browser, _, err := createMutex.Call(0, 0, uintptr(unsafe.Pointer(utf16(browserMutex))))
	if browser == 0 {
		return err
	}
	defer syscall.CloseHandle(syscall.Handle(browser))
	setup, _, err := openMutex.Call(0x00100000, 0, uintptr(unsafe.Pointer(utf16(setupMutex))))
	if setup != 0 {
		syscall.CloseHandle(syscall.Handle(setup))
		return errors.New("Wait for Zoar Setup to exit and then try again.")
	}
	if err != syscall.ERROR_FILE_NOT_FOUND {
		return err
	}

	path, err := os.Executable()
	if err != nil {
		return err
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	profile := config
	for _, name := range []string{"Zoar Browser", "Profiles", "default"} {
		profile = filepath.Join(profile, name)
		if err := os.Mkdir(profile, 0700); err != nil && !os.IsExist(err) {
			return err
		}
		attrs, _, err := getFileAttributes.Call(uintptr(unsafe.Pointer(utf16(profile))))
		if uint32(attrs) == 0xffffffff {
			return err
		}
		if attrs&syscall.FILE_ATTRIBUTE_DIRECTORY == 0 || attrs&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return fmt.Errorf("the Zoar profile path is not a regular directory: %s", profile)
		}
	}

	runtimeDir := filepath.Join(filepath.Dir(path), "runtime")
	// The artifact's native executable has compiled Firefox defaults. Always
	// supply Zoar's profile and remoting name through the installed shortcut.
	browserCmd := exec.Command(filepath.Join(runtimeDir, "firefox.exe"), "-profile", profile, "-purgecaches")
	browserCmd.Dir = runtimeDir
	browserCmd.Env = append(os.Environ(),
		"MOZ_APP_REMOTINGNAME=zoar-browser",
		"MOZ_APP_LAUNCHER="+path,
		"XUL_APP_FILE=",
		"XRE_PROFILE_PATH=",
		"XRE_PROFILE_LOCAL_PATH=",
	)
	return browserCmd.Run()
}
