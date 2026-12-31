import {
  AlertCircle,
  Check,
  KeyRound,
  MessageSquare,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  cancelAiChat,
  clearAiChat,
  getAiChatSnapshot,
  MAX_CHAT_INPUT_LENGTH,
  sendAiChatQuestion,
  setAiChatDraft,
  subscribeAiChat,
} from '../lib/ai/chatStore';
import { loadAiSettingsState } from '../lib/ai/settings';
import { buildHealthSnapshot, type AiHealthSnapshot } from '../lib/ai/snapshot';
import { getAiErrorMessage, getAiProviderLabel } from '../lib/ai/text';
import { DEFAULT_AI_SETTINGS, type AiSettingsState } from '../lib/ai/types';
import { copy, type Lang } from '../lib/i18n';
import type { DailyOverview, TrendsResponse } from '../lib/types';
import { MarkdownText } from './ai/MarkdownText';

interface AiViewProps {
  lang: Lang;
  userId: string;
  dayData: DailyOverview | null;
  trends: TrendsResponse | null;
  loading: boolean;
  keyboardOpen: boolean;
  onGoSettings: () => void;
  onGoAiSettings: () => void;
}

function UserBubble({ children }: { children: ReactNode }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-emerald-600 px-3 py-2 text-[13px] leading-relaxed text-white shadow-xs dark:bg-emerald-500 dark:text-zinc-950">
        {children}
      </div>
    </div>
  );
}

function AssistantBubble({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400 dark:ring-emerald-400/20">
        <Sparkles className="h-3 w-3" />
      </div>
      <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-zinc-200/90 bg-white px-3 py-2 text-[13px] text-zinc-700 shadow-xs dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100 dark:shadow-none">
        {children}
      </div>
    </div>
  );
}

