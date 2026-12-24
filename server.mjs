/**
 * 万象放映局 · 轻量本地服务
 *  1. /api/proxy    同源转发上游 API，规避浏览器 CORS
 *  2. /api/upload   保存参考图 / 视频片段
 *  3. /api/compose  用本机 ffmpeg 拼接视频片段
 *  4. 生产环境静态托管 dist/，开发环境由 Vite 代理 /api 与 /storage
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import { createDatabase, ALLOWED_KV_KEYS, ALLOWED_COLLECTIONS } from './server/db.mjs'
import { syncDramaAssetReferences, clearDramaAssets } from './server/storyMemory.mjs'
import { applyDramaPatch } from './server/dramaPatch.mjs'
import { createTaskRunner } from './server/taskRunner.mjs'
import { computeTokenBudget, estimateTokens, assembleSceneContext } from './server/context.mjs'
import { createSplitStoryboardHandler, clearEpisodeShots } from './server/storyboard.mjs'
import { createAnalyzeNovelHandler, createExpandSceneHandler, createExtractAssetsHandler } from './server/novel.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 8787)
const HOST = String(process.env.HOST || '0.0.0.0').trim() || '0.0.0.0'
const STORAGE = path.resolve(String(process.env.STORAGE_DIR || path.join(ROOT, 'storage')))
const SKILLS_DIR = path.resolve(String(process.env.SKILLS_DIR || path.join(ROOT, 'skills')))
const SKILLS_BUILTIN_DIR = path.join(ROOT, 'skills-builtin')
const DB_PATH = path.resolve(String(process.env.DB_PATH || path.join(STORAGE, 'wanxiang.db')))
const DIST = path.join(ROOT, 'dist')
const OUTFIT_CACHE = path.join(STORAGE, 'outfit')
const ACCESS_TOKEN = String(process.env.ACCESS_TOKEN || '').trim()
const COMFYUI_BASIC_AUTH = ['true', '1', 'yes'].includes(String(process.env.COMFYUI_BASIC_AUTH || '').trim().toLowerCase())
const COMFYUI_AUTH_USER = String(process.env.COMFYUI_AUTH_USER || '').trim()
const COMFYUI_AUTH_PASS = String(process.env.COMFYUI_AUTH_PASS || '')
const COMFYUI_AUTH_ENABLED = COMFYUI_BASIC_AUTH && Boolean(COMFYUI_AUTH_USER || COMFYUI_AUTH_PASS)
const COMFYUI_AUTH_HEADER = COMFYUI_AUTH_ENABLED
  ? `Basic ${Buffer.from(`${COMFYUI_AUTH_USER}:${COMFYUI_AUTH_PASS}`, 'utf8').toString('base64')}`
  : ''
const SESSION_COOKIE = 'wx_session'
const SESSION_TTL_SEC = Math.max(3600, Number(process.env.SESSION_TTL_DAYS || 30) * 86400)

for (const dir of ['uploads', 'videos', 'tmp', 'outfit']) fs.mkdirSync(path.join(STORAGE, dir), { recursive: true })
fs.mkdirSync(SKILLS_DIR, { recursive: true })

// 内置技能同步：镜像内 skills-builtin 为种子，运行时读 SKILLS_DIR（Docker 卷持久化）。
// 用 SKILLS_DIR/.builtin-manifest.json 记录上次同步的内置版本 hash，启动时：
// - 运行时缺失 -> 补齐；与内置一致 -> 仅记账
// - 用户未改过（运行时 hash == 上次内置 hash）且内置有更新 -> 自动覆盖更新
// - 用户改过且内置有更新 -> 保留用户版本，日志提示（不覆盖）
// - 无清单的旧部署（首次升级到本逻辑）-> 旧文件备份为 SKILL.md.bak-<时间戳> 后更新到内置版
if (fs.existsSync(SKILLS_BUILTIN_DIR)) {
  try {
    const manifestFile = path.join(SKILLS_DIR, '.builtin-manifest.json')
    let manifest = {}
    try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) || {} } catch { manifest = {} }
    const fileHash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    let manifestDirty = false
    for (const ent of fs.readdirSync(SKILLS_BUILTIN_DIR, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const srcFile = path.join(SKILLS_BUILTIN_DIR, ent.name, 'SKILL.md')
      if (!fs.existsSync(srcFile)) continue
      const dstDir = path.join(SKILLS_DIR, ent.name)
      const dstFile = path.join(dstDir, 'SKILL.md')
      const builtinHash = fileHash(srcFile)
      const lastSyncedHash = manifest[ent.name]
      if (!fs.existsSync(dstFile)) {
        fs.mkdirSync(dstDir, { recursive: true })
        fs.copyFileSync(srcFile, dstFile)
        console.log(`[skills] 补齐内置技能 ${ent.name}`)
      } else {
        const dstHash = fileHash(dstFile)
        if (dstHash === builtinHash) {
          // 已是最新内置版，仅记账
        } else if (lastSyncedHash && dstHash === lastSyncedHash) {
          fs.copyFileSync(srcFile, dstFile)
          console.log(`[skills] 内置技能 ${ent.name} 已自动更新到新版`)
        } else if (lastSyncedHash) {
          console.warn(`[skills] 内置技能 ${ent.name} 有新版，但运行时文件已被修改，保留用户版本（删除该文件后重启可恢复内置版）`)
        } else {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          fs.copyFileSync(dstFile, `${dstFile}.bak-${stamp}`)
          fs.copyFileSync(srcFile, dstFile)
          console.log(`[skills] 内置技能 ${ent.name} 已更新到内置版，旧文件备份为 SKILL.md.bak-${stamp}`)
        }
      }
      if (manifest[ent.name] !== builtinHash) { manifest[ent.name] = builtinHash; manifestDirty = true }
    }
    if (manifestDirty) fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2))
  } catch (err) {
    console.warn('[skills] 同步内置技能失败:', err.message)
  }
}

const dbStore = createDatabase(DB_PATH, STORAGE)
// 旧版已经提取过但没有显示造型卡的项目，补齐版本元数据；不生成或替换任何图片。
try {
  for(const drama of dbStore.listCollection('dramas')){
    if(!drama.assets?.some(a=>a.type==='character'))continue
    const registry=dbStore.listStoryAssets(drama.novelProjectId||drama.id)
    if(!registry.some(a=>a.kind==='character'&&a.variants?.length)&&!drama.assets.some(a=>a.looks?.length))continue
    const before=JSON.stringify(drama.assets)
    syncDramaAssetReferences(dbStore,drama)
    if(JSON.stringify(drama.assets)!==before)dbStore.upsertCollectionItem('dramas',drama)
  }
} catch(err){console.warn('[wardrobe] 旧造型同步失败:',err.message)}

const SESSION_SECRET = dbStore.getOrCreateSessionSecret()
const taskRunner = createTaskRunner(dbStore, { concurrency: Number(process.env.TASK_CONCURRENCY || 2) })
taskRunner.registerHandler('novel.analyze', createAnalyzeNovelHandler({ dbStore, skillsDir: SKILLS_DIR }))
taskRunner.registerHandler('scene.expand', createExpandSceneHandler({ dbStore, skillsDir: SKILLS_DIR }))
taskRunner.registerHandler('asset.extract', createExtractAssetsHandler({ dbStore, skillsDir: SKILLS_DIR }))
taskRunner.registerHandler('storyboard.split', createSplitStoryboardHandler({ dbStore, skillsDir: SKILLS_DIR }))

function resolveMediaBin(name, envKey) {
  const fromEnv = String(process.env[envKey] || '').trim()
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv
  const ext = process.platform === 'win32' ? '.exe' : ''
  const candidates = [
    path.join(os.homedir(), 'ffmpeg', 'bin', name + ext),
    path.join(ROOT, 'bin', name + ext),
    ...(process.platform === 'win32'
      ? [
          `C:\\ffmpeg\\bin\\${name}.exe`,
          path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', `${name}.exe`),
        ]
      : ['/usr/local/bin/' + name, '/opt/homebrew/bin/' + name]),
  ]
  const inPath = spawnSync(name, ['-version'], { encoding: 'utf8', timeout: 4000 })
  if (inPath.status === 0) return name
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c
  }
  return name
}
const FFMPEG_BIN = resolveMediaBin('ffmpeg', 'FFMPEG_BIN')
const FFPROBE_BIN = resolveMediaBin('ffprobe', 'FFPROBE_BIN')

/* ---------------------------------------------------------------------------
 * 服饰穿戴图库（anhao/ai-pose-gallery-zh，固定提交）
 * 索引打包在 public/outfit-gallery/data；图片按需从源站 / 镜像拉取并缓存到
 * storage/outfit，前端只使用白名单内的同源地址。
 * ------------------------------------------------------------------------- */
