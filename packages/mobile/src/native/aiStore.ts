import {
  AI_MAX_CHAT_ANSWER_LENGTH,
  AI_MAX_CHAT_INPUT_LENGTH,
  AI_MAX_PROFILES,
  AI_MAX_STORED_MESSAGES,
  AiError,
  getAiProviderPreset,
  isAiDialect,
  isAiProfileConsentedForOrigin,
  isAiProfileReady,
  isAiProviderPresetId,
  isAiReasoningEffort,
  type AiChatEntry,
  type AiErrorCode,
  type AiProfile,
  type AiReasoningEffort,
  type AiStateResponse,
  type NormalizedUpsertAiProfile,
} from '@miband-pulse/core';
import {
  createDefaultAiSecretStore,
  InMemoryAiSecretStore,
  type MobileAiSecretStore,
} from './aiSecretStore';
import type { MobileHealthStore, SqliteExecutor } from './sqliteStore';

const KV_AI_ENABLED = 'ai_enabled';
const KV_AI_ACTIVE_PROFILE_ID = 'ai_active_profile_id';

export interface MobileAiRuntimeOptions {
  localNetworkAllowed: boolean;
  localHttpSupported: boolean;
}

export interface MobileAiStore {
  getChatEpoch(): number;
  getState(opts: MobileAiRuntimeOptions): Promise<AiStateResponse>;
  getProfile(id: string): Promise<AiProfile | null>;
  updateState(
    patch: { enabled?: boolean; activeProfileId?: string | null },
    opts: MobileAiRuntimeOptions,
  ): Promise<AiStateResponse>;
  upsertProfile(
    id: string,
    input: NormalizedUpsertAiProfile,
    opts: MobileAiRuntimeOptions,
    nowSec?: number,
  ): Promise<{ profile: AiProfile; state: AiStateResponse }>;
  updateProfileReasoningEffort(
    id: string,
    reasoningEffort: AiReasoningEffort,
    opts: MobileAiRuntimeOptions,
    nowSec?: number,
  ): Promise<{ profile: AiProfile; state: AiStateResponse }>;
  clearProfileKey(id: string, opts: MobileAiRuntimeOptions): Promise<AiStateResponse>;
  deleteProfile(id: string, opts: MobileAiRuntimeOptions): Promise<AiStateResponse>;
  getKeyForOrigin(profileId: string, expectedOrigin: string): Promise<string | null>;
  listChatMessages(): Promise<AiChatEntry[]>;
  appendChatTurnIfEpoch(
    expectedEpoch: number,
    turn: { question: string; answer: string; profileId: string; model: string },
    nowMs?: number,
    isAborted?: () => boolean,
  ): Promise<{ userMessage: AiChatEntry; assistantMessage: AiChatEntry } | null>;
  clearChatMessages(): Promise<number>;
}

interface RawAiProfileRow {
  id: string;
  name: string;
  preset_id: string;
  dialect: string;
  base_url: string;
  origin: string;
  model: string;
  vision_model: string | null;
  vision_profile_id: string | null;
  reasoning_effort: string | null;
  allow_local_network: number;
  key_origin: string | null;
  consented_at: number | null;
  consented_origin: string | null;
  created_at: number;
  updated_at: number;
}

interface RawAiChatRow {
  id: string;
  role: string;
  content: string;
  profile_id: string | null;
  model: string | null;
  created_at: number;
}

