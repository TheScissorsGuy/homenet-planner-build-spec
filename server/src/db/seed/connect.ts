/**
 * Demo connect settings (Phase 17), all switched off so a fresh install makes no outbound calls
 * and serves nothing without a login:
 *  - a Home Assistant webhook on the LAN for device, alert and backup events (disabled);
 *  - assistant settings pointing at an Ollama box on the LAN (disabled until the owner turns it on);
 *  - the family status page's contact line and refresh (the page itself stays off).
 * No tokens or share links are seeded: those are secrets the owner makes and copies once.
 */
import { zAssistantSettings, zStatusPageSettings } from '@homenet/shared';
import type { Db } from '../client.js';
import * as s from '../schema/index.js';
import { mutate } from '../../core/mutate.js';
import { putSetting } from '../../modules/misc.js';

const SEED_ACTOR = { id: null, name: 'Seed data', role: 'owner' as const };

export function seedDemoConnect(db: Db): void {
  const siteId = db.select({ id: s.sites.id }).from(s.sites).orderBy(s.sites.createdAt).get()?.id;
  if (!siteId) return;
  mutate(db, { actor: SEED_ACTOR }, (m) =>
    m.create('webhook', {
      name: 'Home Assistant',
      url: 'http://homeassistant.lan:8123/api/webhook/homenet-events',
      events: ['device.created', 'device.updated', 'alert.raised', 'backup.finished'],
      enabled: false,
      siteId,
    }),
  );
  putSetting(
    db,
    'global',
    'assistant',
    zAssistantSettings.parse({ baseUrl: 'http://ollama.lan:11434/v1', model: 'llama3.1:8b' }),
  );
  putSetting(
    db,
    'global',
    'status-page',
    zStatusPageSettings.parse({ familySiteId: siteId, contact: 'Ask Sam (or text 555-0142)' }),
  );
}