const OUTFIT_REPO = 'anhao/ai-pose-gallery-zh'
const OUTFIT_REVISION = '488939139c69acfe078372b39d4bd0c457dc060e'
const OUTFIT_IMAGE_HOSTS = new Set([
  'raw.githubusercontent.com', 'cdn.jsdelivr.net', 'gcore.jsdelivr.net', 'testingcf.jsdelivr.net', 'fastly.jsdelivr.net',
  'ai-pose-gallery.anhao.app', 'ai-pose-gallery.pages.dev', 'ai-costume-gallery.pages.dev',
  'ai-costume-anime-gallery.pages.dev', 'ai-portrait-gallery.pages.dev', 'charadb-2fi.pages.dev',
])
const OUTFIT_REL_RE = /^(?:img|thumbs)\/[A-Za-z0-9_./-]+\.(?:png|jpe?g|webp|gif|avif)$/i
const OUTFIT_MAX_BYTES = 12 * 1024 * 1024
const OUTFIT_EXT_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' }

function outfitImageKind(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png'
  if (buf.length >= 3 && buf[0] === 255 && buf[1] === 216 && buf[2] === 255) return 'jpg'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp'
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('ascii'))) return 'gif'
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp' && /avif|avis/.test(buf.subarray(8, 12).toString('ascii'))) return 'avif'
  return ''
}

function outfitCandidates(urlObj) {
  const rel = urlObj.searchParams.get('path')
  const src = urlObj.searchParams.get('src')
  if (rel !== null) {
    if (!OUTFIT_REL_RE.test(rel) || rel.includes('..') || rel.includes('//') || rel.includes('\\')) throw new Error('图库资源路径无效')
    const raw = `https://raw.githubusercontent.com/${OUTFIT_REPO}/${OUTFIT_REVISION}/${rel}`
    const mirror = (host) => `https://${host}/gh/${OUTFIT_REPO}@${OUTFIT_REVISION}/${rel}`
    return {
      key: `path:${rel}`,
      list: [raw, mirror('cdn.jsdelivr.net'), mirror('gcore.jsdelivr.net'), mirror('testingcf.jsdelivr.net'), mirror('fastly.jsdelivr.net'), `https://ai-pose-gallery.anhao.app/${rel}`],
    }
  }
  if (src !== null) {
    let u
    try { u = new URL(src) } catch { throw new Error('图库图片地址无效') }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) throw new Error('图库图片地址不受支持')
    if (!OUTFIT_IMAGE_HOSTS.has(u.hostname)) throw new Error('图库图片域名不在白名单内')
    if (!/\.(?:png|jpe?g|webp|gif|avif)$/i.test(u.pathname) || u.pathname.includes('..')) throw new Error('图库图片路径无效')
    if (u.hostname === 'raw.githubusercontent.com' && !u.pathname.startsWith(`/${OUTFIT_REPO}/${OUTFIT_REVISION}/`)) throw new Error('只允许读取固定版本的图库资源')
    return { key: `src:${u.toString()}`, list: [u.toString()] }
  }
  throw new Error('缺少图库资源参数')
}

function findOutfitCache(hash) {
  for (const ext of Object.keys(OUTFIT_EXT_MIME)) {
    const file = path.join(OUTFIT_CACHE, `${hash}.${ext}`)
    if (fs.existsSync(file)) return { file, mime: OUTFIT_EXT_MIME[ext] }
  }
  return null
}

async function fetchOutfitCandidate(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    const r = await fetch(url, { signal: controller.signal, headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const len = Number(r.headers.get('content-length') || 0)
    if (len > OUTFIT_MAX_BYTES) { try { await r.body?.cancel() } catch {} ; throw new Error('图片超过大小限制') }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length === 0 || buf.length > OUTFIT_MAX_BYTES) throw new Error('图片大小无效')
    const ext = outfitImageKind(buf)
    if (!ext) throw new Error('返回内容不是图片')
    return { ext, mime: OUTFIT_EXT_MIME[ext], buf }
  } finally { clearTimeout(timer) }
}

/** 先并发尝试两个主来源（固定提交 raw + jsDelivr），都失败再尝试其余镜像，避免六路请求同时打满。 */
async function fetchOutfitImage(list) {
  const first = list.slice(0, Math.min(2, list.length))
  const rest = list.slice(first.length)
  try {
    return await Promise.any(first.map((u) => fetchOutfitCandidate(u)))
  } catch (err) {
    if (!rest.length) throw err
    try {
      return await Promise.any(rest.map((u) => fetchOutfitCandidate(u)))
    } catch (err2) {
      const errors = [...(err?.errors || []), ...(err2?.errors || [])]
      throw { errors }
    }
  }
}

