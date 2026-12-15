/** 社区提示词模板库：8 个来源共 3774 条，按来源懒加载并全局缓存。 */
export const TEMPLATE_SOURCES = [
  { id: 'cases', name: '精选案例', file: 'cases', hint: 'GPT-Image 精选案例' },
  { id: 'canghe', name: '沧河案例', file: 'canghe-cases', hint: '沧河社区提示词' },
  { id: 'handraw', name: '手绘模板', file: 'handraw-cases', hint: '手绘与草图风格' },
  { id: 'prompt-signal', name: 'Prompt/Signal', file: 'prompt-signal-cases', hint: 'Prompt-Signal 精选' },
  { id: 'evolink', name: 'evolink', file: 'evolink-cases', hint: 'evolink 社区案例' },
  { id: 'itgoyo', name: 'itgoyo', file: 'itgoyo-cases', hint: 'itgoyo 提示词集' },
  { id: 'songtianlun', name: 'songtianlun', file: 'songtianlun-cases', hint: 'songtianlun 收藏' },
  { id: 'youart', name: 'youart', file: 'youart-cases', hint: 'youart 创意案例' },
]

const cache = new Map()
const loading = new Map()

export async function loadTemplates(source) {
  if (cache.has(source.id)) return cache.get(source.id)
  if (loading.has(source.id)) return loading.get(source.id)
  const p = fetch(`/templates/${source.file}.json`)
    .then((r) => { if (!r.ok) throw new Error(`模板加载失败 (${r.status})`); return r.json() })
    .then((j) => {
      const text = (v) => Array.isArray(v) ? v.join(' ') : (v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''))
      const cases = (j.cases || []).map((c) => ({
        key: `${source.id}:${c.id}`,
        sourceId: source.id,
        sourceName: source.name,
        id: c.id,
        title: text(c.title) || text(c.categoryZh) || '未命名模板',
        prompt: text(c.prompt),
        category: text(c.categoryZh) || text(c.category) || '其他',
        styles: text(c.styles),
        scenes: text(c.scenes),
        sourceLabel: text(c.sourceLabel),
        sourceUrl: text(c.sourceUrl),
      }))
      cache.set(source.id, cases)
      return cases
    })
    .catch((e) => { loading.delete(source.id); throw e })
  loading.set(source.id, p)
  return p
}

export function getCachedTemplates(sourceId) { return sourceId === 'all' ? [...cache.values()].flat() : (cache.get(sourceId) || []) }

export function clearTemplatesCache() { cache.clear(); loading.clear() }
