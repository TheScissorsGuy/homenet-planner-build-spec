// Package protocol mirrors the server's agent contract (shared/src/agents.ts): the JSON shapes and
// the strings that get signed. Keep the two in step; the server validates everything it receives.
package protocol

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strings"
)

// Version is the agent version, set at build time with -ldflags "-X .../protocol.Version=x.y.z".
var Version = "0.1.0-dev"

const Protocol = 1

const (
	HeaderAgent = "x-homenet-agent"
	HeaderTS    = "x-homenet-ts"
	HeaderSig   = "x-homenet-sig"
)

func SHA256Hex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// AgentSigningString is what the agent signs: method, path+query, unix-ms timestamp, body hash.
func AgentSigningString(method, pathWithQuery, ts string, body []byte) string {
	return fmt.Sprintf("HOMENET-AGENT-%d\n%s\n%s\n%s\n%s", Protocol, strings.ToUpper(method), pathWithQuery, ts, SHA256Hex(body))
}

// ServerSigningString is what the server signs on replies carrying config and jobs.
func ServerSigningString(agentID, ts string, body []byte) string {
	return fmt.Sprintf("HOMENET-SERVER-%d\n%s\n%s\n%s", Protocol, agentID, ts, SHA256Hex(body))
}

func Sign(priv ed25519.PrivateKey, msg string) string {
	return base64.StdEncoding.EncodeToString(ed25519.Sign(priv, []byte(msg)))
}

func Verify(pubB64, msg, sigB64 string) bool {
	pub, err := base64.StdEncoding.DecodeString(pubB64)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return false
	}
	sig, err := base64.StdEncoding.DecodeString(sigB64)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return false
	}
	return ed25519.Verify(ed25519.PublicKey(pub), []byte(msg), sig)
}

// ---- config pushed by the server ----

type HostPort struct {
	Host string `json:"host"`
	Port int    `json:"port"`
}

type BackupWatch struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	MaxAgeHours int    `json:"maxAgeHours"`
}

type Config struct {
	ReportSec         int           `json:"reportSec"`
	ARP               bool          `json:"arp"`
	Certs             bool          `json:"certs"`
	NUT               bool          `json:"nut"`
	NUTUps            string        `json:"nutUps"`
	Backups           []BackupWatch `json:"backups"`
	WANProbe          bool          `json:"wanProbe"`
	WANTargets        []HostPort    `json:"wanTargets"`
	SpeedTestURL      string        `json:"speedTestUrl"`
	SpeedTestEveryMin int           `json:"speedTestEveryMin"`
	Reachability      bool          `json:"reachability"`
	IperfServer       bool          `json:"iperfServer"`
}

func DefaultConfig() Config {
	return Config{ReportSec: 60, ARP: true, Certs: true}
}

// ---- pairing ----

type PairRequest struct {
	Code      string `json:"code"`
	PublicKey string `json:"publicKey"`
	Hostname  string `json:"hostname"`
	Platform  string `json:"platform"`
	Arch      string `json:"arch"`
	Version   string `json:"version"`
}

type PairResponse struct {
	AgentID         string `json:"agentId"`
	SiteID          string `json:"siteId"`
	Name            string `json:"name"`
	ServerPublicKey string `json:"serverPublicKey"`
	Config          Config `json:"config"`
}

// ---- report ----

type System struct {
	Hostname     string  `json:"hostname"`
	OS           string  `json:"os"`
	OSVersion    string  `json:"osVersion"`
	Kernel       string  `json:"kernel"`
	Platform     string  `json:"platform"`
	Arch         string  `json:"arch"`
	Vendor       string  `json:"vendor"`
	Model        string  `json:"model"`
	Serial       string  `json:"serial"`
	CPUModel     string  `json:"cpuModel"`
	CPUCores     int     `json:"cpuCores"`
	MemTotal     float64 `json:"memTotalBytes"`
	BootTime     string  `json:"bootTime"`
	AgentVersion string  `json:"agentVersion"`
}

type Disk struct {
	Mount string  `json:"mount"`
	Total float64 `json:"totalBytes"`
	Used  float64 `json:"usedBytes"`
}

type NetRate struct {
	Name  string  `json:"name"`
	RxBps float64 `json:"rxBps"`
	TxBps float64 `json:"txBps"`
}

