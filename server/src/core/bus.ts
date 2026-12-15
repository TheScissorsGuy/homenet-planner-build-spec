import { EventEmitter } from 'node:events';
import type { LiveEvent } from '@homenet/shared';

/**
 * In-process event bus. mutate() publishes after each committed transaction; the WebSocket
 * hub, the lint engine (Phase 2), webhooks (Phase 17) and extension event hooks subscribe.
 */
class Bus extends EventEmitter {
  publish(events: LiveEvent[]): void {
    if (events.length) this.emit('entities', events);
  }
  onEntities(fn: (events: LiveEvent[]) => void): () => void {
    this.on('entities', fn);
    return () => this.off('entities', fn);
  }
}

export const bus = new Bus();
bus.setMaxListeners(1000);
