import type { Lang } from '../i18n';
import { AiError, requestAiChat } from './client';
import { loadAiApiKey } from './settings';
import { buildAiChatMessages, type AiHealthSnapshot } from './snapshot';
import type { AiChatTurn, AiSettings } from './types';

/**
 * AI conversations deliberately live outside React. The view can unmount when
 * the user switches tabs while the request, its history and its draft stay alive.
 * Completed turns are persisted per user; an in-flight request is intentionally
 * not written to storage (a reload cannot resume a browser fetch).
 */
export const AI_CHAT_STORAGE_KEY = 'miband_pulse_ai_chat_v1';
export const MAX_STORED_TURNS = 20;
export const MAX_CHAT_INPUT_LENGTH = 2000;
export const MAX_CHAT_ANSWER_LENGTH = 20_000;

export interface AiChatEntry extends AiChatTurn {
  at: number;
}

export interface AiChatError {
  question: string;
  error: unknown;
}

export interface AiChatSnapshot {
  messages: readonly AiChatEntry[];
  pendingQuestion: string | null;
  thinkingSince: number | null;
  error: AiChatError | null;
  draft: string;
}

export interface SubscribeAiChat {
  (userId: string, listener: () => void): () => void;
}

interface ChatSession {
  storageKey: string;
  state: AiChatSnapshot;
  listeners: Set<() => void>;
  pendingRequestId: number | null;
  pendingController: AbortController | null;
}

export interface SendAiChatQuestionOptions {
  userId: string;
  question: string;
  lang: Lang;
  snapshot: AiHealthSnapshot;
  settings: AiSettings;
  /** Clear the typed draft only after the question has been accepted. */
  clearDraft?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
}

const sessions = new Map<string, ChatSession>();
let requestSequence = 0;

function storageKeyFor(userId: string): string {
  return `${AI_CHAT_STORAGE_KEY}:${userId}`;
}

export function loadChatEntries(storageKey: string): AiChatEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: AiChatEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as { role?: unknown; content?: unknown; at?: unknown };
      if (
        (entry.role === 'user' || entry.role === 'assistant') &&
        typeof entry.content === 'string' &&
        entry.content.trim()
      ) {
        entries.push({
          role: entry.role,
          content: entry.content.slice(0, MAX_CHAT_ANSWER_LENGTH),
          at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : Date.now(),
        });
      }
    }
    return entries.slice(-MAX_STORED_TURNS);
  } catch {
    return [];
  }
}

function persistChatEntries(storageKey: string, entries: readonly AiChatEntry[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (entries.length === 0) {
      localStorage.removeItem(storageKey);
      return;
    }
    localStorage.setItem(storageKey, JSON.stringify(entries.slice(-MAX_STORED_TURNS)));
  } catch {
    // ignore quota / privacy-mode errors
  }
}

function getSession(userId: string): ChatSession {
  let session = sessions.get(userId);
  if (!session) {
    const storageKey = storageKeyFor(userId);
    session = {
      storageKey,
      state: {
        messages: loadChatEntries(storageKey),
        pendingQuestion: null,
        thinkingSince: null,
        error: null,
        draft: '',
      },
      listeners: new Set(),
      pendingRequestId: null,
      pendingController: null,
    };
    sessions.set(userId, session);
  }
  return session;
}

function emit(session: ChatSession): void {
  for (const listener of [...session.listeners]) listener();
}

function setState(session: ChatSession, state: AiChatSnapshot): void {
  session.state = state;
  emit(session);
}

/**
 * Subscribe to a user's durable chat state. The callback and snapshot are both
 * stable for `useSyncExternalStore`: mutations always replace the snapshot.
 */
export function subscribeAiChat(userId: string, listener: () => void): () => void {
  const session = getSession(userId);
  session.listeners.add(listener);
  return () => {
    session.listeners.delete(listener);
  };
}

export function getAiChatSnapshot(userId: string): AiChatSnapshot {
  return getSession(userId).state;
}

export function setAiChatDraft(userId: string, draft: string): void {
  const session = getSession(userId);
  const nextDraft = draft.slice(0, MAX_CHAT_INPUT_LENGTH);
  if (nextDraft === session.state.draft) return;
  setState(session, { ...session.state, draft: nextDraft });
}

