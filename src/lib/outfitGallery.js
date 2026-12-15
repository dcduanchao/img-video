/**
 * 服饰穿戴 · 真实参考素材图库
 * 数据来源：anhao/ai-pose-gallery-zh（固定提交的 6 份中文索引），
 * 图片经本地 /api/outfit-asset 按需拉取并缓存到 storage/outfit。
 */
export const OUTFIT_GALLERY_REVISION = '488939139c69acfe078372b39d4bd0c457dc060e'
export const OUTFIT_GALLERY_HOME = 'https://github.com/anhao/ai-pose-gallery-zh'
export const OUTFIT_GALLERY_SITE = 'https://ai-pose-gallery.anhao.app/'

export const OUTFIT_ORIGINS = {
  gia: {
    label: 'ギア · 写实', origin: 'https://ai-costume-gallery.pages.dev/',
    notice: '图片权利归原作者ギア所有；不适用本程序代码许可证，请遵循原站使用条款。',
  },
  charadb: {
    label: 'たき AI · CharaDB', origin: 'https://charadb-2fi.pages.dev/',
    notice: '来源 CharaDB；图片权利归原作者，请遵循原站条款。',
  },
  'gia-anime': {
    label: 'ギア · 动漫', origin: 'https://ai-costume-anime-gallery.pages.dev/',
    notice: '动漫参考图片来源：ギア站点，请遵循原站条款。',
  },
  shisei: {
    label: 'Shisei · 中国历代', origin: 'https://github.com/wquguru/shisei',
    notice: 'Shisei 中国古代服饰参考图，非历史考据复原。',
  },
}

const SOURCE_DEFS = [
  { file: 'pose-zh', kind: 'pose', source: 'gia' },
  { file: 'portrait-zh', kind: 'portrait', source: 'gia' },
  { file: 'costume-zh', kind: 'costume', source: 'gia' },
  { file: 'costume-anime-zh', kind: 'costume', source: 'charadb' },
  { file: 'costume-gia-anime-zh', kind: 'costume', source: 'gia-anime' },
  { file: 'costume-shisei-zh', kind: 'costume', source: 'shisei' },
]

const str = (value) => typeof value === 'string' ? value.trim() : ''
const strList = (value) => Array.isArray(value) ? value.map(str).filter(Boolean) : []

/** 图库中的相对路径与绝对地址都通过本地代理读取；相对路径由服务端按固定提交解析镜像。 */
export function outfitAssetUrl(asset) {
  const value = str(asset)
  if (!value) return ''
  return /^https?:\/\//i.test(value)
    ? `/api/outfit-asset?src=${encodeURIComponent(value)}`
    : `/api/outfit-asset?path=${encodeURIComponent(value)}`
}

function normalizeViews(raw) {
  if (!Array.isArray(raw.views)) return []
  return raw.views.filter((view) => view && typeof view === 'object').map((view) => {
    const id = str(view.id)
    const thumbnail = str(view.缩略图) || str(view.预览图) || str(view.原图)
    const image = str(view.原图) || str(view.预览图) || str(view.缩略图)
    return { id, label: str(view.label) || id, thumbnailUrl: outfitAssetUrl(thumbnail), imageUrl: outfitAssetUrl(image) }
  }).filter((view) => view.id && view.thumbnailUrl)
}

function normalize(raw, def) {
  const { kind, source } = def
  const id = str(raw.id)
  if (!id) return null
  const origin = OUTFIT_ORIGINS[source] || { label: source, origin: '', notice: '' }
  let title = '', category = '', tags = [], angle = '', group = '', sensitive = false, sourceUrl = origin.origin
  if (kind === 'pose') {
    group = str(raw.体系)
    title = str(raw.姿势名称) || str(raw.姿势编号) || id
    category = `${group}${str(raw.分类) ? ' · ' + str(raw.分类) : ''}` || '姿势'
    angle = str(raw.角度)
    tags = [str(raw.分类), angle].filter(Boolean)
    sensitive = raw.敏感 === true || /性感|束缚/.test(group)
  } else if (kind === 'portrait') {
    title = str(raw.标题) || str(raw.发型名称) || id
    category = str(raw.分区) || '人物参考'
    group = category
    tags = [str(raw.发长), str(raw.发型名称)].filter(Boolean)
  } else {
    title = str(raw.服装名称) || str(raw.日文名称) || id
    category = str(raw.分类) || '服装'
    group = str(raw.一级分类)
    tags = strList(raw.标签)
    sourceUrl = str(raw.来源地址) || origin.origin
    sensitive = raw.敏感 === true || /内衣|性感/.test(category)
  }
  const views = normalizeViews(raw)
  const viewId = str(raw.selectedView) || views[0]?.id || ''
  let thumbPath = str(raw.缩略图), imagePath = str(raw.原图) || str(raw.预览图) || str(raw.缩略图)
  if (!thumbPath && views.length) thumbPath = ''
  const thumbnailUrl = outfitAssetUrl(thumbPath) || views.find((v) => v.id === viewId)?.thumbnailUrl || views[0]?.thumbnailUrl || ''
  const imageUrl = outfitAssetUrl(imagePath) || views.find((v) => v.id === viewId)?.imageUrl || views[0]?.imageUrl || thumbnailUrl
  if (!thumbnailUrl || !imageUrl) return null
  const key = `${kind}:${source}:${id}`
  return {
    key, id, kind, source, sourceLabel: origin.label, sourceUrl, notice: origin.notice,
    title, category, group, tags, angle, sensitive, thumbnailUrl, imageUrl, viewId, views,
    searchText: [title, category, group, angle, id, key, ...tags].join(' ').toLowerCase(),
  }
}

let cachePromise = null

export function loadOutfitGallery() {
  if (cachePromise) return cachePromise
  cachePromise = (async () => {
    const errors = []
    const chunks = await Promise.all(SOURCE_DEFS.map(async (def) => {
      try {
        const res = await fetch(`/outfit-gallery/data/${def.file}.json`, { cache: 'force-cache' })
        if (!res.ok) throw new Error(`索引读取失败（HTTP ${res.status}）`)
        const rows = await res.json()
        if (!Array.isArray(rows)) throw new Error('索引格式不正确')
        return { def, rows }
      } catch (err) {
        errors.push(`${def.file}：${String(err?.message || err)}`)
        return { def, rows: [] }
      }
    }))
    const items = []
    for (const { def, rows } of chunks) {
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object') continue
        const item = normalize(raw, def)
        if (item) items.push(item)
      }
    }
    return { items, errors, revision: OUTFIT_GALLERY_REVISION }
  })().catch((err) => { cachePromise = null; throw err })
  return cachePromise
}

export function refreshOutfitGallery() {
  cachePromise = null
  return loadOutfitGallery()
}

export function kindLabel(kind) {
  return { portrait: '人物', costume: '服装', pose: '姿势' }[kind] || kind
}
