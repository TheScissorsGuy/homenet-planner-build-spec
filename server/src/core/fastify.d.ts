import '@fastify/cookie';
import type { Role, User } from '@homenet/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { Actor } from './mutate.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
  }
  interface FastifyRequest {
    user: User | null;
    actor: Actor;
  }
  interface FastifyContextConfig {
    /** Minimum role for this route, or "public". Defaults: GET → viewer, other methods → editor. */
    role?: Role | 'public';
  }
}
