import http from 'node:http';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { browserCommand, dataDirFor, lanAddresses, parseEnvFile, probePort } from '../src/portable.js';

describe('portable data folder', () => {
  const none = () => false;
  it('uses the per-user app-data folder for each OS', () => {
    expect(
      dataDirFor({
        platform: 'win32',
        env: { LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' },
        home: 'C:\\Users\\sam',
        programDir: 'D:\\HomeNet',
        exists: none,
      }),
    ).toEqual({ dir: 'C:\\Users\\sam\\AppData\\Local\\HomeNet', portable: false });
    expect(
      dataDirFor({ platform: 'win32', env: {}, home: 'C:\\Users\\sam', programDir: 'x', exists: none }).dir,
    ).toBe('C:\\Users\\sam\\AppData\\Local\\HomeNet');
    expect(
      dataDirFor({ platform: 'linux', env: {}, home: '/home/sam', programDir: '/opt/hn', exists: none }).dir,
    ).toBe('/home/sam/.local/share/homenet');
    expect(
      dataDirFor({
        platform: 'linux',
        env: { XDG_DATA_HOME: '/data/x' },
        home: '/home/sam',
        programDir: 'a',
        exists: none,
      }).dir,
    ).toBe('/data/x/homenet');
    expect(
      dataDirFor({ platform: 'darwin', env: {}, home: '/Users/sam', programDir: 'a', exists: none }).dir,
    ).toBe('/Users/sam/Library/Application Support/HomeNet');
  });

  it('keeps data next to the program when a data folder is there, and DATA_DIR wins over both', () => {
    const exists = (p: string) => p === '/media/usb/HomeNet/data';
    expect(
      dataDirFor({ platform: 'linux', env: {}, home: '/home/sam', programDir: '/media/usb/HomeNet', exists }),
    ).toEqual({
      dir: '/media/usb/HomeNet/data',
      portable: true,
    });
    expect(
      dataDirFor({
        platform: 'linux',
        env: { DATA_DIR: '/srv/hn' },
        home: '/home/sam',
        programDir: '/media/usb/HomeNet',
        exists,
      }),
    ).toEqual({ dir: '/srv/hn', portable: false });
  });
});

describe('settings file', () => {
  it('reads KEY=value lines, skipping comments, blanks and junk, and unquotes values', () => {
    expect(
      parseEnvFile(
        '# comment\r\nPORT=8090\n\n  SEED_DEMO = false \nBACKUP_PASSPHRASE="two words"\nX=\'y\'\nnot a setting\n# HOST=127.0.0.1\nEMPTY=\n',
      ),
    ).toEqual({ PORT: '8090', SEED_DEMO: 'false', BACKUP_PASSPHRASE: 'two words', X: 'y', EMPTY: '' });
  });
});

describe('ports and browser', () => {
  it('tells a free port from a taken one', async () => {
    // Something that isn't HomeNet: it takes the port and drops whatever connects.
    const srv = net.createServer((s) => s.destroy());
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    expect(await probePort(port, '127.0.0.1')).toBe('busy');
    await new Promise<void>((r) => srv.close(() => r()));
    expect(await probePort(port, '127.0.0.1')).toBe('free');
  });

  it('recognises a HomeNet that is already running', async () => {
    const srv = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(req.url === '/api/v1/health' ? '{"ok":true,"version":"0.1.0","outboundBlocked":0}' : '{}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    expect(await probePort(port, '127.0.0.1')).toBe('homenet');
    await new Promise<void>((r) => srv.close(() => r()));
  });

  it('opens the default browser the way each OS expects', () => {
    expect(browserCommand('http://localhost:8080/', 'win32')).toEqual([
      'cmd',
      ['/c', 'start', '', 'http://localhost:8080/'],
    ]);
    expect(browserCommand('http://localhost:8080/', 'darwin')[0]).toBe('open');
    expect(browserCommand('http://localhost:8080/', 'linux')[0]).toBe('xdg-open');
  });

  it('lists only external IPv4 addresses', () => {
    const iface = (address: string, family: 'IPv4' | 'IPv6', internal: boolean) =>
      ({ address, family, internal, netmask: '', mac: '', cidr: null }) as never;
    expect(
      lanAddresses({
        lo: [iface('127.0.0.1', 'IPv4', true)],
        eth0: [iface('192.168.1.20', 'IPv4', false), iface('fe80::1', 'IPv6', false)],
      }),
    ).toEqual(['192.168.1.20']);
  });
});
