/** Docs (§12) API shapes and query hooks. Keys start with the collection name live.ts invalidates. */
import { useQuery } from '@tanstack/react-query';
import type { Bible, ContactKind, HandoverSettings, Standards, WikiLink, WikiRef } from '@homenet/shared';
import { api } from '@/lib/api';

export interface WikiListItem {
  id: string;
  title: string;
  slug: string;
  tags: string[];
  links: WikiLink[];
  excerpt: string;
  updatedAt: string;
}

export interface WikiPageRow {
  id: string;
  siteId: string;
  title: string;
  slug: string;
  body: string;
  links: WikiLink[];
  tags: string[];
  updatedAt: string;
}

export interface WikiDetail {
  page: WikiPageRow;
  refs: Array<WikiRef & { entityType: string | null; entityId: string | null; url: string | null }>;
  backlinks: Array<{ id: string; title: string; slug: string }>;
  links: Array<WikiLink & { label: string; url: string | null }>;
}

export interface JournalView {
  id: string;
  siteId: string;
  deviceId: string | null;
  projectId: string | null;
  date: string;
  body: string;
  deviceName: string | null;
  projectName: string | null;
}

export interface ContactRow {
  id: string;
  siteId: string;
  kind: ContactKind;
  name: string;
  phone: string | null;
  email: string | null;
  url: string | null;
  accountRef: string | null;
  plan: string | null;
  downMbps: number | null;
  upMbps: number | null;
  renewalDate: string | null;
  remindDays: number;
  callOrder: number;
  notes: string | null;
}

export const DOCS_KEYS = [
  ['wiki'],
  ['journal'],
  ['contacts'],
  ['bible'],
  ['lint'],
  ['standards'],
  ['project'],
  ['device'],
];

export const useWikiList = (siteId: string, f: { q?: string; entityType?: string; entityId?: string } = {}) =>
  useQuery({
    queryKey: ['wiki', 'list', siteId, f],
    queryFn: () => api.get<WikiListItem[]>('/wiki', { siteId, ...f }),
    enabled: !!siteId,
  });

export const useWikiPage = (id: string | null | undefined) =>
  useQuery({
    queryKey: ['wiki', 'page', id],
    queryFn: () => api.get<WikiDetail>(`/wiki/${id}`),
    enabled: !!id,
  });

export const useJournal = (siteId: string, f: { deviceId?: string; q?: string } = {}) =>
  useQuery({
    queryKey: ['journal', siteId, f],
    queryFn: () => api.get<JournalView[]>('/journal', { siteId, ...f }),
    enabled: !!siteId,
  });

export const useContacts = (siteId: string) =>
  useQuery({
    queryKey: ['contacts', siteId],
    queryFn: () => api.get<ContactRow[]>('/contacts', { siteId }),
    enabled: !!siteId,
  });

export const useStandards = () =>
  useQuery({ queryKey: ['standards'], queryFn: () => api.get<Standards>('/settings/standards') });

export const useBible = (siteId: string, guest: boolean) =>
  useQuery({
    queryKey: ['bible', siteId, guest],
    queryFn: () => api.get<Bible>('/docs/bible', { siteId, guest }),
    enabled: !!siteId,
  });

export const useHandover = (siteId: string) =>
  useQuery({
    queryKey: ['handover', siteId],
    queryFn: () => api.get<Bible>('/docs/handover', { siteId }),
    enabled: !!siteId,
  });
export const useHandoverSettings = (siteId: string) =>
  useQuery({
    queryKey: ['handover', 'settings', siteId],
    queryFn: () => api.get<HandoverSettings>('/docs/handover/settings', { siteId }),
    enabled: !!siteId,
  });
