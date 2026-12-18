/** 个人自定义提示词模板库：localStorage + storage/templates.json 双重持久化。 */

const LS_KEY = 'wanxiang.myTemplates.v1'

export const CATEGORY_COLORS = [
  '#f3e7d7', '#e9e3f5', '#fbe9e0', '#e4f1ea',
  '#e6eef8', '#f6eddb', '#fce6ef', '#e5f0f0',
]

export function pickCategoryColor(index = 0) {
  return CATEGORY_COLORS[Math.abs(Number(index) || 0) % CATEGORY_COLORS.length]
}

export function loadLocalTemplateLib() {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return { categories: [], items: [] }
    const parsed = JSON.parse(raw)
    return {
      categories: Array.isArray(parsed?.categories) ? parsed.categories : [],
      items: Array.isArray(parsed?.items) ? parsed.items : [],
    }
  } catch {
    return { categories: [], items: [] }
  }
}

export function saveLocalTemplateLib(lib) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({
      categories: Array.isArray(lib?.categories) ? lib.categories : [],
      items: Array.isArray(lib?.items) ? lib.items : [],
    }))
  } catch (e) {
    console.warn('[templates]', e)
  }
}

export async function fetchServerTemplateLib() {
  const r = await fetch('/api/templates')
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const j = await r.json()
  return {
    categories: Array.isArray(j?.categories) ? j.categories : [],
    items: Array.isArray(j?.items) ? j.items : [],
  }
}

export async function syncServerTemplateLib(lib) {
  await fetch('/api/templates', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      categories: Array.isArray(lib?.categories) ? lib.categories : [],
      items: Array.isArray(lib?.items) ? lib.items : [],
    }),
  })
}