async function handleOutfitAsset(req, res, urlObj) {
  try {
    const { key, list } = outfitCandidates(urlObj)
    const hash = crypto.createHash('sha256').update(`${OUTFIT_REVISION}|${key}`).digest('hex')
    const cached = findOutfitCache(hash)
    if (cached) return serveFile(req, res, cached.file, { type: cached.mime, cacheControl: 'public, max-age=2592000, immutable' })
    let found = null
    try {
      found = await fetchOutfitImage(list)
    } catch (err) {
      const reasons = err?.errors?.map((e) => String(e?.message || e)).slice(0, 4).join('; ') || String(err?.message || err)
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(`图库图片获取失败（${reasons}）`)
      return
    }
    const file = path.join(OUTFIT_CACHE, `${hash}.${found.ext}`)
    fs.writeFileSync(file, found.buf)
    res.writeHead(200, {
      'Content-Type': found.mime, 'Content-Length': found.buf.length, 'Cache-Control': 'public, max-age=2592000, immutable',
      'Access-Control-Allow-Origin': '*',
    })
    res.end(found.buf)
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(String(err?.message || err))
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

function readBody(req, limit = 80 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('请求体超过 80MB 限制')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req, limit) {
  const raw = await readBody(req, limit)
  if (!raw.length) return {}
  return JSON.parse(raw.toString('utf8'))
}

function serveFile(req, res, filePath, options = {}) {
  let stat
  try { stat = fs.statSync(filePath) } catch { return false }
  if (!stat.isFile()) return false
  const ext = path.extname(filePath).toLowerCase()
  const type = options.type || MIME[ext] || 'application/octet-stream'
  const range = req.headers.range
  const baseHeaders = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    ...(options.cacheControl ? { 'Cache-Control': options.cacheControl } : {}),
    ...(options.attachment ? { 'Content-Disposition': `attachment; filename="${options.attachment}"` } : {}),
  }
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range)
    let start = m && m[1] ? Number(m[1]) : 0
    let end = m && m[2] ? Number(m[2]) : stat.size - 1
    if (!m || Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` })
      res.end()
      return true
    }
    end = Math.min(end, stat.size - 1)
    res.writeHead(206, { ...baseHeaders, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 })
    fs.createReadStream(filePath, { start, end }).pipe(res)
  } else {
    res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size })
    fs.createReadStream(filePath).pipe(res)
  }
  return true
}

function safeStoragePath(rel) {
  const abs = path.resolve(STORAGE, rel.replace(/^[/\\]+/, ''))
  if (!abs.startsWith(STORAGE)) return null
  return abs
}

const COMFY_PATH_RE = /(?:^|\/)(?:system_stats|prompt|history(?:\/|$)|view(?:\/|$)|upload\/image|free|queue|object_info|api\/manager\/|api\/userdata\/|userdata\/)/i

function isConfiguredComfyOrigin(origin) {
  try {
    const settings = dbStore.getKv('settings', null)
    const comfy = settings?.comfyui
    if (!comfy) return false
    const rawList = []
    if (Array.isArray(comfy.apiUrls)) rawList.push(...comfy.apiUrls)
    else if (typeof comfy.apiUrls === 'string') rawList.push(...comfy.apiUrls.split(/[\r\n,]+/))
    if (comfy.apiUrl) rawList.push(comfy.apiUrl)
    for (const item of rawList) {
      const line = String(item || '').trim()
      if (!line) continue
      const sep = line.search(/[|｜]/)
      const urlPart = sep > 0 ? line.slice(sep + 1).trim() : line
      try {
        if (new URL(urlPart).origin === origin) return true
      } catch {}
    }
  } catch {}
  return false
}

/** 提取 URL 内嵌的 user:pass 或按 .env COMFYUI_BASIC_AUTH 开关自动附带 HTTP Basic Authorization 头。 */
function prepareUpstreamFetch(parsed, headers = {}, { forceComfyAuth = false } = {}) {
  const outHeaders = { ...headers }
  const cleanUrl = new URL(parsed.toString())
  const hasAuth = Object.keys(outHeaders).some((k) => k.toLowerCase() === 'authorization')
  if (cleanUrl.username || cleanUrl.password) {
    if (!hasAuth) {
      const user = decodeURIComponent(cleanUrl.username)
      const pass = decodeURIComponent(cleanUrl.password)
      outHeaders.Authorization = `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`
    }
    cleanUrl.username = ''
    cleanUrl.password = ''
  } else if (COMFYUI_AUTH_ENABLED && !hasAuth) {
    if (forceComfyAuth || COMFY_PATH_RE.test(cleanUrl.pathname) || isConfiguredComfyOrigin(cleanUrl.origin)) {
      outHeaders.Authorization = COMFYUI_AUTH_HEADER
    }
  }
  return { url: cleanUrl.toString(), headers: outHeaders }
}

async function handleProxy(req, res) {
  try {
    const payload = await readJson(req)
    const target = String(payload.url || '')
    let parsed
    try { parsed = new URL(target) } catch { return sendJson(res, 400, { error: '无效的上游地址' }) }
    if (!/^https?:$/.test(parsed.protocol)) return sendJson(res, 400, { error: '仅支持 http/https 地址' })
    const headers = {}
    for (const [k, v] of Object.entries(payload.headers || {})) {
      if (['host', 'content-length', 'connection', 'origin', 'referer'].includes(k.toLowerCase())) continue
      if (typeof v === 'string' || typeof v === 'number') headers[k] = String(v)
    }
    let body
    if (payload.bodyBase64) body = Buffer.from(payload.bodyBase64, 'base64')
    else if (payload.body !== undefined && payload.body !== null) body = typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Number(payload.timeoutMs || 300000))
    const up = prepareUpstreamFetch(parsed, headers)
    let upstream
    try {
      upstream = await fetch(up.url, { method: payload.method || 'GET', headers: up.headers, body, signal: controller.signal })
    } finally { clearTimeout(timer) }
    const buf = Buffer.from(await upstream.arrayBuffer())
    const contentType = upstream.headers.get('content-type') || ''
    const isText = /json|text|xml|javascript|event-stream/i.test(contentType) || contentType === ''
    const responseHeaders = {}
    for (const k of ['content-type', 'x-request-id', 'retry-after']) {
      const v = upstream.headers.get(k)
      if (v) responseHeaders[k] = v
    }
    sendJson(res, 200, {
      ok: upstream.ok,
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
      body: isText ? buf.toString('utf8') : undefined,
      bodyBase64: isText ? undefined : buf.toString('base64'),
    })
  } catch (err) {
    sendJson(res, 502, { error: err.name === 'AbortError' ? '上游请求超时' : String(err.message || err) })
  }
}

async function handleDownload(req, res, urlObj) {
  const target = urlObj.searchParams.get('url') || ''
  const forceComfyAuth = urlObj.searchParams.get('comfy') === '1'
  let parsed
  try { parsed = new URL(target) } catch { res.writeHead(400); res.end('bad url'); return }
  if (!/^https?:$/.test(parsed.protocol)) { res.writeHead(400); res.end('bad protocol'); return }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120000)
  try {
    const up = prepareUpstreamFetch(parsed, {}, { forceComfyAuth })
    const upstream = await fetch(up.url, { headers: up.headers, signal: controller.signal })
    if (!upstream.ok) {
      res.writeHead(upstream.status, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(`upstream error (${upstream.status})`)
      return
    }
    const buf = Buffer.from(await upstream.arrayBuffer())
    const type = upstream.headers.get('content-type') || 'application/octet-stream'
    const filename = decodeURIComponent(urlObj.searchParams.get('name') || '') || undefined
    res.writeHead(200, {
      'Content-Type': type, 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*',
      ...(filename ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}` } : {}),
    })
    res.end(buf)
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(err.name === 'AbortError' ? 'download timeout' : String(err.message || err))
  } finally {
    clearTimeout(timer)
  }
}

