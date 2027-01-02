import type { MealType } from '../meals/types.js';

export const AI_DIALECTS = ['openai-chat', 'anthropic', 'gemini'] as const;
export type AiDialect = (typeof AI_DIALECTS)[number];

export const AI_REASONING_EFFORTS = ['auto', 'none', 'low', 'medium', 'high'] as const;
export type AiReasoningEffort = (typeof AI_REASONING_EFFORTS)[number];
export type AiExplicitReasoningEffort = Exclude<AiReasoningEffort, 'auto'>;

export const AI_PROVIDER_PRESET_IDS = [
  'gemini',
  'deepseek',
  'anthropic',
  'openai',
  'openrouter',
  'moonshot',
  'ollama',
  'custom',
] as const;
export type AiProviderPresetId = (typeof AI_PROVIDER_PRESET_IDS)[number];

export const AI_MAX_PROFILES = 10;
export const AI_MAX_PROFILE_NAME_LEN = 48;
export const AI_MAX_MODEL_LEN = 160;
export const AI_MAX_BASE_URL_LEN = 512;
export const AI_MAX_API_KEY_LEN = 512;
export const AI_MAX_CHAT_INPUT_LENGTH = 2000;
export const AI_MAX_CHAT_ANSWER_LENGTH = 20_000;
export const AI_MAX_STORED_MESSAGES = 40;
export const AI_MAX_HISTORY_PAIRS = 4;
export const AI_MAX_SNAPSHOT_CHARS = 32_000;
export const AI_MAX_REQUEST_BYTES = 2 * 1024 * 1024;
export const AI_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const AI_DEFAULT_TIMEOUT_MS = 120_000;
export const AI_MEAL_ESTIMATE_TIMEOUT_MS = 90_000;
export const AI_CHAT_MAX_TOKENS = 8192;
export const AI_MEAL_ESTIMATE_MAX_TOKENS = 4096;
export const AI_MAX_RETRY_TOKENS = 16_384;
export const AI_MEAL_META_MAX_LEN = 2048;

export interface AiProviderPreset {
  id: AiProviderPresetId;
  label: string;
  dialect: AiDialect;
  defaultBaseUrl: string;
  defaultModel: string;
  defaultVisionModel: string | null;
  requiresApiKey: boolean;
  supportsModelList: boolean;
  supportsVision: boolean;
  supportsJsonSchema: boolean;
  allowLocalHttp?: boolean;
}

/**
 * Declarative provider catalog mapping user-facing brands onto wire dialects.
 * External billing/console links are intentionally omitted here so store builds
 * (`IS_STORE_BUILD`) can dead-code-eliminate them at bundle time in `packages/web`.
 */
export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    dialect: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    defaultVisionModel: 'gemini-2.5-flash',
    requiresApiKey: true,
    supportsModelList: true,
    supportsVision: true,
    supportsJsonSchema: true,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    dialect: 'openai-chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    defaultVisionModel: null,
    requiresApiKey: true,
    supportsModelList: true,
    supportsVision: false,
    supportsJsonSchema: true,
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    dialect: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-5',
    defaultVisionModel: 'claude-sonnet-4-5',
    requiresApiKey: true,
    supportsModelList: true,
    supportsVision: true,
    supportsJsonSchema: false,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    dialect: 'openai-chat',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    defaultVisionModel: 'gpt-4o-mini',
    requiresApiKey: true,
    supportsModelList: true,
    supportsVision: true,
    supportsJsonSchema: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    dialect: 'openai-chat',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/auto',
    defaultVisionModel: 'openrouter/auto',
    requiresApiKey: true,
    supportsModelList: true,
    supportsVision: true,
    supportsJsonSchema: true,
  },
  {
    id: 'moonshot',
    label: 'Moonshot (Kimi)',
    dialect: 'openai-chat',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-32k',
    defaultVisionModel: null,
    requiresApiKey: true,
    supportsModelList: true,
    supportsVision: false,
    supportsJsonSchema: true,
  },
  {
    id: 'ollama',
    label: 'Ollama',
    dialect: 'openai-chat',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2',
    defaultVisionModel: 'llama3.2-vision',
    requiresApiKey: false,
    supportsModelList: true,
    supportsVision: true,
    supportsJsonSchema: true,
    allowLocalHttp: true,
  },
  {
    id: 'custom',
    label: 'Custom',
    dialect: 'openai-chat',
    defaultBaseUrl: '',
    defaultModel: '',
    defaultVisionModel: null,
    requiresApiKey: true,
    supportsModelList: true,
    supportsVision: true,
    supportsJsonSchema: true,
  },
];

export function isAiDialect(value: unknown): value is AiDialect {
  return typeof value === 'string' && (AI_DIALECTS as readonly string[]).includes(value);
}

export function isAiReasoningEffort(value: unknown): value is AiReasoningEffort {
  return typeof value === 'string' && (AI_REASONING_EFFORTS as readonly string[]).includes(value);
}

