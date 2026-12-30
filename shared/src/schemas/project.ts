/** API contracts for projects, BOMs, tasks, journal entries and attachments (Phase 5). */
import { z } from 'zod';
import { zId, zIsoDate, zNullableStr, zTags, toPatch } from './common.js';

export const PROJECT_STATUSES = ['idea', 'planning', 'ordered', 'in_progress', 'done'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  idea: 'Idea',
  planning: 'Planning',
  ordered: 'Ordered',
  in_progress: 'In progress',
  done: 'Done',
};

export const BOM_STATUSES = ['planned', 'ordered', 'shipped', 'received', 'installed', 'returned'] as const;
export type BomStatus = (typeof BOM_STATUSES)[number];
export const BOM_STATUS_LABELS: Record<BomStatus, string> = {
  planned: 'Planned',
  ordered: 'Ordered',
  shipped: 'Shipped',
  received: 'Received',
  installed: 'Installed',
  returned: 'Returned',
};

export const TASK_STATUSES = ['todo', 'doing', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = { todo: 'To do', doing: 'Doing', done: 'Done' };

/** What a task can link to. Cables are `link` rows. */
export const TASK_LINK_TYPES = ['device', 'room', 'rack', 'link'] as const;
export type TaskLinkType = (typeof TASK_LINK_TYPES)[number];

// ---------------------------------------------------------------- projects

const projectFields = {
  name: z.string().trim().min(1).max(120),
  goal: zNullableStr(2000),
  status: z.enum(PROJECT_STATUSES).default('idea'),
  startDate: zIsoDate.nullish(),
  dueDate: zIsoDate.nullish(),
  budgetCents: z.number().int().nonnegative().max(1e12).nullish(),
  tags: zTags,
  /** Markdown. */
  notes: zNullableStr(50_000),
};
export const zProjectCreate = z.object({ siteId: zId, ...projectFields });
export const zProjectUpdate = toPatch(z.object(projectFields));
export type ProjectCreate = z.input<typeof zProjectCreate>;

// ---------------------------------------------------------------- BOM

const bomFields = {
  catalogItemId: zId.nullish(),
  /** Free text for hand-added lines; also overrides the catalog name. */
  description: zNullableStr(200),
  qty: z.number().int().min(1).max(9999).default(1),
  /** Unit prices. Line totals are unit × qty. */
  estCostCents: z.number().int().nonnegative().nullish(),
  actualCostCents: z.number().int().nonnegative().nullish(),
  vendor: zNullableStr(80),
  orderNo: zNullableStr(80),
  url: zNullableStr(500),
  status: z.enum(BOM_STATUSES).default('planned'),
  roomId: zId.nullish(),
  rackId: zId.nullish(),
  orderedAt: zIsoDate.nullish(),
  expectedAt: zIsoDate.nullish(),
  receivedAt: zIsoDate.nullish(),
  notes: zNullableStr(2000),
};
export const zBomLineCreate = z
  .object({ projectId: zId, ...bomFields })
  .refine((l) => l.catalogItemId || l.description, {
    message: 'Pick a catalog item or describe the line',
    path: ['description'],
  });
export const zBomLineUpdate = toPatch(z.object(bomFields));
export type BomLineCreate = z.input<typeof zBomLineCreate>;
export const zProjectQuery = z.object({ projectId: zId });

export const zBomFromBuild = z.object({
  buildId: zId,
  /** append: add the build's lines again; replace: first drop still-planned lines from this build. */
  mode: z.enum(['append', 'replace']).default('replace'),
});

/** Install part (or all) of a received line into Inventory. */
export const zBomInstall = z.object({
  /** How many units to install now. */
  qty: z.number().int().min(1).max(500),
  /** Device names, one per unit, for items that become devices. Ignored otherwise. */
  names: z.array(z.string().trim().min(1).max(80)).max(500).default([]),
  status: z.enum(['active', 'planned']).default('active'),
  roomId: zId.nullish(),
  rackId: zId.nullish(),
  /** Only when installing a single unit. */
  rackU: z.number().int().min(1).max(60).nullish(),
  /** Floor-plan position (mm) for a single unit dropped on the plan; the room is found from it. */
  floorId: zId.nullish(),
  posX: z.number().nullish(),
  posY: z.number().nullish(),
  /** What happens to units left over after this install. */
  leftovers: z.enum(['spares', 'keep']).default('keep'),
  sparesLocation: zNullableStr(120),
});
export type BomInstall = z.input<typeof zBomInstall>;

// ---------------------------------------------------------------- tasks

export const zTaskLink = z.object({ entityType: z.enum(TASK_LINK_TYPES), entityId: zId });
const taskFields = {
  title: z.string().trim().min(1).max(200),
  status: z.enum(TASK_STATUSES).default('todo'),
  assigneeUserId: zId.nullish(),
  startDate: zIsoDate.nullish(),
  dueDate: zIsoDate.nullish(),
  rollback: zNullableStr(4000),
  links: z.array(zTaskLink).max(50).default([]),
  notes: zNullableStr(4000),
  dependsOn: z.array(zId).max(50).default([]),
};
export const zTaskCreate = z.object({ projectId: zId, ...taskFields });
export const zTaskUpdate = toPatch(z.object(taskFields));
export const zTaskReorder = z.object({ projectId: zId, ids: z.array(zId).min(1).max(1000) });

// ---------------------------------------------------------------- journal & attachments

/**
 * A journal entry belongs to a project, a device, or just the site (give siteId). Projects and
 * devices imply their site.
 */
export const zJournalCreate = z
  .object({
    siteId: zId.optional(),
    projectId: zId.nullish(),
    deviceId: zId.nullish(),
    date: zIsoDate,
    body: z.string().trim().min(1).max(50_000),
  })
  .refine((j) => j.siteId || j.projectId || j.deviceId, 'Give a site, project or device');
export const zJournalUpdate = toPatch(
  z.object({ date: zIsoDate, body: z.string().trim().min(1).max(50_000), deviceId: zId.nullish() }),
);

/** `device`: receipts and photos for the insurance report. */
export const ATTACHMENT_OWNERS = ['project', 'bom_line', 'journal_entry', 'floor', 'device'] as const;
export type AttachmentOwner = (typeof ATTACHMENT_OWNERS)[number];
export const zAttachmentQuery = z.object({ ownerType: z.enum(ATTACHMENT_OWNERS), ownerId: zId });
export const zAttachmentUpload = zAttachmentQuery.extend({
  filename: z.string().trim().min(1).max(200),
  /** The file's real type; the body itself is always sent as application/octet-stream. */
  mime: z.string().trim().max(100).default('application/octet-stream'),
});
