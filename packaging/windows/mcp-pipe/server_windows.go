// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//go:build windows

package mcppipe

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	// MaxConcurrentSessions caps active verified Windows named-pipe client
	// sessions per Zoar Browser instance.
	MaxConcurrentSessions = 8
	sessionAcceptTimeout  = 10 * time.Second
)

// Descriptor describes a live hardened Windows named-pipe listener bound to
// a specific helper PID and Windows process creation timestamp.
type Descriptor struct {
	PipeName    string `json:"pipeName"`
	PID         uint32 `json:"pipePid"`
	CreatedHigh uint32 `json:"pipeCreatedHigh"`
	CreatedLow  uint32 `json:"pipeCreatedLow"`
}

func (d Descriptor) toInternal() descriptor {
	return descriptor{
		Pipe: d.PipeName,
		PID:  d.PID,
		Created: windows.Filetime{
			HighDateTime: d.CreatedHigh,
			LowDateTime:  d.CreatedLow,
		},
	}
}

func fromInternal(d descriptor) Descriptor {
	return Descriptor{
		PipeName:    d.Pipe,
		PID:         d.PID,
		CreatedHigh: d.Created.HighDateTime,
		CreatedLow:  d.Created.LowDateTime,
	}
}

// ControlMessage is exchanged as length-prefixed JSON frames between Zoar
// Browser's parent process and `zoar-mcp-pipe.exe serve` over private stdio.
type ControlMessage struct {
	Type         string          `json:"type"`
	ConnectionID string          `json:"connectionId,omitempty"`
	PipeName     string          `json:"pipeName,omitempty"`
	PipePID      uint32          `json:"pipePid,omitempty"`
	CreatedHigh  uint32          `json:"pipeCreatedHigh,omitempty"`
	CreatedLow   uint32          `json:"pipeCreatedLow,omitempty"`
	Payload      json.RawMessage `json:"payload,omitempty"`
	Reason       string          `json:"reason,omitempty"`
}

type sessionHandoff struct {
	SessionPipe string `json:"sessionPipe"`
}

// ReadStreamFrame reads a single 4-byte big-endian length-prefixed frame
// (bounded to maxFrame = 64 KiB) from an io.Reader before allocating payload.
func ReadStreamFrame(r io.Reader) ([]byte, error) {
	var header [4]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return nil, err
	}
	length := binary.BigEndian.Uint32(header[:])
	if length == 0 || length > maxFrame {
		return nil, errors.New("invalid Windows MCP frame size")
	}
	buf := make([]byte, length)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

// WriteStreamFrame writes a single bounded 4-byte big-endian length-prefixed frame.
func WriteStreamFrame(w io.Writer, frame []byte) error {
	if len(frame) == 0 || len(frame) > maxFrame {
		return errors.New("invalid Windows MCP frame size")
	}
	var header [4]byte
	binary.BigEndian.PutUint32(header[:], uint32(len(frame)))
	if _, err := w.Write(header[:]); err != nil {
		return err
	}
	_, err := w.Write(frame)
	return err
}

func acceptWithContext(ctx context.Context, c conn, self identity, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		slice := time.Now().Add(250 * time.Millisecond)
		if slice.After(deadline) {
			slice = deadline
		}
		_, err := overlapped(c.handle, slice, func(op *windows.Overlapped, _ *uint32) error {
			err := windows.ConnectNamedPipe(c.handle, op)
			if err == windows.ERROR_PIPE_CONNECTED {
				return nil
			}
			return err
		})
		if errors.Is(err, os.ErrDeadlineExceeded) {
			if time.Now().Before(deadline) {
				continue
			}
			return err
		}
		if err != nil {
			return err
		}
		break
	}

	hello := make([]byte, len(handshake))
	ioDeadline := time.Now().Add(operationTimeout)
	if err := c.transfer(hello, false, ioDeadline); err != nil || string(hello) != handshake {
		return errPeer
	}
	if !verifyClientImpersonation(c, self) {
		return errPeer
	}
	return c.transfer([]byte(handshake), true, ioDeadline)
}

func verifyClientImpersonation(c conn, self identity) bool {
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
				// Exit with OS thread locked to retire the thread safely.
				checked <- false
				return
			}
		}
		runtime.UnlockOSThread()
		checked <- ok
	}()
	return <-checked
}

func readFrameWithContext(ctx context.Context, c conn) ([]byte, error) {
	var header [4]byte
	for {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		slice := time.Now().Add(500 * time.Millisecond)
		err := c.transfer(header[:], false, slice)
		if errors.Is(err, os.ErrDeadlineExceeded) {
			continue
		}
		if err != nil {
			return nil, err
		}
		break
	}
	length := binary.BigEndian.Uint32(header[:])
	if length == 0 || length > maxFrame {
		return nil, errors.New("invalid Windows MCP frame size")
	}
	frame := make([]byte, length)
	if err := c.transfer(frame, false, time.Now().Add(operationTimeout)); err != nil {
		return nil, err
	}
	return frame, nil
}

// SessionConn represents a verified client-side session pipe connection.
type SessionConn struct {
	c conn
}

