export type AiProviderId = 'deepseek' | 'openai' | 'openrouter' | 'moonshot' | 'custom';

export interface AiProviderPreset {
  id: AiProviderId;
  baseUrl: string;
  defaultModel: string;
  keyUrl: string | null;
}

export const AI_PROVIDERS: readonly AiProviderPreset[] = [
  {
    id: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/auto',
    keyUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'moonshot',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-32k',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    id: 'custom',
    baseUrl: '',
    defaultModel: '',
    keyUrl: null,
  },
];

export interface AiSettings {
  provider: AiProviderId;
  baseUrl: string;
  model: string;
}

export interface AiSettingsState extends AiSettings {
  hasApiKey: boolean;
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type AiChatTurn = {
  role: 'user' | 'assistant';
  content: string;
};

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && AI_PROVIDERS.some((provider) => provider.id === value);
}

export function getAiProvider(id: AiProviderId): AiProviderPreset {
  return AI_PROVIDERS.find((provider) => provider.id === id) ?? AI_PROVIDERS[0];
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'deepseek',
  baseUrl: getAiProvider('deepseek').baseUrl,
  model: getAiProvider('deepseek').defaultModel,
};
