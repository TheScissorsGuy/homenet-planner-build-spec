/** Lint results (§10.1): the report, rule catalogue, and per-finding suppressions. */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { nowIso, zId, zLintQuery, zLintSuppress, type LintReport } from '@homenet/shared';
import { getSuppressions, setSuppressions } from '../core/lint.js';
import { notFound } from '../core/errors.js';
import * as s from '../db/schema/index.js';
import { eq } from 'drizzle-orm';

export async function lintRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const requireSite = (siteId: string) => {
    if (!app.db.select({ id: s.sites.id }).from(s.sites).where(eq(s.sites.id, siteId)).get())
      throw notFound('site', siteId);
  };

  r.get(
    '/lint',
    { schema: { tags: ['Lint'], querystring: zLintQuery } },
    async (req): Promise<LintReport> => {
      requireSite(req.query.siteId);
      const report = app.lint.report(req.query.siteId);
      if (req.query.includeSuppressed === 'true') return report;
      return { ...report, findings: report.findings.filter((f) => !f.suppressed) };
    },
  );

  /** Mark a finding as intended. It stays listed (greyed) and stops counting. */
  r.post('/lint/suppress', { schema: { tags: ['Lint'], body: zLintSuppress } }, async (req) => {
    requireSite(req.body.siteId);
    const all = getSuppressions(app.db, req.body.siteId);
    all[req.body.key] = { reason: req.body.reason ?? null, by: req.actor.name, at: nowIso() };
    setSuppressions(app.db, req.body.siteId, all);
    return app.lint.refresh(req.body.siteId).counts;
  });

  r.delete(
    '/lint/suppress',
    { schema: { tags: ['Lint'], querystring: z.object({ siteId: zId, key: z.string().min(1) }) } },
    async (req) => {
      requireSite(req.query.siteId);
      const all = getSuppressions(app.db, req.query.siteId);
      delete all[req.query.key];
      setSuppressions(app.db, req.query.siteId, all);
      return app.lint.refresh(req.query.siteId).counts;
    },
  );
}
