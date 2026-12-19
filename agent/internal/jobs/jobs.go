// Package jobs runs the work the server hands out: iperf3 (client, or a one-shot server when this
// agent allows it), traceroute and an HTTP download speed test, each with the system tool where one
// exists (iperf3, traceroute/tracert). Control actions, discovery sweeps and config pulls (package
// ops) run only what the host's own actions.json and credentials.json allow.
package jobs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"time"

	"github.com/homenet/agent/internal/collect"
	"github.com/homenet/agent/internal/ops"
	"github.com/homenet/agent/internal/protocol"
)

var hostRe = regexp.MustCompile(`^[A-Za-z0-9.:-]{1,253}$`)

func fail(err error) protocol.JobResult { return protocol.JobResult{OK: false, Error: err.Error()} }

// Run executes one job. allowIperfServer is this agent's own setting (re-checked here). dir holds
// the host's actions.json and credentials.json, which decide the Phase 15 jobs; arp reads the ARP
// cache for discovery sweeps.
func Run(j protocol.Job, cfg protocol.Config, dir string, arp func() []protocol.ARPEntry) protocol.JobResult {
	p := j.Params
	switch p.Kind {
	case "action":
		return ops.Action(dir, p)
	case "discovery":
		return ops.Discovery(dir, p, arp)
	case "config-pull":
		return ops.ConfigPull(dir, p)
	case "integration-fetch":
		return ops.Integration(dir, p)
	case "iperf3":
		return iperfClient(p)
	case "iperf3-server":
		if !cfg.IperfServer {
			return fail(errors.New("this agent doesn't accept iperf3 tests (iperfServer is off)"))
		}
		return iperfServer(p)
	case "traceroute":
		return traceroute(p)
	case "speedtest":
		return speedtest(p)
	default:
		return fail(fmt.Errorf("unknown job kind %q", p.Kind))
	}
}

func iperfPath() (string, error) {
	path, err := exec.LookPath("iperf3")
	if err != nil {
		return "", errors.New("iperf3 isn't installed on this host")
	}
	return path, nil
}

func iperfClient(p protocol.JobParams) protocol.JobResult {
	if !hostRe.MatchString(p.Host) || p.Port < 1 || p.Port > 65535 {
		return fail(errors.New("bad iperf3 target"))
	}
	bin, err := iperfPath()
	if err != nil {
		return fail(err)
	}
	secs := p.Seconds
	if secs < 1 || secs > 60 {
		secs = 10
	}
	args := []string{"-c", p.Host, "-p", strconv.Itoa(p.Port), "-t", strconv.Itoa(secs), "-J"}
	if p.Reverse {
		args = append(args, "-R")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(secs+30)*time.Second)
	defer cancel()
	out, runErr := exec.CommandContext(ctx, bin, args...).Output()
	res, err := collect.ParseIperf3(out)
	if err != nil {
		if runErr != nil {
			return fail(fmt.Errorf("iperf3: %w", runErr))
		}
		return fail(err)
	}
	return res
}

// iperfServer starts `iperf3 -s -1` (one client, then exit) and reports once it's listening.
// The process is stopped after two minutes if no client came.
func iperfServer(p protocol.JobParams) protocol.JobResult {
	bin, err := iperfPath()
	if err != nil {
		return fail(err)
	}
	port := p.Port
	if port < 1 || port > 65535 {
		port = 5201
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	cmd := exec.CommandContext(ctx, bin, "-s", "-1", "-p", strconv.Itoa(port))
	if err := cmd.Start(); err != nil {
		cancel()
		return fail(fmt.Errorf("iperf3 server: %w", err))
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait(); cancel() }()
	// Give it a moment to bind. Don't probe the port: with -1, a probe would be its one client.
	select {
	case err := <-done:
		return fail(fmt.Errorf("iperf3 server exited: %v", err))
	case <-time.After(800 * time.Millisecond):
	}
	return protocol.JobResult{OK: true}
}

func traceroute(p protocol.JobParams) protocol.JobResult {
	if !hostRe.MatchString(p.Target) {
		return fail(errors.New("bad traceroute target"))
	}
	hops := p.MaxHops
	if hops < 1 || hops > 64 {
		hops = 20
	}
	var name string
	var args []string
	if runtime.GOOS == "windows" {
		name, args = "tracert", []string{"-d", "-h", strconv.Itoa(hops), "-w", "1000", p.Target}
	} else {
		name, args = "traceroute", []string{"-n", "-q", "1", "-w", "1", "-m", strconv.Itoa(hops), p.Target}
		if _, err := exec.LookPath(name); err != nil {
			if _, err2 := exec.LookPath("tracepath"); err2 == nil {
				name, args = "tracepath", []string{"-n", "-m", strconv.Itoa(hops), p.Target}
			}
		}
	}
	if _, err := exec.LookPath(name); err != nil {
		return fail(fmt.Errorf("%s isn't installed on this host", name))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).Output()
	h := collect.ParseTraceroute(string(out))
	if len(h) == 0 {
		if err != nil {
			return fail(fmt.Errorf("%s: %w", name, err))
		}
		return fail(errors.New("no hops in the output"))
	}
	return protocol.JobResult{OK: true, Hops: h}
}

// speedtest downloads the configured URL for at most 15 s / 500 MB and reports the rate.
func speedtest(p protocol.JobParams) protocol.JobResult {
	req, err := http.NewRequest(http.MethodGet, p.URL, nil)
	if err != nil || (req.URL.Scheme != "http" && req.URL.Scheme != "https") {
		return fail(errors.New("speed test URL must be http:// or https://"))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req = req.WithContext(ctx)
	req.Header.Set("User-Agent", "homenet-agent/"+protocol.Version)
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.DisableCompression = true
	res, err := (&http.Client{Transport: tr}).Do(req)
	if err != nil {
		return fail(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fail(fmt.Errorf("download answered %d", res.StatusCode))
	}
	start := time.Now()
	buf := make([]byte, 256<<10)
	var n int64
	for time.Since(start) < 15*time.Second && n < 500<<20 {
		k, err := res.Body.Read(buf)
		n += int64(k)
		if err == io.EOF {
			break
		}
		if err != nil {
			if n == 0 {
				return fail(err)
			}
			break
		}
	}
	secs := time.Since(start).Seconds()
	if secs <= 0 || n == 0 {
		return fail(errors.New("nothing downloaded"))
	}
	return protocol.JobResult{OK: true, DownBps: protocol.F(float64(n) * 8 / secs), Bytes: protocol.F(float64(n))}
}