async function handleUpload(req, res) {
  try {
    const body = await readBody(req)
    const type = String(req.headers['content-type'] || 'application/octet-stream')
    const extFromType = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' }[type.split(';')[0]]
    const origName = decodeURIComponent(String(req.headers['x-filename'] || 'clip'))
    const ext = extFromType || (path.extname(origName).toLowerCase() || '.bin')
    const id = crypto.randomUUID()
    const file = path.join(STORAGE, 'uploads', id + ext)
    fs.writeFileSync(file, body)
    const isVideo = type.startsWith('video/') || ['.mp4', '.webm', '.mov'].includes(ext)
    sendJson(res, 200, { url: `/storage/uploads/${id}${ext}`, path: `/storage/${isVideo ? 'uploads' : 'uploads'}/${id}${ext}`, mime: type, size: body.length })
  } catch (err) { sendJson(res, 500, { error: String(err.message || err) }) }
}

function run(cmd, args, timeoutMs = 600000) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = '', stdout = ''
    let finished = false
    const timer = setTimeout(() => { if (!finished) p.kill('SIGKILL') }, timeoutMs)
    p.stdout.on('data', (d) => { stdout += d.toString() })
    p.stderr.on('data', (d) => { stderr += d.toString() })
    p.on('close', (code) => { finished = true; clearTimeout(timer); resolve({ code, stdout, stderr }) })
    p.on('error', (err) => { finished = true; clearTimeout(timer); resolve({ code: -1, stderr: String(err.message || err) }) })
  })
}

function hasAudio(file) {
  const r = spawnSync(FFPROBE_BIN, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], { encoding: 'utf8' })
  return r.status === 0 && r.stdout.trim().length > 0
}

async function resolveClip(clip, tmpDir, index) {
  const input = String(clip || '')
  if (!input) throw new Error(`第 ${index + 1} 段为空`)
  if (input.startsWith('/storage/')) {
    const p = safeStoragePath(input.slice('/storage/'.length))
    if (!p || !fs.existsSync(p)) throw new Error(`第 ${index + 1} 段文件不存在`)
    return p
  }
  if (input.startsWith('/')) {
    const p = path.resolve(ROOT, 'public', input.replace(/^\/+/, ''))
    if (p.startsWith(path.join(ROOT, 'public')) && fs.existsSync(p)) return p
  }
  let parsed
  try { parsed = new URL(input) } catch { throw new Error(`第 ${index + 1} 段地址无效`) }
  const out = path.join(tmpDir, `input-${index}${path.extname(parsed.pathname) || '.mp4'}`)
  const up = prepareUpstreamFetch(parsed)
  const upstream = await fetch(up.url, { headers: up.headers })
  if (!upstream.ok) throw new Error(`第 ${index + 1} 段下载失败 (${upstream.status})`)
  fs.writeFileSync(out, Buffer.from(await upstream.arrayBuffer()))
  return out
}

/* ---------------------------------------------------------------------------
 * 本地 SKILL.md 技能库管理（skills/<id>/SKILL.md）
 * ------------------------------------------------------------------------- */
const SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i

function parseSkillMarkdown(raw, fallbackId = '') {
  const text = String(raw || '').replace(/\r\n/g, '\n')
  const meta = {}
  let body = text
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (m) {
    body = m[2].trim()
    for (const line of m[1].split('\n')) {
      const idx = line.indexOf(':')
      if (idx <= 0) continue
      const k = line.slice(0, idx).trim()
      let v = line.slice(idx + 1).trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
      meta[k] = v
    }
  }
  const id = (meta.id || fallbackId || '').trim()
  const tags = meta.tags ? meta.tags.split(',').map((x) => x.trim()).filter(Boolean) : []
  return {
    id,
    name: meta.name || id || '未命名技能',
    stage: meta.stage || 'custom',
    category: meta.category || 'drama',
    description: meta.description || '',
    modelHint: meta.model_hint || meta.modelHint || '',
    tags,
    builtin: meta.builtin === 'true',
    raw: text,
    body,
  }
}

function listLocalSkills() {
  if (!fs.existsSync(SKILLS_DIR)) return []
  const entries = fs.readdirSync(SKILLS_DIR, { withFileTypes: true })
  const list = []
  for (const ent of entries) {
    if (!ent.isDirectory() || !SKILL_ID_RE.test(ent.name)) continue
    const file = path.join(SKILLS_DIR, ent.name, 'SKILL.md')
    if (!fs.existsSync(file)) continue
    try {
      const stat = fs.statSync(file)
      const parsed = parseSkillMarkdown(fs.readFileSync(file, 'utf8'), ent.name)
      list.push({ ...parsed, id: ent.name, updatedAt: stat.mtime.toISOString(), filePath: `skills/${ent.name}/SKILL.md` })
    } catch {}
  }
  const order = { rewrite: 1, extract: 2, asset_prompt: 3, storyboard: 4, video_prompt: 5, custom: 9 }
  list.sort((a, b) => (order[a.stage] || 8) - (order[b.stage] || 8) || a.id.localeCompare(b.id))
  return list
}

/* ---------------------------------------------------------------------------
 * 单用户访问鉴权（通过环境变量 ACCESS_TOKEN 开启）
 * ------------------------------------------------------------------------- */
function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8')
  const bb = Buffer.from(String(b || ''), 'utf8')
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

function parseCookies(req) {
  const header = String(req.headers.cookie || '')
  const out = {}
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    try { out[k] = decodeURIComponent(v) } catch { out[k] = v }
  }
  return out
}

function signSession(expSec) {
  const payload = `v1.${expSec}`
  const sig = crypto.createHmac('sha256', `${SESSION_SECRET}:${ACCESS_TOKEN}`).update(payload).digest('base64url')
  return `${payload}.${sig}`
}

function verifySession(token) {
  if (!token || typeof token !== 'string') return false
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') return false
  const expSec = Number(parts[1])
  if (!Number.isFinite(expSec) || expSec <= Math.floor(Date.now() / 1000)) return false
  const expected = signSession(expSec)
  return safeEqual(token, expected)
}