// ReadFrame reads one bounded 64 KiB frame from the verified session pipe.
func (s *SessionConn) ReadFrame(ctx context.Context) ([]byte, error) {
	return readFrameWithContext(ctx, s.c)
}

// WriteFrame writes one bounded 64 KiB frame to the verified session pipe.
func (s *SessionConn) WriteFrame(frame []byte) error {
	return s.c.writeFrame(frame)
}

// Close closes the underlying named-pipe handle.
func (s *SessionConn) Close() {
	s.c.close()
}

// DialSession connects to a live Zoar named-pipe accept endpoint, performs full
// server PID + creation-time + token + executable verification, receives a
// dedicated single-instance (nMaxInstances=1) session pipe, and performs full
// verification again on the session pipe before returning it.
func DialSession(desc Descriptor) (*SessionConn, error) {
	rendezvous, err := dial(desc.toInternal())
	if err != nil {
		return nil, err
	}
	payload, readErr := rendezvous.readFrame()
	rendezvous.close()
	if readErr != nil {
		return nil, readErr
	}
	var handoff sessionHandoff
	if err := json.Unmarshal(payload, &handoff); err != nil || handoff.SessionPipe == "" {
		return nil, errPeer
	}
	sessionDesc := desc.toInternal()
	sessionDesc.Pipe = handoff.SessionPipe
	sessionPipe, err := dial(sessionDesc)
	if err != nil {
		return nil, err
	}
	return &SessionConn{c: sessionPipe}, nil
}

type activeSession struct {
	id      string
	c       conn
	cancel  context.CancelFunc
	writeMu sync.Mutex
	closed  bool
}

func (s *activeSession) send(frame []byte) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closed {
		return io.ErrClosedPipe
	}
	return s.c.writeFrame(frame)
}

func (s *activeSession) close() {
	s.writeMu.Lock()
	if s.closed {
		s.writeMu.Unlock()
		return
	}
	s.closed = true
	s.cancel()
	s.c.close()
	s.writeMu.Unlock()
}

// MultiplexServer hosts a hardened single-instance accept pipe that hands each
// verified client off to a dedicated single-instance session pipe, multiplexing
// framed messages to/from parent stdio callbacks.
type MultiplexServer struct {
	acceptConn conn
	desc       Descriptor
	self       identity
	ctx        context.Context
	cancel     context.CancelFunc

	emitMu sync.Mutex
	emit   func(ControlMessage) error

	mu       sync.Mutex
	sessions map[string]*activeSession
	wg       sync.WaitGroup
}

// StartMultiplexServer starts a hardened accept pipe and returns the running
// MultiplexServer along with its non-secret Descriptor.
func StartMultiplexServer(parentCtx context.Context, emit func(ControlMessage) error) (*MultiplexServer, Descriptor, error) {
	acceptPipe, internalDesc, self, err := listen()
	if err != nil {
		return nil, Descriptor{}, err
	}
	ctx, cancel := context.WithCancel(parentCtx)
	srv := &MultiplexServer{
		acceptConn: acceptPipe,
		desc:       fromInternal(internalDesc),
		self:       self,
		ctx:        ctx,
		cancel:     cancel,
		emit:       emit,
		sessions:   make(map[string]*activeSession),
	}
	srv.wg.Add(1)
	go srv.acceptLoop()
	return srv, srv.desc, nil
}

func (s *MultiplexServer) emitSafe(msg ControlMessage) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	if s.emit != nil {
		_ = s.emit(msg)
	}
}

func (s *MultiplexServer) acceptLoop() {
	defer s.wg.Done()
	for {
		if s.ctx.Err() != nil {
			return
		}
		err := acceptWithContext(s.ctx, s.acceptConn, s.self, pairingTimeout)
		if err != nil {
			if s.ctx.Err() != nil {
				return
			}
			_ = windows.DisconnectNamedPipe(s.acceptConn.handle)
			continue
		}

		s.mu.Lock()
		atCap := len(s.sessions) >= MaxConcurrentSessions
		s.mu.Unlock()
		if atCap {
			_ = windows.DisconnectNamedPipe(s.acceptConn.handle)
			continue
		}

		sessionPipe, sessionDesc, _, err := listen()
		if err != nil {
			_ = windows.DisconnectNamedPipe(s.acceptConn.handle)
			continue
		}
		handoffBytes, err := json.Marshal(sessionHandoff{SessionPipe: sessionDesc.Pipe})
		if err != nil || s.acceptConn.writeFrame(handoffBytes) != nil {
			sessionPipe.close()
			_ = windows.DisconnectNamedPipe(s.acceptConn.handle)
			continue
		}
		_ = windows.FlushFileBuffers(s.acceptConn.handle)
		_ = windows.DisconnectNamedPipe(s.acceptConn.handle)

		s.wg.Add(1)
		go s.serveSession(sessionPipe)
	}
}

