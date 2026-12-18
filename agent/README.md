# HomeNet agent

A small Go program (one static binary, about 6 MB, no dependencies) that runs on a host in your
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
  HomeNet server.

## Building

```bash
make all VERSION=0.1.0
```

This builds `dist/homenet-agent-{linux,windows}-{amd64,arm64}[.exe]`. Run `make test` and
`make vet` to check the code; `make vet` also vets the Windows build. The Docker image builds and
ships these binaries automatically, and the server serves them at `/dl/agent/…`.
