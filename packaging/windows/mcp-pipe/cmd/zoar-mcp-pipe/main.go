// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

//go:build windows

package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"sync"

	mcppipe "zoar.browser/windows/mcp-pipe"
)

func runServe() int {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()

	var outMu sync.Mutex
	emit := func(msg mcppipe.ControlMessage) error {
		raw, err := json.Marshal(msg)
		if err != nil {
			return err
		}
		outMu.Lock()
		defer outMu.Unlock()
		return mcppipe.WriteStreamFrame(os.Stdout, raw)
	}

	srv, desc, err := mcppipe.StartMultiplexServer(ctx, emit)
	if err != nil {
		fmt.Fprintf(os.Stderr, "serve_start_failed: %v\n", err)
		return 1
	}
	defer srv.Close()

	if err := emit(mcppipe.ControlMessage{
		Type:        "ready",
		PipeName:    desc.PipeName,
		PipePID:     desc.PID,
		CreatedHigh: desc.CreatedHigh,
		CreatedLow:  desc.CreatedLow,
	}); err != nil {
		return 1
	}

	// Read control commands from Zoar Browser parent process stdin.
	// Parent process EOF (browser disable, Emergency Stop, or crash) exits immediately.
	for {
		raw, err := mcppipe.ReadStreamFrame(os.Stdin)
		if err != nil {
			return 0
		}
		var cmd mcppipe.ControlMessage
		if err := json.Unmarshal(raw, &cmd); err != nil {
			continue
		}
		switch cmd.Type {
		case "conn.send":
			if cmd.ConnectionID != "" && len(cmd.Payload) > 0 {
				_ = srv.SendToSession(cmd.ConnectionID, cmd.Payload)
			}
		case "conn.close":
			if cmd.ConnectionID != "" {
				srv.CloseSession(cmd.ConnectionID)
			}
		case "shutdown":
			return 0
		}
	}
}

func runDial(args []string) int {
	fs := flag.NewFlagSet("dial", flag.ContinueOnError)
	pipeName := fs.String("pipe", "", "Windows named pipe path")
	pid := fs.Uint("pid", 0, "Expected server PID")
	createdHigh := fs.Uint("created-high", 0, "Expected server process creation Filetime high")
	createdLow := fs.Uint("created-low", 0, "Expected server process creation Filetime low")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *pipeName == "" || *pid == 0 {
		fmt.Fprintln(os.Stderr, "missing_descriptor")
		return 2
	}

	sess, err := mcppipe.DialSession(mcppipe.Descriptor{
		PipeName:    *pipeName,
		PID:         uint32(*pid),
		CreatedHigh: uint32(*createdHigh),
		CreatedLow:  uint32(*createdLow),
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "dial_failed: %v\n", err)
		return 1
	}
	defer sess.Close()

	// Signal readiness on stderr; stdout carries exclusively raw length-prefixed frames.
	if _, err := io.WriteString(os.Stderr, "READY\n"); err != nil {
		return 1
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 2)

	// Pipe -> stdout
	go func() {
		for {
			frame, err := sess.ReadFrame(ctx)
			if err != nil {
				errCh <- err
				return
			}
			if err := mcppipe.WriteStreamFrame(os.Stdout, frame); err != nil {
				errCh <- err
				return
			}
		}
	}()

	// stdin -> Pipe
	go func() {
		for {
			frame, err := mcppipe.ReadStreamFrame(os.Stdin)
			if err != nil {
				errCh <- err
				return
			}
			if err := sess.WriteFrame(frame); err != nil {
				errCh <- err
				return
			}
		}
	}()

	<-errCh
	cancel()
	sess.Close()
	return 0
}

func runCheckProfile(args []string) int {
	fs := flag.NewFlagSet("check-profile", flag.ContinueOnError)
	targetPath := fs.String("path", "", "Profile directory path to verify")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	res := mcppipe.CheckProfilePath(*targetPath)
	raw, _ := json.Marshal(res)
	_, _ = os.Stdout.Write(append(raw, '\n'))
	if !res.OK {
		return 1
	}
	return 0
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: zoar-mcp-pipe <serve|dial|check-profile>")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "serve":
		os.Exit(runServe())
	case "dial":
		os.Exit(runDial(os.Args[2:]))
	case "check-profile":
		os.Exit(runCheckProfile(os.Args[2:]))
	default:
		fmt.Fprintln(os.Stderr, "unknown subcommand")
		os.Exit(2)
	}
}