export function isAiProviderPresetId(value: unknown): value is AiProviderPresetId {
  return (
    typeof value === 'string' && (AI_PROVIDER_PRESET_IDS as readonly string[]).includes(value)
  );
}

export function getAiProviderPreset(id: AiProviderPresetId): AiProviderPreset {
  return AI_PROVIDER_PRESETS.find((p) => p.id === id) ?? AI_PROVIDER_PRESETS[0];
}

/** Public AI profile metadata returned over `/api/ai/*` (never contains plaintext secrets). */
export interface AiProfile {
  id: string;
  name: string;
  presetId: AiProviderPresetId;
  dialect: AiDialect;
  baseUrl: string;
  origin: string;
  model: string;
  visionModel: string | null;
  visionProfileId: string | null;
  reasoningEffort: AiReasoningEffort;
  allowLocalNetwork: boolean;
  requiresApiKey: boolean;
  hasApiKey: boolean;
  keyOrigin: string | null;
  consentedAt: number | null;
  consentedOrigin: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AiStateResponse {
  enabled: boolean;
  activeProfileId: string | null;
  profiles: AiProfile[];
  /** `false` in Demo / Sample Preview where outbound AI requests & key persistence are disabled. */
  supported: boolean;
  /** Whether private/loopback endpoints (e.g. Ollama) are allowed in this runtime. */
  localNetworkAllowed: boolean;
  /** Whether cleartext `http://` loopback endpoints are supported by this runtime's transport. */
  localHttpSupported: boolean;
}

export interface UpsertAiProfileInput {
  name?: string;
  presetId: AiProviderPresetId;
  dialect?: AiDialect;
  baseUrl: string;
  model: string;
  visionModel?: string | null;
  visionProfileId?: string | null;
  reasoningEffort?: AiReasoningEffort | null;
  allowLocalNetwork?: boolean;
  apiKey?: string;
  consentAccepted?: boolean;
  setActive?: boolean;
  enableAi?: boolean;
}

export interface AiChatEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  profileId: string | null;
  model: string | null;
  createdAt: number;
}

export interface AiChatListResponse {
  messages: AiChatEntry[];
}

export interface AiChatSendResponse {
  ok: true;
  userMessage: AiChatEntry;
  assistantMessage: AiChatEntry;
  finishReason: AiFinishReason;
}

export type AiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: 'image/jpeg'; base64: string };

export interface AiMessage {
  role: 'user' | 'assistant';
  content: string | readonly AiContentPart[];
}

export type AiResponseFormat =
  | 'text'
  | {
      type: 'json';
      name?: string;
      /** Gemini-compatible OpenAPI/JSON Schema subset for structured output. */
      geminiSchema?: Record<string, unknown>;
    };

export type AiFinishReason = 'stop' | 'length' | 'content_filter' | 'unknown';

export interface AiGenerateResponse {
  text: string;
  finishReason: AiFinishReason;
  refusal?: string;
}

export type AiErrorCode =
  | 'unsupported'
  | 'not_configured'
  | 'consent_required'
  | 'missing_key'
  | 'invalid_url'
  | 'invalid_config'
  | 'unauthorized'
  | 'not_found'
  | 'rate_limit'
  | 'server'
  | 'bad_request'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'empty'
  | 'empty_models'
  | 'content_filtered'
  | 'truncated'
  | 'bad_response'
  | 'storage_unavailable'
  | 'unknown';

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly status?: number;
  readonly detail?: string;

  constructor(code: AiErrorCode, detail?: string, status?: number) {
    super(detail || code);
    this.name = 'AiError';
    this.code = code;
    this.detail = detail;
    this.status = status;
  }
}

export interface AiHttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  allowLocalNetwork?: boolean;
  signal?: AbortSignal;
}

export interface AiHttpResponse {
  status: number;
  text: string;
}

export interface AiHttpTransport {
  request(request: AiHttpRequest): Promise<AiHttpResponse>;
}

export type AiMealConfidence = 'low' | 'medium' | 'high';

export interface AiMealEstimate {
  title: string;
  mealType: MealType | null;
  calories: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  notes: string;
  confidence: AiMealConfidence;
  model: string;
  presetId: AiProviderPresetId;
  estimatedAt: number;
}

export interface AiMealEstimateResponse {
  ok: true;
  estimate: AiMealEstimate;
}

export interface AiTestConnectionInput {
  profileId?: string;
  presetId?: AiProviderPresetId;
  dialect?: AiDialect;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  allowLocalNetwork?: boolean;
}

export interface AiTestConnectionResponse {
  ok: true;
  preview: string;
  dialect: AiDialect;
  host: string;
}

export type AiModelsSortOrder = 'popularity' | 'default';

export interface AiListModelsResponse {
  ok: true;
  models: string[];
  sortOrder?: AiModelsSortOrder;
}

export interface AiChatRequestInput {
  profileId?: string;
  question: string;
  lang: string;
  snapshot: Record<string, unknown>;
}

export interface AiEstimateMealRequestInput {
  profileId?: string;
  mealId?: string;
  photoDataUrl?: string;
  lang: string;
}
