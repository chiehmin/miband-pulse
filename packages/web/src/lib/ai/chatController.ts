import { AI_MAX_STORED_MESSAGES } from '@miband-pulse/core';
import { ApiAuthError, type PulseApiClient } from '../api';
import type { AiChatEntry, AiFinishReason } from '../types';
import { isAiCancelledError } from './errors';

export interface AiChatStoreSnapshot {
  readonly messages: readonly AiChatEntry[];
  readonly draft: string;
  readonly loadingHistory: boolean;
  readonly historyLoaded: boolean;
  readonly sending: boolean;
  readonly clearing: boolean;
  readonly pendingQuestion: string | null;
  readonly lastFinishReason: AiFinishReason | null;
  readonly error: unknown;
  /** Monotonic counter incremented when a fresh assistant reply lands (for smart scroll). */
  readonly replySeq: number;
}

const EMPTY_SNAPSHOT: AiChatStoreSnapshot = Object.freeze({
  messages: Object.freeze([]),
  draft: '',
  loadingHistory: false,
  historyLoaded: false,
  sending: false,
  clearing: false,
  pendingQuestion: null,
  lastFinishReason: null,
  error: null,
  replySeq: 0,
});

interface ChatStoreRecord {
  snapshot: AiChatStoreSnapshot;
  listeners: Set<() => void>;
  clearEpoch: number;
  activeAbort: AbortController | null;
  historyAbort: AbortController | null;
}

const stores = new WeakMap<PulseApiClient, ChatStoreRecord>();
const activeControllers = new Set<AbortController>();

function getOrCreateRecord(api: PulseApiClient): ChatStoreRecord {
  let rec = stores.get(api);
  if (!rec) {
    rec = {
      snapshot: EMPTY_SNAPSHOT,
      listeners: new Set(),
      clearEpoch: 0,
      activeAbort: null,
      historyAbort: null,
    };
    stores.set(api, rec);
  }
  return rec;
}

function updateRecord(rec: ChatStoreRecord, patch: Partial<AiChatStoreSnapshot>): void {
  rec.snapshot = Object.freeze({ ...rec.snapshot, ...patch });
  for (const listener of [...rec.listeners]) {
    listener();
  }
}

function trackController(ctrl: AbortController): void {
  activeControllers.add(ctrl);
}

function untrackController(ctrl: AbortController): void {
  activeControllers.delete(ctrl);
}

function mergeMessages(
  existing: readonly AiChatEntry[],
  incoming: readonly AiChatEntry[],
): readonly AiChatEntry[] {
  const seen = new Set(existing.map((m) => m.id));
  const merged = [...existing];
  for (const msg of incoming) {
    if (!seen.has(msg.id)) {
      seen.add(msg.id);
      merged.push(msg);
    }
  }
  const capped =
    merged.length > AI_MAX_STORED_MESSAGES
      ? merged.slice(merged.length - AI_MAX_STORED_MESSAGES)
      : merged;
  return Object.freeze(capped);
}

export function getAiChatStoreSnapshot(api: PulseApiClient | null): AiChatStoreSnapshot {
  if (!api) return EMPTY_SNAPSHOT;
  return getOrCreateRecord(api).snapshot;
}

export function getEmptyAiChatStoreSnapshot(): AiChatStoreSnapshot {
  return EMPTY_SNAPSHOT;
}

export function subscribeAiChatStore(
  api: PulseApiClient | null,
  listener: () => void,
): () => void {
  if (!api) return () => {};
  const rec = getOrCreateRecord(api);
  rec.listeners.add(listener);
  return () => {
    rec.listeners.delete(listener);
  };
}

export function setAiChatDraft(api: PulseApiClient | null, draft: string): void {
  if (!api) return;
  const rec = getOrCreateRecord(api);
  if (rec.snapshot.draft === draft) return;
  updateRecord(rec, { draft });
}

