/**
 * Core Services (§7.5): who provides gateway, DNS, DHCP, NTP and reverse-proxy service to which
 * subnets, and what silently breaks when one of them goes down.
 *
 * How a provider is found:
 * - Gateway, DNS and NTP are addresses on the subnet. A gateway address no device holds is taken
 *   to be the first router or firewall's (as the map does: one box usually routes every VLAN). An address is resolved to the device that
 *   holds it; if a service on that device (or nested under it) is marked as providing the role,
 *   the service is the provider (Pi-hole in a container, not the Proxmox host it runs on).
 *   Public addresses are "external" (a resolver on the internet); private ones not in the plan
 *   are "unknown", which is worth a warning.
 * - DHCP is the device set on the subnet. If none is set and the subnet has a DHCP range, a
 *   service marked "dhcp" with an address in the subnet is used, then the gateway; those
 *   guesses are flagged as assumed.
 * - Reverse proxies are services marked "reverse_proxy"; what depends on them comes from the
 *   service dependency list.
 */
import { addressScope, cidrContains, normalizeIp } from './ipam.js';
import { reachesPort } from './security.js';

export const CORE_ROLES = ['gateway', 'dns', 'dhcp', 'ntp', 'reverse_proxy'] as const;
export type CoreRole = (typeof CORE_ROLES)[number];
export const CORE_ROLE_LABELS: Record<CoreRole, string> = {
  gateway: 'Gateway',
  dns: 'DNS',
  dhcp: 'DHCP',
  ntp: 'NTP',
  reverse_proxy: 'Reverse proxy',
};
/** Roles a service can be marked as providing (the gateway is always a device address). */
export const SERVICE_PROVIDES = ['dns', 'dhcp', 'ntp', 'reverse_proxy', 'vpn', 'auth'] as const;
export type ServiceProvides = (typeof SERVICE_PROVIDES)[number];
export const SERVICE_PROVIDES_LABELS: Record<ServiceProvides, string> = {
  dns: 'DNS',
  dhcp: 'DHCP',
  ntp: 'NTP',
  reverse_proxy: 'Reverse proxy',
  vpn: 'VPN',
  auth: 'Sign-in (SSO)',
};

export interface CoreInput {
  devices: Array<{ id: string; name: string; type: string; status: string; onUps: boolean }>;
  services: Array<{
    id: string;
    name: string;
    hostDeviceId: string | null;
    parentServiceId: string | null;
    provides: string[];
  }>;
  serviceDeps: Array<{ serviceId: string; dependsOnServiceId: string }>;
  subnets: Array<{
    id: string;
    cidr: string;
    label: string;
    vlanId: string | null;
    gateway: string | null;
    dns: string[];
    ntp: string[];
    dhcpServerId: string | null;
    hasDhcpRange: boolean;
  }>;
  ips: Array<{ deviceId: string | null; address: string; subnetId: string | null; kind: string }>;
  policies: Array<{
    srcVlanId: string;
    dstVlanId: string;
    action: 'allow' | 'limited' | 'deny';
    ports: string[];
  }>;
}

const ROUTERS = new Set(['router', 'firewall']);

export type ProviderKind = 'device' | 'service' | 'external' | 'unknown';

export interface CoreProvider {
  /** device:<id>, service:<id> or addr:<ip>. */
  key: string;
  kind: ProviderKind;
  name: string;
  roles: CoreRole[];
  deviceId: string | null;
  serviceId: string | null;
  address: string | null;
  /** Host chain for a service, outermost first: ["pve-01", "docker-vm"]. */
  runsOn: string[];
  /** On a UPS-backed outlet (for a service: its host device); null if not a device in the plan. */
  onUps: boolean | null;
  subnetIds: string[];
  /** Devices that lose something if this provider stops (the provider itself excluded). */
  affectedDeviceIds: string[];
  /** Services that depend on it, directly or through other services. */
  affectedServiceIds: string[];
  warnings: string[];
}

export interface CoreSubnetView {
  id: string;
  cidr: string;
  label: string;
  gateway: string | null;
  /** The gateway address isn't on any device; the router was assumed. */
  gatewayAssumed: boolean;
  dns: string[];
  dhcp: string | null;
  dhcpAssumed: boolean;
  ntp: string[];
  deviceCount: number;
  warnings: Array<{ code: CoreWarningCode; message: string }>;
}

