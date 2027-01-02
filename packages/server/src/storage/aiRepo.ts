import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  AI_MAX_CHAT_ANSWER_LENGTH,
  AI_MAX_CHAT_INPUT_LENGTH,
  AI_MAX_PROFILES,
  AI_MAX_STORED_MESSAGES,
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
import type { KvRepository } from './kvRepo.js';
import { decryptString, encryptString } from './secret.js';

const KV_AI_ENABLED = 'ai_enabled';
const KV_AI_ACTIVE_PROFILE_ID = 'ai_active_profile_id';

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
  api_key_enc: string | null;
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

export class AiRepoError extends Error {
  readonly status: 400 | 404;
  readonly code: AiErrorCode;

  constructor(status: 400 | 404, message: string, code: AiErrorCode = status === 404 ? 'not_found' : 'bad_request') {
    super(message);
    this.name = 'AiRepoError';
    this.status = status;
    this.code = code;
  }
}

function unreadyProfileCode(profile: AiProfile | null): AiErrorCode {
  if (!profile) return 'not_configured';
  if (!isAiProfileConsentedForOrigin(profile)) return 'consent_required';
  if (profile.requiresApiKey && (!profile.hasApiKey || profile.keyOrigin !== profile.origin)) {
    return 'missing_key';
  }
  return 'invalid_config';
}

