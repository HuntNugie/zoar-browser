// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Package mcppipe provides a single-use local connection. Browser integration
// and approval policy live outside this Windows transport.
package mcppipe

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	pipePrefix = `\\.\pipe\zoar-mcp-`
	// Individual rights are intentional: FILE_GENERIC_WRITE includes
	// FILE_CREATE_PIPE_INSTANCE on a named pipe.
	clientAccess     = windows.FILE_READ_DATA | windows.FILE_WRITE_DATA | windows.FILE_READ_ATTRIBUTES | windows.SYNCHRONIZE
	maxFrame         = 65_536
	pairingTimeout   = 60 * time.Second
	operationTimeout = 5 * time.Second
	handshake        = "ZOAR-MCP-PIPE-1\x00"
)

var (
	ownerRights, _ = windows.StringToSid("S-1-3-4")
	impersonate    = windows.NewLazySystemDLL("advapi32.dll").NewProc("ImpersonateNamedPipeClient")
	errPeer        = errors.New("Windows MCP peer identity check failed")
)

type identity struct {
	user, logon *windows.SID
	session     uint32
}

func tokenUint32(token windows.Token, class uint32) (uint32, error) {
	var value, size uint32
	err := windows.GetTokenInformation(token, class, (*byte)(unsafe.Pointer(&value)), 4, &size)
	if err != nil || size != 4 {
		return 0, errPeer
	}
	return value, nil
}

func readIdentity(token windows.Token) (identity, error) {
	user, err := token.GetTokenUser()
	if err != nil {
		return identity{}, errPeer
	}
	groups, err := token.GetTokenGroups()
	if err != nil {
		return identity{}, errPeer
	}
	var logon *windows.SID
	for _, group := range groups.AllGroups() {
		if group.Attributes&windows.SE_GROUP_LOGON_ID == windows.SE_GROUP_LOGON_ID &&
			group.Attributes&windows.SE_GROUP_ENABLED != 0 {
			if logon != nil {
				return identity{}, errPeer
			}
			logon = group.Sid
		}
	}
	session, err := tokenUint32(token, windows.TokenSessionId)
	if err != nil || logon == nil || session == 0 {
		return identity{}, errPeer
	}
	elevated, err := tokenUint32(token, windows.TokenElevation)
	if err != nil || elevated != 0 {
		return identity{}, errPeer
	}
	return identity{user.User.Sid, logon, session}, nil
}

func (a identity) matches(b identity) bool {
	return a.user.Equals(b.user) && a.logon.Equals(b.logon) && a.session == b.session
}

type descriptor struct {
	Pipe    string
	PID     uint32
	Created windows.Filetime
}

type conn struct {
	handle windows.Handle
}

// close is called by the single connection owner after I/O returns.
func (c conn) close() { windows.CloseHandle(c.handle) }

func verifyDACL(handle windows.Handle, logon *windows.SID) error {
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	control, _, err := sd.Control()
	if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
		return errPeer
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil || dacl.AceCount != 2 || ownerRights == nil {
		return errPeer
	}
	for index, rule := range []struct {
		sid  *windows.SID
		mask windows.ACCESS_MASK
	}{{logon, clientAccess}, {ownerRights, windows.READ_CONTROL}} {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, uint32(index), &ace); err != nil ||
			ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Header.AceFlags != 0 ||
			ace.Mask != rule.mask || !(*windows.SID)(unsafe.Pointer(&ace.SidStart)).Equals(rule.sid) {
			return errPeer
		}
	}
	runtime.KeepAlive(sd)
	return nil
}

