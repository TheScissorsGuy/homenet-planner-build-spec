/**
 * @homenet/extension-sdk: the public surface extensions build against.
 *
 * Phase 1 re-exports the shared contracts (the Registry class, Zod schemas, DTO types, enums
 * and unit helpers), so the core and future extensions compile against the same definitions.
 * The manifest format, permissions and loader arrive in Phase 13.
 */
export * from '@homenet/shared';