function isAuthenticated(req) {
  if (!ACCESS_TOKEN) return true
  const auth = String(req.headers.authorization || '')
  if (auth.toLowerCase().startsWith('bearer ')) {
    const bearer = auth.slice(7).trim()
    if (safeEqual(bearer, ACCESS_TOKEN)) return true
  }
  const cookies = parseCookies(req)
  return verifySession(cookies[SESSION_COOKIE])
}

function shouldUseSecureCookie(req) {
  const cfg = String(process.env.COOKIE_SECURE || 'auto').toLowerCase()
  if (cfg === 'true' || cfg === '1') return true
  if (cfg === 'false' || cfg === '0') return false
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
}

function handleAuthStatus(req, res) {
  sendJson(res, 200, {
    authRequired: Boolean(ACCESS_TOKEN),
    authenticated: isAuthenticated(req),
  })
}

async function handleAuthLogin(req, res) {
  if (!ACCESS_TOKEN) {
    return sendJson(res, 200, { ok: true, authRequired: false, authenticated: true })
  }
  try {
    const payload = await readJson(req, 16 * 1024)
    const candidate = String(payload?.password ?? payload?.token ?? '').trim()
    if (!candidate || !safeEqual(candidate, ACCESS_TOKEN)) {
      return sendJson(res, 401, { error: '访问密码错误' })
    }
    const expSec = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC
    const cookieVal = signSession(expSec)
    const flags = [
      `${SESSION_COOKIE}=${encodeURIComponent(cookieVal)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${SESSION_TTL_SEC}`,
      ...(shouldUseSecureCookie(req) ? ['Secure'] : []),
    ]
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': flags.join('; '),
    })
    res.end(JSON.stringify({ ok: true, authRequired: true, authenticated: true }))
  } catch (err) {
    sendJson(res, 400, { error: String(err.message || err) })
  }
}

function handleAuthLogout(req, res) {
  const flags = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    ...(shouldUseSecureCookie(req) ? ['Secure'] : []),
  ]
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Set-Cookie': flags.join('; '),
  })
  res.end(JSON.stringify({ ok: true }))
}

/* ---------------------------------------------------------------------------
 * SQLite 状态与资产接口
 * ------------------------------------------------------------------------- */
