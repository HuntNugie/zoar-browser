// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

package mcppipe

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestLocalPeerAndBoundedFrame(t *testing.T) {
	server, address, self, err := listen()
	if err != nil {
		t.Fatal(err)
	}
	defer server.close()

	// Verify the pipe DACL rejects second-instance squatting (CreateNamedPipe checks
	// FILE_CREATE_PIPE_INSTANCE / nMaxInstances=1) and ACL/owner tampering on CreateFile.
	path, _ := windows.UTF16PtrFromString(address.Pipe)
	if dup, err := windows.CreateNamedPipe(path,
		windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED,
		windows.PIPE_TYPE_BYTE|windows.PIPE_READMODE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS,
		2, 4096, 4096, 0, nil); err == nil {
		windows.CloseHandle(dup)
		t.Fatal("unexpected second named-pipe instance creation succeeded")
	} else if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		t.Fatalf("second CreateNamedPipe did not fail with ERROR_ACCESS_DENIED: %v", err)
	}
	for _, denied := range []uint32{windows.WRITE_DAC, windows.WRITE_OWNER} {
		handle, err := windows.CreateFile(path, clientAccess|denied, 0, nil, windows.OPEN_EXISTING,
			windows.SECURITY_SQOS_PRESENT|windows.SECURITY_IDENTIFICATION, 0)
		if err == nil {
			windows.CloseHandle(handle)
			t.Fatalf("unexpected extra access: %#x", denied)
		}
		if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
			t.Fatalf("access check did not reach the pipe DACL: %v", err)
		}
	}
	wrongPID := address
	wrongPID.PID++
	if err := verifyServer(server, wrongPID, self); err == nil {
		t.Fatal("mismatched process identity accepted")
	}
	wrongTime := address
	wrongTime.Created.LowDateTime++
	if err := verifyServer(server, wrongTime, self); err == nil {
		t.Fatal("mismatched process creation time accepted")
	}

	received := make(chan error, 1)
	want := bytes.Repeat([]byte{'x'}, maxFrame)
	go func() {
		if err := server.accept(self); err != nil {
			received <- err
			return
		}
		frame, err := server.readFrame()
		if err != nil {
			received <- err
			return
		}
		if !bytes.Equal(frame, want) {
			received <- errors.New("received frame differs")
			return
		}
		if _, err = server.readFrame(); err == nil || err.Error() != "invalid Windows MCP frame size" {
			received <- errors.New("oversized frame was not rejected at its header")
			return
		}
		received <- nil
	}()

	client, err := dial(address)
	if err != nil {
		// Keep the handle open until the pending overlapped accept completes.
		t.Error(err)
		if e := <-received; e != nil {
			t.Error(e)
		}
		return
	}
	defer client.close()
	err = client.writeFrame(want)
	if err == nil {
		// Header declares 65,537 bytes. The receiver must reject it without
		// waiting for the body or allocating a frame of that size.
		err = client.transfer([]byte{0, 1, 0, 1}, true, time.Now().Add(operationTimeout))
	}
	if err != nil {
		t.Error(err)
	}
	if err := <-received; err != nil {
		t.Error(err)
	}
}

func TestPipeDescriptorRejectsRemoteOrMalformedName(t *testing.T) {
	for _, name := range []string{`\\test.invalid\pipe\zoar-mcp-00000000000000000000000000000000`, pipePrefix + "xyz", "invalid"} {
		if client, err := dial(descriptor{Pipe: name, PID: 1}); !errors.Is(err, errPeer) {
			if err == nil {
				client.close()
			}
			t.Fatal("descriptor validation failed")
		}
	}
}

func TestMultiplexServerConcurrentSessionsAndClose(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var mu sync.Mutex
	opened := make(chan string, 4)
	frames := make(chan ControlMessage, 4)
	closed := make(chan string, 4)

	srv, desc, err := StartMultiplexServer(ctx, func(msg ControlMessage) error {
		mu.Lock()
		defer mu.Unlock()
		switch msg.Type {
		case "conn.open":
			opened <- msg.ConnectionID
		case "conn.frame":
			frames <- msg
		case "conn.close":
			closed <- msg.ConnectionID
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	// Connect two independent verified sessions concurrently.
	s1, err := DialSession(desc)
	if err != nil {
		t.Fatalf("first DialSession failed: %v", err)
	}
	defer s1.Close()
	id1 := <-opened

	s2, err := DialSession(desc)
	if err != nil {
		t.Fatalf("second DialSession failed: %v", err)
	}
	defer s2.Close()
	id2 := <-opened
	if id1 == id2 {
		t.Fatalf("expected distinct connection IDs, got %q", id1)
	}

	// Send from client 1 -> server and server -> client 2 concurrently.
	reqPayload := []byte(`{"v":1,"id":"req-1","op":"connection.status"}`)
	if err := s1.WriteFrame(reqPayload); err != nil {
		t.Fatalf("s1 WriteFrame failed: %v", err)
	}
	msg := <-frames
	if msg.ConnectionID != id1 || !bytes.Equal([]byte(msg.Payload), reqPayload) {
		t.Fatalf("unexpected frame from s1: %+v", msg)
	}

	respPayload := []byte(`{"v":1,"id":"req-2","ok":true}`)
	if err := srv.SendToSession(id2, respPayload); err != nil {
		t.Fatalf("SendToSession(id2) failed: %v", err)
	}
	got, err := s2.ReadFrame(ctx)
	if err != nil || !bytes.Equal(got, respPayload) {
		t.Fatalf("s2 ReadFrame mismatch: got=%q err=%v", got, err)
	}

	// Wrong PID must be rejected by DialSession.
	badDesc := desc
	badDesc.PID++
	if bad, err := DialSession(badDesc); err == nil {
		bad.Close()
		t.Fatal("DialSession accepted mismatched server PID")
	}

	// Close session 1 and verify close notification fires cleanly.
	s1.Close()
	select {
	case cid := <-closed:
		if cid != id1 {
			t.Fatalf("expected close for %s, got %s", id1, cid)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for s1 conn.close")
	}

	// Shutdown closes remaining sessions cleanly.
	srv.Close()
	raw, _ := json.Marshal(desc)
	if len(raw) == 0 {
		t.Fatal("descriptor JSON empty")
	}
}

func TestCheckProfilePathRejectsTraversalAndUNC(t *testing.T) {
	dir := t.TempDir()
	if res := CheckProfilePath(dir); !res.OK {
		t.Fatalf("expected valid temp dir to pass CheckProfilePath, got %+v", res)
	}
	for _, bad := range []string{
		"",
		`\\server\share\zoar`,
		filepath.Join(dir, "..", "escape"),
		`relative\path`,
	} {
		if res := CheckProfilePath(bad); res.OK {
			t.Fatalf("expected CheckProfilePath(%q) to fail closed", bad)
		}
	}
	// Non-directory file must also fail closed.
	f := filepath.Join(dir, "file.txt")
	if err := os.WriteFile(f, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if res := CheckProfilePath(f); res.OK {
		t.Fatalf("expected file path to fail CheckProfilePath")
	}
}