type Metrics struct {
	CPUPct     *float64  `json:"cpuPct,omitempty"`
	MemUsedPct *float64  `json:"memUsedPct,omitempty"`
	MemUsed    *float64  `json:"memUsedBytes,omitempty"`
	Load1      *float64  `json:"load1,omitempty"`
	TempC      *float64  `json:"tempC,omitempty"`
	Disks      []Disk    `json:"disks"`
	Nets       []NetRate `json:"nets"`
}

type Interface struct {
	Name      string   `json:"name"`
	MAC       string   `json:"mac"`
	MTU       int      `json:"mtu"`
	Up        bool     `json:"up"`
	SpeedMbps *int     `json:"speedMbps,omitempty"`
	Addrs     []string `json:"addrs"`
}

type Listening struct {
	Proto   string `json:"proto"`
	Port    int    `json:"port"`
	Address string `json:"address"`
	Process string `json:"process"`
}

type ServiceState struct {
	Name  string `json:"name"`
	State string `json:"state"`
}

type ContainerPort struct {
	Port  int    `json:"port"`
	Proto string `json:"proto"`
}

type Container struct {
	ID    string          `json:"id"`
	Name  string          `json:"name"`
	Image string          `json:"image"`
	State string          `json:"state"`
	Ports []ContainerPort `json:"ports"`
}

type ARPEntry struct {
	IP  string `json:"ip"`
	MAC string `json:"mac"`
}

type Cert struct {
	Port        int      `json:"port"`
	CommonName  string   `json:"commonName"`
	SANs        []string `json:"sans"`
	Issuer      string   `json:"issuer"`
	NotBefore   string   `json:"notBefore"`
	NotAfter    string   `json:"notAfter"`
	Fingerprint string   `json:"fingerprint"`
}

type UPS struct {
	Name       string   `json:"name"`
	Status     string   `json:"status"`
	ChargePct  *float64 `json:"chargePct,omitempty"`
	RuntimeSec *float64 `json:"runtimeSec,omitempty"`
	LoadPct    *float64 `json:"loadPct,omitempty"`
}

type Backup struct {
	Name         string  `json:"name"`
	Path         string  `json:"path"`
	LastModified *string `json:"lastModified"`
}

type Probe struct {
	Target string   `json:"target"`
	OK     bool     `json:"ok"`
	RttMs  *float64 `json:"rttMs,omitempty"`
}

type Report struct {
	TS         string         `json:"ts"`
	System     System         `json:"system"`
	Metrics    Metrics        `json:"metrics"`
	Interfaces []Interface    `json:"interfaces"`
	Listening  []Listening    `json:"listening"`
	Services   []ServiceState `json:"services"`
	Containers []Container    `json:"containers"`
	ARP        []ARPEntry     `json:"arp"`
	Certs      []Cert         `json:"certs"`
	UPS        *UPS           `json:"ups,omitempty"`
	Backups    []Backup       `json:"backups"`
	WAN        []Probe        `json:"wan"`
	Reach      []Probe        `json:"reach"`
	// What the host's local actions.json allows (names only). Nil: control isn't set up here.
	Controls *Controls `json:"controls,omitempty"`
}

// Controls is the part of actions.json the server may know: never script paths or credentials.
type Controls struct {
	Reboot      bool         `json:"reboot"`
	Shutdown    bool         `json:"shutdown"`
	WOL         bool         `json:"wol"`
	Services    []string     `json:"services"`
	Containers  []string     `json:"containers"`
	Scripts     []ScriptInfo `json:"scripts"`
	Discovery   bool         `json:"discovery"`
	Credentials []string     `json:"credentials"`
}

type ScriptInfo struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// ---- poll / jobs ----