function handleStateBootstrap(req, res) {
  try {
    sendJson(res, 200, dbStore.getBootstrap())
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleStateKvPut(req, res, key) {
  try {
    if (!ALLOWED_KV_KEYS.has(key)) return sendJson(res, 400, { error: `不支持的配置键：${key}` })
    const payload = await readJson(req)
    dbStore.setKv(key, payload?.value ?? null)
    sendJson(res, 200, { ok: true, key })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleStateCollectionGet(req, res, name) {
  try {
    if (!ALLOWED_COLLECTIONS.has(name)) return sendJson(res, 400, { error: `不支持的集合：${name}` })
    const items = dbStore.listCollection(name)
    const assets = (name === 'history' || name === 'gallery') ? dbStore.listAssets() : undefined
    sendJson(res, 200, { ok: true, name, items, ...(assets ? { assets } : {}) })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleStateCollectionPut(req, res, name) {
  try {
    if (!ALLOWED_COLLECTIONS.has(name)) return sendJson(res, 400, { error: `不支持的集合：${name}` })
    const payload = await readJson(req)
    const items = Array.isArray(payload?.items) ? payload.items : []
    const count = dbStore.replaceCollection(name, items)
    sendJson(res, 200, { ok: true, name, count })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleStateCollectionItemPost(req, res, name) {
  try {
    if (!ALLOWED_COLLECTIONS.has(name)) return sendJson(res, 400, { error: `不支持的集合：${name}` })
    const payload = await readJson(req)
    let item = payload?.item ?? payload
    if (name === 'dramas' && (payload?.patch || payload?.createOnly)) {
      const id=String(payload.id||item?.id||'')
      if (!id) return sendJson(res,400,{error:'缺少项目ID'})
      const current=dbStore.getDramaItem(id)
      if (payload.createOnly && current) return sendJson(res,409,{error:'项目已存在，请刷新'})
      if (payload.patch) {
        if (!current) return sendJson(res,404,{error:'项目不存在'})
        try { item=applyDramaPatch(current,payload.patch) } catch(err) { return sendJson(res,409,{error:err.message}) }
      }
    }
    if(name==='dramas' && (!payload?.patch || payload.patch.some(op=>op.path?.[0]==='assets'))) syncDramaAssetReferences(dbStore,item)
    const id = dbStore.upsertCollectionItem(name, item)
    sendJson(res, 200, { ok: true, name, id })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleStateCollectionItemDelete(req, res, name, id) {
  try {
    if (!ALLOWED_COLLECTIONS.has(name)) return sendJson(res, 400, { error: `不支持的集合：${name}` })
    dbStore.deleteCollectionItem(name, id)
    sendJson(res, 200, { ok: true, name, id })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleStateCollectionClear(req, res, name) {
  try {
    if (!ALLOWED_COLLECTIONS.has(name)) return sendJson(res, 400, { error: `不支持的集合：${name}` })
    dbStore.clearCollection(name)
    sendJson(res, 200, { ok: true, name })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleStateClear(req, res) {
  try {
    dbStore.clearAll()
    sendJson(res, 200, { ok: true })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleAssetsList(req, res) {
  try {
    sendJson(res, 200, { assets: dbStore.listAssets() })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleAssetCreate(req, res) {
  try {
    const body = await readBody(req)
    const type = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim()
    const extFromType = {
      'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
      'image/avif': '.avif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov',
    }[type]
    const origName = decodeURIComponent(String(req.headers['x-filename'] || 'asset'))
    const rawId = decodeURIComponent(String(req.headers['x-asset-id'] || '')).trim()
    const id = /^[a-z0-9][a-z0-9_-]{1,80}$/i.test(rawId) ? rawId : `asset_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
    const ext = extFromType || (path.extname(origName).toLowerCase().replace(/[^a-z0-9.]/g, '') || '.bin')
    const fileName = `${id}${ext}`
    const relPath = `uploads/${fileName}`
    const absPath = safeStoragePath(relPath)
    if (!absPath) return sendJson(res, 400, { error: '无效的资产路径' })
    fs.writeFileSync(absPath, body)
    const kind = type.startsWith('video/') || ['.mp4', '.webm', '.mov'].includes(ext)
      ? 'video'
      : (type.startsWith('image/') ? 'image' : 'file')
    const rec = dbStore.putAssetRecord({
      id,
      kind,
      relPath,
      mime: type,
      name: origName,
      size: body.length,
    })
    sendJson(res, 200, { asset: rec })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleAssetDelete(req, res, id) {
  try {
    const removed = dbStore.deleteAssetRecord(id)
    if (removed?.relPath) {
      const abs = safeStoragePath(removed.relPath)
      if (abs && fs.existsSync(abs)) {
        try { fs.unlinkSync(abs) } catch {}
      }
    }
    sendJson(res, 200, { ok: true, id })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleBackupDb(req, res) {
  try {
    const stamp = new Date().toISOString().slice(0, 10)
    const tmpBackup = path.join(STORAGE, 'tmp', `wanxiang-${crypto.randomUUID()}.db`)
    dbStore.db.exec(`VACUUM INTO '${tmpBackup.replace(/'/g, "''")}'`)
    const buf = fs.readFileSync(tmpBackup)
    try { fs.unlinkSync(tmpBackup) } catch {}
    res.writeHead(200, {
      'Content-Type': 'application/x-sqlite3',
      'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename="wanxiang-${stamp}.db"`,
    })
    res.end(buf)
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleTemplatesGet(req, res) {
  try {
    const data = dbStore.getKv('templates', { categories: [], items: [] }) || { categories: [], items: [] }
    sendJson(res, 200, {
      categories: Array.isArray(data?.categories) ? data.categories : [],
      items: Array.isArray(data?.items) ? data.items : [],
    })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleTemplatesPut(req, res) {
  try {
    const payload = await readJson(req)
    const categories = Array.isArray(payload?.categories) ? payload.categories : []
    const items = Array.isArray(payload?.items) ? payload.items : []
    dbStore.setKv('templates', { categories, items, updatedAt: new Date().toISOString() })
    sendJson(res, 200, { ok: true, count: items.length })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleDramasGet(req, res) {
  try {
    sendJson(res, 200, { dramas: dbStore.listCollection('dramas') })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleDramasPut(req, res) {
  try {
    const payload = await readJson(req)
    const dramas = Array.isArray(payload?.dramas) ? payload.dramas : []
    const count = dbStore.replaceCollection('dramas', dramas)
    sendJson(res, 200, { ok: true, count })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleSkillsList(req, res) {
  sendJson(res, 200, { skills: listLocalSkills() })
}

async function handleSkillSave(req, res, id) {
  try {
    if (!SKILL_ID_RE.test(id)) return sendJson(res, 400, { error: '技能 ID 仅允许字母、数字、下划线和短横线' })
    const payload = await readJson(req)
    let raw = typeof payload.raw === 'string' ? payload.raw : ''
    if (!raw) {
      const name = String(payload.name || id).trim()
      const stage = String(payload.stage || 'custom').trim()
      const category = String(payload.category || 'drama').trim()
      const description = String(payload.description || '').replace(/\r?\n/g, ' ').trim()
      const tags = Array.isArray(payload.tags) ? payload.tags.join(', ') : String(payload.tags || '')
      const body = String(payload.body || '').trim()
      raw = [
        '---',
        `id: ${id}`,
        `name: ${name}`,
        `stage: ${stage}`,
        `category: ${category}`,
        `description: ${description}`,
        ...(tags ? [`tags: ${tags}`] : []),
        ...(payload.builtin ? ['builtin: true'] : []),
        '---',
        '',
        body,
        '',
      ].join('\n')
    }
    const dir = path.join(SKILLS_DIR, id)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'SKILL.md')
    fs.writeFileSync(file, raw, 'utf8')
    const saved = parseSkillMarkdown(raw, id)
    sendJson(res, 200, { skill: { ...saved, id, updatedAt: new Date().toISOString(), filePath: `skills/${id}/SKILL.md` } })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleSkillDelete(req, res, id) {
  try {
    if (!SKILL_ID_RE.test(id)) return sendJson(res, 400, { error: '无效的技能 ID' })
    const dir = path.join(SKILLS_DIR, id)
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
    sendJson(res, 200, { ok: true, id })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleSkillImport(req, res) {
  try {
    const payload = await readJson(req)
    let url = String(payload.url || '').trim()
    if (!url) return sendJson(res, 400, { error: '缺少技能地址' })
    if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/blob\//i.test(url)) {
      url = url.replace(/^https?:\/\/github\.com\//i, 'https://raw.githubusercontent.com/').replace(/\/blob\//, '/')
    }
    let parsed
    try { parsed = new URL(url) } catch { return sendJson(res, 400, { error: '技能地址不是有效 URL' }) }
    if (!['http:', 'https:'].includes(parsed.protocol)) return sendJson(res, 400, { error: '仅支持 http/https 地址' })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)
    let upstream
    try { upstream = await fetch(parsed.toString(), { signal: controller.signal }) } finally { clearTimeout(timer) }
    if (!upstream.ok) return sendJson(res, 502, { error: `拉取技能失败 (HTTP ${upstream.status})` })
    const raw = await upstream.text()
    if (!raw.trim() || raw.length > 512 * 1024) return sendJson(res, 400, { error: '技能内容为空或超过 512KB' })
    const segs = parsed.pathname.split('/').filter(Boolean)
    const guess = (segs[segs.length - 1]?.toLowerCase() === 'skill.md' ? segs[segs.length - 2] : segs[segs.length - 1]?.replace(/\.md$/i, '')) || `skill-${Date.now().toString(36)}`
    const meta = parseSkillMarkdown(raw, guess)
    const id = String(payload.id || meta.id || guess).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || `skill-${Date.now().toString(36)}`
    const dir = path.join(SKILLS_DIR, id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), raw, 'utf8')
    sendJson(res, 200, { skill: { ...meta, id, updatedAt: new Date().toISOString(), filePath: `skills/${id}/SKILL.md`, sourceUrl: parsed.toString() } })
  } catch (err) {
    sendJson(res, 502, { error: err.name === 'AbortError' ? '拉取技能超时' : String(err.message || err) })
  }
}

async function handleExtractFrame(req, res) {
  let tmpDir
  try {
    const payload = await readJson(req)
    const url = String(payload.url || '').trim()
    const at = payload.at === 'first' ? 'first' : 'last'
    if (!url) return sendJson(res, 400, { error: '缺少视频地址' })
    const probe = spawnSync(FFMPEG_BIN, ['-version'], { encoding: 'utf8' })
    if (probe.status !== 0) return sendJson(res, 500, { error: '本机未找到 ffmpeg，无法抽取视频帧' })
    tmpDir = path.join(STORAGE, 'tmp', crypto.randomUUID())
    fs.mkdirSync(tmpDir, { recursive: true })
    const input = await resolveClip(url, tmpDir, 0)
    const id = crypto.randomUUID()
    const outName = `${id}_${at}.jpg`
    const outFile = path.join(STORAGE, 'uploads', outName)
    // 从末尾附近解码到 EOF，每帧覆盖同一文件，最终保留最后一帧。
    const frameArgs = at === 'first' ? ['-frames:v', '1'] : ['-update', '1']
    const extract = seek => run(FFMPEG_BIN, [
      '-y', ...seek, '-i', input, '-map', '0:v:0', '-fps_mode', 'passthrough', ...frameArgs, '-q:v', '2', outFile,
    ], 60000)
    let r = await extract(at === 'last' ? ['-sseof', '-1'] : [])
    if (at === 'last' && (r.code !== 0 || !fs.existsSync(outFile))) {
      fs.rmSync(outFile, { force: true })
      r = await extract([])
    }
    if (r.code !== 0 || !fs.existsSync(outFile)) {
      throw new Error('抽帧失败：' + r.stderr.split('\n').slice(-3).join(' ').trim())
    }
    sendJson(res, 200, { url: `/storage/uploads/${outName}`, at })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  } finally {
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {} }
  }
}

async function handleCompose(req, res) {
  const started = Date.now()
  let tmpDir
  try {
    const payload = await readJson(req)
    const clips = Array.isArray(payload.clips) ? payload.clips : []
    const aspectMap = {
      '16:9': [1280, 720],
      '9:16': [720, 1280],
      '1:1': [1080, 1080],
      '4:3': [1024, 768],
      '3:4': [768, 1024],
    }
    const [outW, outH] = aspectMap[String(payload.aspect || '16:9')] || [1280, 720]
    if (clips.length < 1) return sendJson(res, 400, { error: '至少需要 1 个片段' })
    if (clips.length > 60) return sendJson(res, 400, { error: '一次最多拼接 60 个片段' })
    const probe = spawnSync(FFMPEG_BIN, ['-version'], { encoding: 'utf8' })
    if (probe.status !== 0) return sendJson(res, 500, { error: '本机未找到 ffmpeg，请安装后重试（brew install ffmpeg / winget install ffmpeg）' })
    tmpDir = path.join(STORAGE, 'tmp', crypto.randomUUID())
    fs.mkdirSync(tmpDir, { recursive: true })
    const files = []
    for (let i = 0; i < clips.length; i++) files.push(await resolveClip(clips[i], tmpDir, i))

    const normalized = []
    for (let i = 0; i < files.length; i++) {
      const out = path.join(tmpDir, `norm-${i}.mp4`)
      const silent = !hasAudio(files[i])
      const args = ['-y', '-i', files[i]]
      if (silent) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100')
      args.push(
        '-filter_complex', `[0:v]scale=${outW}:${outH}:force_original_aspect_ratio=decrease,pad=${outW}:${outH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v];` + (silent ? '[1:a]' : '[0:a]') + 'aresample=44100[a]',
        '-map', '[v]', '-map', '[a]', '-shortest',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2', '-movflags', '+faststart', out,
      )
      const r = await run(FFMPEG_BIN, args, 300000)
      if (r.code !== 0) throw new Error(`第 ${i + 1} 段转码失败：${r.stderr.split('\n').slice(-3).join(' ').trim()}`)
      normalized.push(out)
    }
    const listFile = path.join(tmpDir, 'list.txt')
    fs.writeFileSync(listFile, normalized.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'))
    const id = crypto.randomUUID()
    const outName = `${id}.mp4`
    const outFile = path.join(STORAGE, 'videos', outName)
    const concat = await run(FFMPEG_BIN, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', outFile], 300000)
    if (concat.code !== 0) throw new Error('拼接编码失败：' + concat.stderr.split('\n').slice(-3).join(' ').trim())
    let duration = 0
    const pr = spawnSync(FFPROBE_BIN, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', outFile], { encoding: 'utf8' })
    if (pr.status === 0) duration = Number(pr.stdout.trim()) || 0
    sendJson(res, 200, { url: `/storage/videos/${outName}`, duration, clips: clips.length, width: outW, height: outH, elapsedMs: Date.now() - started })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  } finally {
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {} }
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`)
    const p = urlObj.pathname
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS' }); res.end(); return }
    if (p === '/api/health') {
      const probe = spawnSync(FFMPEG_BIN, ['-version'], { encoding: 'utf8' })
      return sendJson(res, 200, {
        ok: true,
        ffmpeg: probe.status === 0,
        ffmpegBin: probe.status === 0 ? FFMPEG_BIN : '',
        db: true,
        comfyAuth: COMFYUI_AUTH_ENABLED,
        authRequired: Boolean(ACCESS_TOKEN),
        authenticated: isAuthenticated(req),
        version: '1.0.0',
        nodeVersion: process.version,
        time: Date.now(),
      })
    }
    if (p === '/api/auth/status' && req.method === 'GET') return handleAuthStatus(req, res)
    if (p === '/api/auth/login' && req.method === 'POST') return handleAuthLogin(req, res)
    if (p === '/api/auth/logout' && req.method === 'POST') return handleAuthLogout(req, res)

    // 除公开健康检查与登录接口外，其余 /api/* 与 /storage/* 均需通过鉴权（仅在配置 ACCESS_TOKEN 时生效）
    if ((p.startsWith('/api/') || p.startsWith('/storage/')) && !isAuthenticated(req)) {
      if (p.startsWith('/storage/')) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Unauthorized')
        return
      }
      return sendJson(res, 401, { error: '未登录或会话已过期', authRequired: true })
    }

    if (p === '/api/state/bootstrap' && req.method === 'GET') return handleStateBootstrap(req, res)
    if (p === '/api/state/clear' && req.method === 'POST') return handleStateClear(req, res)
    if (p.startsWith('/api/state/kv/') && req.method === 'PUT') {
      const key = decodeURIComponent(p.slice('/api/state/kv/'.length))
      return handleStateKvPut(req, res, key)
    }
    const clearAssetsRoute=p.match(/^\/api\/dramas\/([^/]+)\/assets\/clear$/)
    if(clearAssetsRoute&&req.method==='POST'){
      const result=clearDramaAssets(dbStore,decodeURIComponent(clearAssetsRoute[1]))
      return sendJson(res,result.status,result)
    }
    const clearShotsRoute=p.match(/^\/api\/dramas\/([^/]+)\/episodes\/([^/]+)\/shots\/clear$/)
    if(clearShotsRoute&&req.method==='POST'){
      const result=clearEpisodeShots(dbStore,decodeURIComponent(clearShotsRoute[1]),decodeURIComponent(clearShotsRoute[2]))
      return sendJson(res,result.status,result)
    }
    if (p.startsWith('/api/state/collection/')) {
      const rest = p.slice('/api/state/collection/'.length)
      const parts = rest.split('/').map((s) => decodeURIComponent(s))
      const name = parts[0] || ''
      if (parts.length === 1) {
        if (req.method === 'GET') return handleStateCollectionGet(req, res, name)
        if (req.method === 'PUT') return handleStateCollectionPut(req, res, name)
        if (req.method === 'DELETE') return handleStateCollectionClear(req, res, name)
      } else if (parts.length === 2 && parts[1] === 'item' && req.method === 'POST') {
        return handleStateCollectionItemPost(req, res, name)
      } else if (parts.length === 3 && parts[1] === 'item' && req.method === 'DELETE') {
        return handleStateCollectionItemDelete(req, res, name, parts[2])
      }
    }
    if (p === '/api/assets' && req.method === 'GET') return handleAssetsList(req, res)
    if (p === '/api/assets' && req.method === 'POST') return handleAssetCreate(req, res)
    if (p.startsWith('/api/assets/') && req.method === 'DELETE') {
      const assetId = decodeURIComponent(p.slice('/api/assets/'.length))
      return handleAssetDelete(req, res, assetId)
    }
    if (p === '/api/tasks/stream' && req.method === 'GET') {
      const taskId = urlObj.searchParams.get('taskId') || ''
      const projectId = urlObj.searchParams.get('projectId') || ''
      taskRunner.attachSseClient(req, res, { taskId, projectId })
      return
    }
    if (p === '/api/tasks' && req.method === 'GET') {
      const projectId = urlObj.searchParams.get('projectId') || ''
      const status = urlObj.searchParams.get('status') || ''
      const limit = Number(urlObj.searchParams.get('limit') || 50)
      return sendJson(res, 200, { ok: true, tasks: taskRunner.listTasks({ projectId, status, limit }) })
    }
    if (p === '/api/tasks' && req.method === 'POST') {
      const body = await readJson(req)
      try {
        const task = taskRunner.enqueueTask({
          projectId: body?.projectId || '',
          kind: body?.kind || '',
          payload: body?.payload || {},
          priority: body?.priority || 0,
          maxAttempts: body?.maxAttempts || 3,
        })
        return sendJson(res, 201, { ok: true, task })
      } catch (err) {
        return sendJson(res, 400, { error: String(err.message || err) })
      }
    }
    if (p.startsWith('/api/tasks/')) {
      const rest = p.slice('/api/tasks/'.length).split('/').map((s) => decodeURIComponent(s))
      const taskId = rest[0] || ''
      if (rest.length === 1 && req.method === 'GET') {
        const task = taskRunner.getTaskSummary(taskId, { result: urlObj.searchParams.get('result') === '1' })
        if (!task) return sendJson(res, 404, { error: '任务不存在' })
        return sendJson(res, 200, { ok: true, task })
      }
      if (rest.length === 2 && rest[1] === 'cancel' && req.method === 'POST') {
        const task = taskRunner.cancelTask(taskId)
        if (!task) return sendJson(res, 404, { error: '任务不存在' })
        return sendJson(res, 200, { ok: true, task })
      }
      if (rest.length === 2 && rest[1] === 'retry' && req.method === 'POST') {
        const task = taskRunner.retryTask(taskId)
        if (!task) return sendJson(res, 404, { error: '任务不存在' })
        return sendJson(res, 200, { ok: true, task })
      }
    }
    if (p === '/api/context/budget' && req.method === 'POST') {
      const body = await readJson(req)
      const budget = computeTokenBudget(body || {})
      const textTokens = body?.text ? estimateTokens(body.text) : 0
      let preview = null
      if (body?.projectId && body?.episodeNum && body?.sceneNum) {
        try {
          preview = assembleSceneContext(dbStore, {
            projectId: body.projectId,
            episodeNum: Number(body.episodeNum),
            sceneNum: Number(body.sceneNum),
            budget,
          })
        } catch (err) {
          return sendJson(res, 400, { error: String(err.message || err) })
        }
      }
      return sendJson(res, 200, { ok: true, budget, textTokens, preview })
    }

    if (p === '/api/backup/db' && req.method === 'GET') return handleBackupDb(req, res)
    if (p === '/api/proxy' && req.method === 'POST') return handleProxy(req, res)
    if (p === '/api/download' && req.method === 'GET') return handleDownload(req, res, urlObj)
    if (p === '/api/upload' && req.method === 'POST') return handleUpload(req, res)
    if (p === '/api/compose' && req.method === 'POST') return handleCompose(req, res)
    if (p === '/api/extract-frame' && req.method === 'POST') return handleExtractFrame(req, res)
    if (p === '/api/skills' && req.method === 'GET') return handleSkillsList(req, res)
    if (p === '/api/dramas' && req.method === 'GET') return handleDramasGet(req, res)
    if (p === '/api/dramas' && req.method === 'PUT') return handleDramasPut(req, res)
    if (p === '/api/templates' && req.method === 'GET') return handleTemplatesGet(req, res)
    if (p === '/api/templates' && req.method === 'PUT') return handleTemplatesPut(req, res)
    if (p === '/api/skills/import' && req.method === 'POST') return handleSkillImport(req, res)
    if (p.startsWith('/api/skills/')) {
      const skillId = decodeURIComponent(p.slice('/api/skills/'.length))
      if (req.method === 'PUT') return handleSkillSave(req, res, skillId)
      if (req.method === 'DELETE') return handleSkillDelete(req, res, skillId)
    }
    if (p === '/api/outfit-asset' && req.method === 'GET') return handleOutfitAsset(req, res, urlObj)
    if (p.startsWith('/storage/') && req.method === 'GET') {
      const file = safeStoragePath(decodeURIComponent(p.slice('/storage/'.length)))
      if (file && serveFile(req, res, file)) return
      res.writeHead(404); res.end('Not found'); return
    }
    // 生产环境：静态托管 dist/
    if (req.method === 'GET' && fs.existsSync(DIST)) {
      const rel = decodeURIComponent(p === '/' ? '/index.html' : p)
      const file = path.resolve(DIST, rel.replace(/^[/\\]+/, ''))
      if (file.startsWith(DIST) && fs.existsSync(file) && fs.statSync(file).isFile()) { serveFile(req, res, file); return }
      if (!path.extname(rel)) { serveFile(req, res, path.join(DIST, 'index.html')); return }
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('万象放映局 API 服务运行中。开发访问 http://127.0.0.1:5188 ，生产请先 npm run build 后访问本端口。')
  } catch (err) {
    console.error('[server]', err)
    if (!res.headersSent) sendJson(res, 500, { error: String(err.message || err) })
    else res.end()
  }
})

server.listen(PORT, HOST, () => {
  taskRunner.start()
  console.log(`[wanxiang] API + SQLite ready on http://${HOST}:${PORT} (${process.version})`)
  console.log(`[wanxiang] storage=${STORAGE} db=${DB_PATH} auth=${ACCESS_TOKEN ? 'ENABLED' : 'OFF'} comfyAuth=${COMFYUI_AUTH_ENABLED ? 'ON' : 'OFF'}`)
})

function shutdown(signal) {
  console.log(`[wanxiang] received ${signal}, shutting down...`)
  try { taskRunner.stop() } catch {}
  server.close(() => {
    try { dbStore.close() } catch {}
    process.exit(0)
  })
  setTimeout(() => process.exit(0), 5000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