func (s *MultiplexServer) serveSession(sessionPipe conn) {
	defer s.wg.Done()
	if err := acceptWithContext(s.ctx, sessionPipe, s.self, sessionAcceptTimeout); err != nil {
		sessionPipe.close()
		return
	}

	var idBytes [8]byte
	if _, err := rand.Read(idBytes[:]); err != nil {
		sessionPipe.close()
		return
	}
	connID := "wconn-" + hex.EncodeToString(idBytes[:])
	sessCtx, sessCancel := context.WithCancel(s.ctx)
	sess := &activeSession{
		id:     connID,
		c:      sessionPipe,
		cancel: sessCancel,
	}

	s.mu.Lock()
	if len(s.sessions) >= MaxConcurrentSessions || s.ctx.Err() != nil {
		s.mu.Unlock()
		sess.close()
		return
	}
	s.sessions[connID] = sess
	s.mu.Unlock()

	s.emitSafe(ControlMessage{Type: "conn.open", ConnectionID: connID})

	defer func() {
		s.mu.Lock()
		delete(s.sessions, connID)
		s.mu.Unlock()
		sess.close()
		s.emitSafe(ControlMessage{Type: "conn.close", ConnectionID: connID})
	}()

	for {
		frame, err := readFrameWithContext(sessCtx, sessionPipe)
		if err != nil {
			return
		}
		s.emitSafe(ControlMessage{
			Type:         "conn.frame",
			ConnectionID: connID,
			Payload:      json.RawMessage(frame),
		})
	}
}

// SendToSession writes a raw JSON frame to a connected session.
func (s *MultiplexServer) SendToSession(connID string, payload []byte) error {
	s.mu.Lock()
	sess := s.sessions[connID]
	s.mu.Unlock()
	if sess == nil {
		return io.ErrClosedPipe
	}
	if err := sess.send(payload); err != nil {
		s.CloseSession(connID)
		return err
	}
	return nil
}

// CloseSession immediately closes a single verified session pipe.
func (s *MultiplexServer) CloseSession(connID string) {
	s.mu.Lock()
	sess := s.sessions[connID]
	delete(s.sessions, connID)
	s.mu.Unlock()
	if sess != nil {
		sess.close()
	}
}

// Close stops accepting new clients, closes all active session pipes, and waits
// for all goroutines to exit cleanly.
func (s *MultiplexServer) Close() {
	s.cancel()
	s.mu.Lock()
	all := make([]*activeSession, 0, len(s.sessions))
	for id, sess := range s.sessions {
		all = append(all, sess)
		delete(s.sessions, id)
	}
	s.mu.Unlock()
	for _, sess := range all {
		sess.close()
	}
	_ = windows.CancelIoEx(s.acceptConn.handle, nil)
	s.acceptConn.close()
	s.wg.Wait()
}

// ProfileCheckResult reports native Windows profile path & owner validation.
type ProfileCheckResult struct {
	OK     bool   `json:"ok"`
	Reason string `json:"reason,omitempty"`
}

// CheckProfilePath verifies on Windows that targetPath is a canonical local
// drive directory (no UNC/device prefix, no traversal), has zero reparse points
// along itself or any ancestor up to the drive root, is owned by the current
// interactive non-elevated user SID, and passes token identity verification.
func CheckProfilePath(targetPath string) ProfileCheckResult {
	if targetPath == "" || strings.ContainsRune(targetPath, 0) || strings.Contains(targetPath, "..") {
		return ProfileCheckResult{OK: false, Reason: "invalid_path"}
	}
	if strings.HasPrefix(targetPath, `\\`) || len(targetPath) < 3 || targetPath[1] != ':' {
		return ProfileCheckResult{OK: false, Reason: "non_local_drive_path"}
	}
	cleaned := filepath.Clean(targetPath)
	self, err := readIdentity(windows.GetCurrentProcessToken())
	if err != nil {
		return ProfileCheckResult{OK: false, Reason: "invalid_process_identity"}
	}

	// Verify zero reparse points on leaf and every ancestor up to drive root.
	cur := cleaned
	for i := 0; i < 64; i++ {
		p16, err := windows.UTF16PtrFromString(cur)
		if err != nil {
			return ProfileCheckResult{OK: false, Reason: "invalid_utf16_path"}
		}
		attrs, err := windows.GetFileAttributes(p16)
		if err != nil {
			return ProfileCheckResult{OK: false, Reason: "path_not_accessible"}
		}
		if attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return ProfileCheckResult{OK: false, Reason: "reparse_point_forbidden"}
		}
		if cur == cleaned && attrs&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
			return ProfileCheckResult{OK: false, Reason: "not_a_directory"}
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}

	// Verify directory owner matches current user SID.
	sd, err := windows.GetNamedSecurityInfo(
		cleaned,
		windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION,
	)
	if err != nil {
		return ProfileCheckResult{OK: false, Reason: "owner_query_failed"}
	}
	ownerSID, _, err := sd.Owner()
	if err != nil || ownerSID == nil || !ownerSID.Equals(self.user) {
		return ProfileCheckResult{OK: false, Reason: "owner_mismatch"}
	}
	_ = unsafe.Sizeof(ownerSID)
	return ProfileCheckResult{OK: true}
}