type JobParams struct {
	Kind    string `json:"kind"`
	Host    string `json:"host,omitempty"`
	Port    int    `json:"port,omitempty"`
	Seconds int    `json:"seconds,omitempty"`
	Reverse bool   `json:"reverse,omitempty"`
	Target  string `json:"target,omitempty"`
	MaxHops int    `json:"maxHops,omitempty"`
	URL     string `json:"url,omitempty"`

	// action (Target is the service/container name, MAC or script id)
	Action    string `json:"action,omitempty"`
	Broadcast string `json:"broadcast,omitempty"`
	DelaySec  int    `json:"delaySec,omitempty"`
	// discovery
	CIDRs []string `json:"cidrs,omitempty"`
	Ping  bool     `json:"ping,omitempty"`
	MDNS  bool     `json:"mdns,omitempty"`
	// config-pull (Host and Port above)
	Method        string   `json:"method,omitempty"`
	Command       string   `json:"command,omitempty"`
	Path          string   `json:"path,omitempty"`
	CredentialRef string   `json:"credentialRef,omitempty"`
	Fingerprint   string   `json:"fingerprint,omitempty"`
	Mask          []string `json:"mask,omitempty"`
	// integration-fetch (Host, Port, CredentialRef and Fingerprint above)
	Integration string            `json:"integration,omitempty"`
	Transport   string            `json:"transport,omitempty"`
	Options     map[string]string `json:"options,omitempty"`
}

type Job struct {
	ID     string    `json:"id"`
	Params JobParams `json:"params"`
}

type PollResponse struct {
	Config       Config   `json:"config"`
	ReachTargets []string `json:"reachTargets"`
	Jobs         []Job    `json:"jobs"`
}

type Hop struct {
	Hop   int      `json:"hop"`
	IP    string   `json:"ip"`
	RttMs *float64 `json:"rttMs,omitempty"`
}

type JobResult struct {
	OK          bool     `json:"ok"`
	Error       string   `json:"error,omitempty"`
	ReceivedBps *float64 `json:"receivedBps,omitempty"`
	SentBps     *float64 `json:"sentBps,omitempty"`
	Retransmits *int     `json:"retransmits,omitempty"`
	Hops        []Hop    `json:"hops,omitempty"`
	DownBps     *float64 `json:"downBps,omitempty"`
	Bytes       *float64 `json:"bytes,omitempty"`
	// action
	Output string `json:"output,omitempty"`
	// discovery
	Hosts []SweepHost `json:"hosts,omitempty"`
	// config-pull: the masked config, and the SSH host key / TLS certificate fingerprint seen
	Config      *string `json:"config,omitempty"`
	Fingerprint string  `json:"fingerprint,omitempty"`
	// integration-fetch: request id → response text, masked on this host
	Bundle map[string]string `json:"bundle,omitempty"`
}

// SweepHost is one host a discovery sweep found.
type SweepHost struct {
	IP       string   `json:"ip"`
	MAC      string   `json:"mac,omitempty"`
	Hostname string   `json:"hostname,omitempty"`
	Services []string `json:"services"`
	RttMs    *float64 `json:"rttMs,omitempty"`
}

// F returns a pointer to f (for optional JSON numbers).
func F(f float64) *float64 { return &f }

// I returns a pointer to i.
func I(i int) *int { return &i }

// Normalize replaces nil slices with empty ones: the server expects arrays, and Go marshals a nil
// slice as null.
func (r *Report) Normalize() {
	if r.Metrics.Disks == nil {
		r.Metrics.Disks = []Disk{}
	}
	if r.Metrics.Nets == nil {
		r.Metrics.Nets = []NetRate{}
	}
	if r.Interfaces == nil {
		r.Interfaces = []Interface{}
	}
	for i := range r.Interfaces {
		if r.Interfaces[i].Addrs == nil {
			r.Interfaces[i].Addrs = []string{}
		}
	}
	if r.Listening == nil {
		r.Listening = []Listening{}
	}
	if r.Services == nil {
		r.Services = []ServiceState{}
	}
	if r.Containers == nil {
		r.Containers = []Container{}
	}
	for i := range r.Containers {
		if r.Containers[i].Ports == nil {
			r.Containers[i].Ports = []ContainerPort{}
		}
	}
	if r.ARP == nil {
		r.ARP = []ARPEntry{}
	}
	if r.Certs == nil {
		r.Certs = []Cert{}
	}
	for i := range r.Certs {
		if r.Certs[i].SANs == nil {
			r.Certs[i].SANs = []string{}
		}
	}
	if r.Backups == nil {
		r.Backups = []Backup{}
	}
	if r.WAN == nil {
		r.WAN = []Probe{}
	}
	if r.Reach == nil {
		r.Reach = []Probe{}
	}
}