function mapProfileRow(row: RawAiProfileRow): AiProfile {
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
    hasApiKey: Boolean(row.api_key_enc && row.key_origin),
    keyOrigin: row.key_origin || null,
    consentedAt: typeof row.consented_at === 'number' && Number.isFinite(row.consented_at) ? row.consented_at : null,
    consentedOrigin: row.consented_origin || null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

/**
 * Per-user BYOK AI profile & chat storage.
 * API keys are encrypted at rest with the server's AES-256-GCM master key and strictly
 * bound to `key_origin` so changing a profile's URL origin can never reuse a prior key.
 */
export class AiRepository {
  private readonly chatEpochs = new Map<string, number>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly kv: KvRepository,
    private readonly masterKey: Buffer,
  ) {}

  getChatEpoch(userId: string): number {
    return this.chatEpochs.get(userId) ?? 0;
  }

  bumpChatEpoch(userId: string): number {
    const next = (this.chatEpochs.get(userId) ?? 0) + 1;
    this.chatEpochs.set(userId, next);
    return next;
  }

  onUserDeleted(userId: string): void {
    this.bumpChatEpoch(userId);
    this.chatEpochs.delete(userId);
  }

  private getRawProfile(userId: string, id: string): RawAiProfileRow | null {
    const row = this.db
      .prepare(
        `SELECT id, name, preset_id, dialect, base_url, origin, model, vision_model,
                vision_profile_id, reasoning_effort, allow_local_network, api_key_enc, key_origin,
                consented_at, consented_origin, created_at, updated_at
         FROM ai_profiles WHERE user_id = ? AND id = ?`,
      )
      .get(userId, id) as RawAiProfileRow | undefined;
    return row ?? null;
  }

  listProfiles(userId: string): AiProfile[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, preset_id, dialect, base_url, origin, model, vision_model,
                vision_profile_id, reasoning_effort, allow_local_network, api_key_enc, key_origin,
                consented_at, consented_origin, created_at, updated_at
         FROM ai_profiles WHERE user_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(userId) as unknown as RawAiProfileRow[];
    return rows.map(mapProfileRow);
  }

  getProfile(userId: string, id: string): AiProfile | null {
    const raw = this.getRawProfile(userId, id);
    return raw ? mapProfileRow(raw) : null;
  }

  getState(
    userId: string,
    opts: { localNetworkAllowed: boolean; localHttpSupported: boolean },
  ): AiStateResponse {
    const profiles = this.listProfiles(userId);
    const storedActive = this.kv.getUserKv(userId, KV_AI_ACTIVE_PROFILE_ID);
    const active = storedActive ? profiles.find((p) => p.id === storedActive) ?? null : null;
    const rawEnabled = this.kv.getUserKv(userId, KV_AI_ENABLED) === '1';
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

  updateState(
    userId: string,
    patch: { enabled?: boolean; activeProfileId?: string | null },
    opts: { localNetworkAllowed: boolean; localHttpSupported: boolean },
  ): AiStateResponse {
    return this.kv.runInTransaction(() => {
      const profiles = this.listProfiles(userId);
      let activeId = this.kv.getUserKv(userId, KV_AI_ACTIVE_PROFILE_ID);
      if (patch.activeProfileId !== undefined) {
        if (patch.activeProfileId === null || patch.activeProfileId === '') {
          activeId = null;
        } else {
          const found = profiles.find((p) => p.id === patch.activeProfileId);
          if (!found) {
            throw new AiRepoError(404, 'AI profile not found.', 'not_found');
          }
          activeId = found.id;
        }
      }
      const active = activeId ? profiles.find((p) => p.id === activeId) ?? null : null;
      if (patch.enabled === true && (!active || !isAiProfileReady(active))) {
        throw new AiRepoError(
          400,
          'Configure an API key (if required) and accept data-sharing consent before enabling AI.',
          unreadyProfileCode(active),
        );
      }
      if (patch.activeProfileId !== undefined) {
        if (activeId === null) {
          this.kv.deleteUserKv(userId, KV_AI_ACTIVE_PROFILE_ID);
        } else {
          this.kv.setUserKv(userId, KV_AI_ACTIVE_PROFILE_ID, activeId);
        }
      }
      if (patch.enabled === true) {
        this.kv.setUserKv(userId, KV_AI_ENABLED, '1');
      } else if (patch.enabled === false || !active || !isAiProfileReady(active)) {
        this.kv.setUserKv(userId, KV_AI_ENABLED, '0');
      }
      return this.getState(userId, opts);
    });
  }

  upsertProfile(
    userId: string,
    id: string,
    input: NormalizedUpsertAiProfile,
    opts: { localNetworkAllowed: boolean; localHttpSupported: boolean },
    nowSec = Math.floor(Date.now() / 1000),
  ): { profile: AiProfile; state: AiStateResponse } {
    return this.kv.runInTransaction(() => {
      const existing = this.getRawProfile(userId, id);
      if (!existing) {
        const countRow = this.db
          .prepare('SELECT COUNT(*) AS cnt FROM ai_profiles WHERE user_id = ?')
          .get(userId) as { cnt: number };
        if (Number(countRow.cnt) >= AI_MAX_PROFILES) {
          throw new AiRepoError(400, `Maximum of ${AI_MAX_PROFILES} AI profiles reached.`, 'bad_request');
        }
      }

      const sameOrigin = Boolean(existing && existing.origin === input.origin);
      let nextKeyEnc: string | null = null;
      let nextKeyOrigin: string | null = null;
      if (input.apiKeyAction.kind === 'set') {
        nextKeyEnc = encryptString(input.apiKeyAction.value, this.masterKey);
        nextKeyOrigin = input.origin;
      } else if (
        input.apiKeyAction.kind === 'keep' &&
        existing &&
        sameOrigin &&
        existing.api_key_enc &&
        existing.key_origin === input.origin
      ) {
        nextKeyEnc = existing.api_key_enc;
        nextKeyOrigin = existing.key_origin;
      }

      if (input.requiresApiKey && !nextKeyEnc) {
        throw new AiRepoError(
          400,
          sameOrigin
            ? 'API key is required for this provider.'
            : 'Endpoint origin changed. Enter the API key for the new endpoint.',
          'missing_key',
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
        existing.consented_at &&
        existing.consented_origin === input.origin
      ) {
        nextConsentedAt = existing.consented_at;
        nextConsentedOrigin = existing.consented_origin;
      }

      let visionProfileId: string | null = null;
      if (input.visionProfileId) {
        const ref = this.getRawProfile(userId, input.visionProfileId);
        if (ref) visionProfileId = ref.id;
      }

      const existingEffort: AiReasoningEffort =
        existing && isAiReasoningEffort(existing.reasoning_effort)
          ? existing.reasoning_effort
          : 'auto';
      const nextEffort: AiReasoningEffort =
        input.reasoningEffort !== undefined ? input.reasoningEffort : existingEffort;
      const nextEffortCol = nextEffort === 'auto' ? null : nextEffort;

      const createdAt = existing ? Number(existing.created_at) : nowSec;
      this.db
        .prepare(
          `INSERT INTO ai_profiles (
            user_id, id, name, preset_id, dialect, base_url, origin, model,
            vision_model, vision_profile_id, reasoning_effort, allow_local_network,
            api_key_enc, key_origin, consented_at, consented_origin,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, id) DO UPDATE SET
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
            api_key_enc = excluded.api_key_enc,
            key_origin = excluded.key_origin,
            consented_at = excluded.consented_at,
            consented_origin = excluded.consented_origin,
            updated_at = excluded.updated_at`,
        )
        .run(
          userId,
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
          nextKeyEnc,
          nextKeyOrigin,
          nextConsentedAt,
          nextConsentedOrigin,
          createdAt,
          nowSec,
        );

      const saved = this.getProfile(userId, id)!;
      const prevActive = this.kv.getUserKv(userId, KV_AI_ACTIVE_PROFILE_ID);
      const prevActiveProfile = prevActive ? this.getProfile(userId, prevActive) : null;
      const effectiveActiveId =
        input.setActive || !prevActiveProfile ? id : prevActiveProfile.id;
      const effectiveActive = effectiveActiveId === id ? saved : prevActiveProfile;

      if (input.enableAi === true && (!effectiveActive || !isAiProfileReady(effectiveActive))) {
        throw new AiRepoError(
          400,
          'Accept data-sharing consent before enabling AI for this endpoint.',
          unreadyProfileCode(effectiveActive),
        );
      }
      if (effectiveActiveId !== prevActive) {
        this.kv.setUserKv(userId, KV_AI_ACTIVE_PROFILE_ID, effectiveActiveId);
      }
      if (input.enableAi === true) {
        this.kv.setUserKv(userId, KV_AI_ENABLED, '1');
      } else if (
        input.enableAi === false ||
        !effectiveActive ||
        !isAiProfileReady(effectiveActive)
      ) {
        this.kv.setUserKv(userId, KV_AI_ENABLED, '0');
      }
      return { profile: saved, state: this.getState(userId, opts) };
    });
  }

  updateProfileReasoningEffort(
    userId: string,
    id: string,
    reasoningEffort: AiReasoningEffort,
    opts: { localNetworkAllowed: boolean; localHttpSupported: boolean },
    nowSec = Math.floor(Date.now() / 1000),
  ): { profile: AiProfile; state: AiStateResponse } {
    return this.kv.runInTransaction(() => {
      const col = reasoningEffort === 'auto' ? null : reasoningEffort;
      const res = this.db
        .prepare(
          `UPDATE ai_profiles SET reasoning_effort = ?, updated_at = ?
           WHERE user_id = ? AND id = ?`,
        )
        .run(col, nowSec, userId, id);
      if (Number(res.changes ?? 0) === 0) {
        throw new AiRepoError(404, 'AI profile not found.', 'not_found');
      }
      return { profile: this.getProfile(userId, id)!, state: this.getState(userId, opts) };
    });
  }

  clearProfileKey(
    userId: string,
    id: string,
    opts: { localNetworkAllowed: boolean; localHttpSupported: boolean },
  ): AiStateResponse {
    return this.kv.runInTransaction(() => {
      const existing = this.getRawProfile(userId, id);
      if (!existing) throw new AiRepoError(404, 'AI profile not found.');
      this.db
        .prepare(
          `UPDATE ai_profiles SET api_key_enc = NULL, key_origin = NULL, updated_at = ?
           WHERE user_id = ? AND id = ?`,
        )
        .run(Math.floor(Date.now() / 1000), userId, id);
      const activeId = this.kv.getUserKv(userId, KV_AI_ACTIVE_PROFILE_ID);
      const updated = this.getProfile(userId, id)!;
      if (activeId === id && !isAiProfileReady(updated)) {
        this.kv.setUserKv(userId, KV_AI_ENABLED, '0');
      }
      return this.getState(userId, opts);
    });
  }

  deleteProfile(
    userId: string,
    id: string,
    opts: { localNetworkAllowed: boolean; localHttpSupported: boolean },
  ): AiStateResponse {
    return this.kv.runInTransaction(() => {
      const res = this.db
        .prepare('DELETE FROM ai_profiles WHERE user_id = ? AND id = ?')
        .run(userId, id);
      if (Number(res.changes ?? 0) === 0) {
        throw new AiRepoError(404, 'AI profile not found.');
      }
      this.db
        .prepare(
          'UPDATE ai_profiles SET vision_profile_id = NULL WHERE user_id = ? AND vision_profile_id = ?',
        )
        .run(userId, id);
      const remaining = this.listProfiles(userId);
      const activeId = this.kv.getUserKv(userId, KV_AI_ACTIVE_PROFILE_ID);
      if (activeId === id) {
        if (remaining.length > 0) {
          this.kv.setUserKv(userId, KV_AI_ACTIVE_PROFILE_ID, remaining[0].id);
        } else {
          this.kv.deleteUserKv(userId, KV_AI_ACTIVE_PROFILE_ID);
        }
        this.kv.setUserKv(userId, KV_AI_ENABLED, '0');
      }
      return this.getState(userId, opts);
    });
  }

  /**
   * Decrypts a stored API key ONLY if its persisted `key_origin` strictly equals `expectedOrigin`.
   * Prevents cross-origin key reuse even under concurrent profile edits.
   */
  getDecryptedKeyForOrigin(userId: string, profileId: string, expectedOrigin: string): string | null {
    const raw = this.getRawProfile(userId, profileId);
    if (!raw || !raw.api_key_enc || raw.key_origin !== expectedOrigin) return null;
    try {
      const plain = decryptString(raw.api_key_enc, this.masterKey).trim();
      return plain || null;
    } catch {
      return null;
    }
  }

  listChatMessages(userId: string): AiChatEntry[] {
    const rows = this.db
      .prepare(
        `SELECT id, role, content, profile_id, model, created_at
         FROM ai_chat_messages
         WHERE user_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(userId, AI_MAX_STORED_MESSAGES) as unknown as RawAiChatRow[];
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
    userId: string,
    expectedEpoch: number,
    turn: { question: string; answer: string; profileId: string; model: string },
    nowMs = Date.now(),
  ): { userMessage: AiChatEntry; assistantMessage: AiChatEntry } | null {
    return this.kv.runInTransaction(() => {
      if (this.getChatEpoch(userId) !== expectedEpoch) return null;
      const maxRow = this.db
        .prepare('SELECT MAX(created_at) AS max_ts FROM ai_chat_messages WHERE user_id = ?')
        .get(userId) as { max_ts: number | null } | undefined;
      const prevMax = typeof maxRow?.max_ts === 'number' && Number.isFinite(maxRow.max_ts) ? maxRow.max_ts : 0;
      const baseTs = Math.max(Math.floor(nowMs), prevMax + 1);
      const userMessage: AiChatEntry = {
        id: `${baseTs.toString(36)}-u-${crypto.randomBytes(4).toString('hex')}`,
        role: 'user',
        content: turn.question.slice(0, AI_MAX_CHAT_INPUT_LENGTH),
        profileId: turn.profileId,
        model: turn.model,
        createdAt: baseTs,
      };
      const assistantMessage: AiChatEntry = {
        id: `${(baseTs + 1).toString(36)}-a-${crypto.randomBytes(4).toString('hex')}`,
        role: 'assistant',
        content: turn.answer.slice(0, AI_MAX_CHAT_ANSWER_LENGTH),
        profileId: turn.profileId,
        model: turn.model,
        createdAt: baseTs + 1,
      };
      const insert = this.db.prepare(
        `INSERT INTO ai_chat_messages (user_id, id, role, content, profile_id, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      insert.run(
        userId,
        userMessage.id,
        userMessage.role,
        userMessage.content,
        userMessage.profileId,
        userMessage.model,
        userMessage.createdAt,
      );
      insert.run(
        userId,
        assistantMessage.id,
        assistantMessage.role,
        assistantMessage.content,
        assistantMessage.profileId,
        assistantMessage.model,
        assistantMessage.createdAt,
      );
      this.db
        .prepare(
          `DELETE FROM ai_chat_messages
           WHERE user_id = ? AND id NOT IN (
             SELECT id FROM ai_chat_messages
             WHERE user_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT ?
           )`,
        )
        .run(userId, userId, AI_MAX_STORED_MESSAGES);
      return { userMessage, assistantMessage };
    });
  }

  clearChatMessages(userId: string): number {
    this.bumpChatEpoch(userId);
    const res = this.db.prepare('DELETE FROM ai_chat_messages WHERE user_id = ?').run(userId);
    return Number(res.changes ?? 0);
  }
}