func listen() (conn, descriptor, identity, error) {
	self, err := readIdentity(windows.GetCurrentProcessToken())
	if err != nil {
		return conn{}, descriptor{}, identity{}, err
	}
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return conn{}, descriptor{}, identity{}, err
	}
	name := pipePrefix + hex.EncodeToString(nonce[:])
	// OWNER RIGHTS suppresses the owner's implicit WRITE_DAC. The connected
	// side needs only byte I/O and read attributes for peer identification.
	sd, err := windows.SecurityDescriptorFromString(fmt.Sprintf("D:P(A;;0x%x;;;%s)(A;;RC;;;OW)", clientAccess, self.logon))
	if err != nil {
		return conn{}, descriptor{}, identity{}, err
	}
	path, _ := windows.UTF16PtrFromString(name)
	attrs := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
	handle, err := windows.CreateNamedPipe(path,
		windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED|windows.FILE_FLAG_FIRST_PIPE_INSTANCE,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		1, 4096, 4096, 0, &attrs)
	if err != nil {
		return conn{}, descriptor{}, identity{}, err
	}
	var created, exit, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(windows.CurrentProcess(), &created, &exit, &kernel, &user); err != nil {
		windows.CloseHandle(handle)
		return conn{}, descriptor{}, identity{}, err
	}
	if err := verifyDACL(handle, self.logon); err != nil {
		windows.CloseHandle(handle)
		return conn{}, descriptor{}, identity{}, err
	}
	return conn{handle}, descriptor{name, windows.GetCurrentProcessId(), created}, self, nil
}

func overlapped(handle windows.Handle, deadline time.Time, operation func(*windows.Overlapped, *uint32) error) (uint32, error) {
	remaining := time.Until(deadline)
	if remaining <= 0 {
		return 0, os.ErrDeadlineExceeded
	}
	event, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(event)
	state := windows.Overlapped{HEvent: event}
	var count uint32
	if err := operation(&state, &count); err != windows.ERROR_IO_PENDING {
		return count, err
	}
	status, err := windows.WaitForSingleObject(event, uint32(remaining.Milliseconds()+1))
	if err == nil && status == windows.WAIT_OBJECT_0 {
		err = windows.GetOverlappedResult(handle, &state, &count, false)
		return count, err
	}
	// Drain the operation before Windows can no longer reference its buffer.
	windows.CancelIoEx(handle, &state)
	windows.GetOverlappedResult(handle, &state, &count, true)
	if err != nil {
		return 0, err
	}
	return 0, os.ErrDeadlineExceeded
}

func (c conn) transfer(buffer []byte, write bool, deadline time.Time) error {
	for len(buffer) != 0 {
		count, err := overlapped(c.handle, deadline, func(op *windows.Overlapped, count *uint32) error {
			if write {
				return windows.WriteFile(c.handle, buffer, count, op)
			}
			return windows.ReadFile(c.handle, buffer, count, op)
		})
		runtime.KeepAlive(buffer)
		if err != nil {
			return err
		}
		if count == 0 {
			return io.ErrUnexpectedEOF
		}
		buffer = buffer[count:]
	}
	return nil
}

func (c conn) readFrame() ([]byte, error) {
	deadline := time.Now().Add(operationTimeout)
	var header [4]byte
	if err := c.transfer(header[:], false, deadline); err != nil {
		return nil, err
	}
	length := binary.BigEndian.Uint32(header[:])
	if length == 0 || length > maxFrame {
		return nil, errors.New("invalid Windows MCP frame size")
	}
	frame := make([]byte, length)
	if err := c.transfer(frame, false, deadline); err != nil {
		return nil, err
	}
	return frame, nil
}

func (c conn) writeFrame(frame []byte) error {
	if len(frame) == 0 || len(frame) > maxFrame {
		return errors.New("invalid Windows MCP frame size")
	}
	deadline := time.Now().Add(operationTimeout)
	var header [4]byte
	binary.BigEndian.PutUint32(header[:], uint32(len(frame)))
	if err := c.transfer(header[:], true, deadline); err != nil {
		return err
	}
	return c.transfer(frame, true, deadline)
}

