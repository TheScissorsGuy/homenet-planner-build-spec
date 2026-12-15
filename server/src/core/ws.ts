/** WebSocket hub at /ws: pushes committed entity changes so clients can invalidate caches live. */
import type { FastifyInstance } from 'fastify';
import { bus } from './bus.js';
import { SESSION_COOKIE, userForToken } from './auth.js';

export async function wsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/ws', { websocket: true, config: { role: 'public' } }, (socket, req) => {
    const user = app.config.authDisabled ? true : userForToken(app.db, req.cookies[SESSION_COOKIE]);
    if (!user) {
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
