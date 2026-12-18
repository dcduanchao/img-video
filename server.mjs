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

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 8787)
const STORAGE = path.join(ROOT, 'storage')
const SKILLS_DIR = path.join(ROOT, 'skills')
const DIST = path.join(ROOT, 'dist')
const OUTFIT_CACHE = path.join(STORAGE, 'outfit')
for (const dir of ['uploads', 'videos', 'tmp', 'outfit']) fs.mkdirSync(path.join(STORAGE, dir), { recursive: true })
fs.mkdirSync(SKILLS_DIR, { recursive: true })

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

async function readJson(req) {
  const raw = await readBody(req)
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
    let upstream
    try {
      upstream = await fetch(parsed.toString(), { method: payload.method || 'GET', headers, body, signal: controller.signal })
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
  let parsed
  try { parsed = new URL(target) } catch { res.writeHead(400); res.end('bad url'); return }
  try {
    const upstream = await fetch(parsed.toString())
    if (!upstream.ok) { res.writeHead(upstream.status); res.end('upstream error'); return }
    const buf = Buffer.from(await upstream.arrayBuffer())
    const type = upstream.headers.get('content-type') || 'application/octet-stream'
    const filename = decodeURIComponent(urlObj.searchParams.get('name') || '') || undefined
    res.writeHead(200, {
      'Content-Type': type, 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*',
      ...(filename ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}` } : {}),
    })
    res.end(buf)
  } catch (err) { res.writeHead(502); res.end(String(err.message || err)) }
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
  const upstream = await fetch(parsed.toString())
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

const DRAMAS_FILE = path.join(STORAGE, 'dramas.json')
const TEMPLATES_FILE = path.join(STORAGE, 'templates.json')

function handleTemplatesGet(req, res) {
  try {
    if (!fs.existsSync(TEMPLATES_FILE)) return sendJson(res, 200, { categories: [], items: [] })
    const data = JSON.parse(fs.readFileSync(TEMPLATES_FILE, 'utf8'))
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
    fs.writeFileSync(TEMPLATES_FILE, JSON.stringify({ categories, items, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
    sendJson(res, 200, { ok: true, count: items.length })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

function handleDramasGet(req, res) {
  try {
    if (!fs.existsSync(DRAMAS_FILE)) return sendJson(res, 200, { dramas: [] })
    const raw = fs.readFileSync(DRAMAS_FILE, 'utf8')
    const data = JSON.parse(raw)
    sendJson(res, 200, { dramas: Array.isArray(data?.dramas) ? data.dramas : (Array.isArray(data) ? data : []) })
  } catch (err) {
    sendJson(res, 500, { error: String(err.message || err) })
  }
}

async function handleDramasPut(req, res) {
  try {
    const payload = await readJson(req)
    const dramas = Array.isArray(payload?.dramas) ? payload.dramas : []
    fs.writeFileSync(DRAMAS_FILE, JSON.stringify({ dramas, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
    sendJson(res, 200, { ok: true, count: dramas.length })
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
    const args = at === 'first'
      ? ['-y', '-i', input, '-vframes', '1', '-q:v', '2', outFile]
      : ['-y', '-sseof', '-0.2', '-i', input, '-update', '1', '-vframes', '1', '-q:v', '2', outFile]
    let r = await run(FFMPEG_BIN, args, 60000)
    if (r.code !== 0 || !fs.existsSync(outFile)) {
      r = await run(FFMPEG_BIN, ['-y', '-i', input, '-vframes', '1', '-q:v', '2', outFile], 60000)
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
      return sendJson(res, 200, { ok: true, ffmpeg: probe.status === 0, ffmpegBin: probe.status === 0 ? FFMPEG_BIN : '', version: '1.0.0', time: Date.now() })
    }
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

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[wanxiang] API + storage ready on http://127.0.0.1:${PORT}`)
})