export function AiView({
  lang,
  userId,
  dayData,
  trends,
  loading,
  keyboardOpen,
  onGoSettings,
  onGoAiSettings,
}: AiViewProps) {
  const t = copy[lang];
  const [aiSettings, setAiSettings] = useState<AiSettingsState | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const endRef = useRef<HTMLDivElement | null>(null);

  const subscribe = useCallback(
    (listener: () => void) => subscribeAiChat(userId, listener),
    [userId],
  );
  const getSnapshot = useCallback(() => getAiChatSnapshot(userId), [userId]);
  // The store lives outside React, so remounting the view neither resets the
  // pending request nor loses a response that finished while another tab was open.
  const chat = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const { messages, pendingQuestion, error, draft } = chat;

  useEffect(() => {
    let active = true;
    void loadAiSettingsState()
      .then((state) => {
        if (!active) return;
        setAiSettings(state);
      })
      .catch(() => {
        if (!active) return;
        setAiSettings({ ...DEFAULT_AI_SETTINGS, hasApiKey: false });
      })
      .finally(() => {
        if (active) setSettingsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const snapshot = useMemo<AiHealthSnapshot | null>(
    () => buildHealthSnapshot(dayData, trends, lang),
    [dayData, trends, lang],
  );
  const snapshotJson = useMemo(
    () => (snapshot ? JSON.stringify(snapshot, null, 2) : ''),
    [snapshot],
  );

  const ready = Boolean(
    aiSettings?.hasApiKey && aiSettings.baseUrl.trim() && aiSettings.model.trim(),
  );
  const transcriptVisible = Boolean(
    snapshot && (ready || messages.length > 0 || pendingQuestion || error),
  );
  const dataDays = snapshot?.trends?.points.length ?? 0;
  const reportDate = snapshot?.reportDate ?? '';
  const quickPrompts = useMemo(
    () => [t.aiQuickRecovery, t.aiQuickSleep, t.aiQuickLoad, t.aiQuickAdvice],
    [t],
  );

  useEffect(() => {
    if (!transcriptVisible) return;
    const frame = window.requestAnimationFrame(() => {
      endRef.current?.scrollIntoView({
        block: 'end',
        behavior: pendingQuestion ? 'auto' : 'smooth',
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [transcriptVisible, messages.length, pendingQuestion, error]);

  function ask(rawQuestion: string, clearDraft = false): void {
    if (!snapshot || !aiSettings || settingsLoading) return;
    void sendAiChatQuestion({
      userId,
      question: rawQuestion,
      lang,
      snapshot,
      settings: aiSettings,
      clearDraft,
    });
  }

  function handleSubmit(): void {
    const text = draft.trim();
    if (!text || pendingQuestion || !snapshot || !ready || settingsLoading) return;
    ask(text, true);
  }

  function handleQuickPrompt(prompt: string): void {
    if (pendingQuestion || !snapshot || !ready || settingsLoading) return;
    ask(prompt);
  }

  function handleRetry(): void {
    if (!error || pendingQuestion || !snapshot || !ready || settingsLoading) return;
    ask(error.question);
  }

  function handleClearChat(): void {
    if (pendingQuestion) return;
    clearAiChat(userId);
  }

  if (settingsLoading || (loading && !snapshot)) {
    return (
      <div className="space-y-4">
        <div className="h-36 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
        <div className="h-24 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
        <div className="h-44 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
      </div>
    );
  }

  return (
    <div className={ready && snapshot ? 'space-y-4 pb-40 md:pb-32' : 'space-y-4'}>
      <section className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/10 dark:bg-zinc-900/70 dark:shadow-none md:p-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              <Sparkles className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              {t.aiTitle}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
              {t.aiSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onGoAiSettings}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-600 transition hover:border-emerald-500/40 hover:text-emerald-700 dark:border-white/15 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-emerald-400/40 dark:hover:text-emerald-300"
          >
            <Settings className="h-3 w-3" />
            {t.aiConfigure}
          </button>
        </div>

        {snapshot && (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
              {ready && aiSettings && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-300">
                  <Check className="h-3 w-3" />
                  {t.aiSentWith
                    .replace('{provider}', getAiProviderLabel(aiSettings.provider, t))
                    .replace('{model}', aiSettings.model)}
                </span>
              )}
              {reportDate && (
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-200">
                  {t.aiDataPreviewDate.replace('{date}', reportDate)}
                </span>
              )}
              {dataDays > 0 && (
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-200">
                  {t.aiDataRange.replace('{days}', String(dataDays))}
                </span>
              )}
            </div>

            <p className="mt-2.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-300">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600/80 dark:text-emerald-400/80" />
              <span>{t.aiPrivacyNote}</span>
            </p>

            <details className="mt-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 dark:border-white/10 dark:bg-zinc-950/50">
              <summary className="cursor-pointer select-none text-[11px] font-medium text-zinc-600 marker:text-zinc-400 dark:text-zinc-200 dark:marker:text-zinc-400">
                {t.aiDataPreview}
              </summary>
              <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-300">
                {t.aiDataPreviewHint}
              </p>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre rounded-lg border border-zinc-200/70 bg-white/70 p-2 text-[10px] leading-relaxed text-zinc-600 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-200">
                {snapshotJson}
              </pre>
            </details>

            <p className="mt-2 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-300">
              {t.aiDisclaimer}
            </p>
          </>
        )}
      </section>

      {!snapshot && (
        <section className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/10 dark:bg-zinc-900/70 dark:shadow-none">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-800 dark:text-zinc-100">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            {t.aiNoDataTitle}
          </h3>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
            {t.aiNoDataDesc}
          </p>
          <button
            type="button"
            onClick={onGoSettings}
            className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            <Settings className="h-3.5 w-3.5" />
            {t.goToSettings}
          </button>
        </section>
      )}

      {snapshot && !ready && (
        <section className="rounded-2xl border border-amber-500/30 bg-amber-500/[0.07] p-4 dark:border-amber-400/25 dark:bg-amber-400/[0.06]">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-zinc-800 dark:text-zinc-100">
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            {t.aiNoKeyTitle}
          </h3>
          <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
            {t.aiNoKeyDesc}
          </p>
          <button
            type="button"
            onClick={onGoAiSettings}
            className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            <Settings className="h-3.5 w-3.5" />
            {t.aiNoKeyBtn}
          </button>
        </section>
      )}

      {snapshot && ready && (
        <div className="flex flex-wrap gap-1.5">
          {quickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={pendingQuestion !== null}
              onClick={() => handleQuickPrompt(prompt)}
              className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-left text-[11px] font-medium text-zinc-700 shadow-xs transition hover:border-emerald-500/40 hover:text-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/15 dark:bg-zinc-900/70 dark:text-zinc-200 dark:shadow-none dark:hover:border-emerald-400/40 dark:hover:bg-zinc-900 dark:hover:text-emerald-300"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}

      {transcriptVisible && snapshot && (
        <section aria-label={t.aiConversationTitle} className="space-y-3">
          {(messages.length > 0 || pendingQuestion) && (
            <div className="flex items-center justify-between gap-2 px-0.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-300">
                {t.aiConversationTitle}
              </h3>
              <button
                type="button"
                disabled={pendingQuestion !== null}
                onClick={handleClearChat}
                className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-medium text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <Trash2 className="h-3 w-3" />
                {t.aiClearChat}
              </button>
            </div>
          )}

          {ready && messages.length === 0 && !pendingQuestion && !error && (
            <div className="rounded-2xl border border-dashed border-zinc-300 px-4 py-5 text-center text-xs text-zinc-500 dark:border-white/15 dark:bg-zinc-900/40 dark:text-zinc-300">
              <MessageSquare className="mx-auto mb-1.5 h-4 w-4 opacity-80" />
              {t.aiEmptyChat}
            </div>
          )}

          <div className="space-y-3">
            {messages.map((message, index) =>
              message.role === 'user' ? (
                <UserBubble key={`user-${index}-${message.at}`}>{message.content}</UserBubble>
              ) : (
                <AssistantBubble key={`assistant-${index}-${message.at}`}>
                  <MarkdownText text={message.content} />
                </AssistantBubble>
              ),
            )}

            {pendingQuestion && (
              <>
                <UserBubble>{pendingQuestion}</UserBubble>
                <AssistantBubble>
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300"
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin text-emerald-600 dark:text-emerald-400" />
                      {t.aiThinking}
                    </span>
                    <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                      {t.aiThinkingHint}
                    </span>
                  </div>
                </AssistantBubble>
              </>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-200"
            >
              <div className="flex items-start gap-1.5">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <p className="min-w-0 flex-1 break-words leading-relaxed">
                  {t.aiErrorPrefix}
                  {getAiErrorMessage(error.error, t)}
                </p>
              </div>
              <div className="mt-2 flex justify-end">
                <button
                  type="button"
                  disabled={pendingQuestion !== null || !ready || !snapshot}
                  onClick={handleRetry}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-white/60 px-2.5 py-1 text-[11px] font-medium text-rose-700 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-60 dark:border-rose-300/25 dark:bg-zinc-900/70 dark:text-rose-200 dark:hover:bg-zinc-900"
                >
                  <RefreshCw className="h-3 w-3" />
                  {t.aiRetry}
                </button>
              </div>
            </div>
          )}

          <div ref={endRef} className="[scroll-margin-bottom:11rem]" />
        </section>
      )}

      {snapshot && ready && (
        <div
          className={`fixed inset-x-0 z-30 px-4 md:bottom-0 md:px-6 ${
            keyboardOpen
              ? 'bottom-0'
              : 'bottom-[calc(4.5rem+max(env(safe-area-inset-bottom,0px),0.75rem))]'
          }`}
        >
          <div className="mx-auto max-w-3xl rounded-2xl border border-zinc-200/90 bg-white/95 p-2 shadow-lg shadow-zinc-900/5 backdrop-blur-md dark:border-white/15 dark:bg-zinc-900/95 dark:shadow-black/40">
            <div className="flex items-end gap-2">
              <textarea
                value={draft}
                onChange={(event) => setAiChatDraft(userId, event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    handleSubmit();
                  }
                }}
                rows={2}
                maxLength={MAX_CHAT_INPUT_LENGTH}
                placeholder={t.aiAskPlaceholder}
                aria-label={t.aiAskPlaceholder}
                className="max-h-32 min-h-[44px] flex-1 resize-none rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-[13px] leading-relaxed text-zinc-900 caret-emerald-600 placeholder:text-zinc-500 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/15 dark:bg-zinc-950 dark:text-zinc-100 dark:caret-emerald-400 dark:placeholder:text-zinc-400 dark:focus:border-emerald-400/70 dark:focus:bg-zinc-950"
              />
              {pendingQuestion ? (
                <button
                  type="button"
                  onClick={() => cancelAiChat(userId)}
                  className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-500/15 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-200 dark:hover:bg-rose-500/25"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  {t.aiStop}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!draft.trim()}
                  onClick={handleSubmit}
                  className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                >
                  <Send className="h-3.5 w-3.5" />
                  {t.aiSend}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
