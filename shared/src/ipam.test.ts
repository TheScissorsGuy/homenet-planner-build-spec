import { describe, expect, it } from 'vitest';
import {
  addressScope,
  carve,
  cidrContains,
  cidrContainsCidr,
  cidrInfo,
  cidrOverlaps,
  compareCidrs,
  compareIps,
  freeBlocks,
  ipAdd,
  isReservedInCidr,
  nextFreeIp,
  normalizeCidr,
  normalizeIp,
  parseCidr,
  parseIp,
  prefixForHosts,
  rangeContains,
  rangesOverlap,
  splitCidr,
} from './ipam';

describe('parse and format', () => {
  it('parses IPv4 strictly', () => {
    expect(parseIp('10.0.20.5')).toEqual({ family: 4, value: 0x0a001405n });
    for (const bad of ['10.0.20', '10.0.20.256', '10.0.020.5', '1.2.3.4.5', ' ', 'a.b.c.d', '-1.0.0.0'])
      expect(parseIp(bad), bad).toBeNull();
  });

  it('parses IPv6 forms and formats per RFC 5952', () => {
    expect(normalizeIp('2001:0DB8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::1');
    expect(normalizeIp('::')).toBe('::');
    expect(normalizeIp('::1')).toBe('::1');
    expect(normalizeIp('fe80::')).toBe('fe80::');
    expect(normalizeIp('2001:db8:0:1:0:0:0:1')).toBe('2001:db8:0:1::1'); // longest run wins
    expect(normalizeIp('2001:db8:0:0:1:0:0:1')).toBe('2001:db8::1:0:0:1'); // tie → first run
    expect(normalizeIp('2001:db8:1:1:1:1:0:1')).toBe('2001:db8:1:1:1:1:0:1'); // single zero not compressed
    expect(normalizeIp('::ffff:192.0.2.1')).toBe('::ffff:c000:201');
    for (const bad of [
      '1::2::3',
      '1:2:3:4:5:6:7:8:9',
      'fe80::1%eth0',
      '12345::',
      ':::',
      '1:2:3:4:5:6:7::8:9',
    ])
      expect(parseIp(bad), bad).toBeNull();
  });

  it('parses CIDRs, clearing host bits unless strict', () => {
    expect(normalizeCidr('10.0.20.5/24')).toBe('10.0.20.0/24');
    expect(parseCidr('10.0.20.5/24', true)).toBeNull();
    expect(normalizeCidr('10.0.20.5')).toBe('10.0.20.5/32');
    expect(normalizeCidr('2001:db8:abcd:12::7/64')).toBe('2001:db8:abcd:12::/64');
    expect(normalizeCidr('0.0.0.0/0')).toBe('0.0.0.0/0');
    for (const bad of ['10.0.0.0/33', '10.0.0.0/-1', '::/129', '10.0.0.0/24/1', '/24', '10.0.0.0/2x'])
      expect(parseCidr(bad), bad).toBeNull();
  });
});

describe('cidrInfo', () => {
  it('describes an IPv4 /24', () => {
    expect(cidrInfo('192.168.1.77/24')).toMatchObject({
      cidr: '192.168.1.0/24',
      network: '192.168.1.0',
      broadcast: '192.168.1.255',
      firstHost: '192.168.1.1',
      lastHost: '192.168.1.254',
      size: '256',
      usable: '254',
      netmask: '255.255.255.0',
      wildcard: '0.0.0.255',
      scope: 'private',
      reverseZone: '1.168.192.in-addr.arpa',
    });
  });

  it('treats /31 and /32 as all-usable (RFC 3021)', () => {
    expect(cidrInfo('10.0.0.0/31')).toMatchObject({ usable: '2', broadcast: null, firstHost: '10.0.0.0' });
    expect(cidrInfo('10.0.0.9/32')).toMatchObject({
      usable: '1',
      firstHost: '10.0.0.9',
      lastHost: '10.0.0.9',
    });
    expect(cidrInfo('10.0.0.0/30')).toMatchObject({
      usable: '2',
      firstHost: '10.0.0.1',
      lastHost: '10.0.0.2',
    });
  });

  it('describes an IPv6 /64', () => {
    const i = cidrInfo('fd12:3456:789a:10::/64')!;
    expect(i.size).toBe((2n ** 64n).toString());
    expect(i.usable).toBe(i.size);
    expect(i.broadcast).toBeNull();
    expect(i.netmask).toBeNull();
    expect(i.scope).toBe('ula');
    expect(i.lastHost).toBe('fd12:3456:789a:10:ffff:ffff:ffff:ffff');
    expect(i.reverseZone).toBe('0.1.0.0.a.9.8.7.6.5.4.3.2.1.d.f.ip6.arpa');
  });

  it('classifies address scopes', () => {
    expect(addressScope('172.31.255.255')).toBe('private');
    expect(addressScope('172.32.0.1')).toBe('public');
    expect(addressScope('100.64.1.1')).toBe('cgnat');
    expect(addressScope('169.254.3.3')).toBe('link-local');
    expect(addressScope('fe80::1')).toBe('link-local');
    expect(addressScope('2606:4700::1111')).toBe('public');
  });
});

describe('relations', () => {
  it('contains, overlaps, nests', () => {
    expect(cidrContains('10.0.20.0/24', '10.0.20.255')).toBe(true);
    expect(cidrContains('10.0.20.0/24', '10.0.21.0')).toBe(false);
    expect(cidrContains('10.0.20.0/24', '::1')).toBe(false);
    expect(cidrOverlaps('10.0.0.0/16', '10.0.20.0/24')).toBe(true);
    expect(cidrOverlaps('10.0.20.0/25', '10.0.20.128/25')).toBe(false);
    expect(cidrOverlaps('10.0.0.0/8', '::/0')).toBe(false);
    expect(cidrContainsCidr('10.0.0.0/16', '10.0.20.0/24')).toBe(true);
    expect(cidrContainsCidr('10.0.20.0/24', '10.0.0.0/16')).toBe(false);
  });

  it('orders addresses numerically, v4 before v6', () => {
    const sorted = ['10.0.0.10', '::1', '10.0.0.9', '9.255.255.255'].sort(compareIps);
    expect(sorted).toEqual(['9.255.255.255', '10.0.0.9', '10.0.0.10', '::1']);
    expect(['10.0.20.0/24', '10.0.0.0/16', '10.0.3.0/24'].sort(compareCidrs)).toEqual([
      '10.0.0.0/16',
      '10.0.3.0/24',
      '10.0.20.0/24',
    ]);
  });

  it('ranges', () => {
    const pool = { start: '10.0.20.100', end: '10.0.20.199' };
    expect(rangeContains(pool, '10.0.20.150')).toBe(true);
    expect(rangeContains(pool, '10.0.20.200')).toBe(false);
    expect(rangesOverlap(pool, { start: '10.0.20.199', end: '10.0.20.250' })).toBe(true);
    expect(rangesOverlap(pool, { start: '10.0.20.200', end: '10.0.20.250' })).toBe(false);
  });

  it('flags IPv4 network and broadcast addresses', () => {
    expect(isReservedInCidr('10.0.20.0/24', '10.0.20.0')).toBe(true);
    expect(isReservedInCidr('10.0.20.0/24', '10.0.20.255')).toBe(true);
    expect(isReservedInCidr('10.0.20.0/24', '10.0.20.1')).toBe(false);
    expect(isReservedInCidr('10.0.20.0/31', '10.0.20.0')).toBe(false);
  });

  it('adds with bounds', () => {
    expect(ipAdd('10.0.0.255', 1)).toBe('10.0.1.0');
    expect(ipAdd('255.255.255.255', 1)).toBeNull();
    expect(ipAdd('2001:db8::ffff', 1)).toBe('2001:db8::1:0');
  });
});

describe('nextFreeIp', () => {
  it('skips network, used addresses and DHCP pools', () => {
    expect(nextFreeIp('10.0.20.0/24', [])).toBe('10.0.20.1');
    expect(nextFreeIp('10.0.20.0/24', ['10.0.20.1', '10.0.20.2'])).toBe('10.0.20.3');
    expect(nextFreeIp('10.0.20.0/24', ['10.0.20.1'], [{ start: '10.0.20.2', end: '10.0.20.99' }])).toBe(
      '10.0.20.100',
    );
  });

  it('honours a starting point and returns null when full', () => {
    expect(nextFreeIp('10.0.20.0/24', ['10.0.20.50'], [], '10.0.20.50')).toBe('10.0.20.51');
    expect(nextFreeIp('10.0.20.0/30', ['10.0.20.1', '10.0.20.2'])).toBeNull();
    expect(nextFreeIp('10.0.20.0/24', [], [{ start: '10.0.20.0', end: '10.0.20.255' }])).toBeNull();
  });

  it('works in huge IPv6 blocks', () => {
    expect(nextFreeIp('2001:db8:0:10::/64', ['2001:db8:0:10::1'])).toBe('2001:db8:0:10::2');
  });
});

describe('split, free space and carving', () => {
  it('splits a block', () => {
    expect(splitCidr('10.0.0.0/22', 24)).toEqual([
      '10.0.0.0/24',
      '10.0.1.0/24',
      '10.0.2.0/24',
      '10.0.3.0/24',
    ]);
    expect(splitCidr('10.0.0.0/24', 22)).toEqual([]);
    expect(splitCidr('10.0.0.0/8', 24, 3)).toHaveLength(3);
  });

  it('decomposes free space into the fewest aligned blocks', () => {
    expect(freeBlocks('10.0.0.0/22', ['10.0.1.0/24'])).toEqual(['10.0.0.0/24', '10.0.2.0/23']);
    expect(freeBlocks('10.0.0.0/24', ['10.0.0.0/16'])).toEqual([]);
    expect(freeBlocks('10.0.0.0/24', ['192.168.0.0/24'])).toEqual(['10.0.0.0/24']);
  });

  it('sizes blocks from host counts', () => {
    expect(prefixForHosts(254)).toBe(24);
    expect(prefixForHosts(255)).toBe(23);
    expect(prefixForHosts(2)).toBe(31); // point-to-point (RFC 3021)
    expect(prefixForHosts(3)).toBe(29);
    expect(prefixForHosts(1)).toBe(32);
    expect(prefixForHosts(10, 6)).toBe(64);
    expect(prefixForHosts(0)).toBeNull();
  });

  it('carves largest-first around existing blocks, keeping request order', () => {
    const { results, free } = carve(
      '10.0.0.0/22',
      [
        { name: 'IoT', hosts: 50 },
        { name: 'Trusted', hosts: 200 },
        { name: 'Mgmt', prefix: 28 },
      ],
      ['10.0.0.0/24'],
    );
    expect(results.map((r) => [r.name, r.cidr])).toEqual([
      ['IoT', '10.0.2.0/26'],
      ['Trusted', '10.0.1.0/24'],
      ['Mgmt', '10.0.2.64/28'],
    ]);
    expect(free).toEqual(['10.0.2.80/28', '10.0.2.96/27', '10.0.2.128/25', '10.0.3.0/24']);
  });

  it('reports what does not fit', () => {
    const { results } = carve('10.0.0.0/24', [{ name: 'Big', hosts: 300 }, { name: 'Bad' }]);
    expect(results[0]!.error).toMatch(/doesn't fit/);
    expect(results[1]!.error).toMatch(/host count/);
  });
});

describe('network schemas', async () => {
  const { zCidr, zIpAddress, zPortSpec } = await import('./schemas/network');
  it('normalizes and explains', () => {
    expect(zIpAddress.parse(' 2001:DB8::0:1 ')).toBe('2001:db8::1');
    expect(zCidr.parse('10.0.20.0/24')).toBe('10.0.20.0/24');
    const bad = zCidr.safeParse('10.0.20.5/24');
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.message).toMatch(/did you mean 10\.0\.20\.0\/24/);
    expect(zCidr.safeParse('10.0.20.5').success).toBe(false);
    expect(zPortSpec.parse('443/TCP')).toBe('443/tcp');
    expect(zPortSpec.safeParse('443').success).toBe(false);
  });
});