export function dismissAiChatError(api: PulseApiClient | null): void {
  if (!api) return;
  const rec = getOrCreateRecord(api);
  if (rec.snapshot.error === null) return;
  updateRecord(rec, { error: null });
}

export async function loadAiChatHistory(
  api: PulseApiClient | null,
  onUnauthorized?: () => void,
): Promise<void> {
  if (!api) return;
  const rec = getOrCreateRecord(api);
  if (rec.snapshot.loadingHistory || rec.snapshot.historyLoaded) return;
  const epoch = rec.clearEpoch;
  const ctrl = new AbortController();
  rec.historyAbort?.abort();
  rec.historyAbort = ctrl;
  trackController(ctrl);
  updateRecord(rec, { loadingHistory: true, error: null });
  try {
    const res = await api.getAiChat(ctrl.signal);
    if (rec.clearEpoch !== epoch || rec.historyAbort !== ctrl) return;
    updateRecord(rec, {
      messages: mergeMessages(res.messages ?? [], rec.snapshot.messages),
      loadingHistory: false,
      historyLoaded: true,
    });
  } catch (err) {
    if (rec.clearEpoch !== epoch || rec.historyAbort !== ctrl) return;
    updateRecord(rec, { loadingHistory: false });
    if (isAiCancelledError(err)) return;
    if (err instanceof ApiAuthError) {
      onUnauthorized?.();
      return;
    }
    updateRecord(rec, { error: err });
  } finally {
    untrackController(ctrl);
    if (rec.historyAbort === ctrl) rec.historyAbort = null;
  }
}

export async function sendAiChatMessage(
  api: PulseApiClient | null,
  input: {
    question: string;
    lang: string;
    snapshot: Record<string, unknown>;
    profileId?: string;
  },
  onUnauthorized?: () => void,
): Promise<boolean> {
  if (!api) return false;
  const question = input.question.trim();
  if (!question) return false;
  const rec = getOrCreateRecord(api);
  if (rec.snapshot.sending || rec.snapshot.clearing) return false;

  const epoch = rec.clearEpoch;
  const ctrl = new AbortController();
  rec.activeAbort = ctrl;
  trackController(ctrl);

  updateRecord(rec, {
    sending: true,
    pendingQuestion: question,
    draft: '',
    error: null,
    lastFinishReason: null,
  });

  try {
    const res = await api.sendAiChat(
      {
        question,
        lang: input.lang,
        snapshot: input.snapshot,
        ...(input.profileId ? { profileId: input.profileId } : {}),
      },
      ctrl.signal,
    );
    if (rec.clearEpoch !== epoch || rec.activeAbort !== ctrl) return false;
    rec.activeAbort = null;
    updateRecord(rec, {
      messages: mergeMessages(rec.snapshot.messages, [res.userMessage, res.assistantMessage]),
      sending: false,
      pendingQuestion: null,
      lastFinishReason: res.finishReason ?? null,
      error: null,
      replySeq: rec.snapshot.replySeq + 1,
    });
    return true;
  } catch (err) {
    if (rec.activeAbort !== ctrl) return false;
    rec.activeAbort = null;
    if (rec.clearEpoch !== epoch) {
      updateRecord(rec, { sending: false, pendingQuestion: null });
      return false;
    }
    const restoredDraft = rec.snapshot.draft ? rec.snapshot.draft : question;
    if (isAiCancelledError(err) || ctrl.signal.aborted) {
      updateRecord(rec, {
        sending: false,
        pendingQuestion: null,
        draft: restoredDraft,
      });
      return false;
    }
    if (err instanceof ApiAuthError) {
      updateRecord(rec, {
        sending: false,
        pendingQuestion: null,
        draft: restoredDraft,
      });
      onUnauthorized?.();
      return false;
    }
    updateRecord(rec, {
      sending: false,
      pendingQuestion: null,
      draft: restoredDraft,
      error: err,
    });
    return false;
  } finally {
    untrackController(ctrl);
    if (rec.activeAbort === ctrl) rec.activeAbort = null;
  }
}

