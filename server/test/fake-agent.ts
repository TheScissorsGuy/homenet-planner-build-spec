import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { agentSigningString, type AgentReportInput } from '@homenet/shared';
import { rawPublicKey } from '../src/agents/keys.js';

/** A fake agent: its own Ed25519 key, signing requests the way the Go agent does. */
export class FakeAgent {
  readonly keys = crypto.generateKeyPairSync('ed25519');
  id = '';
  serverKey = '';
  constructor(private readonly app: FastifyInstance) {}
  get publicKey() {
    return rawPublicKey(this.keys.publicKey);
  }
  async pair(code: string, hostname: string) {
    const res = await this.app.inject({
      method: 'POST',
      url: '/api/v1/agent/pair',
      payload: {
        code,
        publicKey: this.publicKey,
        hostname,
        platform: 'linux',
        arch: 'amd64',
        version: '0.1.0',
      },
    });
    if (res.statusCode === 200) {
      this.id = res.json().agentId;
      this.serverKey = res.json().serverPublicKey;
    }
    return res;
  }
  async send(url: string, payload: unknown, opts: { ts?: number; tamper?: boolean; sig?: string } = {}) {
    const body = JSON.stringify(payload ?? {});
    const ts = String(opts.ts ?? Date.now());
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    const sig =
      opts.sig ??
      crypto
        .sign(null, Buffer.from(agentSigningString('POST', url, ts, hash)), this.keys.privateKey)
        .toString('base64');
    return this.app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        'x-homenet-agent': this.id,
        'x-homenet-ts': ts,
        'x-homenet-sig': sig,
      },
      payload: opts.tamper ? body.replace('nas', 'NAS') : body,
    });
  }
  report(r: AgentReportInput, opts?: Parameters<FakeAgent['send']>[2]) {
    return this.send('/api/v1/agent/report', r, opts);
  }
}

export const baseReport = (over: Partial<AgentReportInput> = {}): AgentReportInput => ({
  ts: new Date().toISOString(),
  system: {
    hostname: 'nas-01',
    os: 'Debian GNU/Linux',
    osVersion: '12',
    platform: 'linux',
    arch: 'amd64',
    model: 'DS-Box 4',
    serial: 'SN-0042',
    agentVersion: '0.1.0',
  },
  metrics: {
    cpuPct: 12,
    memUsedPct: 40,
    disks: [{ mount: '/', totalBytes: 1000, usedBytes: 500 }],
    nets: [{ name: 'LAN 1', rxBps: 400e6, txBps: 20e6 }],
  },
  interfaces: [
    { name: 'LAN 1', mac: 'aa:bb:cc:00:30:20', up: true, speedMbps: 1000, addrs: ['10.0.30.20/24'] },
    { name: 'eth9', mac: 'aa:bb:cc:00:30:99', up: true, speedMbps: 1000, addrs: ['10.0.30.99/24'] },
  ],
  containers: [
    {
      id: 'c1',
      name: 'jellyfin',
      image: 'jellyfin/jellyfin:10.9',
      state: 'running',
      ports: [{ port: 8096, proto: 'tcp' }],
    },
  ],
  arp: [{ ip: '10.0.30.77', mac: 'de:ad:be:ef:00:77' }],
  ...over,
});
