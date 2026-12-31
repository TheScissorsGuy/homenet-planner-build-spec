/**
 * Registers every built-in workspace, page, device tab and command through the same registries
 * that extensions use. A page with a `component` is live; one without is a phase stub.
 */
import { lazy } from 'react';
import {
  Activity,
  ArrowLeftRight,
  BadgePercent,
  BellRing,
  Binary,
  BookOpen,
  Bot,
  Boxes,
  Cable,
  Calculator,
  CalendarClock,
  Cctv,
  ClipboardCheck,
  CloudLightning,
  CloudOff,
  Contact,
  FileClock,
  FileKey2,
  ShieldAlert,
  FileText,
  Gauge,
  GitBranch,
  Globe,
  Hammer,
  HandHeart,
  HardDriveDownload,
  KeyRound,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  LifeBuoy,
  ListChecks,
  MonitorSmartphone,
  Moon,
  Network,
  NotebookPen,
  Package,
  Plug,
  Plus,
  Puzzle,
  QrCode,
  Radar,
  RadioTower,
  Receipt,
  Route,
  Ruler,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Smartphone,
  Tags,
  Users,
  Wand2,
  Webhook,
  Wifi,
  Workflow,
  Wrench,
  Zap,
} from 'lucide-react';
import { registries, type PageDef } from '@/lib/registry';

const OverviewPage = lazy(() => import('./overview/OverviewPage'));
const ExtensionsPage = lazy(() => import('./connect/ExtensionsPage'));
const AgentsPage = lazy(() => import('./connect/AgentsPage'));
const LiveMonitorPage = lazy(() => import('./operations/LiveMonitorPage'));
const WanPage = lazy(() => import('./operations/WanPage'));
const ConfigBackupsPage = lazy(() => import('./operations/ConfigBackupsPage'));
const IncidentsPage = lazy(() => import('./operations/IncidentsPage'));
const PlaybookPage = lazy(() => import('./operations/PlaybookPage'));
const BackupsPage = lazy(() => import('./operations/BackupsPage'));
const DiscoveryQueuePage = lazy(() => import('./connect/DiscoveryQueuePage'));
const IntegrationsPage = lazy(() => import('./connect/IntegrationsPage'));
const MonitoringSettingsPage = lazy(() => import('./settings/MonitoringSettingsPage'));
const ExposurePage = lazy(() => import('./security/ExposurePage'));
const AccessPathsPage = lazy(() => import('./security/AccessPathsPage'));
const HardeningPage = lazy(() => import('./security/HardeningPage'));
const CertificatesPage = lazy(() => import('./security/CertificatesPage'));
const CamerasPage = lazy(() => import('./security/CamerasPage'));
const AdvisoriesPage = lazy(() => import('./security/AdvisoriesPage'));
const BandwidthPage = lazy(() => import('./network/BandwidthPage'));
const BackupInternetPage = lazy(() => import('./network/BackupInternetPage'));
const CompliancePage = lazy(() => import('./security/CompliancePage'));
const DevicesPage = lazy(() => import('./inventory/DevicesPage'));
const ServicesPage = lazy(() => import('./inventory/ServicesPage'));
const SitesPage = lazy(() => import('./settings/SitesPage'));
const UsersPage = lazy(() => import('./settings/UsersPage'));
const AppBackupPage = lazy(() => import('./settings/AppBackupPage'));
const KioskSettingsPage = lazy(() => import('./settings/KioskSettingsPage'));
const ApiPage = lazy(() => import('./connect/ApiPage'));
const AssistantPage = lazy(() => import('./connect/AssistantPage'));
const ClosetPage = lazy(() => import('./inventory/ClosetPage'));
const AuditLogPage = lazy(() => import('./settings/AuditLogPage'));
const DisplayPage = lazy(() => import('./settings/DisplayPage'));
const OfflinePage = lazy(() => import('./settings/OfflinePage'));
const IssuesPage = lazy(() => import('./overview/IssuesPage'));
const IpPlanPage = lazy(() => import('./network/IpPlanPage'));
const VlansPage = lazy(() => import('./network/VlansPage'));
const MapPage = lazy(() => import('./network/map/MapPage'));
const SheetPage = lazy(() => import('./network/SheetPage'));
const PartPickerPage = lazy(() => import('./build/PartPickerPage'));
const FirstPlanPage = lazy(() => import('./build/FirstPlanPage'));
const CatalogPage = lazy(() => import('./build/CatalogPage'));
const BranchesPage = lazy(() => import('./build/BranchesPage'));
const TemplatesPage = lazy(() => import('./settings/TemplatesPage'));
const ProjectsPage = lazy(() => import('./build/projects/ProjectsPage'));
const FloorPlannerPage = lazy(() => import('./build/floorplan/FloorPlannerPage'));
const RackBuilderPage = lazy(() => import('./build/racks/RackBuilderPage'));
const CablingPage = lazy(() => import('./inventory/cabling/CablingPage'));
const PowerPage = lazy(() => import('./inventory/power/PowerPage'));
const SparesPage = lazy(() => import('./inventory/spares/SparesPage'));
const LifecyclePage = lazy(() => import('./inventory/lifecycle/LifecyclePage'));
const WifiPage = lazy(() => import('./network/wifi/WifiPage'));
const VpnPage = lazy(() => import('./network/VpnPage'));
const WikiPage = lazy(() => import('./docs/WikiPage'));
const JournalPage = lazy(() => import('./docs/JournalPage'));
const BiblePage = lazy(() => import('./docs/BiblePage'));
const HandoverPage = lazy(() => import('./docs/HandoverPage'));
const NewDevicesPage = lazy(() => import('./inventory/NewDevicesPage'));
const LabelsPage = lazy(() => import('./docs/LabelsPage'));
const ContactsPage = lazy(() => import('./docs/ContactsPage'));
const SubscriptionsPage = lazy(() => import('./docs/SubscriptionsPage'));
const DealsPage = lazy(() => import('./build/DealsPage'));
const InsurancePage = lazy(() => import('./docs/InsurancePage'));
const CoreServicesPage = lazy(() => import('./network/CoreServicesPage'));
const ImportExportPage = lazy(() => import('./connect/ImportExportPage'));
const StandardsPage = lazy(() => import('./docs/StandardsPage'));

