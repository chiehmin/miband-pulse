import {
  ChevronDown,
  Flag,
  Loader2,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { useDismissableOverlay } from '../../hooks/useDismissableOverlay';
import { useSwipeToDismiss } from '../../hooks/useSwipeToDismiss';
import {
  cancelAiChatMessage,
  claimAiStateVersion,
  clearAiChatHistory,
  dismissAiChatError,
  getAiChatStoreSnapshot,
  getEmptyAiChatStoreSnapshot,
  loadAiChatHistory,
  sendAiChatMessage,
  setAiChatDraft,
  subscribeAiChatStore,
} from '../../lib/ai/chatController';
import { formatAiError } from '../../lib/ai/errors';
import { buildHealthSnapshot } from '../../lib/ai/snapshot';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { lockBodyScroll } from '../../lib/bodyScrollLock';
import { type Lang, useCopy } from '../../lib/i18n';
import { SUPPORT_URL } from '../../lib/legalLinks';
import {
  AI_MAX_CHAT_INPUT_LENGTH,
  AI_REASONING_EFFORTS,
  type AiReasoningEffort,
  type AiStateResponse,
  type DailyOverview,
  getAiProviderPreset,
  isAiProfileReady,
  isAiReasoningEffort,
  type TrendsResponse,
} from '../../lib/types';
import { MarkdownText } from './MarkdownText';

interface AiAssistantModalProps {
  open: boolean;
  api: PulseApiClient | null;
  lang: Lang;
  aiState: AiStateResponse | null;
  dayData: DailyOverview | null;
  trends: TrendsResponse | null;
  dataLoading: boolean;
  todayDate: string;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenAiSettings: () => void;
  onAiStateChanged?: (
    next: AiStateResponse,
    sourceApi?: PulseApiClient,
    mutationSeq?: number,
  ) => void;
  onUnauthorized?: () => void;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function AiAssistantModal({
  open,
  api,
  lang,
  aiState,
  dayData,
  trends,
  dataLoading,
  todayDate,
  onClose,
  onOpenSettings,
  onOpenAiSettings,
  onAiStateChanged,
  onUnauthorized,
}: AiAssistantModalProps) {
  const t = useCopy(lang);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastAssistantRef = useRef<HTMLDivElement | null>(null);
  const actionBtnRef = useRef<HTMLButtonElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const clearTriggerRef = useRef<HTMLButtonElement | null>(null);
  const clearCancelRef = useRef<HTMLButtonElement | null>(null);
  const isNearBottomRef = useRef(true);
  const didInitialBottomRef = useRef(false);
  const prevReplySeqRef = useRef(0);
  const prevSendingRef = useRef(false);
  const prevConfirmClearRef = useRef(false);

  const [confirmClear, setConfirmClear] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [updatingEffort, setUpdatingEffort] = useState(false);
  const [effortError, setEffortError] = useState<unknown>(null);
  const mountedRef = useRef(true);
  const apiRef = useRef(api);
  apiRef.current = api;
  const onAiStateChangedRef = useRef(onAiStateChanged);
  onAiStateChangedRef.current = onAiStateChanged;
  const updatingEffortRef = useRef(false);
  const effortSelectRef = useRef<HTMLSelectElement | null>(null);
  const effortWasFocusedRef = useRef(false);
  const prevUpdatingEffortRef = useRef(false);
  const [viewportBox, setViewportBox] = useState<{
    height: number;
    offsetTop: number;
    keyboardOpen: boolean;
  } | null>(null);

  const subscribe = useCallback(
    (listener: () => void) => subscribeAiChatStore(api, listener),
    [api],
  );
  const getSnapshot = useCallback(() => getAiChatStoreSnapshot(api), [api]);
  const chat = useSyncExternalStore(subscribe, getSnapshot, getEmptyAiChatStoreSnapshot);

  const activeProfile = useMemo(() => {
    if (!aiState) return null;
    return aiState.profiles.find((p) => p.id === aiState.activeProfileId) ?? null;
  }, [aiState]);
  const ready = Boolean(aiState?.enabled && activeProfile && isAiProfileReady(activeProfile));
  const presetLabel = activeProfile
    ? activeProfile.name || getAiProviderPreset(activeProfile.presetId).label
    : '';

  const reportDate = dayData?.date || todayDate || '';
  const isToday = Boolean(!todayDate || !reportDate || reportDate === todayDate);

  const healthSnapshot = useMemo(
    () => (open ? buildHealthSnapshot(dayData, trends, lang, { isToday }) : null),
    [open, dayData, trends, lang, isToday],
  );

  // Lazy-format snapshot JSON only when the user opens the <details> disclosure.
  const previewJson = useMemo(
    () => (previewOpen && healthSnapshot ? JSON.stringify(healthSnapshot, null, 2) : ''),
    [previewOpen, healthSnapshot],
  );

  useEffect(() => {
    if (open && api && ready) {
      void loadAiChatHistory(api, onUnauthorized);
    }
  }, [open, api, ready, onUnauthorized]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    updatingEffortRef.current = false;
    effortWasFocusedRef.current = false;
    setUpdatingEffort(false);
    setEffortError(null);
  }, [api]);

  useEffect(() => {
    if (chat.error) setEffortError(null);
  }, [chat.error]);

  useEffect(() => {
    if (prevUpdatingEffortRef.current && !updatingEffort) {
      const shouldRestore = effortWasFocusedRef.current;
      effortWasFocusedRef.current = false;
      if (
        shouldRestore &&
        open &&
        typeof document !== 'undefined' &&
        document.activeElement === document.body
      ) {
        if (effortSelectRef.current && !effortSelectRef.current.disabled) {
          effortSelectRef.current.focus({ preventScroll: true });
        } else {
          panelRef.current?.focus({ preventScroll: true });
        }
      }
    }
    prevUpdatingEffortRef.current = updatingEffort;
  }, [open, updatingEffort]);

  useEffect(() => {
    if (!open) {
      setConfirmClear(false);
      setPreviewOpen(false);
      setEffortError(null);
      didInitialBottomRef.current = false;
      prevConfirmClearRef.current = false;
      setViewportBox(null);
    }
  }, [open]);

  // Keep the modal flex container aligned with `visualViewport` (height + offsetTop,
  // including landscape phones & iPads when the soft keyboard shrinks the viewport).
  useEffect(() => {
    if (!open || typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const update = () => {
      const kbOpen = vv.height < window.innerHeight - 100;
      const offsetTop = Math.max(0, Math.round(vv.offsetTop));
      if (window.innerWidth < 640 || kbOpen || offsetTop > 0) {
        const nextHeight = Math.round(vv.height);
        setViewportBox((prev) =>
          prev &&
          prev.height === nextHeight &&
          prev.offsetTop === offsetTop &&
          prev.keyboardOpen === kbOpen
            ? prev
            : { height: nextHeight, offsetTop, keyboardOpen: kbOpen },
        );
      } else {
        setViewportBox((prev) => (prev === null ? prev : null));
      }
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [open]);

  // Ref-counted body scroll lock while open.
  useEffect(() => {
    if (!open) return;
    return lockBodyScroll();
  }, [open]);

  // Scroll instantly to the latest stored message once on open / initial history load.
  useEffect(() => {
    if (!open || didInitialBottomRef.current) return;
    if (chat.messages.length > 0 && !chat.loadingHistory) {
      didInitialBottomRef.current = true;
      prevReplySeqRef.current = chat.replySeq;
      const el = scrollRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
        isNearBottomRef.current = true;
      }
    } else if (chat.historyLoaded && !chat.loadingHistory) {
      didInitialBottomRef.current = true;
      prevReplySeqRef.current = chat.replySeq;
    }
  }, [open, chat.messages.length, chat.loadingHistory, chat.historyLoaded, chat.replySeq]);

  // Smart auto-scroll on new replies using container-local `scrollTo` (never nudges iOS viewport).
  useEffect(() => {
    if (!open) return;
    if (chat.replySeq !== prevReplySeqRef.current) {
      prevReplySeqRef.current = chat.replySeq;
      setAnnouncement(t.aiModalAnnounceReceived);
      const container = scrollRef.current;
      if (isNearBottomRef.current && container) {
        const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
        const target = lastAssistantRef.current;
        if (target && typeof container.scrollTo === 'function') {
          const top =
            target.getBoundingClientRect().top -
            container.getBoundingClientRect().top +
            container.scrollTop -
            8;
          container.scrollTo({ top: Math.max(0, top), behavior });
        } else {
          container.scrollTop = container.scrollHeight;
        }
      }
    }
  }, [open, chat.replySeq, t.aiModalAnnounceReceived]);

  // Restore focus safely when Send <-> Stop toggles (never call focus() on a disabled button).
  useEffect(() => {
    if (prevSendingRef.current !== chat.sending) {
      prevSendingRef.current = chat.sending;
      if (
        open &&
        typeof document !== 'undefined' &&
        (document.activeElement === document.body ||
          document.activeElement === actionBtnRef.current)
      ) {
        if (actionBtnRef.current && !actionBtnRef.current.disabled) {
          actionBtnRef.current.focus({ preventScroll: true });
        } else if (textareaRef.current && !textareaRef.current.disabled) {
          textareaRef.current.focus({ preventScroll: true });
        } else {
          panelRef.current?.focus({ preventScroll: true });
        }
      }
    }
  }, [open, chat.sending]);

  // Move focus cleanly into / back out of the inline Clear confirmation controls.
  useEffect(() => {
    if (prevConfirmClearRef.current === confirmClear) return;
    prevConfirmClearRef.current = confirmClear;
    if (!open) return;
    if (confirmClear) {
      clearCancelRef.current?.focus({ preventScroll: true });
    } else if (clearTriggerRef.current && !clearTriggerRef.current.disabled) {
      clearTriggerRef.current.focus({ preventScroll: true });
    } else {
      panelRef.current?.focus({ preventScroll: true });
    }
  }, [open, confirmClear]);

  useDismissableOverlay({
    open,
    onDismiss: onClose,
    refs: [panelRef],
    stopEscapePropagation: true,
    stopBackImmediatePropagation: true,
  });

  useDialogFocusTrap(open, panelRef, open);

  useSwipeToDismiss({
    enabled: open,
    panelRef,
    backdropRef,
    handleRef,
    onDismiss: onClose,
  });

  if (!open || typeof document === 'undefined') return null;

  const canSend =
    Boolean(
      api &&
        ready &&
        healthSnapshot &&
        !dataLoading &&
        !chat.loadingHistory &&
        !chat.sending &&
        !chat.clearing &&
        !updatingEffort,
    ) && chat.draft.trim().length > 0;
  const showClear = (chat.messages.length > 0 || Boolean(chat.error)) && !chat.sending;
  const activeError = effortError ?? chat.error;
  const errorText = activeError ? formatAiError(activeError, t) : null;

  const quickPrompts = [
    t.aiModalQuickPrompt1,
    t.aiModalQuickPrompt2,
    t.aiModalQuickPrompt3,
  ];

  function scrollToBottomNow() {
    const el = scrollRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }

  function handleSend(questionOverride?: string) {
    if (
      !api ||
      !ready ||
      !healthSnapshot ||
      dataLoading ||
      chat.loadingHistory ||
      chat.sending ||
      chat.clearing ||
      updatingEffort ||
      updatingEffortRef.current
    ) {
      return;
    }
    const text = (questionOverride ?? chat.draft).trim();
    if (!text) return;
    setConfirmClear(false);
    setEffortError(null);
    setAnnouncement(t.aiModalAnnounceSending);
    void sendAiChatMessage(
      api,
      {
        question: text,
        lang,
        snapshot: healthSnapshot,
        profileId: activeProfile?.id,
      },
      onUnauthorized,
    );
    window.requestAnimationFrame(scrollToBottomNow);
  }

  function reasoningShortLabel(level: AiReasoningEffort): string {
    switch (level) {
      case 'none':
        return t.aiReasoningNoneShort;
      case 'low':
        return t.aiReasoningLow;
      case 'medium':
        return t.aiReasoningMedium;
      case 'high':
        return t.aiReasoningHigh;
      default:
        return t.aiReasoningAutoShort;
    }
  }

  async function handleChangeReasoningEffort(raw: string) {
    if (!isAiReasoningEffort(raw)) return;
    if (
      !api ||
      !aiState ||
      !activeProfile ||
      !onAiStateChanged ||
      chat.sending ||
      chat.clearing ||
      updatingEffortRef.current ||
      activeProfile.reasoningEffort === raw
    ) {
      return;
    }
    updatingEffortRef.current = true;
    effortWasFocusedRef.current =
      typeof document !== 'undefined' && document.activeElement === effortSelectRef.current;
    const activeApi = api;
    const seq = claimAiStateVersion(activeApi);
    setUpdatingEffort(true);
    setEffortError(null);
    try {
      const res = await activeApi.patchAiProfileReasoningEffort(activeProfile.id, raw);
      // Forward persisted state even if the modal closed mid-request; App verifies `sourceApi`
      // and monotonic `seq` so stale or cross-session responses are safely discarded.
      onAiStateChangedRef.current?.(res.state, activeApi, seq);
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
        return;
      }
      setEffortError(err);
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) {
        updatingEffortRef.current = false;
        setUpdatingEffort(false);
      }
    }
  }

  async function handleConfirmClear() {
    if (!api || chat.clearing) return;
    setConfirmClear(false);
    setEffortError(null);
    const cleared = await clearAiChatHistory(api, onUnauthorized);
    if (cleared) setAnnouncement(t.aiModalAnnounceCleared);
  }

  function handleTranscriptScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distance <= 96;
  }

  let lastAssistantIdx = -1;
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    if (chat.messages[i].role === 'assistant') {
      lastAssistantIdx = i;
      break;
    }
  }

  return createPortal(
    <div
      ref={backdropRef}
      className={`fixed inset-x-0 top-0 z-50 flex h-[100dvh] items-end justify-center overscroll-contain bg-black/55 backdrop-blur-[2px] sm:inset-0 sm:items-center ${
        viewportBox?.keyboardOpen
          ? 'pt-[calc(env(safe-area-inset-top,0px)+0.5rem)] sm:p-2'
          : 'pt-[calc(env(safe-area-inset-top,0px)+1rem)] sm:p-4'
      }`}
      style={
        viewportBox !== null
          ? { top: `${viewportBox.offsetTop}px`, bottom: 'auto', height: `${viewportBox.height}px` }
          : undefined
      }
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-assistant-modal-title"
        className={`flex max-h-full w-full flex-col overflow-hidden rounded-t-3xl border border-b-0 border-zinc-200/80 bg-zinc-50 shadow-2xl outline-none dark:border-white/10 dark:bg-zinc-950 sm:max-w-3xl sm:border-b ${
          viewportBox?.keyboardOpen
            ? 'h-full sm:h-full sm:rounded-2xl'
            : 'h-[88%] sm:h-[86dvh] sm:max-h-[min(820px,100%)] sm:rounded-3xl'
        }`}
      >
        {/* Header */}
        <header
          ref={handleRef}
          className="shrink-0 border-b border-zinc-200/80 bg-white px-4 pt-2 pb-2.5 dark:border-white/10 dark:bg-zinc-900 sm:py-3"
        >
          <div
            aria-hidden="true"
            className="mx-auto mb-1.5 h-1 w-9 rounded-full bg-zinc-300 dark:bg-zinc-700 sm:hidden"
          />
          <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 ring-1 ring-emerald-500/25 dark:ring-emerald-400/25">
              <Sparkles className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
            </div>
            <h2
              id="ai-assistant-modal-title"
              className="truncate text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-50"
            >
              {t.aiTitle}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {showClear &&
              (confirmClear ? (
                <div
                  role="group"
                  aria-label={t.aiModalClearConfirm}
                  className="flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-800 dark:text-rose-200"
                >
                  <span className="hidden whitespace-nowrap sm:inline">{t.aiModalClearConfirm}</span>
                  <button
                    type="button"
                    disabled={chat.clearing}
                    onClick={() => void handleConfirmClear()}
                    className="whitespace-nowrap px-1 py-0.5 font-semibold text-rose-700 hover:underline dark:text-rose-300"
                  >
                    {t.aiModalClearConfirmBtn}
                  </button>
                  <button
                    ref={clearCancelRef}
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="whitespace-nowrap px-1 py-0.5 text-zinc-700 hover:underline dark:text-zinc-200"
                  >
                    {t.cancel}
                  </button>
                </div>
              ) : (
                <button
                  ref={clearTriggerRef}
                  type="button"
                  disabled={chat.clearing}
                  onClick={() => setConfirmClear(true)}
                  aria-label={t.aiModalClearBtn}
                  title={t.aiModalClearBtn}
                  className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-rose-700 disabled:opacity-40 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t.aiModalClearBtn}</span>
                </button>
              ))}

            <button
              type="button"
              onClick={onOpenAiSettings}
              aria-label={t.aiModalSettingsBtn}
              title={t.aiModalSettingsBtn}
              className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <Settings className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t.aiModalSettingsBtn}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label={t.aiModalCloseLabel}
              className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          </div>
        </header>

        {/* Context strip */}
        {ready && activeProfile && (
          <div className="shrink-0 border-b border-zinc-200/70 bg-white/80 px-4 py-2 dark:border-white/8 dark:bg-zinc-900/60">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 font-medium text-emerald-800 dark:bg-emerald-400/12 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                <span className="truncate">
                  {presetLabel} · {activeProfile.model}
                </span>
              </span>
              {reportDate && (
                <span className="shrink-0 whitespace-nowrap rounded-full bg-zinc-200/70 px-2 py-0.5 font-medium tabular-nums text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  {reportDate} · {t.aiModalContextWindow}
                </span>
              )}
              {onAiStateChanged ? (
                (() => {
                  const effortDisabled = !api || chat.sending || chat.clearing || updatingEffort;
                  return (
                    <label
                      className={`relative inline-flex shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded-full bg-zinc-200/70 px-2 py-0.5 font-medium text-zinc-700 transition focus-within:ring-2 focus-within:ring-emerald-500/50 dark:bg-zinc-800 dark:text-zinc-200 ${
                        effortDisabled
                          ? 'opacity-50'
                          : 'hover:bg-zinc-200 dark:hover:bg-zinc-700/80'
                      }`}
                    >
                      <span aria-hidden="true">
                        {t.aiReasoningLabel}: {reasoningShortLabel(activeProfile.reasoningEffort)}
                      </span>
                      {updatingEffort ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin opacity-70" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                      )}
                      <select
                        ref={effortSelectRef}
                        aria-label={t.aiReasoningLabel}
                        aria-busy={updatingEffort || undefined}
                        value={activeProfile.reasoningEffort}
                        disabled={effortDisabled}
                        onChange={(e) => void handleChangeReasoningEffort(e.target.value)}
                        className="absolute inset-0 h-full w-full cursor-pointer appearance-none text-base opacity-0 disabled:cursor-not-allowed"
                      >
                        {AI_REASONING_EFFORTS.map((level) => (
                          <option key={level} value={level}>
                            {level === 'auto'
                              ? t.aiReasoningAuto
                              : level === 'none'
                                ? t.aiReasoningNone
                                : level === 'low'
                                  ? t.aiReasoningLow
                                  : level === 'medium'
                                    ? t.aiReasoningMedium
                                    : t.aiReasoningHigh}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })()
              ) : (
                activeProfile.reasoningEffort !== 'auto' && (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-zinc-200/70 px-2 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                    {t.aiReasoningLabel}: {reasoningShortLabel(activeProfile.reasoningEffort)}
                  </span>
                )
              )}
              {!isToday && reportDate && (
                <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-400/15 dark:text-amber-300">
                  {t.aiModalPastDateNote.replace('{date}', reportDate)}
                </span>
              )}
            </div>

            {healthSnapshot && (
              <details
                className="group mt-1.5"
                onToggle={(e) => setPreviewOpen(e.currentTarget.open)}
              >
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200 [&::-webkit-details-marker]:hidden">
                  <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                  <span>{t.aiModalPreviewToggle}</span>
                </summary>
                {previewOpen && (
                  <div className="mt-1.5 space-y-1">
                    <p className="text-[10.5px] text-zinc-500 dark:text-zinc-400">
                      {t.aiModalPreviewHint}
                    </p>
                    <pre className="max-h-40 overflow-auto rounded-xl border border-zinc-200/80 bg-zinc-100 p-2 font-mono text-[10.5px] leading-snug text-zinc-800 dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-200">
                      {previewJson}
                    </pre>
                  </div>
                )}
              </details>
            )}
          </div>
        )}

        {/* Screen-reader live status region */}
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </div>

        {/* Scrollable transcript */}
        <div
          ref={scrollRef}
          onScroll={handleTranscriptScroll}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
        >
          {!ready ? (
            <div className="mx-auto flex max-w-sm flex-col items-center justify-center py-12 text-center">
              <Sparkles className="h-8 w-8 text-zinc-400" />
              <h3 className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t.aiModalNotReadyTitle}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.aiModalNotReadyDesc}
              </p>
              <button
                type="button"
                onClick={onOpenAiSettings}
                className="mt-4 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-600 dark:bg-emerald-500 dark:text-zinc-950"
              >
                {t.aiModalGoSettingsBtn}
              </button>
            </div>
          ) : !healthSnapshot && !dataLoading ? (
            <div className="mx-auto flex max-w-sm flex-col items-center justify-center py-12 text-center">
              <Sparkles className="h-8 w-8 text-amber-500/80" />
              <h3 className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t.aiModalNoDataTitle}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.aiModalNoDataDesc}
              </p>
              <button
                type="button"
                onClick={onOpenSettings}
                className="mt-4 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-600 dark:bg-emerald-500 dark:text-zinc-950"
              >
                {t.aiModalGoSettingsBtn}
              </button>
            </div>
          ) : chat.loadingHistory && chat.messages.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500 dark:text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-600 dark:text-emerald-400" />
              <span>{t.aiModalLoadingHistory}</span>
            </div>
          ) : chat.messages.length === 0 && !chat.pendingQuestion ? (
            <div className="mx-auto flex max-w-md flex-col items-center justify-center py-10 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-500/12 ring-1 ring-emerald-500/25 dark:ring-emerald-400/25">
                <Sparkles className="h-5 w-5 text-emerald-700 dark:text-emerald-400" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {t.aiModalEmptyTitle}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.aiModalEmptyDesc}
              </p>
              <div className="mt-5 flex w-full flex-col gap-2">
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={
                      !api ||
                      chat.sending ||
                      chat.clearing ||
                      chat.loadingHistory ||
                      dataLoading ||
                      updatingEffort ||
                      !healthSnapshot
                    }
                    onClick={() => handleSend(prompt)}
                    className="w-full rounded-2xl border border-zinc-200/90 bg-white px-3.5 py-2.5 text-left text-xs font-medium text-zinc-700 shadow-2xs transition hover:border-emerald-500/40 hover:bg-emerald-500/[0.04] disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-emerald-400/35"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {chat.messages.map((msg, idx) => {
                const isUser = msg.role === 'user';
                const isLastAssistant = idx === lastAssistantIdx;
                return (
                  <div
                    key={msg.id}
                    ref={isLastAssistant ? lastAssistantRef : undefined}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <span className="sr-only">
                      {isUser ? t.aiModalSpeakerYou : t.aiModalSpeakerAi}:
                    </span>
                    <div
                      className={
                        isUser
                          ? 'max-w-[85%] rounded-2xl rounded-br-md bg-emerald-700 px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-white shadow-2xs dark:bg-emerald-500 dark:text-zinc-950'
                          : 'w-full max-w-[95%] rounded-2xl rounded-bl-md border border-zinc-200/80 bg-white px-3.5 py-3 text-zinc-800 shadow-2xs dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100'
                      }
                    >
                      {isUser ? msg.content : <MarkdownText text={msg.content} />}
                    </div>
                    {!isUser && (
                      <div className="mt-1 flex max-w-full min-w-0 items-center gap-2 px-1 text-[10.5px] text-zinc-500 dark:text-zinc-400">
                        {msg.model && <span className="min-w-0 truncate font-mono">{msg.model}</span>}
                        <a
                          href={SUPPORT_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={t.aiModalReportLabel}
                          className="inline-flex shrink-0 items-center gap-0.5 hover:text-zinc-800 dark:hover:text-zinc-200"
                        >
                          <Flag className="h-2.5 w-2.5" />
                          <span>{t.aiModalReportBtn}</span>
                        </a>
                      </div>
                    )}
                    {isLastAssistant && chat.lastFinishReason === 'length' && (
                      <div className="mt-1 rounded-lg bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-800 dark:text-amber-300">
                        {t.aiModalTruncatedNote}
                      </div>
                    )}
                  </div>
                );
              })}

              {chat.pendingQuestion && (
                <>
                  <div className="flex flex-col items-end">
                    <span className="sr-only">{t.aiModalSpeakerYou}:</span>
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-emerald-700 px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-white dark:bg-emerald-500 dark:text-zinc-950">
                      {chat.pendingQuestion}
                    </div>
                  </div>
                  <div className="flex items-start">
                    <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-md border border-zinc-200/80 bg-white px-3.5 py-2.5 text-xs text-zinc-600 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600 dark:text-emerald-400" />
                      <span>{t.aiModalThinking}</span>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Error banner */}
        {errorText && (
          <div
            role="alert"
            className="mx-4 mb-2 flex shrink-0 items-start justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300"
          >
            <span className="min-w-0 leading-relaxed">{errorText}</span>
            <button
              type="button"
              onClick={() => {
                setEffortError(null);
                dismissAiChatError(api);
              }}
              aria-label={t.dismiss}
              className="shrink-0 rounded p-0.5 hover:bg-rose-500/15"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Quick chips (compact horizontal strip when conversation already has turns) */}
        {ready && healthSnapshot && chat.messages.length > 0 && !chat.sending && (
          <div className="flex shrink-0 gap-1.5 overflow-x-auto px-4 pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {quickPrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={!api || dataLoading || chat.loadingHistory || chat.clearing || updatingEffort}
                onClick={() => handleSend(prompt)}
                className="shrink-0 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-600 hover:border-emerald-500/40 hover:text-emerald-700 disabled:opacity-40 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:text-emerald-300"
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        {/* Persistent compact non-medical-device disclaimer + composer */}
        <footer
          className={`shrink-0 border-t border-zinc-200/80 bg-white px-4 pt-2 dark:border-white/10 dark:bg-zinc-900 sm:pb-3 ${
            viewportBox?.keyboardOpen
              ? 'pb-2'
              : 'pb-[calc(env(safe-area-inset-bottom,0px)+0.65rem)]'
          }`}
        >
          <p className="mb-2 text-[10.5px] leading-snug text-zinc-500 dark:text-zinc-400">
            {t.aiModalDisclaimer}
          </p>
          <div className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              rows={2}
              maxLength={AI_MAX_CHAT_INPUT_LENGTH}
              aria-label={t.aiModalInputPlaceholder}
              disabled={
                !ready || !healthSnapshot || dataLoading || chat.loadingHistory || chat.clearing
              }
              value={chat.draft}
              placeholder={t.aiModalInputPlaceholder}
              onChange={(e) => setAiChatDraft(api, e.target.value)}
              onKeyDown={(e) => {
                if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                  return;
                }
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              className="max-h-32 min-h-[42px] min-w-0 flex-1 resize-none rounded-2xl border border-zinc-200 bg-zinc-50/80 px-3 py-2 text-base leading-snug text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-emerald-500 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-950/80 dark:text-zinc-100 sm:text-xs"
            />
            {chat.sending ? (
              <button
                ref={actionBtnRef}
                type="button"
                onClick={() => cancelAiChatMessage(api)}
                aria-label={t.aiModalStopLabel}
                title={t.aiModalStopLabel}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-rose-600 text-white shadow-xs transition active:scale-95 hover:bg-rose-500"
              >
                <Square className="h-4 w-4 fill-current" />
              </button>
            ) : (
              <button
                ref={actionBtnRef}
                type="button"
                disabled={!canSend}
                onClick={() => handleSend()}
                aria-label={t.aiModalSendLabel}
                title={`${t.aiModalSendLabel} (${t.aiModalShortcutHint})`}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-700 text-white shadow-xs transition active:scale-95 hover:bg-emerald-600 disabled:opacity-40 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="mt-1 hidden items-center justify-between text-[10px] text-zinc-500 dark:text-zinc-400 sm:flex">
            <span>{t.aiModalShortcutHint}</span>
            <span className="tabular-nums">
              {chat.draft.length}/{AI_MAX_CHAT_INPUT_LENGTH}
            </span>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