function createMutationQueue() {
  let chain: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = chain.then(fn, fn);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

function randomHex(bytesLen = 4): string {
  const bytes = new Uint8Array(bytesLen);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function unreadyProfileCode(profile: AiProfile | null): AiErrorCode {
  if (!profile) return 'not_configured';
  if (!isAiProfileConsentedForOrigin(profile)) return 'consent_required';
  if (profile.requiresApiKey && (!profile.hasApiKey || profile.keyOrigin !== profile.origin)) {
    return 'missing_key';
  }
  return 'invalid_config';
}

function mapRawProfile(row: RawAiProfileRow): AiProfile {
  const presetId = isAiProviderPresetId(row.preset_id) ? row.preset_id : 'custom';
  const preset = getAiProviderPreset(presetId);
  const dialect = isAiDialect(row.dialect) ? row.dialect : preset.dialect;
  return {
    id: String(row.id),
    name: String(row.name || preset.label),
    presetId,
    dialect,
    baseUrl: String(row.base_url),
    origin: String(row.origin),
    model: String(row.model),
    visionModel: row.vision_model || null,
    visionProfileId: row.vision_profile_id || null,
    reasoningEffort: isAiReasoningEffort(row.reasoning_effort) ? row.reasoning_effort : 'auto',
    allowLocalNetwork: row.allow_local_network === 1,
    requiresApiKey: preset.requiresApiKey,
    hasApiKey: Boolean(row.key_origin),
    keyOrigin: row.key_origin || null,
    consentedAt: typeof row.consented_at === 'number' && Number.isFinite(row.consented_at) ? row.consented_at : null,
    consentedOrigin: row.consented_origin || null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

/**
 * Android SQLCipher-safe AI profile & chat store (`query`/`run` only; never `execute()`).
 * Secrets live strictly in `MobileAiSecretStore` (`MiSecureStorage` fail-closed);
 * `api_key_enc` stays `NULL` in SQLite.
 */
export class SqliteMobileAiStore implements MobileAiStore {
  private readonly enqueue = createMutationQueue();
  private chatEpoch = 0;

  constructor(
    private readonly sql: SqliteExecutor,
    private readonly secrets: MobileAiSecretStore,
  ) {}

  getChatEpoch(): number {
    return this.chatEpoch;
  }

  private async getKv(key: string): Promise<string | null> {
    const rows = await this.sql.query<{ value: string }>(
      'SELECT value FROM kv_store WHERE key = ? LIMIT 1',
      [key],
    );
    return rows[0]?.value ?? null;
  }

  private async setKv(key: string, value: string): Promise<void> {
    await this.sql.run(
      `INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, Math.floor(Date.now() / 1000)],
    );
  }

  private async deleteKv(key: string): Promise<void> {
    await this.sql.run('DELETE FROM kv_store WHERE key = ?', [key]);
  }

  private async listProfilesInternal(): Promise<AiProfile[]> {
    const rows = await this.sql.query<RawAiProfileRow>(
      `SELECT id, name, preset_id, dialect, base_url, origin, model, vision_model,
              vision_profile_id, reasoning_effort, allow_local_network, key_origin,
              consented_at, consented_origin, created_at, updated_at
       FROM ai_profiles ORDER BY created_at ASC, id ASC`,
    );
    return rows.map(mapRawProfile);
  }

  async getProfile(id: string): Promise<AiProfile | null> {
    const rows = await this.sql.query<RawAiProfileRow>(
      `SELECT id, name, preset_id, dialect, base_url, origin, model, vision_model,
              vision_profile_id, reasoning_effort, allow_local_network, key_origin,
              consented_at, consented_origin, created_at, updated_at
       FROM ai_profiles WHERE id = ? LIMIT 1`,
      [id],
    );
    return rows[0] ? mapRawProfile(rows[0]) : null;
  }

  private async getStateInternal(opts: MobileAiRuntimeOptions): Promise<AiStateResponse> {
    const profiles = await this.listProfilesInternal();
    const storedActive = await this.getKv(KV_AI_ACTIVE_PROFILE_ID);
    const active = storedActive ? profiles.find((p) => p.id === storedActive) ?? null : null;
    const rawEnabled = (await this.getKv(KV_AI_ENABLED)) === '1';
    const enabled = rawEnabled && active !== null && isAiProfileReady(active);
    return {
      enabled,
      activeProfileId: active?.id ?? null,
      profiles,
      supported: true,
      localNetworkAllowed: opts.localNetworkAllowed,
      localHttpSupported: opts.localHttpSupported,
    };
  }

  getState(opts: MobileAiRuntimeOptions): Promise<AiStateResponse> {
    return this.getStateInternal(opts);
  }

  updateState(
    patch: { enabled?: boolean; activeProfileId?: string | null },
    opts: MobileAiRuntimeOptions,
  ): Promise<AiStateResponse> {
    return this.enqueue(async () => {
      const profiles = await this.listProfilesInternal();
      let activeId = await this.getKv(KV_AI_ACTIVE_PROFILE_ID);
      if (patch.activeProfileId !== undefined) {
        if (patch.activeProfileId === null || patch.activeProfileId === '') {
          activeId = null;
        } else {
          const found = profiles.find((p) => p.id === patch.activeProfileId);
          if (!found) throw new AiError('not_found', 'AI profile not found.');
          activeId = found.id;
        }
      }
      const active = activeId ? profiles.find((p) => p.id === activeId) ?? null : null;
      if (patch.enabled === true && (!active || !isAiProfileReady(active))) {
        throw new AiError(
          unreadyProfileCode(active),
          'Configure an API key (if required) and accept data-sharing consent before enabling AI.',
        );
      }
      if (patch.activeProfileId !== undefined) {
        if (activeId === null) {
          await this.deleteKv(KV_AI_ACTIVE_PROFILE_ID);
        } else {
          await this.setKv(KV_AI_ACTIVE_PROFILE_ID, activeId);
        }
      }
      if (patch.enabled === true) {
        await this.setKv(KV_AI_ENABLED, '1');
      } else if (patch.enabled === false || !active || !isAiProfileReady(active)) {
        await this.setKv(KV_AI_ENABLED, '0');
      }
      return this.getStateInternal(opts);
    });
  }

  upsertProfile(
    id: string,
    input: NormalizedUpsertAiProfile,
    opts: MobileAiRuntimeOptions,
    nowSec = Math.floor(Date.now() / 1000),
  ): Promise<{ profile: AiProfile; state: AiStateResponse }> {
    return this.enqueue(async () => {
      const existing = await this.getProfile(id);
      if (!existing) {
        const cntRows = await this.sql.query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM ai_profiles');
        if (Number(cntRows[0]?.cnt ?? 0) >= AI_MAX_PROFILES) {
          throw new AiError('bad_request', `Maximum of ${AI_MAX_PROFILES} AI profiles reached.`);
        }
      }
      const sameOrigin = Boolean(existing && existing.origin === input.origin);
      let nextKeyOrigin: string | null = null;
      let shouldWriteSecret: { origin: string; apiKey: string } | null = null;
      let shouldRemoveSecret = false;

      if (input.apiKeyAction.kind === 'set') {
        shouldWriteSecret = { origin: input.origin, apiKey: input.apiKeyAction.value };
        nextKeyOrigin = input.origin;
      } else if (input.apiKeyAction.kind === 'clear') {
        shouldRemoveSecret = true;
        nextKeyOrigin = null;
      } else if (existing && sameOrigin && existing.keyOrigin === input.origin) {
        nextKeyOrigin = existing.keyOrigin;
      } else if (existing && existing.keyOrigin) {
        shouldRemoveSecret = true;
        nextKeyOrigin = null;
      }

      if (input.requiresApiKey && !nextKeyOrigin) {
        throw new AiError(
          'missing_key',
          sameOrigin
            ? 'API key is required for this provider.'
            : 'Endpoint origin changed. Enter the API key for the new endpoint.',
        );
      }

      let nextConsentedAt: number | null = null;
      let nextConsentedOrigin: string | null = null;
      if (input.consentAccepted === true) {
        nextConsentedAt = nowSec;
        nextConsentedOrigin = input.origin;
      } else if (
        input.consentAccepted === undefined &&
        existing &&
        existing.consentedAt &&
        existing.consentedOrigin === input.origin
      ) {
        nextConsentedAt = existing.consentedAt;
        nextConsentedOrigin = existing.consentedOrigin;
      }

      const prevActive = await this.getKv(KV_AI_ACTIVE_PROFILE_ID);
      const prevActiveProfile = prevActive ? await this.getProfile(prevActive) : null;
      const effectiveActiveId =
        input.setActive || !prevActiveProfile ? id : prevActiveProfile.id;
      const nextProfileReady =
        Boolean(nextConsentedAt && nextConsentedOrigin === input.origin) &&
        (!input.requiresApiKey || nextKeyOrigin === input.origin);
      const effectiveActiveReady =
        effectiveActiveId === id
          ? nextProfileReady
          : Boolean(prevActiveProfile && isAiProfileReady(prevActiveProfile));

      if (input.enableAi === true && !effectiveActiveReady) {
        const targetConsented =
          effectiveActiveId === id
            ? Boolean(nextConsentedAt && nextConsentedOrigin === input.origin)
            : Boolean(prevActiveProfile && isAiProfileConsentedForOrigin(prevActiveProfile));
        throw new AiError(
          targetConsented ? 'missing_key' : 'consent_required',
          'Accept data-sharing consent before enabling AI for this endpoint.',
        );
      }

      let visionProfileId: string | null = null;
      if (input.visionProfileId) {
        const ref = await this.getProfile(input.visionProfileId);
        if (ref) visionProfileId = ref.id;
      }

      // Persist SQLite metadata FIRST only when removing/keeping; when setting a new key,
      // write the hardware-backed secret first and roll back if SQLite fails.
      let priorSecret: { origin: string; apiKey: string } | null = null;
      if (shouldWriteSecret) {
        priorSecret = existing?.keyOrigin ? await this.secrets.load(id).catch(() => null) : null;
        await this.secrets.save(id, shouldWriteSecret);
      }

      const nextEffort: AiReasoningEffort =
        input.reasoningEffort !== undefined ? input.reasoningEffort : (existing?.reasoningEffort ?? 'auto');
      const nextEffortCol = nextEffort === 'auto' ? null : nextEffort;
      const createdAt = existing ? existing.createdAt : nowSec;
      try {
        await this.sql.run(
          `INSERT INTO ai_profiles (
            id, name, preset_id, dialect, base_url, origin, model,
            vision_model, vision_profile_id, reasoning_effort, allow_local_network,
            api_key_enc, key_origin, consented_at, consented_origin,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            preset_id = excluded.preset_id,
            dialect = excluded.dialect,
            base_url = excluded.base_url,
            origin = excluded.origin,
            model = excluded.model,
            vision_model = excluded.vision_model,
            vision_profile_id = excluded.vision_profile_id,
            reasoning_effort = excluded.reasoning_effort,
            allow_local_network = excluded.allow_local_network,
            api_key_enc = NULL,
            key_origin = excluded.key_origin,
            consented_at = excluded.consented_at,
            consented_origin = excluded.consented_origin,
            updated_at = excluded.updated_at`,
          [
            id,
            input.name,
            input.presetId,
            input.dialect,
            input.baseUrl,
            input.origin,
            input.model,
            input.visionModel,
            visionProfileId,
            nextEffortCol,
            input.allowLocalNetwork ? 1 : 0,
            nextKeyOrigin,
            nextConsentedAt,
            nextConsentedOrigin,
            createdAt,
            nowSec,
          ],
        );
      } catch (err) {
        if (shouldWriteSecret) {
          if (priorSecret) await this.secrets.save(id, priorSecret).catch(() => undefined);
          else await this.secrets.remove(id).catch(() => undefined);
        }
        throw err;
      }

      if (shouldRemoveSecret) {
        await this.secrets.remove(id).catch(() => undefined);
      }

      if (effectiveActiveId !== prevActive) {
        await this.setKv(KV_AI_ACTIVE_PROFILE_ID, effectiveActiveId);
      }
      if (input.enableAi === true) {
        await this.setKv(KV_AI_ENABLED, '1');
      } else if (input.enableAi === false || !effectiveActiveReady) {
        await this.setKv(KV_AI_ENABLED, '0');
      }

      const saved = (await this.getProfile(id))!;
      return { profile: saved, state: await this.getStateInternal(opts) };
    });
  }

  updateProfileReasoningEffort(
    id: string,
    reasoningEffort: AiReasoningEffort,
    opts: MobileAiRuntimeOptions,
    nowSec = Math.floor(Date.now() / 1000),
  ): Promise<{ profile: AiProfile; state: AiStateResponse }> {
    return this.enqueue(async () => {
      const col = reasoningEffort === 'auto' ? null : reasoningEffort;
      const res = await this.sql.run(
        'UPDATE ai_profiles SET reasoning_effort = ?, updated_at = ? WHERE id = ?',
        [col, nowSec, id],
      );
      if (res.changes === 0) throw new AiError('not_found', 'AI profile not found.');
      const profile = (await this.getProfile(id))!;
      return { profile, state: await this.getStateInternal(opts) };
    });
  }

  clearProfileKey(id: string, opts: MobileAiRuntimeOptions): Promise<AiStateResponse> {
    return this.enqueue(async () => {
      const existing = await this.getProfile(id);
      if (!existing) throw new AiError('not_found', 'AI profile not found.');
      // Remove the native secret BEFORE clearing SQLite metadata so a Keychain/Keystore
      // failure never hides the "Clear key" button while leaving the secret behind.
      await this.secrets.remove(id);
      await this.sql.run(
        'UPDATE ai_profiles SET key_origin = NULL, updated_at = ? WHERE id = ?',
        [Math.floor(Date.now() / 1000), id],
      );
      const activeId = await this.getKv(KV_AI_ACTIVE_PROFILE_ID);
      const updated = (await this.getProfile(id))!;
      if (activeId === id && !isAiProfileReady(updated)) {
        await this.setKv(KV_AI_ENABLED, '0');
      }
      return this.getStateInternal(opts);
    });
  }

  deleteProfile(id: string, opts: MobileAiRuntimeOptions): Promise<AiStateResponse> {
    return this.enqueue(async () => {
      const res = await this.sql.run('DELETE FROM ai_profiles WHERE id = ?', [id]);
      if (res.changes === 0) throw new AiError('not_found', 'AI profile not found.');
      await this.secrets.remove(id).catch(() => undefined);
      await this.sql.run('UPDATE ai_profiles SET vision_profile_id = NULL WHERE vision_profile_id = ?', [id]);
      const remaining = await this.listProfilesInternal();
      const activeId = await this.getKv(KV_AI_ACTIVE_PROFILE_ID);
      if (activeId === id) {
        if (remaining.length > 0) {
          await this.setKv(KV_AI_ACTIVE_PROFILE_ID, remaining[0].id);
        } else {
          await this.deleteKv(KV_AI_ACTIVE_PROFILE_ID);
        }
        await this.setKv(KV_AI_ENABLED, '0');
      }
      return this.getStateInternal(opts);
    });
  }

  async getKeyForOrigin(profileId: string, expectedOrigin: string): Promise<string | null> {
    const profile = await this.getProfile(profileId);
    if (!profile || profile.keyOrigin !== expectedOrigin) return null;
    const stored = await this.secrets.load(profileId);
    if (!stored || stored.origin !== expectedOrigin) return null;
    return stored.apiKey || null;
  }

  async listChatMessages(): Promise<AiChatEntry[]> {
    const rows = await this.sql.query<RawAiChatRow>(
      `SELECT id, role, content, profile_id, model, created_at
       FROM ai_chat_messages
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
      [AI_MAX_STORED_MESSAGES],
    );
    return rows.reverse().map((r) => ({
      id: String(r.id),
      role: r.role === 'assistant' ? 'assistant' : 'user',
      content: String(r.content),
      profileId: r.profile_id || null,
      model: r.model || null,
      createdAt: Number(r.created_at),
    }));
  }

  appendChatTurnIfEpoch(
    expectedEpoch: number,
    turn: { question: string; answer: string; profileId: string; model: string },
    nowMs = Date.now(),
    isAborted?: () => boolean,
  ): Promise<{ userMessage: AiChatEntry; assistantMessage: AiChatEntry } | null> {
    return this.enqueue(async () => {
      if (this.chatEpoch !== expectedEpoch || isAborted?.()) return null;
      const maxRows = await this.sql.query<{ max_ts: number | null }>(
        'SELECT MAX(created_at) AS max_ts FROM ai_chat_messages',
      );
      const prevMax =
        typeof maxRows[0]?.max_ts === 'number' && Number.isFinite(maxRows[0].max_ts)
          ? maxRows[0].max_ts
          : 0;
      const baseTs = Math.max(Math.floor(nowMs), prevMax + 1);
      const userMessage: AiChatEntry = {
        id: `${baseTs.toString(36)}-u-${randomHex(4)}`,
        role: 'user',
        content: turn.question.slice(0, AI_MAX_CHAT_INPUT_LENGTH),
        profileId: turn.profileId,
        model: turn.model,
        createdAt: baseTs,
      };
      const assistantMessage: AiChatEntry = {
        id: `${(baseTs + 1).toString(36)}-a-${randomHex(4)}`,
        role: 'assistant',
        content: turn.answer.slice(0, AI_MAX_CHAT_ANSWER_LENGTH),
        profileId: turn.profileId,
        model: turn.model,
        createdAt: baseTs + 1,
      };
      const stmt =
        'INSERT INTO ai_chat_messages (id, role, content, profile_id, model, created_at) VALUES (?, ?, ?, ?, ?, ?)';
      await this.sql.run(stmt, [
        userMessage.id,
        userMessage.role,
        userMessage.content,
        userMessage.profileId,
        userMessage.model,
        userMessage.createdAt,
      ]);
      await this.sql.run(stmt, [
        assistantMessage.id,
        assistantMessage.role,
        assistantMessage.content,
        assistantMessage.profileId,
        assistantMessage.model,
        assistantMessage.createdAt,
      ]);
      await this.sql.run(
        `DELETE FROM ai_chat_messages
         WHERE id NOT IN (
           SELECT id FROM ai_chat_messages
           ORDER BY created_at DESC, id DESC
           LIMIT ?
         )`,
        [AI_MAX_STORED_MESSAGES],
      );
      return { userMessage, assistantMessage };
    });
  }

  clearChatMessages(): Promise<number> {
    this.chatEpoch += 1;
    return this.enqueue(async () => {
      const res = await this.sql.run('DELETE FROM ai_chat_messages');
      return res.changes;
    });
  }
}

export class InMemoryMobileAiStore implements MobileAiStore {
  private readonly enqueue = createMutationQueue();
  private readonly profiles = new Map<string, AiProfile>();
  private messages: AiChatEntry[] = [];
  private enabled = false;
  private activeProfileId: string | null = null;
  private chatEpoch = 0;

  constructor(private readonly secrets: MobileAiSecretStore = new InMemoryAiSecretStore()) {}

  getChatEpoch(): number {
    return this.chatEpoch;
  }

  private sortedProfiles(): AiProfile[] {
    return [...this.profiles.values()].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    );
  }

  private getStateInternal(opts: MobileAiRuntimeOptions): AiStateResponse {
    const profiles = this.sortedProfiles();
    const active = this.activeProfileId ? this.profiles.get(this.activeProfileId) ?? null : null;
    return {
      enabled: this.enabled && active !== null && isAiProfileReady(active),
      activeProfileId: active?.id ?? null,
      profiles: profiles.map((p) => ({ ...p })),
      supported: true,
      localNetworkAllowed: opts.localNetworkAllowed,
      localHttpSupported: opts.localHttpSupported,
    };
  }

  async getState(opts: MobileAiRuntimeOptions): Promise<AiStateResponse> {
    return this.getStateInternal(opts);
  }

  async getProfile(id: string): Promise<AiProfile | null> {
    const hit = this.profiles.get(id);
    return hit ? { ...hit } : null;
  }

  updateState(
    patch: { enabled?: boolean; activeProfileId?: string | null },
    opts: MobileAiRuntimeOptions,
  ): Promise<AiStateResponse> {
    return this.enqueue(async () => {
      let nextActiveId = this.activeProfileId;
      if (patch.activeProfileId !== undefined) {
        if (!patch.activeProfileId) {
          nextActiveId = null;
        } else if (!this.profiles.has(patch.activeProfileId)) {
          throw new AiError('not_found', 'AI profile not found.');
        } else {
          nextActiveId = patch.activeProfileId;
        }
      }
      const active = nextActiveId ? this.profiles.get(nextActiveId) ?? null : null;
      if (patch.enabled === true && (!active || !isAiProfileReady(active))) {
        throw new AiError(
          unreadyProfileCode(active),
          'Configure an API key (if required) and accept data-sharing consent before enabling AI.',
        );
      }
      this.activeProfileId = nextActiveId;
      if (patch.enabled === true) {
        this.enabled = true;
      } else if (patch.enabled === false || !active || !isAiProfileReady(active)) {
        this.enabled = false;
      }
      return this.getStateInternal(opts);
    });
  }

  upsertProfile(
    id: string,
    input: NormalizedUpsertAiProfile,
    opts: MobileAiRuntimeOptions,
    nowSec = Math.floor(Date.now() / 1000),
  ): Promise<{ profile: AiProfile; state: AiStateResponse }> {
    return this.enqueue(async () => {
      const existing = this.profiles.get(id) ?? null;
      if (!existing && this.profiles.size >= AI_MAX_PROFILES) {
        throw new AiError('bad_request', `Maximum of ${AI_MAX_PROFILES} AI profiles reached.`);
      }
      const sameOrigin = Boolean(existing && existing.origin === input.origin);
      let keyOrigin: string | null = null;
      let shouldWriteSecret: { origin: string; apiKey: string } | null = null;
      let shouldRemoveSecret = false;

      if (input.apiKeyAction.kind === 'set') {
        shouldWriteSecret = { origin: input.origin, apiKey: input.apiKeyAction.value };
        keyOrigin = input.origin;
      } else if (input.apiKeyAction.kind === 'clear') {
        shouldRemoveSecret = true;
        keyOrigin = null;
      } else if (existing && sameOrigin && existing.keyOrigin === input.origin) {
        keyOrigin = existing.keyOrigin;
      } else if (existing?.keyOrigin) {
        shouldRemoveSecret = true;
        keyOrigin = null;
      }

      if (input.requiresApiKey && !keyOrigin) {
        throw new AiError(
          'missing_key',
          sameOrigin ? 'API key is required.' : 'Endpoint origin changed.',
        );
      }

      let consentedAt: number | null = null;
      let consentedOrigin: string | null = null;
      if (input.consentAccepted === true) {
        consentedAt = nowSec;
        consentedOrigin = input.origin;
      } else if (
        input.consentAccepted === undefined &&
        existing &&
        existing.consentedAt &&
        existing.consentedOrigin === input.origin
      ) {
        consentedAt = existing.consentedAt;
        consentedOrigin = existing.consentedOrigin;
      }

      const prevActiveProfile = this.activeProfileId
        ? this.profiles.get(this.activeProfileId) ?? null
        : null;
      const effectiveActiveId =
        input.setActive || !prevActiveProfile ? id : prevActiveProfile.id;
      const nextProfileReady =
        Boolean(consentedAt && consentedOrigin === input.origin) &&
        (!input.requiresApiKey || keyOrigin === input.origin);
      const effectiveActiveReady =
        effectiveActiveId === id
          ? nextProfileReady
          : Boolean(prevActiveProfile && isAiProfileReady(prevActiveProfile));

      if (input.enableAi === true && !effectiveActiveReady) {
        const targetConsented =
          effectiveActiveId === id
            ? Boolean(consentedAt && consentedOrigin === input.origin)
            : Boolean(prevActiveProfile && isAiProfileConsentedForOrigin(prevActiveProfile));
        throw new AiError(
          targetConsented ? 'missing_key' : 'consent_required',
          'Accept data-sharing consent before enabling AI for this endpoint.',
        );
      }

      if (shouldWriteSecret) {
        await this.secrets.save(id, shouldWriteSecret);
      } else if (shouldRemoveSecret) {
        await this.secrets.remove(id).catch(() => undefined);
      }

      const profile: AiProfile = {
        id,
        name: input.name,
        presetId: input.presetId,
        dialect: input.dialect,
        baseUrl: input.baseUrl,
        origin: input.origin,
        model: input.model,
        visionModel: input.visionModel,
        visionProfileId:
          input.visionProfileId && this.profiles.has(input.visionProfileId)
            ? input.visionProfileId
            : null,
        reasoningEffort:
          input.reasoningEffort !== undefined ? input.reasoningEffort : (existing?.reasoningEffort ?? 'auto'),
        allowLocalNetwork: input.allowLocalNetwork,
        requiresApiKey: input.requiresApiKey,
        hasApiKey: Boolean(keyOrigin),
        keyOrigin,
        consentedAt,
        consentedOrigin,
        createdAt: existing ? existing.createdAt : nowSec,
        updatedAt: nowSec,
      };
      this.profiles.set(id, profile);
      this.activeProfileId = effectiveActiveId;
      if (input.enableAi === true) {
        this.enabled = true;
      } else if (input.enableAi === false || !effectiveActiveReady) {
        this.enabled = false;
      }
      return { profile: { ...profile }, state: this.getStateInternal(opts) };
    });
  }

  updateProfileReasoningEffort(
    id: string,
    reasoningEffort: AiReasoningEffort,
    opts: MobileAiRuntimeOptions,
    nowSec = Math.floor(Date.now() / 1000),
  ): Promise<{ profile: AiProfile; state: AiStateResponse }> {
    return this.enqueue(async () => {
      const existing = this.profiles.get(id);
      if (!existing) throw new AiError('not_found', 'AI profile not found.');
      const updated: AiProfile = { ...existing, reasoningEffort, updatedAt: nowSec };
      this.profiles.set(id, updated);
      return { profile: { ...updated }, state: this.getStateInternal(opts) };
    });
  }

  clearProfileKey(id: string, opts: MobileAiRuntimeOptions): Promise<AiStateResponse> {
    return this.enqueue(async () => {
      const existing = this.profiles.get(id);
      if (!existing) throw new AiError('not_found', 'AI profile not found.');
      await this.secrets.remove(id);
      const updated = {
        ...existing,
        hasApiKey: false,
        keyOrigin: null,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      this.profiles.set(id, updated);
      if (this.activeProfileId === id && !isAiProfileReady(updated)) this.enabled = false;
      return this.getStateInternal(opts);
    });
  }

  deleteProfile(id: string, opts: MobileAiRuntimeOptions): Promise<AiStateResponse> {
    return this.enqueue(async () => {
      if (!this.profiles.delete(id)) throw new AiError('not_found', 'AI profile not found.');
      await this.secrets.remove(id).catch(() => undefined);
      for (const [k, p] of this.profiles.entries()) {
        if (p.visionProfileId === id) this.profiles.set(k, { ...p, visionProfileId: null });
      }
      if (this.activeProfileId === id) {
        const remaining = this.sortedProfiles();
        this.activeProfileId = remaining[0]?.id ?? null;
        this.enabled = false;
      }
      return this.getStateInternal(opts);
    });
  }

  async getKeyForOrigin(profileId: string, expectedOrigin: string): Promise<string | null> {
    const profile = await this.getProfile(profileId);
    if (!profile || profile.keyOrigin !== expectedOrigin) return null;
    const stored = await this.secrets.load(profileId);
    if (!stored || stored.origin !== expectedOrigin) return null;
    return stored.apiKey || null;
  }

  async listChatMessages(): Promise<AiChatEntry[]> {
    return this.messages.map((m) => ({ ...m }));
  }

  appendChatTurnIfEpoch(
    expectedEpoch: number,
    turn: { question: string; answer: string; profileId: string; model: string },
    nowMs = Date.now(),
    isAborted?: () => boolean,
  ): Promise<{ userMessage: AiChatEntry; assistantMessage: AiChatEntry } | null> {
    return this.enqueue(async () => {
      if (this.chatEpoch !== expectedEpoch || isAborted?.()) return null;
      let prevMax = 0;
      for (const m of this.messages) {
        if (m.createdAt > prevMax) prevMax = m.createdAt;
      }
      const baseTs = Math.max(Math.floor(nowMs), prevMax + 1);
      const userMessage: AiChatEntry = {
        id: `${baseTs.toString(36)}-u-${randomHex(4)}`,
        role: 'user',
        content: turn.question.slice(0, AI_MAX_CHAT_INPUT_LENGTH),
        profileId: turn.profileId,
        model: turn.model,
        createdAt: baseTs,
      };
      const assistantMessage: AiChatEntry = {
        id: `${(baseTs + 1).toString(36)}-a-${randomHex(4)}`,
        role: 'assistant',
        content: turn.answer.slice(0, AI_MAX_CHAT_ANSWER_LENGTH),
        profileId: turn.profileId,
        model: turn.model,
        createdAt: baseTs + 1,
      };
      const combined = [...this.messages, userMessage, assistantMessage].sort(
        (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
      );
      this.messages = combined.slice(-AI_MAX_STORED_MESSAGES);
      return { userMessage, assistantMessage };
    });
  }

  clearChatMessages(): Promise<number> {
    this.chatEpoch += 1;
    return this.enqueue(async () => {
      const count = this.messages.length;
      this.messages = [];
      return count;
    });
  }
}

export function createDefaultAiStore(
  healthStore: MobileHealthStore,
  secrets?: MobileAiSecretStore,
): MobileAiStore {
  const resolvedSecrets = secrets ?? createDefaultAiSecretStore();
  const executor = healthStore.getSqlExecutor?.();
  if (executor) {
    return new SqliteMobileAiStore(executor, resolvedSecrets);
  }
  return new InMemoryMobileAiStore(resolvedSecrets);
}
