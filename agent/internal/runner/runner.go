// Package runner is the agent's main loop: a report every reportSec, a cheap signed poll every few
// seconds for jobs, jobs run in the background, and backoff while the server is unreachable.
package runner

import (
	"context"
	"errors"
	"log"
	"reflect"
	"sync"
	"time"

	"github.com/homenet/agent/internal/client"
	"github.com/homenet/agent/internal/collect"
	"github.com/homenet/agent/internal/jobs"
	"github.com/homenet/agent/internal/local"
	"github.com/homenet/agent/internal/probe"
	"github.com/homenet/agent/internal/protocol"
	"github.com/homenet/agent/internal/state"
)

const pollEvery = 5 * time.Second

type Runner struct {
	St        *state.State
	StatePath string
	C         *client.Client
	Log       *log.Logger

	coll    *collect.Collector
	mu      sync.Mutex
	reach   []string
	running map[string]bool
	jobsSem chan struct{}
}

// ErrRevoked stops the agent: the server no longer accepts it.
var ErrRevoked = errors.New("the server revoked this agent; pair it again to bring it back")

func New(st *state.State, statePath string, c *client.Client, logger *log.Logger) *Runner {
	return &Runner{St: st, StatePath: statePath, C: c, Log: logger, coll: collect.New(), running: map[string]bool{}, jobsSem: make(chan struct{}, 4)}
}

func (r *Runner) config() protocol.Config {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.St.Config
}

// apply takes a verified server reply: new config (saved), reach targets, and jobs to start.
func (r *Runner) apply(ctx context.Context, p protocol.PollResponse) {
	r.mu.Lock()
	if p.Config.ReportSec > 0 && !reflect.DeepEqual(p.Config, r.St.Config) {
		r.St.Config = p.Config
		if err := r.St.Save(r.StatePath); err != nil {
			r.Log.Printf("saving config: %v", err)
		}
	}
	r.reach = p.ReachTargets
	r.mu.Unlock()
	for _, j := range p.Jobs {
		r.startJob(ctx, j)
	}
}

func (r *Runner) startJob(ctx context.Context, j protocol.Job) {
	r.mu.Lock()
	if r.running[j.ID] {
		r.mu.Unlock()
		return
	}
	r.running[j.ID] = true
	r.mu.Unlock()
	go func() {
		defer func() {
			r.mu.Lock()
			delete(r.running, j.ID)
			r.mu.Unlock()
		}()
		select {
		case r.jobsSem <- struct{}{}:
		case <-ctx.Done():
			return
		}
		defer func() { <-r.jobsSem }()
		r.Log.Printf("job %s: %s", j.ID, j.Params.Kind)
		res := jobs.Run(j, r.config(), local.Dir(r.StatePath), r.coll.ARP)
		if !res.OK {
			r.Log.Printf("job %s failed: %s", j.ID, res.Error)
		}
		for attempt := 0; attempt < 5; attempt++ {
			err := r.C.Post("/api/v1/agent/jobs/"+j.ID+"/result", res, false, nil)
			if err == nil {
				return
			}
			var ae *client.APIError
			if errors.As(err, &ae) && ae.Status < 500 {
				r.Log.Printf("job %s result refused: %v", j.ID, err)
				return
			}
			select {
			case <-time.After(time.Duration(attempt+1) * 5 * time.Second):
			case <-ctx.Done():
				return
			}
		}
	}()
}

// BuildReport collects a report plus the probes the config asks for.
func (r *Runner) BuildReport() protocol.Report {
	cfg := r.config()
	rep := r.coll.Collect(cfg)
	if cfg.WANProbe && len(cfg.WANTargets) > 0 {
		rep.WAN = probe.TCP(cfg.WANTargets, 3*time.Second)
	}
	r.mu.Lock()
	targets := append([]string(nil), r.reach...)
	r.mu.Unlock()
	if cfg.Reachability && len(targets) > 0 {
		rep.Reach = probe.Ping(targets, 16)
	}
	rep.Controls = local.Controls(local.Dir(r.StatePath))
	rep.Normalize()
	return rep
}

func (r *Runner) report(ctx context.Context) error {
	var p protocol.PollResponse
	if err := r.C.Post("/api/v1/agent/report", r.BuildReport(), true, &p); err != nil {
		return err
	}
	r.apply(ctx, p)
	return nil
}

func (r *Runner) poll(ctx context.Context) error {
	var p protocol.PollResponse
	if err := r.C.Post("/api/v1/agent/poll", nil, true, &p); err != nil {
		return err
	}
	r.apply(ctx, p)
	return nil
}

func fatal(err error) bool {
	var ae *client.APIError
	return errors.As(err, &ae) && ae.Fatal()
}

// Run loops until ctx ends or the server revokes the agent.
func (r *Runner) Run(ctx context.Context) error {
	r.Log.Printf("homenet-agent %s: reporting to %s as %s", protocol.Version, r.C.Base, r.St.Name)
	// The first report primes CPU and network counters; a second one shortly after has rates.
	_ = r.report(ctx)
	nextReport := time.Now().Add(5 * time.Second)
	backoff := time.Duration(0)
	failures := 0
	tick := time.NewTicker(pollEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
		}
		if backoff > 0 {
			backoff -= pollEvery
			continue
		}
		var err error
		if time.Now().After(nextReport) {
			err = r.report(ctx)
			if err == nil {
				nextReport = time.Now().Add(time.Duration(r.config().ReportSec) * time.Second)
			}
		} else {
			err = r.poll(ctx)
		}
		if err == nil {
			if failures > 0 {
				r.Log.Printf("connected again after %d failed attempts", failures)
			}
			failures = 0
			continue
		}
		if fatal(err) {
			return ErrRevoked
		}
		failures++
		// 10 s, 20 s, 40 s … up to 5 minutes.
		backoff = min(time.Duration(1<<min(failures-1, 5))*10*time.Second, 5*time.Minute)
		if failures == 1 || failures%10 == 0 {
			r.Log.Printf("server unreachable (%v); retrying in %s", err, backoff)
		}
	}
}