func (c conn) accept(self identity) error {
	_, err := overlapped(c.handle, time.Now().Add(pairingTimeout), func(op *windows.Overlapped, _ *uint32) error {
		err := windows.ConnectNamedPipe(c.handle, op)
		if err == windows.ERROR_PIPE_CONNECTED {
			return nil
		}
		return err
	})
	if err != nil {
		return err
	}
	// The non-secret hello establishes the message whose sender Windows will
	// identify. No pairing ticket or browser bytes cross the pipe at this point.
	hello := make([]byte, len(handshake))
	deadline := time.Now().Add(operationTimeout)
	if err := c.transfer(hello, false, deadline); err != nil || string(hello) != handshake {
		return errPeer
	}
	checked := make(chan bool, 1)
	go func() {
		runtime.LockOSThread()
		ok := false
		if result, _, _ := impersonate.Call(uintptr(c.handle)); result != 0 {
			var token windows.Token
			if err := windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY, true, &token); err == nil {
				peer, err := readIdentity(token)
				level, levelErr := tokenUint32(token, windows.TokenImpersonationLevel)
				ok = err == nil && levelErr == nil && level == windows.SecurityIdentification && self.matches(peer)
				token.Close()
			}
			if windows.RevertToSelf() != nil {
				// A goroutine that exits with the lock held retires its OS thread.
				// Never return an impersonating thread to the scheduler.
				checked <- false
				return
			}
		}
		runtime.UnlockOSThread()
		checked <- ok
	}()
	if !<-checked {
		return errPeer
	}
	return c.transfer([]byte(handshake), true, deadline)
}

func verifyServer(c conn, endpoint descriptor, self identity) error {
	var pid uint32
	if err := windows.GetNamedPipeServerProcessId(c.handle, &pid); err != nil || pid != endpoint.PID {
		return errPeer
	}
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return errPeer
	}
	defer windows.CloseHandle(proc)
	var created, exit, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(proc, &created, &exit, &kernel, &user); err != nil || created != endpoint.Created {
		return errPeer
	}
	var token windows.Token
	if err := windows.OpenProcessToken(proc, windows.TOKEN_QUERY, &token); err != nil {
		return errPeer
	}
	defer token.Close()
	peer, err := readIdentity(token)
	if err != nil || !self.matches(peer) {
		return errPeer
	}
	exe, err := os.Executable()
	if err != nil {
		return errPeer
	}
	name := make([]uint16, 32768)
	size := uint32(len(name))
	if err := windows.QueryFullProcessImageName(proc, 0, &name[0], &size); err != nil || size == 0 {
		return errPeer
	}
	serverPath := windows.UTF16ToString(name[:size])
	if !strings.EqualFold(filepath.Clean(exe), filepath.Clean(serverPath)) {
		return errPeer
	}
	expected, err := os.Stat(exe)
	if err != nil {
		return errPeer
	}
	actual, err := os.Stat(serverPath)
	if err != nil || !os.SameFile(expected, actual) {
		return errPeer
	}
	return nil
}

func dial(endpoint descriptor) (conn, error) {
	suffix, ok := strings.CutPrefix(endpoint.Pipe, pipePrefix)
	decoded, err := hex.DecodeString(suffix)
	if !ok || err != nil || len(decoded) != 16 || suffix != strings.ToLower(suffix) || endpoint.PID == 0 {
		return conn{}, errPeer
	}
	self, err := readIdentity(windows.GetCurrentProcessToken())
	if err != nil {
		return conn{}, err
	}
	path, _ := windows.UTF16PtrFromString(endpoint.Pipe)
	handle, err := windows.CreateFile(path, clientAccess, 0, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_OVERLAPPED|windows.SECURITY_SQOS_PRESENT|windows.SECURITY_IDENTIFICATION, 0)
	if err != nil {
		return conn{}, err
	}
	c := conn{handle}
	if err := verifyServer(c, endpoint, self); err != nil {
		c.close()
		return conn{}, err
	}
	deadline := time.Now().Add(operationTimeout)
	if err := c.transfer([]byte(handshake), true, deadline); err != nil {
		c.close()
		return conn{}, err
	}
	response := make([]byte, len(handshake))
	if err := c.transfer(response, false, deadline); err != nil || string(response) != handshake {
		c.close()
		return conn{}, errPeer
	}
	return c, nil
}