export function cancelAiChatMessage(api: PulseApiClient | null): void {
  if (!api) return;
  const rec = getOrCreateRecord(api);
  const ctrl = rec.activeAbort;
  if (!ctrl) return;
  const pending = rec.snapshot.pendingQuestion;
  rec.activeAbort = null;
  ctrl.abort();
  untrackController(ctrl);
  updateRecord(rec, {
    sending: false,
    pendingQuestion: null,
    draft: rec.snapshot.draft || pending || '',
  });
}

export async function clearAiChatHistory(
  api: PulseApiClient | null,
  onUnauthorized?: () => void,
): Promise<boolean> {
  if (!api) return false;
  const rec = getOrCreateRecord(api);
  if (rec.snapshot.clearing) return false;

  rec.clearEpoch += 1;
  const epoch = rec.clearEpoch;
  if (rec.activeAbort) {
    const ctrl = rec.activeAbort;
    rec.activeAbort = null;
    ctrl.abort();
    untrackController(ctrl);
  }
  if (rec.historyAbort) {
    const ctrl = rec.historyAbort;
    rec.historyAbort = null;
    ctrl.abort();
    untrackController(ctrl);
  }

  updateRecord(rec, {
    clearing: true,
    sending: false,
    loadingHistory: false,
    pendingQuestion: null,
    error: null,
    lastFinishReason: null,
  });

  try {
    await api.clearAiChat();
    if (rec.clearEpoch !== epoch) return false;
    updateRecord(rec, {
      messages: Object.freeze([]),
      historyLoaded: true,
      clearing: false,
      error: null,
    });
    return true;
  } catch (err) {
    if (rec.clearEpoch !== epoch) return false;
    if (err instanceof ApiAuthError) {
      updateRecord(rec, { clearing: false });
      onUnauthorized?.();
      return false;
    }
    updateRecord(rec, { clearing: false, error: err });
    return false;
  }
}

export function resetAiChatForApi(api: PulseApiClient | null): void {
  if (!api) return;
  const rec = stores.get(api);
  if (!rec) return;
  rec.clearEpoch += 1;
  if (rec.activeAbort) {
    rec.activeAbort.abort();
    untrackController(rec.activeAbort);
    rec.activeAbort = null;
  }
  if (rec.historyAbort) {
    rec.historyAbort.abort();
    untrackController(rec.historyAbort);
    rec.historyAbort = null;
  }
  rec.snapshot = EMPTY_SNAPSHOT;
  for (const listener of [...rec.listeners]) {
    listener();
  }
}

export function cancelAllAiChats(): void {
  for (const ctrl of [...activeControllers]) {
    ctrl.abort();
  }
  activeControllers.clear();
}

const aiStateVersions = new WeakMap<PulseApiClient, { next: number; applied: number }>();

function getAiStateVersion(api: PulseApiClient): { next: number; applied: number } {
  let rec = aiStateVersions.get(api);
  if (!rec) {
    rec = { next: 0, applied: 0 };
    aiStateVersions.set(api, rec);
  }
  return rec;
}

/** Reserves a monotonic sequence number before an async AI state read or mutation starts. */
export function claimAiStateVersion(api: PulseApiClient): number {
  const rec = getAiStateVersion(api);
  rec.next += 1;
  return rec.next;
}

/**
 * Commits an AI state write when it is strictly newer than the last applied version for `api`.
 * Returns `false` for stale out-of-order responses. Omitting `seq` unconditionally advances.
 */
export function commitAiStateVersion(api: PulseApiClient, seq?: number): boolean {
  const rec = getAiStateVersion(api);
  if (seq === undefined) {
    rec.next += 1;
    rec.applied = rec.next;
    return true;
  }
  if (seq <= rec.applied) return false;
  rec.applied = seq;
  if (seq > rec.next) rec.next = seq;
  return true;
}
