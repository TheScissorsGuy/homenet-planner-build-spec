# HomeNet agent

A small Go program (one static binary, about 7 MB, no dependencies) that runs on a host in your
network and reports to **your** HomeNet Planner server. It never talks to anything else unless you
switch on a feature that needs to (the WAN probe and speed test, both off by default).

What it does:

- **Host metrics.** CPU, memory, load, temperature, disks, per-interface traffic, uptime.
- **Auto-fill.** OS, interfaces, MACs, IPs, listening ports with process names, Docker containers,
  and certificates on local TLS ports. The server shows these as a diff on the device; nothing
  changes until you approve.
- **Passive sightings.** Reads the host's ARP cache, sending no packets, so "last seen" stays
  current for other devices.
- **Optional, set per agent in Connect → Agents:**
  - UPS state via NUT (`upsc`).
  - Backup freshness, by watching a file or folder's modified time.
  - Reachability checks of other devices.
  - WAN probe and speed test.
  - Acting as an iperf3 endpoint.
- **On-demand jobs** that the server asks for: iperf3 throughput between two agents, traceroute
  from an agent, speed test.
- **Control and ops (off unless the host's own files allow it).** Allowlisted actions (reboot,
  shutdown, Wake-on-LAN, restart a service or container, run a named script), LAN discovery
  sweeps, and config backups of other devices over SSH, HTTPS or a local file. See
  [Control and ops](#control-and-ops).

## How it talks to the server

The agent polls the server over HTTP(S) every 5 s and sends a report every 60 s by default. The
server never connects to the agent, so the agent needs no open ports and works behind NAT or a
host firewall.

**Pairing.** In the app, open **Connect → Agents → Pair agent**. You get a one-time code, valid for
30 minutes. The agent then:

1. creates an Ed25519 key pair;
2. sends its public key with the code;
3. receives the server's public key.

The private key stays in the agent's state file. The server stores only the agent's public key and
a hash of the code.

**Every request is signed.** The agent signs the method, path, timestamp and a SHA-256 of the
body. The server rejects:

- requests signed by a key it doesn't know;
- requests whose clock is more than 5 minutes off;
- replayed requests.

**Replies are signed too.** The agent ignores any reply that isn't signed by the key it received
at pairing. A proxy or a spoofed server therefore can't hand it jobs.

**Revoking.** Revoke an agent from the app, and it exits for good (exit code 3) on its next poll.

## Install on Linux (Debian/Ubuntu/Raspberry Pi OS/Fedora…, amd64 or arm64)

Copy the command that the pairing dialog shows. It looks like this:

```bash
curl -fsSL http://homenet.lan:8080/dl/agent/install.sh | sudo sh -s -- --server http://homenet.lan:8080 --code ABCD-2345
```

The script:

1. downloads the binary for your CPU from your HomeNet server;
2. checks its SHA-256 against the `x-checksum-sha256` header;
3. installs it to `/usr/local/bin/homenet-agent`;
4. pairs it, saving state to `/etc/homenet-agent/agent.json` (mode 0600);
5. installs and starts the `homenet-agent` systemd service.

The service is hardened: `ProtectSystem=strict`, `NoNewPrivileges`, and a private `/tmp`.

Options:

- `--insecure`: accept a self-signed HTTPS certificate. Requests are still signed, so this only
  skips the TLS identity check.
- `--no-service`: pair only.

**Raspberry Pi.** Use a 64-bit OS (Raspberry Pi OS 64-bit, Ubuntu). 32-bit `armv7` isn't built.
Temperature comes from `/sys/class/thermal`.

**Without systemd** (Alpine/OpenRC, containers…), pair and then run it under your own supervisor:

```bash
sudo homenet-agent pair --server http://homenet.lan:8080 --code ABCD-2345
```

```bash
sudo homenet-agent run
```

## Install on Windows (10/11/Server 2019+, amd64 or arm64)

In an **elevated** PowerShell, run the two commands that the pairing dialog shows:

```powershell
iwr http://homenet.lan:8080/dl/agent/install.ps1 -UseBasicParsing -OutFile $env:TEMP\hn-install.ps1
powershell -ExecutionPolicy Bypass -File $env:TEMP\hn-install.ps1 -Server http://homenet.lan:8080 -Code ABCD-2345
```

The script installs to `C:\Program Files\HomeNet\homenet-agent.exe` and keeps its state in
`%ProgramData%\HomeNet\agent.json`, readable by Administrators and SYSTEM only. It registers the
**HomeNetAgent** service, set to start automatically and restart on failure.

Options: `-Insecure` and `-NoService`.

## Control and ops

Nothing here works until **two** switches are both on:

1. **On the host:** `actions.json` in the agent's folder (`/etc/homenet-agent/` on Linux,
   `%ProgramData%\HomeNet\` on Windows) lists exactly what this host may do.
2. **On the server:** an Owner turns on "Allow control" for the agent in Connect → Agents.

The server can only _ask_ for something. The agent checks every job against `actions.json` again
before it runs. A compromised server therefore can't make the agent do anything you haven't
listed, and it can never run an arbitrary command.

```json
{
  "reboot": false,
  "shutdown": true,
  "wol": true,
  "services": ["pihole-FTL", "nginx"],
  "containers": ["homeassistant"],
  "scripts": {
    "flush-dns": {
      "label": "Flush DNS cache",
      "path": "/usr/local/bin/flush-dns.sh",
      "args": [],
      "timeoutSec": 30
    }
  },
  "discovery": true,
  "files": ["/etc/pihole/pihole.toml"]
}
```

- `services` and `containers` hold exact names. `"*"` allows any name that is a plain
  identifier, so shell metacharacters are always refused.
- Each script's `path` must be absolute. The server sees only its id and label.
- `files` holds exact absolute paths that config backups may read. Wildcards aren't accepted,
  and the agent's own folder is always refused.
- `actions.json` must not be writable by group or others.

### Credentials for config backups

Config backups use the **agent-pulls** model. The server stores no passwords, keys or tokens.
It stores only a _credential reference_, which is a name. That name points into
`credentials.json`, which sits next to `actions.json` on the agent host:

```json
{
  "core-switch": {
    "host": "10.0.10.2",
    "username": "backup",
    "privateKeyFile": "/etc/homenet-agent/backup_ed25519",
    "commands": ["/export"]
  },
  "opnsense": { "host": "10.0.10.1", "token": "…" }
}
```

```bash
sudo chmod 600 /etc/homenet-agent/credentials.json
```

How credentials are protected:

- **Permissions.** The agent refuses a `credentials.json` that group or others can read. When
  the agent runs as root, the file must also be owned by root.
- **Host binding.** Each credential is bound to one `host`. A job that asks to use it against any
  other address fails.
- **Command allowlist.** `commands` optionally limits which SSH commands may run with that
  credential.
- **LAN only.** Pulls go to LAN addresses only. The name is resolved once, and the agent connects
  to that exact IP.
- **First-use pinning.** The first SSH host key or HTTPS certificate seen is pinned on the server.
  If it changes later, the pull fails until an Owner clicks "Unpin".
- **Masking.** Secrets in a pulled config (passwords, keys, SNMP communities, PSKs, private key
  blocks) are masked on the agent before upload and masked again on the server.

To see what the agent will report to the server (names only, never secrets), run:

```bash
sudo homenet-agent controls
```

This also checks both files and exits non-zero if either is invalid.

### Integrations

An integration (Connect › Integrations) can name this agent to fetch it. The agent then runs
that system's fixed list of **read-only** requests, the same list the page shows for pasting
by hand. It masks secrets in the responses and sends them to the server. Nothing is written
to the system it reads. A login is used only to get a session for those reads, and the agent
logs out afterwards where the API allows it. Fetches need no "Allow control", like config
pulls. They use the same `credentials.json`, with the same host binding, LAN-only rule and
first-use pinning:

```json
{
  "home-assistant": { "host": "10.0.40.10", "token": "<long-lived access token>" },
  "opnsense-api": { "host": "10.0.10.1", "username": "<api key>", "password": "<api secret>" },
  "pfsense": { "host": "10.0.10.1", "username": "backup", "privateKeyFile": "/etc/homenet-agent/pf_ed25519" },
  "unifi": { "host": "10.0.10.5", "username": "readonly", "password": "…" },
  "proxmox": { "host": "10.0.30.10", "token": "homenet@pve!read=<uuid>" },
  "switches": { "host": "10.0.10.2", "community": "…" },
  "switch-v3": {
    "host": "10.0.10.3",
    "username": "homenet",
    "password": "<auth password>",
    "authProtocol": "SHA256",
    "privPassword": "<priv password>",
    "privProtocol": "AES"
  },
  "nut-monitor": { "host": "10.0.30.20", "username": "monuser", "password": "…" }
}
```

| Kind                               | Credential                                                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Home Assistant                     | `token` (a long-lived access token from a non-admin user)                                                   |
| OPNsense                           | `username` / `password` = API key / secret                                                                  |
| pfSense                            | SSH: `username` plus `privateKeyFile` or `password`. Runs only `cat /conf/config.xml`                       |
| UniFi, Omada                       | `username` / `password` of a read-only local account                                                        |
| Proxmox                            | `token` as `user@realm!tokenid=secret` (a token with PVEAuditor is enough)                                  |
| Docker                             | none: reads the local Docker Unix socket (`/var/run/docker.sock`, or `HOMENET_DOCKER_SOCK`; not on Windows) |
| SNMP                               | `community` (v2c), or `username`, `password`, `authProtocol`, `privPassword`, `privProtocol` (v3)           |
| Pi-hole, AdGuard, NUT, Uptime Kuma | optional `password` (plus `username` where the system has one)                                              |

Home Assistant also reads Z-Wave routes (Z-Wave JS) and Matter diagnostics where those integrations
are set up. For Thread links, set the integration's **OTBR REST port** option (8081 for the
OpenThread Border Router add-on, which must expose it): the agent then reads `/diagnostics` and
`/node` from the border router on the same host, without sending it the Home Assistant token.

SNMP walks only the interface, LLDP, bridge and system subtrees. Each response is capped at 8 MB
and a whole fetch at 16 MB.

### Discovery

With `"discovery": true`, the server can ask for a sweep of private IPv4 ranges, /22 or smaller.
The sweep uses ping, one mDNS query and the ARP cache. Hosts it finds that HomeNet doesn't know
land in the Discovery queue, where you approve them as devices or ignore them.

### Power-loss playbook

The server's playbook uses the same `shutdown` and `wol` actions, in tiers (clients → servers →
storage → network). Each step is still checked against the host's `actions.json`.

## Optional tools

The agent works without these. A job that needs a missing tool fails with a clear message.

| Feature                 | Linux                                               | Windows                |
| ----------------------- | --------------------------------------------------- | ---------------------- |
| Throughput tests        | `iperf3` (`apt install iperf3`)                     | `iperf3.exe` on `PATH` |
| Traceroute              | `traceroute` or `tracepath`                         | built-in `tracert`     |
| Ping-based reachability | built-in `ping`                                     | built-in `ping`        |
| UPS                     | `nut-client` (`upsc`)                               | NUT for Windows        |
| Docker containers       | read from `/var/run/docker.sock` when it's readable | —                      |

Throughput tests run between two agents. The target agent needs "Can be an iperf3 endpoint" turned
on in its settings. It then starts a one-shot `iperf3 -s -1` only when a test is requested, so no
port is left open.

## Commands

```
homenet-agent pair --server URL --code CODE [--insecure] [--force] [--state FILE]
homenet-agent install | uninstall         # service (systemd / Windows SCM)
homenet-agent run                         # foreground
homenet-agent status                      # paired server, agent id, last contact
homenet-agent report                      # print one report as JSON; sends nothing
homenet-agent controls                    # check actions.json/credentials.json, print what's allowed
homenet-agent version
```

Override the state file with `--state` or `HOMENET_AGENT_STATE`.

## Privacy and network notes

- **Collected:** what the agent reports is exactly what `homenet-agent report` prints. Run it to
  see before you pair.
- **Not collected:** no file contents, command lines or user data are sent. Process _names_ are
  sent only for listening ports.
- **Certificates:** to read certificates, the agent opens a TLS connection to its own listening
  TCP ports on `127.0.0.1`/`::1`. It checks at most 32 ports, every 6 h. Turn this off with
  "Certificates" in the agent's settings.
- **Off by default:**
  - The WAN probe makes TCP connections to the targets you set (default `1.1.1.1:53` and
    `9.9.9.9:53`).
  - The speed test downloads from a URL _you_ enter.
- **Server traffic:** apart from the opt-in features above, the agent only connects to your
  HomeNet server. With control on, it also connects to the LAN hosts that the jobs you allowed
  name (config pulls, Wake-on-LAN broadcasts, discovery sweeps). It never connects to public
  addresses for these.

## Building

```bash
make all VERSION=0.1.0
```

This builds `dist/homenet-agent-{linux,windows}-{amd64,arm64}[.exe]`. Run `make test` and
`make vet` to check the code; `make vet` also vets the Windows build. The Docker image builds and
ships these binaries automatically, and the server serves them at `/dl/agent/…`.
