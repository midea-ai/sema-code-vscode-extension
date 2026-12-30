import type { ModelAdapterType } from './types.js';

export interface ProviderPreset {
  readonly id: string;
  readonly name: string;
  readonly isCustom?: boolean;
  readonly baseURL: string;
  readonly baseURLPlaceholder: string;
  readonly modelsUrl?: string;
  readonly defaultModel?: string;
  readonly defaultAdapt: ModelAdapterType;
  readonly defaultMaxTokens: number;
  readonly defaultContextLength: number;
  readonly presetModels?: readonly { readonly id: string; readonly name: string }[];
}

export const MAX_TOKENS_OPTIONS: readonly number[] = [
  16000, 32000, 64000, 128000,
];

export const CONTEXT_LENGTH_OPTIONS: readonly number[] = [
  128000, 256000, 512000, 1000000,
];

export const DEFAULT_MAX_TOKENS = 64000;
export const DEFAULT_CONTEXT_LENGTH = 1000000;

export const PROVIDER_ORDER: readonly string[] = [
  'deepseek',
  'anthropic',
  'openai',
  'kimi',
  'minimax',
  'glm',
  'qwen',
  'openrouter',
  'volcengine',
  'tencent',
  'ernie',
  'mimo',
  'custom',
];

export const PROVIDER_PRESETS: Readonly<Record<string, ProviderPreset>> = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/anthropic',
    baseURLPlaceholder: 'https://api.deepseek.com/anthropic',
    modelsUrl: 'https://api.deepseek.com/v1/models',
    defaultModel: 'deepseek-chat',
    defaultAdapt: 'anthropic',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: DEFAULT_CONTEXT_LENGTH,
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    baseURL: 'https://api.anthropic.com',
    baseURLPlaceholder: 'https://api.anthropic.com',
    modelsUrl: 'https://api.anthropic.com/v1/models?limit=1000',
    defaultModel: 'claude-sonnet-4-5',
    defaultAdapt: 'anthropic',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 200000,
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    baseURLPlaceholder: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    defaultAdapt: 'openai',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: DEFAULT_CONTEXT_LENGTH,
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi (Moonshot)',
    baseURL: 'https://api.moonshot.cn/v1',
    baseURLPlaceholder: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k2',
    defaultAdapt: 'openai',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 256000,
  },
  minimax: {
    id: 'minimax',
    name: 'MiniMax',
    baseURL: 'https://api.minimaxi.com/anthropic',
    baseURLPlaceholder: 'https://api.minimaxi.com/anthropic',
    modelsUrl: 'https://api.minimaxi.com/anthropic/v1/models',
    defaultModel: 'MiniMax-M1',
    defaultAdapt: 'anthropic',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: DEFAULT_CONTEXT_LENGTH,
  },
  glm: {
    id: 'glm',
    name: 'GLM (智谱)',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    baseURLPlaceholder: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.5',
    defaultAdapt: 'openai',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 128000,
  },
  qwen: {
    id: 'qwen',
    name: 'Qwen (Alibaba)',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    baseURLPlaceholder: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    defaultAdapt: 'openai',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 256000,
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api',
    baseURLPlaceholder: 'https://openrouter.ai/api/v1',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    defaultModel: 'anthropic/claude-sonnet-4',
    defaultAdapt: 'anthropic',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 200000,
  },
  volcengine: {
    id: 'volcengine',
    name: 'Volcengine (火山引擎)',
    baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
    baseURLPlaceholder: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-seed-1-6-250615',
    defaultAdapt: 'openai',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 256000,
    presetModels: [
      { id: 'doubao-seed-1-6-250615', name: 'Doubao Seed 1.6' },
      { id: 'doubao-seed-1-6-flash-250615', name: 'Doubao Seed 1.6 Flash' },
    ],
  },
  tencent: {
    id: 'tencent',
    name: 'TokenHub (腾讯云)',
    baseURL: 'https://tokenhub.tencentmaas.com/v1',
    baseURLPlaceholder: 'https://tokenhub.tencentmaas.com/v1',
    modelsUrl: 'https://tokenhub.tencentmaas.com/v1/models',
    defaultModel: 'hunyuan-turbos-latest',
    defaultAdapt: 'openai',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 256000,
  },
  ernie: {
    id: 'ernie',
    name: 'ERNIE (百度千帆)',
    baseURL: 'https://qianfan.baidubce.com/v2',
    baseURLPlaceholder: 'https://qianfan.baidubce.com/v2',
    modelsUrl: 'https://qianfan.baidubce.com/v2/models',
    defaultModel: 'ernie-4.5-turbo-128k',
    defaultAdapt: 'openai',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 128000,
  },
  mimo: {
    id: 'mimo',
    name: 'MiMo (Xiaomi)',
    baseURL: 'https://api.xiaomimimo.com/anthropic',
    baseURLPlaceholder: 'https://api.xiaomimimo.com/anthropic',
    modelsUrl: 'https://api.xiaomimimo.com/v1/models',
    defaultModel: 'mimo-v2-flash',
    defaultAdapt: 'anthropic',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: 256000,
  },
  custom: {
    id: 'custom',
    name: 'Custom LLM API',
    isCustom: true,
    baseURL: '',
    baseURLPlaceholder: 'https://your-api.com/v1',
    defaultAdapt: 'openai',
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    defaultContextLength: DEFAULT_CONTEXT_LENGTH,
  },
};

export function listProviderPresets(): ProviderPreset[] {
  return PROVIDER_ORDER.map((id) => PROVIDER_PRESETS[id]).filter(
    (p): p is ProviderPreset => Boolean(p),
  );
}

/**
 * Parses a sema-core model display key like `deepseek-chat[deepseek]` into
 * `{ provider, modelName }`. Falls back to `provider = 'custom'` when no suffix exists.
 */
export function parseModelFullName(fullName: string): {
  readonly provider: string;
  readonly modelName: string;
} {
  const match = fullName.match(/^(.*)\[([^\]]+)\]$/);
  if (match) {
    return {
      modelName: match[1],
      provider: match[2],
    };
  }
  return {
    modelName: fullName,
    provider: 'custom',
  };
}

export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}
