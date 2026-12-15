import { describe, expect, it } from 'vitest';
import { isAllowedHost } from '../src/core/net-guard.js';

describe('isAllowedHost', () => {
  it.each([
    'localhost',
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.5',
    '192.168.1.1',
    '169.254.10.10',
    '100.100.1.1',
    '::1',
    '[fd00::1]',
    'fe80::1',
    '::ffff:192.168.1.10',
    'nas',
    'pihole.home.arpa',
    'printer.local',
    'router.lan',
  ])('allows LAN destination %s', (h) => expect(isAllowedHost(h, [])).toBe(true));

  it.each([
    'example.com',
    '8.8.8.8',
    '172.32.0.1',
    '2001:4860:4860::8888',
    'fonts.googleapis.com',
    '::ffff:8.8.8.8',
  ])('blocks internet destination %s', (h) => expect(isAllowedHost(h, [])).toBe(false));

  it('honours explicit allowlist entries and their subdomains', () => {
    expect(isAllowedHost('api.example.com', ['example.com'])).toBe(true);
    expect(isAllowedHost('example.org', ['example.com'])).toBe(false);
  });
});