let done = false;

export function registerBuiltins(): void {
  if (done) return;
  done = true;
  const W = registries.workspaces;
  W.register({
    id: 'overview',
    order: 10,
    label: 'Overview',
    icon: LayoutDashboard,
    description: 'Health, status, alerts, quick actions',
  });
  W.register({
    id: 'build',
    order: 20,
    label: 'Build',
    icon: Hammer,
    description: 'Design and buy: parts, projects, floor plans, racks',
  });
  W.register({
    id: 'network',
    order: 30,
    label: 'Network',
    icon: Network,
    description: 'How it is wired and addressed',
  });
  W.register({ id: 'inventory', order: 40, label: 'Inventory', icon: Package, description: 'What you own' });
  W.register({
    id: 'security',
    order: 50,
    label: 'Security',
    icon: Shield,
    description: 'Exposure, access, hardening',
  });
  W.register({
    id: 'operations',
    order: 60,
    label: 'Operations',
    icon: Activity,
    description: 'Monitoring and running it day to day',
  });
  W.register({
    id: 'docs',
    order: 70,
    label: 'Docs',
    icon: BookOpen,
    description: 'Runbooks, journal, labels, the Network Bible',
  });
  W.register({
    id: 'connect',
    order: 80,
    label: 'Connect',
    icon: Plug,
    description: 'Integrations, agents, extensions, API',
  });
  W.register({
    id: 'settings',
    order: 90,
    label: 'Settings',
    icon: Settings,
    description: 'Sites, users, audit log, display, templates',
  });

  const page = (workspace: string, slug: string, label: string, extra: Partial<PageDef> = {}, order = 100) =>
    registries.pages.register({ id: `${workspace}.${slug}`, workspace, slug, label, order, ...extra });

  page(
    'overview',
    'home',
    'Dashboard',
    {
      component: OverviewPage,
      icon: LayoutDashboard,
      description: 'Network health at a glance.',
    },
    10,
  );
  page(
    'overview',
    'issues',
    'Issues',
    {
      component: IssuesPage,
      icon: ListChecks,
      description: 'Conflicts and risky settings found by the plan linter.',
      keywords: ['lint', 'problems', 'conflicts', 'warnings'],
    },
    20,
  );

  page(
    'build',
    'first-plan',
    'Guided First Plan',
    {
      component: FirstPlanPage,
      icon: Wand2,
      description: 'Answer a few questions and get starter VLANs, access points, a parts list and a budget.',
      keywords: ['wizard', 'start', 'beginner', 'questionnaire', 'budget', 'new network', 'getting started'],
    },
    5,
  );
  page(
    'build',
    'part-picker',
    'Part Picker',
    {
      component: PartPickerPage,
      icon: Boxes,
      description: 'Build lists with live totals and a compatibility engine.',
      keywords: ['build', 'bom', 'shopping', 'compatibility', 'upgrade'],
    },
    10,
  );
  page(
    'build',
    'projects',
    'Projects',
    {
      component: ProjectsPage,
      icon: Wrench,
      description: 'Goals, BOMs, budgets, tasks and the install flow into Inventory.',
      keywords: ['bom', 'budget', 'tasks', 'kanban', 'gantt', 'install', 'purchase', 'receipt'],
    },
    20,
  );
  page(
    'build',
    'floor-planner',
    'Floor Planner',
    {
      component: FloorPlannerPage,
      icon: Layers,
      description: 'Walls, rooms, placement, cable routing and materials take-off.',
      keywords: ['floor plan', 'cable', 'run', 'length', 'conduit', 'riser', 'schedule', 'takeoff', 'trace'],
    },
    30,
  );
  page(
    'build',
    'racks',
    'Rack Builder',
    {
      component: RackBuilderPage,
      icon: Server,
      description: 'Front/rear elevations, depth/weight checks, patch panel mapping.',
      keywords: ['rack', 'elevation', 'U', 'patch panel', 'depth', 'weight', 'BTU'],
    },
    40,
  );
  page(
    'build',
    'catalog',
    'Catalog',
    {
      component: CatalogPage,
      icon: Package,
      description: 'Your local component catalog with typed specs and price history.',
      keywords: ['parts', 'products', 'prices', 'packs'],
    },
    50,
  );
  page(
    'build',
    'deals',
    'Deals',
    {
      component: DealsPage,
      icon: BadgePercent,
      description: 'Price watch on parts, and offers checked against your bills.',
      keywords: ['deals', 'price', 'sale', 'discount', 'offer', 'bill', 'cheaper', 'save', 'watch'],
    },
    55,
  );
  page(
    'build',
    'branches',
    'Branches',
    {
      component: BranchesPage,
      icon: GitBranch,
      description: 'What-if copies of the plan: diff, merge and migration checklists.',
      keywords: ['branch', 'what if', 'diff', 'merge', 'migration', 'rollback', 'change plan'],
    },
    60,
  );

  page(
    'network',
    'map',
    'Map',
    {
      component: MapPage,
      icon: Network,
      description: 'Top-down, physical, logical and IoT mesh topology views.',
      keywords: ['topology', 'diagram', 'graph', 'mermaid', 'drawio', 'path', 'mesh'],
    },
    10,
  );
  page(
    'network',
    'sheet',
    'Network Sheet',
    {
      component: SheetPage,
      icon: FileText,
      description: 'The whole network on one printable page: VLANs, devices, addresses, services and Wi-Fi.',
      keywords: ['layout', 'summary', 'overview', 'print', 'poster', 'cheat sheet', 'documentation'],
    },
    15,
  );
  page(
    'network',
    'ip-plan',
    'IP Plan',
    {
      component: IpPlanPage,
      icon: Binary,
      description: 'Subnet calculator, address grids, conflict detection.',
      keywords: ['ipam', 'subnet', 'dhcp', 'ipv6', 'calculator'],
    },
    20,
  );
  page(
    'network',
    'vlans',
    'VLANs & Policy',
    {
      component: VlansPage,
      icon: Shield,
      description: 'VLANs, the firewall policy matrix, access profiles, switch port faceplates.',
      keywords: ['firewall', 'policy', 'matrix', 'ports', 'trunk', 'exceptions', 'schedule'],
    },
    30,
  );
  page(
    'network',
    'wifi',
    'Wi-Fi',
    {
      component: WifiPage,
      icon: Wifi,
      description: 'SSIDs, bands, channels and the guest QR card.',
      keywords: ['ssid', 'wireless', 'channel', 'ap', 'access point', 'qr', 'guest', 'dfs'],
    },
    40,
  );
  page(
    'network',
    'vpn',
    'VPN',
    {
      component: VpnPage,
      icon: KeyRound,
      description: 'WireGuard remote access: peers, tunnel subnet, split or full tunnel, generated configs.',
      keywords: ['wireguard', 'vpn', 'remote access', 'peer', 'tunnel', 'wg'],
    },
    45,
  );
  page(
    'network',
    'bandwidth',
    'Bandwidth',
    {
      component: BandwidthPage,
      icon: Gauge,
      description:
        'Busy-time load on the internet connection, each cable and each access point; bottlenecks.',
      keywords: ['speed', 'throughput', 'bottleneck', 'mbps', 'gigabit', 'uplink', 'congestion', 'isp'],
    },
    47,
  );
  page(
    'network',
    'backup-internet',
    'Backup Internet',
    {
      component: BackupInternetPage,
      icon: CloudLightning,
      description: 'Second connection or 5G failover; what stays up in an ISP outage or a power cut.',
      keywords: ['failover', '5g', 'lte', 'wan', 'outage', 'ups', 'storm', 'hotspot', 'starlink'],
    },
    48,
  );
  page(
    'network',
    'core-services',
    'Core Services',
    {
      component: CoreServicesPage,
      icon: Workflow,
      description: 'Who serves DNS, DHCP, NTP and routing, what they run on, and what breaks if they stop.',
      keywords: ['dns', 'dhcp', 'ntp', 'gateway', 'resolver', 'pihole', 'dependencies', 'reverse proxy'],
    },
    50,
  );

  page(
    'inventory',
    'devices',
    'Devices',
    { component: DevicesPage, icon: Server, description: 'Everything you own.', keywords: ['hardware'] },
    10,
  );
  page(
    'inventory',
    'new-devices',
    'New devices',
    {
      component: NewDevicesPage,
      icon: ClipboardCheck,
      description: 'A checklist for each device that turns up: VLAN, address, cloud, password, firmware.',
      keywords: [
        'onboarding',
        'new device',
        'checklist',
        'discovery',
        'vlan',
        'default password',
        'firmware',
      ],
    },
    15,
  );
  page(
    'inventory',
    'services',
    'Services',
    { component: ServicesPage, icon: Layers, description: 'OS, VMs, containers and apps.' },
    20,
  );
  page(
    'inventory',
    'cabling',
    'Cabling',
    {
      component: CablingPage,
      icon: Cable,
      description: 'Cable table, patch panels, label printing.',
      keywords: ['cables', 'labels', 'patch panel', 'runs'],
    },
    30,
  );
  page(
    'inventory',
    'power',
    'Power & UPS',
    {
      component: PowerPage,
      icon: Zap,
      description: 'Outlets, UPS load and runtime, energy cost.',
      keywords: ['ups', 'battery', 'runtime', 'outlet', 'pdu', 'energy', 'kwh', 'cost'],
    },
    40,
  );
  page(
    'inventory',
    'spares',
    'Spares',
    {
      component: SparesPage,
      icon: Package,
      description: 'Spare parts with quantities and locations.',
      keywords: ['spares', 'stock', 'sfp', 'psu'],
    },
    50,
  );
  page(
    'inventory',
    'lifecycle',
    'Lifecycle',
    {
      component: LifecyclePage,
      icon: CalendarClock,
      description: 'Warranty, EOL and replacement planning.',
      keywords: ['warranty', 'eol', 'end of life', 'replacement', 'age'],
    },
    60,
  );
  page(
    'inventory',
    'closet',
    'Closet',
    {
      component: ClosetPage,
      icon: QrCode,
      description: 'Scan an asset label, look up ports and update a device at the rack.',
      keywords: ['closet', 'qr', 'scan', 'port', 'rack', 'tablet', 'mobile'],
    },
    70,
  );

  page(
    'security',
    'exposure',
    'Exposure',
    {
      component: ExposurePage,
      icon: Globe,
      description: 'Everything reachable from the internet.',
      keywords: ['port forward', 'upnp', 'dmz', 'tunnel', 'public', 'review'],
    },
    10,
  );
  page(
    'security',
    'access-paths',
    'Access Paths',
    {
      component: AccessPathsPage,
      icon: Route,
      description: '"Who can reach X?"',
      keywords: ['reach', 'path', 'firewall', 'who can'],
    },
    20,
  );
  page(
    'security',
    'hardening',
    'Hardening',
    {
      component: HardeningPage,
      icon: ShieldCheck,
      description: 'Per-device checklists, security scores and the MAC allowlist.',
      keywords: ['checklist', 'score', 'grade', 'mac', 'allowlist', 'unknown device'],
    },
    30,
  );
  page(
    'security',
    'certificates',
    'Certificates & Firmware',
    {
      component: CertificatesPage,
      icon: FileKey2,
      description: 'Expiry tracking and version drift.',
      keywords: ['tls', 'ssl', 'expiry', 'firmware', 'update', 'version'],
    },
    40,
  );
  page(
    'security',
    'advisories',
    'Advisories',
    {
      component: AdvisoriesPage,
      icon: ShieldAlert,
      description: 'Known vulnerabilities (CISA KEV, vendor lists) matched to your devices.',
      keywords: ['cve', 'kev', 'cisa', 'vulnerability', 'exploit', 'patch', 'advisory', 'firmware'],
    },
    42,
  );
  page(
    'security',
    'cameras',
    'Cameras',
    {
      component: CamerasPage,
      icon: Cctv,
      description: 'Camera views, blind spots, recorder storage, VLAN and PoE checks.',
      keywords: ['nvr', 'cctv', 'storage', 'retention', 'blind spot', 'field of view', 'frigate'],
    },
    45,
  );
  page(
    'security',
    'compliance',
    'Compliance',
    {
      component: CompliancePage,
      icon: ClipboardCheck,
      description: 'CIS-style home baseline mapped to evidence.',
      keywords: ['cis', 'baseline', 'controls', 'framework', 'report'],
    },
    50,
  );

  page(
    'operations',
    'monitor',
    'Live Monitor',
    {
      component: LiveMonitorPage,
      icon: Activity,
      description: 'Agent status, metrics, alerts and tests.',
      keywords: ['metrics', 'cpu', 'status', 'up', 'down', 'alerts', 'iperf', 'traceroute'],
    },
    10,
  );
  page(
    'operations',
    'wan',
    'WAN / ISP',
    {
      component: WanPage,
      icon: Globe,
      description: 'Uptime, latency, loss, outages and speed tests.',
      keywords: ['internet', 'isp', 'outage', 'speed test', 'latency', 'uptime'],
    },
    20,
  );
  page(
    'operations',
    'config-backups',
    'Config Backups',
    {
      component: ConfigBackupsPage,
      icon: FileClock,
      description: 'Versioned device configs with diffs, pulled by an agent.',
      keywords: ['config', 'backup', 'diff', 'running-config', 'export', 'drift'],
    },
    30,
  );
  page(
    'operations',
    'incidents',
    'Incidents & Maintenance',
    {
      component: IncidentsPage,
      icon: LifeBuoy,
      description: 'Outage log and maintenance windows.',
      keywords: ['incident', 'outage', 'maintenance', 'window', 'mute', 'mttr'],
    },
    40,
  );
  page(
    'operations',
    'power-playbook',
    'Power-Loss Playbook',
    {
      component: PlaybookPage,
      icon: Zap,
      description: 'Shutdown and boot order, UPS triggers and runs.',
      keywords: ['ups', 'power', 'shutdown', 'boot', 'wake-on-lan', 'wol', 'outage'],
    },
    50,
  );
  page(
    'operations',
    'backups',
    'Backups',
    {
      component: BackupsPage,
      icon: Boxes,
      description: '3-2-1 backup coverage.',
      keywords: ['backup', '3-2-1', 'offsite', 'restore', 'snapshot'],
    },
    60,
  );

  page(
    'docs',
    'wiki',
    'Wiki / Runbooks',
    {
      component: WikiPage,
      icon: BookOpen,
      description: 'Markdown runbooks linked to devices, services and projects.',
      keywords: ['wiki', 'runbook', 'how to', 'notes', 'restore'],
    },
    10,
  );
  page(
    'docs',
    'journal',
    'Journal',
    {
      component: JournalPage,
      icon: NotebookPen,
      description: 'Every dated maintenance entry in one place.',
      keywords: ['journal', 'log', 'maintenance', 'outage'],
    },
    20,
  );
  page(
    'docs',
    'bible',
    'Network Bible',
    {
      component: BiblePage,
      icon: LifeBuoy,
      description: 'A plain-English emergency guide PDF.',
      keywords: ['bible', 'emergency', 'guide', 'house sitter', 'pdf', 'reboot order'],
    },
    30,
  );
  page(
    'docs',
    'handover',
    'Handover pack',
    {
      component: HandoverPage,
      icon: HandHeart,
      description: "“If I'm not around”: a printable guide for a partner or house-sitter.",
      keywords: [
        'handover',
        'house sitter',
        'partner',
        'not around',
        'lights',
        'passwords',
        'pdf',
        'restart',
      ],
    },
    35,
  );
  page(
    'docs',
    'labels',
    'Labels & Cards',
    {
      component: LabelsPage,
      icon: Tags,
      description: 'QR asset labels, cable and patch labels, guest Wi-Fi cards.',
      keywords: ['labels', 'qr', 'avery', 'print', 'cable labels', 'wifi card'],
    },
    40,
  );
  page(
    'docs',
    'contacts',
    'Contacts',
    {
      component: ContactsPage,
      icon: Contact,
      description: 'ISP and vendor support, contract references and renewals.',
      keywords: ['contacts', 'isp', 'vendor', 'support', 'renewal', 'contract'],
    },
    50,
  );
  page(
    'docs',
    'subscriptions',
    'Subscriptions',
    {
      component: SubscriptionsPage,
      icon: Receipt,
      description: 'Subscriptions and bills: monthly total, what renews next, trials ending.',
      keywords: [
        'subscriptions',
        'bills',
        'renewals',
        'trial',
        'streaming',
        'cloud',
        'domain',
        'cost',
        'budget',
      ],
    },
    55,
  );
  page(
    'docs',
    'insurance',
    'Insurance Report',
    {
      component: InsurancePage,
      icon: ShieldCheck,
      description:
        'Your network gear for the home insurer: serials, rooms, prices paid and replacement cost.',
      keywords: [
        'insurance',
        'claim',
        'inventory',
        'serial',
        'receipt',
        'value',
        'replacement',
        'theft',
        'fire',
      ],
    },
    57,
  );
  page(
    'docs',
    'standards',
    'Standards',
    {
      component: StandardsPage,
      icon: Ruler,
      description: 'Naming conventions, legend and cable colours.',
      keywords: ['standards', 'naming', 'legend', 'colors', 'conventions'],
    },
    60,
  );

  page(
    'connect',
    'integrations',
    'Integrations',
    {
      component: IntegrationsPage,
      icon: Plug,
      description: 'Home Assistant, firewalls, controllers, hypervisors, SNMP, DNS filters, NUT and Kuma.',
      keywords: [
        'integration',
        'home assistant',
        'opnsense',
        'pfsense',
        'unifi',
        'omada',
        'proxmox',
        'docker',
        'snmp',
        'lldp',
        'pi-hole',
        'adguard',
        'nut',
        'uptime kuma',
        'drift',
      ],
    },
    10,
  );
  page(
    'connect',
    'import-export',
    'Import / Export',
    {
      component: ImportExportPage,
      icon: ArrowLeftRight,
      description:
        'Backups, config generators (dnsmasq, Pi-hole, MikroTik, OpenWrt, OPNsense), nmap, leases and CSV.',
      keywords: [
        'backup',
        'restore',
        'export',
        'import',
        'csv',
        'nmap',
        'dhcp',
        'leases',
        'ansible',
        'netbox',
        'config',
      ],
    },
    20,
  );
  page(
    'connect',
    'agents',
    'Agents',
    {
      component: AgentsPage,
      icon: RadioTower,
      description: 'Pair, configure and revoke monitoring agents.',
      keywords: ['agent', 'pair', 'install', 'auto-fill', 'monitoring'],
    },
    30,
  );
  page(
    'connect',
    'discovery',
    'Discovered hosts',
    {
      component: DiscoveryQueuePage,
      icon: Radar,
      description: 'Approve hosts that agent sweeps found on the LAN.',
      keywords: ['discovery', 'sweep', 'scan', 'unknown', 'new device', 'mdns', 'arp'],
    },
    35,
  );
  page(
    'connect',
    'extensions',
    'Extensions',
    {
      component: ExtensionsPage,
      icon: Puzzle,
      description: 'Install, approve, configure and remove extensions.',
      keywords: ['extension', 'plugin', 'add-on', 'install'],
    },
    40,
  );
  page(
    'connect',
    'api',
    'API & Webhooks',
    {
      component: ApiPage,
      icon: Webhook,
      description: 'API tokens, outbound webhooks and the MCP server.',
      keywords: ['api', 'token', 'webhook', 'mcp', 'automation', 'integration', 'openapi'],
    },
    50,
  );
  page(
    'connect',
    'assistant',
    'AI Assistant',
    {
      component: AssistantPage,
      icon: Bot,
      description: 'Ask a local LLM about your plan; it cites sources and proposes changes on a branch.',
      keywords: ['ai', 'llm', 'chat', 'ollama', 'assistant', 'ask'],
    },
    60,
  );

  page(
    'settings',
    'sites',
    'Sites',
    { component: SitesPage, description: 'Sites, floors, rooms and racks.' },
    10,
  );
  page('settings', 'users', 'Users & Sharing', { component: UsersPage, icon: Users }, 20);
  page(
    'settings',
    'audit',
    'Audit Log',
    { component: AuditLogPage, icon: FileClock, keywords: ['history', 'changes'] },
    30,
  );
  page(
    'settings',
    'display',
    'Display',
    { component: DisplayPage, icon: Gauge, keywords: ['units', 'theme', 'currency'] },
    40,
  );
  page(
    'settings',
    'offline',
    'Offline & Install',
    {
      component: OfflinePage,
      icon: CloudOff,
      description: 'Install on a phone and keep device, rack and port pages readable with no connection.',
      keywords: ['offline', 'pwa', 'install', 'phone', 'home screen', 'no signal'],
    },
    42,
  );
  page(
    'settings',
    'templates',
    'Templates',
    {
      component: TemplatesPage,
      icon: LayoutTemplate,
      description: 'Reusable devices, VLAN sets, racks, builds and projects.',
      keywords: ['template', 'reuse', 'copy', 'preset'],
    },
    45,
  );
  page(
    'settings',
    'monitoring',
    'Monitoring & Alerts',
    {
      component: MonitoringSettingsPage,
      icon: BellRing,
      description: 'Alert thresholds, retention, Prometheus and notification channels.',
      keywords: ['ntfy', 'gotify', 'webhook', 'email', 'smtp', 'prometheus', 'threshold', 'notifications'],
    },
    47,
  );
  page(
    'settings',
    'backup',
    'App Backup',
    {
      component: AppBackupPage,
      icon: HardDriveDownload,
      description: 'Scheduled backups of the database and uploads, with retention and a restore test.',
      keywords: ['backup', 'restore', 'nas', 'retention', 'disaster'],
    },
    50,
  );
  page(
    'settings',
    'kiosk',
    'Kiosk & Family Page',
    {
      component: KioskSettingsPage,
      icon: MonitorSmartphone,
      description: 'Wall dashboard links and the no-login family status page.',
      keywords: ['kiosk', 'wall', 'e-ink', 'family', 'status', 'dashboard', 'share'],
    },
    60,
  );

  // ---- command palette actions ----
  const C = registries.commands;
  C.register({
    id: 'cmd.add-device',
    group: 'Actions',
    label: 'Add a device',
    icon: Plus,
    keywords: ['new', 'create'],
    run: (c) => c.navigate('/inventory/devices?new=1'),
  });
  C.register({
    id: 'cmd.add-service',
    group: 'Actions',
    label: 'Add a service',
    icon: Plus,
    keywords: ['new', 'container', 'vm'],
    run: (c) => c.navigate('/inventory/services?new=1'),
  });
  C.register({
    id: 'cmd.vlan-template',
    group: 'Actions',
    label: 'Apply the starter VLAN template',
    icon: LayoutTemplate,
    keywords: ['vlan', 'segment', 'policy'],
    run: (c) => c.navigate('/network/vlans?template=1'),
  });
  C.register({
    id: 'cmd.subnet-calc',
    group: 'Actions',
    label: 'Subnet calculator',
    icon: Calculator,
    keywords: ['cidr', 'netmask', 'ipam'],
    run: (c) => c.navigate('/network/ip-plan?tab=calc'),
  });
  C.register({
    id: 'cmd.map',
    group: 'Actions',
    label: 'Open network map',
    icon: Network,
    keywords: ['topology', 'diagram'],
    run: (c) => c.navigate('/network/map'),
  });
  C.register({
    id: 'cmd.build.new',
    group: 'Actions',
    label: 'Plan a build (Part Picker)',
    icon: Boxes,
    keywords: ['buy', 'shopping', 'upgrade', 'compatibility'],
    run: (c) => c.navigate('/build/part-picker'),
  });
  C.register({
    id: 'cmd.project.new',
    group: 'Actions',
    label: 'New project',
    icon: Wrench,
    keywords: ['bom', 'budget', 'tasks', 'install'],
    run: (c) => c.navigate('/build/projects?project=new'),
  });
  C.register({
    id: 'cmd.catalog.new',
    group: 'Actions',
    label: 'Add a catalog item',
    icon: Package,
    keywords: ['part', 'product', 'price'],
    run: (c) => c.navigate('/build/catalog?item=new'),
  });
  C.register({
    id: 'cmd.issues',
    group: 'Actions',
    label: 'Show issues',
    icon: ListChecks,
    keywords: ['lint', 'problems', 'conflicts'],
    run: (c) => c.navigate('/overview/issues'),
  });
  C.register({
    id: 'cmd.units',
    group: 'Actions',
    label: 'Toggle imperial / metric',
    icon: Ruler,
    run: (c) => c.toggleUnits(),
  });
  C.register({
    id: 'cmd.closet',
    group: 'Actions',
    label: 'Toggle closet mode',
    icon: Smartphone,
    run: (c) => c.toggleCloset(),
  });
  C.register({
    id: 'cmd.theme',
    group: 'Actions',
    label: 'Theme settings',
    icon: Moon,
    run: (c) => c.navigate('/settings/display'),
  });
}