/**
 * Start a question in the background and resolve once it succeeds or fails.
 * It never rejects for expected API failures: those become visible in `error`,
 * with the original question retained for a one-click retry.
 */
export async function sendAiChatQuestion(options: SendAiChatQuestionOptions): Promise<boolean> {
  const question = options.question.trim();
  if (!question) return false;
  const session = getSession(options.userId);
  if (session.state.pendingQuestion) return false;

  const requestId = ++requestSequence;
  const controller = new AbortController();
  session.pendingRequestId = requestId;
  session.pendingController = controller;
  const history = session.state.messages;
  setState(session, {
    ...session.state,
    messages: history,
    pendingQuestion: question,
    thinkingSince: Date.now(),
    error: null,
    draft: options.clearDraft ? '' : session.state.draft,
  });

  try {
    const apiKey = await loadAiApiKey();
    if (session.pendingRequestId !== requestId) return false;
    if (!apiKey) throw new AiError('missing_key');

    const requestMessages = buildAiChatMessages({
      lang: options.lang,
      snapshot: options.snapshot,
      history: [...history],
      question,
    });
    const answer = await requestAiChat({
      settings: {
        provider: options.settings.provider,
        baseUrl: options.settings.baseUrl.trim(),
        model: options.settings.model.trim(),
      },
      apiKey,
      messages: requestMessages,
      maxTokens: options.maxTokens ?? 1400,
      temperature: 0.4,
      timeoutMs: options.timeoutMs ?? 120_000,
      signal: controller.signal,
    });
    // Clearing the chat or starting another request invalidates this response.
    if (session.pendingRequestId !== requestId) return false;

    const now = Date.now();
    const storedAnswer =
      answer.length > MAX_CHAT_ANSWER_LENGTH
        ? `${answer.slice(0, MAX_CHAT_ANSWER_LENGTH - 1)}…`
        : answer;
    const appended: AiChatEntry[] = [
      ...session.state.messages,
      { role: 'user', content: question, at: now },
      { role: 'assistant', content: storedAnswer, at: now },
    ];
    const messages = appended.slice(-MAX_STORED_TURNS);
    persistChatEntries(session.storageKey, messages);
    setState(session, {
      ...session.state,
      messages,
      pendingQuestion: null,
      thinkingSince: null,
      error: null,
    });
    return true;
  } catch (err) {
    if (session.pendingRequestId !== requestId) return false;
    setState(session, {
      ...session.state,
      pendingQuestion: null,
      thinkingSince: null,
      error: { question, error: err },
    });
    return false;
  } finally {
    if (session.pendingRequestId === requestId) {
      session.pendingRequestId = null;
      session.pendingController = null;
    }
  }
}

/**
 * Stop waiting for the current answer without losing the rest of the chat.
 * With an empty draft the question is restored for editing/retry. If the user
 * already typed a follow-up, keep that draft and leave the interrupted
 * question in the transcript instead of silently discarding either one.
 */
export function cancelAiChat(userId: string): boolean {
  const session = getSession(userId);
  const question = session.state.pendingQuestion;
  if (!question) return false;
  const controller = session.pendingController;
  session.pendingRequestId = null;
  session.pendingController = null;
  controller?.abort();
  const keepDraft = session.state.draft.trim().length > 0;
  const messages = keepDraft
    ? [
        ...session.state.messages,
        { role: 'user' as const, content: question, at: Date.now() },
      ].slice(-MAX_STORED_TURNS)
    : session.state.messages;
  if (keepDraft) persistChatEntries(session.storageKey, messages);
  setState(session, {
    ...session.state,
    messages,
    pendingQuestion: null,
    thinkingSince: null,
    error: null,
    draft: keepDraft ? session.state.draft : question,
  });
  return true;
}

/** Clear persisted and in-memory history and invalidate any request in flight. */
export function clearAiChat(userId: string): void {
  const session = getSession(userId);
  const controller = session.pendingController;
  session.pendingRequestId = null;
  session.pendingController = null;
  controller?.abort();
  persistChatEntries(session.storageKey, []);
  setState(session, {
    ...session.state,
    messages: [],
    pendingQuestion: null,
    thinkingSince: null,
    error: null,
  });
}