export type CoreWarningCode =
  'dns-unknown' | 'dns-single' | 'dns-blocked' | 'dhcp-missing' | 'provider-dynamic' | 'gateway-unknown';

export interface CoreReport {
  providers: CoreProvider[];
  subnets: CoreSubnetView[];
}

export function coreServices(input: CoreInput): CoreReport {
  const dev = new Map(input.devices.map((d) => [d.id, d]));
  const svc = new Map(input.services.map((s) => [s.id, s]));
  const ipOwner = new Map<string, (typeof input.ips)[number]>();
  for (const ip of input.ips) ipOwner.set(normalizeIp(ip.address) ?? ip.address, ip);

  /** The device a service ultimately runs on, and the chain of names from the outside in. */
  const chainOf = (serviceId: string): { deviceId: string | null; names: string[] } => {
    const names: string[] = [];
    let cur = svc.get(serviceId);
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.parentServiceId && svc.has(cur.parentServiceId)) {
        cur = svc.get(cur.parentServiceId)!;
        names.unshift(cur.name);
      } else {
        if (cur.hostDeviceId && dev.has(cur.hostDeviceId)) names.unshift(dev.get(cur.hostDeviceId)!.name);
        return { deviceId: cur.hostDeviceId, names };
      }
    }
    return { deviceId: null, names };
  };
  const servicesOnDevice = (deviceId: string) =>
    input.services.filter((s) => chainOf(s.id).deviceId === deviceId);

  const providers = new Map<string, CoreProvider>();
  const provider = (
    p: Omit<CoreProvider, 'roles' | 'subnetIds' | 'affectedDeviceIds' | 'affectedServiceIds' | 'warnings'>,
  ) => {
    let cur = providers.get(p.key);
    if (!cur) {
      cur = { ...p, roles: [], subnetIds: [], affectedDeviceIds: [], affectedServiceIds: [], warnings: [] };
      providers.set(p.key, cur);
    }
    return cur;
  };
  const addRole = (p: CoreProvider, role: CoreRole, subnetId: string | null) => {
    if (!p.roles.includes(role)) p.roles.push(role);
    if (subnetId && !p.subnetIds.includes(subnetId)) p.subnetIds.push(subnetId);
  };

  const fromDevice = (deviceId: string, role: CoreRole, address: string | null): CoreProvider => {
    const svcFor = servicesOnDevice(deviceId).find((s) => s.provides.includes(role));
    if (svcFor) return fromService(svcFor.id, address);
    const d = dev.get(deviceId)!;
    return provider({
      key: `device:${d.id}`,
      kind: 'device',
      name: d.name,
      deviceId: d.id,
      serviceId: null,
      address,
      runsOn: [],
      onUps: d.onUps,
    });
  };
  const fromService = (serviceId: string, address: string | null): CoreProvider => {
    const s = svc.get(serviceId)!;
    const chain = chainOf(s.id);
    const host = chain.deviceId ? dev.get(chain.deviceId) : undefined;
    const p = provider({
      key: `service:${s.id}`,
      kind: 'service',
      name: s.name,
      deviceId: chain.deviceId,
      serviceId: s.id,
      address,
      runsOn: chain.names,
      onUps: host ? host.onUps : null,
    });
    if (!p.address && address) p.address = address;
    return p;
  };
  const firstRouter = () => input.devices.find((d) => ROUTERS.has(d.type) && d.status !== 'retired');
  const unheldGateways = new Set(
    input.subnets
      .map((s) => (s.gateway ? (normalizeIp(s.gateway) ?? s.gateway) : null))
      .filter((a): a is string => !!a && !ipOwner.get(a)?.deviceId),
  );
  /** An address on a subnet → provider. */
  const fromAddress = (raw: string, role: CoreRole): CoreProvider => {
    const addr = normalizeIp(raw) ?? raw;
    const owner = ipOwner.get(addr);
    if (owner?.deviceId && dev.has(owner.deviceId)) return fromDevice(owner.deviceId, role, addr);
    // A subnet's gateway address that no device holds is taken to be the router (as for gateways).
    const router = unheldGateways.has(addr) ? firstRouter() : undefined;
    if (router) return fromDevice(router.id, role, addr);
    const scope = addressScope(addr);
    const external = scope === 'public';
    return provider({
      key: `addr:${addr}`,
      kind: external ? 'external' : 'unknown',
      name: external ? `${addr} (internet)` : `${addr} (not in the plan)`,
      deviceId: null,
      serviceId: null,
      address: addr,
      runsOn: [],
      onUps: null,
    });
  };

  const deviceIdsIn = (subnetId: string, kinds?: string[]) =>
    [
      ...new Set(
        input.ips
          .filter((ip) => ip.subnetId === subnetId && ip.deviceId && (!kinds || kinds.includes(ip.kind)))
          .map((ip) => ip.deviceId!),
      ),
    ].filter((id) => dev.get(id)?.status !== 'retired');
  const vlanOfAddress = (addr: string): string | null => {
    const owner = ipOwner.get(addr);
    const sub = owner?.subnetId
      ? input.subnets.find((s) => s.id === owner.subnetId)
      : input.subnets.find((s) => cidrContains(s.cidr, addr));
    return sub?.vlanId ?? null;
  };
  const policy = (src: string, dst: string) => {
    const cell = input.policies.find((p) => p.srcVlanId === src && p.dstVlanId === dst);
    return cell ?? { action: (src === dst ? 'allow' : 'deny') as 'allow' | 'deny', ports: [] as string[] };
  };

  const subnets: CoreSubnetView[] = [];
  for (const sub of input.subnets) {
    const warnings: CoreSubnetView['warnings'] = [];
    const devices = deviceIdsIn(sub.id);
    const dynamicDevices = deviceIdsIn(sub.id, ['dynamic', 'reservation']);
    const view: CoreSubnetView = {
      id: sub.id,
      cidr: sub.cidr,
      label: sub.label,
      gateway: null,
      gatewayAssumed: false,
      dns: [],
      dhcp: null,
      dhcpAssumed: false,
      ntp: [],
      deviceCount: devices.length,
      warnings,
    };
    const affect = (p: CoreProvider, ids: string[]) => {
      for (const id of ids)
        if (id !== p.deviceId && !p.affectedDeviceIds.includes(id)) p.affectedDeviceIds.push(id);
    };

    if (sub.gateway) {
      const addr = normalizeIp(sub.gateway) ?? sub.gateway;
      const router = ipOwner.get(addr)?.deviceId ? undefined : firstRouter();
      const p = router ? fromDevice(router.id, 'gateway', null) : fromAddress(sub.gateway, 'gateway');
      view.gatewayAssumed = !!router;
      addRole(p, 'gateway', sub.id);
      affect(p, devices);
      view.gateway = p.key;
      if (p.kind === 'unknown')
        warnings.push({
          code: 'gateway-unknown',
          message: `Gateway ${sub.gateway} isn't on any device in the plan`,
        });
    }

    const internalDns: CoreProvider[] = [];
    for (const raw of sub.dns) {
      const p = fromAddress(raw, 'dns');
      addRole(p, 'dns', sub.id);
      affect(p, devices);
      view.dns.push(p.key);
      if (p.kind === 'unknown')
        warnings.push({
          code: 'dns-unknown',
          message: `DNS server ${p.address} isn't on any device in the plan`,
        });
      if (p.kind === 'device' || p.kind === 'service') internalDns.push(p);
      // Can the subnet's VLAN reach its DNS server on 53/udp?
      const dstVlan = p.address ? vlanOfAddress(p.address) : null;
      if (sub.vlanId && dstVlan && dstVlan !== sub.vlanId) {
        const pol = policy(sub.vlanId, dstVlan);
        if (reachesPort(pol.action, pol.ports, { port: 53, protocol: 'udp' }) === 'no')
          warnings.push({
            code: 'dns-blocked',
            message: `The policy blocks this VLAN from reaching its DNS server ${p.name} (53/udp)`,
          });
      }
    }
    if (devices.length && internalDns.length === 1 && sub.dns.length === 1)
      warnings.push({
        code: 'dns-single',
        message: `${internalDns[0]!.name} is the only DNS server: if it stops, names stop resolving here`,
      });

    let dhcp: CoreProvider | null = null;
    if (sub.dhcpServerId && dev.has(sub.dhcpServerId)) dhcp = fromDevice(sub.dhcpServerId, 'dhcp', null);
    else if (sub.hasDhcpRange) {
      const svcInSubnet = input.services.find((s) => {
        if (!s.provides.includes('dhcp')) return false;
        const host = chainOf(s.id).deviceId;
        return !!host && input.ips.some((ip) => ip.deviceId === host && ip.subnetId === sub.id);
      });
      if (svcInSubnet) dhcp = fromService(svcInSubnet.id, null);
      else if (view.gateway) dhcp = providers.get(view.gateway) ?? null;
      if (dhcp) view.dhcpAssumed = true;
      else
        warnings.push({
          code: 'dhcp-missing',
          message: 'Has a DHCP range but nothing in the plan serves DHCP',
        });
    }
    if (dhcp) {
      if (dhcp.kind === 'device' && !dhcp.roles.includes('dhcp')) {
        // A gateway guessed as DHCP server: prefer a service on it that's marked dhcp.
        const s = dhcp.deviceId
          ? servicesOnDevice(dhcp.deviceId).find((x) => x.provides.includes('dhcp'))
          : undefined;
        if (s) dhcp = fromService(s.id, null);
      }
      addRole(dhcp, 'dhcp', sub.id);
      affect(dhcp, dynamicDevices);
      view.dhcp = dhcp.key;
    }

    for (const raw of sub.ntp) {
      const p = fromAddress(raw, 'ntp');
      addRole(p, 'ntp', sub.id);
      affect(p, devices);
      view.ntp.push(p.key);
    }
    subnets.push(view);
  }

  for (const s of input.services)
    if (s.provides.includes('reverse_proxy')) addRole(fromService(s.id, null), 'reverse_proxy', null);
  // Any other service marked as providing a core role still shows up, even if no subnet uses it.
  for (const s of input.services)
    for (const r of s.provides)
      if ((CORE_ROLES as readonly string[]).includes(r) && !providers.has(`service:${s.id}`))
        addRole(fromService(s.id, null), r as CoreRole, null);

  // Services that depend on a provider service (transitively), and everything hosted on them.
  const dependents = new Map<string, string[]>();
  for (const d of input.serviceDeps)
    dependents.set(d.dependsOnServiceId, [...(dependents.get(d.dependsOnServiceId) ?? []), d.serviceId]);
  for (const p of providers.values()) {
    if (!p.serviceId) continue;
    const out = new Set<string>();
    const stack = [...(dependents.get(p.serviceId) ?? [])];
    while (stack.length) {
      const id = stack.pop()!;
      if (out.has(id) || id === p.serviceId) continue;
      out.add(id);
      stack.push(...(dependents.get(id) ?? []));
      for (const child of input.services) if (child.parentServiceId === id) stack.push(child.id);
    }
    p.affectedServiceIds = [...out];
  }

  // Provider-level warnings.
  for (const p of providers.values()) {
    if (!p.address || p.kind === 'external' || p.kind === 'unknown') continue;
    const own = ipOwner.get(p.address);
    if (
      own?.kind === 'dynamic' &&
      (p.roles.includes('dns') || p.roles.includes('gateway') || p.roles.includes('dhcp'))
    )
      p.warnings.push(`${p.address} is a dynamic address: clients are told a fixed address that can change`);
    if (p.onUps === false && p.affectedDeviceIds.length)
      p.warnings.push('Not on a UPS: a power blip takes it down');
  }
  const dynamicProviders = [...providers.values()].filter((p) =>
    p.warnings.some((w) => w.includes('dynamic address')),
  );
  for (const sv of subnets)
    for (const p of dynamicProviders)
      if ([...sv.dns, sv.gateway].includes(p.key))
        sv.warnings.push({
          code: 'provider-dynamic',
          message: `${p.name} uses a dynamic address (${p.address})`,
        });

  const order: Record<ProviderKind, number> = { service: 0, device: 1, unknown: 2, external: 3 };
  return {
    providers: [...providers.values()].sort(
      (a, b) =>
        Math.min(...a.roles.map((r) => CORE_ROLES.indexOf(r))) -
          Math.min(...b.roles.map((r) => CORE_ROLES.indexOf(r))) ||
        order[a.kind] - order[b.kind] ||
        a.name.localeCompare(b.name),
    ),
    subnets,
  };
}
