/** WebSocket hub at /ws: pushes committed entity changes so clients can invalidate caches live. */
import type { FastifyInstance } from 'fastify';
import { bus } from './bus.js';

export async function wsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/ws', { websocket: true, config: { role: 'public' } }, (socket, req) => {
    // The auth hook has already signed the request in (session cookie, or Home Assistant's ingress).
    if (!app.config.authDisabled && !req.user) {
      socket.close(4401, 'unauthorized');
      return;
    }
    const off = bus.onEntities((events) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(events));
    });
    const ping = setInterval(() => socket.readyState === socket.OPEN && socket.ping(), 30_000);
    socket.on('close', () => {
      off();
      clearInterval(ping);
    });
  });
}
