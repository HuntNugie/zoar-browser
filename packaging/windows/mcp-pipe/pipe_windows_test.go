// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

package mcppipe

import (
	"bytes"
	"errors"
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

	// Ask for the pipe's instance-creation right, which overlaps append-data.
	// This is a local access-control assertion on our own disposable pipe.
	path, _ := windows.UTF16PtrFromString(address.Pipe)
	for _, denied := range []uint32{windows.FILE_APPEND_DATA, windows.WRITE_DAC, windows.WRITE_OWNER} {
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
