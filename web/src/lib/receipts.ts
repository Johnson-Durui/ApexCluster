// Receipts of a folder: what can be checked there, the earlier ones, and the one that is being printed.
import type { ReceiptEntry, ReceiptOverview, ReceiptRecord } from '../../../src/receipts/types';
import { api } from './api';

export type { ReceiptEntry, ReceiptOverview, ReceiptRecord };

export interface ReceiptReading {
  entry: ReceiptEntry;
  record: ReceiptRecord | null;
  /** False when the file was changed after it was printed. */
  intact: boolean;
  /** While printing: when the running check began. */
  since?: string;
}

export interface ReceiptOrder {
  checks: string[];
  claim?: string;
  by?: string;
  lang: 'zh' | 'en';
}

const at = (workspaceId: string, id?: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/receipts${id ? `/${encodeURIComponent(id)}` : ''}`;

export const receiptsApi = {
  overview: (workspaceId: string, signal?: AbortSignal) => api.get<ReceiptOverview>(at(workspaceId), signal),
  order: (workspaceId: string, order: ReceiptOrder) => api.post<ReceiptEntry>(at(workspaceId), order),
  read: (workspaceId: string, id: string, signal?: AbortSignal) => api.get<ReceiptReading>(at(workspaceId, id), signal),
  stop: (workspaceId: string, id: string) => api.post<ReceiptReading>(`${at(workspaceId, id)}/stop`),
  /** The saved page: one file that opens anywhere. */
  pageUrl: (workspaceId: string, id: string) => `${at(workspaceId, id)}/page`,
};
