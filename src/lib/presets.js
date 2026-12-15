/** 渠道预置目录：仅保留自定义 OpenAI 兼容服务。 */
export const CHANNEL_PRESETS = [
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容服务',
    apiUrl: '',
    protocol: 'auto',
    hint: '自建网关、One-API / New API / LiteLLM，或任何 OpenAI 兼容接口。',
    models: [],
    videoModels: [],
  },
]
