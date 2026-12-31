/**
 * 万象放映局 · SQLite 持久化层（基于 Node 22.13+ / 24 内置 node:sqlite）
 * 元数据与配置存于 SQLite，图片/视频二进制本体存于 storage/uploads 与 storage/videos。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export const ALLOWED_KV_KEYS = new Set([
  'settings',
  'studio',
  'usage',
  'templates',
  'templatesRecent',
  'skills',
  'activeCanvas',
  'activeDrama',
  'activeEpisode',
])

export const ALLOWED_COLLECTIONS = new Set([
  'history',
  'gallery',
  'canvases',
  'dramas',
])

const INTERNAL_SECRET_KEY = '_internal_session_secret'
const nowIso = () => new Date().toISOString()

function safeJsonParse(raw, fallback = null) {
  try { return JSON.parse(raw) } catch { return fallback }
}

export function createDatabase(dbPath, storageDir) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS kv_store (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS assets (
      id         TEXT PRIMARY KEY,
      kind       TEXT NOT NULL DEFAULT 'image',
      rel_path   TEXT NOT NULL,
      mime       TEXT NOT NULL DEFAULT '',
      name       TEXT NOT NULL DEFAULT '',
      size       INTEGER NOT NULL DEFAULT 0,
      width      INTEGER NOT NULL DEFAULT 0,
      height     INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assets_created ON assets(created_at DESC);

    CREATE TABLE IF NOT EXISTS history (
      id         TEXT PRIMARY KEY,
      kind       TEXT NOT NULL DEFAULT 'image',
      model      TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      data       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_history_created ON history(created_at DESC);

    CREATE TABLE IF NOT EXISTS gallery (
      id         TEXT PRIMARY KEY,
      kind       TEXT NOT NULL DEFAULT 'image',
      favorite   INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      data       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_gallery_created ON gallery(created_at DESC);

    CREATE TABLE IF NOT EXISTS canvases (
      id         TEXT PRIMARY KEY,
      title      TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      data       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvases_updated ON canvases(updated_at DESC);

    CREATE TABLE IF NOT EXISTS dramas (
      id         TEXT PRIMARY KEY,
      title      TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      data       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dramas_updated ON dramas(updated_at DESC);

    /* ---------- 长篇小说 / 服务端流水线规范化分表（Phase 1） ---------- */
    CREATE TABLE IF NOT EXISTS novel_projects (
      id               TEXT PRIMARY KEY,
      title            TEXT NOT NULL DEFAULT '',
      style_id         TEXT NOT NULL DEFAULT 'cinematic',
      style_prompt     TEXT NOT NULL DEFAULT '',
      aspect           TEXT NOT NULL DEFAULT '9:16',
      max_shot_seconds INTEGER NOT NULL DEFAULT 10,
      world_bible      TEXT NOT NULL DEFAULT '{}',
      volume_outline   TEXT NOT NULL DEFAULT '[]',
      episode_outline  TEXT NOT NULL DEFAULT '[]',
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_novel_projects_updated ON novel_projects(updated_at DESC);

    CREATE TABLE IF NOT EXISTS novel_chapters (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL,
      chapter_index INTEGER NOT NULL,
      title         TEXT NOT NULL DEFAULT '',
      raw_text      TEXT NOT NULL DEFAULT '',
      char_count    INTEGER NOT NULL DEFAULT 0,
      summary       TEXT NOT NULL DEFAULT '',
      events_json   TEXT NOT NULL DEFAULT '[]',
      entities_json TEXT NOT NULL DEFAULT '[]',
      status        TEXT NOT NULL DEFAULT 'raw',
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_novel_chapters_proj_idx ON novel_chapters(project_id, chapter_index);

    CREATE TABLE IF NOT EXISTS story_scenes (
      id                    TEXT PRIMARY KEY,
      project_id            TEXT NOT NULL,
      episode_num           INTEGER NOT NULL,
      scene_num             INTEGER NOT NULL,
      scene_code            TEXT NOT NULL DEFAULT '',
      title                 TEXT NOT NULL DEFAULT '',
      outline               TEXT NOT NULL DEFAULT '',
      script_text           TEXT NOT NULL DEFAULT '',
      summary               TEXT NOT NULL DEFAULT '',
      location_variant_id   TEXT NOT NULL DEFAULT '',
      character_variant_ids TEXT NOT NULL DEFAULT '[]',
      prop_ids              TEXT NOT NULL DEFAULT '[]',
      status                TEXT NOT NULL DEFAULT 'draft',
      updated_at            TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_story_scenes_proj_ep_sc ON story_scenes(project_id, episode_num, scene_num);

    CREATE TABLE IF NOT EXISTS story_assets (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL,
      code         TEXT NOT NULL,
      kind         TEXT NOT NULL DEFAULT 'character',
      name         TEXT NOT NULL DEFAULT '',
      aliases_json TEXT NOT NULL DEFAULT '[]',
      base_prompt  TEXT NOT NULL DEFAULT '',
      ref_asset_id TEXT NOT NULL DEFAULT '',
      ref_url      TEXT NOT NULL DEFAULT '',
      voice_id     TEXT NOT NULL DEFAULT '',
      meta_json    TEXT NOT NULL DEFAULT '{}',
      updated_at   TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_story_assets_proj_code ON story_assets(project_id, code);

    CREATE TABLE IF NOT EXISTS story_asset_sequences (
      project_id TEXT NOT NULL, scope TEXT NOT NULL, last_value INTEGER NOT NULL,
      PRIMARY KEY(project_id, scope)
    );

    CREATE TABLE IF NOT EXISTS story_asset_variants (
      id           TEXT PRIMARY KEY,
      project_id   TEXT NOT NULL,
      asset_id     TEXT NOT NULL,
      code         TEXT NOT NULL,
      label        TEXT NOT NULL DEFAULT '',
      prompt_delta TEXT NOT NULL DEFAULT '',
      ref_asset_id TEXT NOT NULL DEFAULT '',
      ref_url      TEXT NOT NULL DEFAULT '',
      updated_at   TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_story_variants_proj_code ON story_asset_variants(project_id, code);
    CREATE INDEX IF NOT EXISTS idx_story_variants_asset ON story_asset_variants(asset_id);

    CREATE TABLE IF NOT EXISTS story_states (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL,
      episode_num INTEGER NOT NULL DEFAULT 0,
      scene_num   INTEGER NOT NULL DEFAULT 0,
      entity_code TEXT NOT NULL DEFAULT '',
      state_type  TEXT NOT NULL DEFAULT 'character_state',
      content     TEXT NOT NULL DEFAULT '',
      resolved    INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_story_states_proj_ep ON story_states(project_id, episode_num, scene_num);

    CREATE TABLE IF NOT EXISTS story_shots (
      id                    TEXT PRIMARY KEY,
      project_id            TEXT NOT NULL,
      scene_id              TEXT NOT NULL DEFAULT '',
      episode_num           INTEGER NOT NULL,
      scene_num             INTEGER NOT NULL,
      shot_index            INTEGER NOT NULL,
      shot_code             TEXT NOT NULL DEFAULT '',
      location_variant_id   TEXT NOT NULL DEFAULT '',
      character_variant_ids TEXT NOT NULL DEFAULT '[]',
      prop_ids              TEXT NOT NULL DEFAULT '[]',
      duration              INTEGER NOT NULL DEFAULT 5,
      camera                TEXT NOT NULL DEFAULT '',
      action                TEXT NOT NULL DEFAULT '',
      dialogue              TEXT NOT NULL DEFAULT '',
      prompt                TEXT NOT NULL DEFAULT '',
      keyframe_url          TEXT NOT NULL DEFAULT '',
      video_url             TEXT NOT NULL DEFAULT '',
      last_frame_url        TEXT NOT NULL DEFAULT '',
      status                TEXT NOT NULL DEFAULT 'draft',
      data_json             TEXT NOT NULL DEFAULT '{}',
      updated_at            TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_story_shots_proj_ep_sc ON story_shots(project_id, episode_num, scene_num, shot_index);

    CREATE TABLE IF NOT EXISTS pipeline_tasks (
      id               TEXT PRIMARY KEY,
      project_id       TEXT NOT NULL DEFAULT '',
      kind             TEXT NOT NULL,
      status           TEXT NOT NULL DEFAULT 'queued',
      priority         INTEGER NOT NULL DEFAULT 0,
      payload_json     TEXT NOT NULL DEFAULT '{}',
      checkpoint_json  TEXT NOT NULL DEFAULT '{}',
      result_json      TEXT NOT NULL DEFAULT 'null',
      progress_current INTEGER NOT NULL DEFAULT 0,
      progress_total   INTEGER NOT NULL DEFAULT 0,
      progress_msg     TEXT NOT NULL DEFAULT '',
      error            TEXT NOT NULL DEFAULT '',
      attempts         INTEGER NOT NULL DEFAULT 0,
      max_attempts     INTEGER NOT NULL DEFAULT 3,
      created_at       TEXT NOT NULL,
      started_at       TEXT NOT NULL DEFAULT '',
      finished_at      TEXT NOT NULL DEFAULT '',
      updated_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pipeline_tasks_status ON pipeline_tasks(status, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_pipeline_tasks_proj ON pipeline_tasks(project_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS pipeline_task_chunks (
      task_id TEXT NOT NULL,
      section TEXT NOT NULL,
      chunk_key TEXT NOT NULL,
      data_json TEXT NOT NULL,
      PRIMARY KEY(task_id, section, chunk_key)
    );
  `)

  let transactionDepth=0
  function withTx(fn) {
    // Synchronous nested writes (e.g. scene memory plus episode patch) share
    // the outer transaction; any propagated exception rolls everything back.
    if(transactionDepth)return fn()
    db.exec('BEGIN IMMEDIATE');transactionDepth++
    try {
      const res = fn()
      db.exec('COMMIT')
      return res
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    } finally {transactionDepth--}
  }

  /* ------------------------------ KV ------------------------------ */

  const stmtGetKv = db.prepare('SELECT value, updated_at FROM kv_store WHERE key = ?')
  const stmtSetKv = db.prepare(`
    INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `)
  const stmtAllKv = db.prepare('SELECT key, value FROM kv_store')

  function getKvRaw(key, fallback = null) {
    const row = stmtGetKv.get(key)
    return row ? safeJsonParse(row.value, fallback) : fallback
  }

  function setKvRaw(key, value) {
    stmtSetKv.run(key, JSON.stringify(value ?? null), nowIso())
  }

  function getKv(key, fallback = null) {
    if (!ALLOWED_KV_KEYS.has(key)) throw new Error(`不支持的配置键：${key}`)
    return getKvRaw(key, fallback)
  }

  function setKv(key, value) {
    if (!ALLOWED_KV_KEYS.has(key)) throw new Error(`不支持的配置键：${key}`)
    setKvRaw(key, value)
  }

  function getOrCreateSessionSecret() {
    const existing = getKvRaw(INTERNAL_SECRET_KEY, null)
    if (typeof existing === 'string' && existing.length >= 32) return existing
    const secret = crypto.randomBytes(32).toString('hex')
    setKvRaw(INTERNAL_SECRET_KEY, secret)
    return secret
  }

  /* ------------------------------ 集合 ------------------------------ */

  function listCollection(name) {
    if (!ALLOWED_COLLECTIONS.has(name)) throw new Error(`不支持的集合：${name}`)
    const orderCol = (name === 'history' || name === 'gallery') ? 'created_at' : 'updated_at'
    const rows = db.prepare(`SELECT data FROM ${name} ORDER BY ${orderCol} DESC`).all()
    const out = []
    for (const r of rows) {
      const parsed = safeJsonParse(r.data, null)
      if (parsed && typeof parsed === 'object') out.push(parsed)
    }
    return out
  }

  function replaceCollection(name, items) {
    if (!ALLOWED_COLLECTIONS.has(name)) throw new Error(`不支持的集合：${name}`)
    const arr = Array.isArray(items) ? items : []
    const now = nowIso()

    return withTx(() => {
      db.prepare(`DELETE FROM ${name}`).run()
      let count = 0
      if (name === 'history') {
        const ins = db.prepare('INSERT OR REPLACE INTO history (id, kind, model, created_at, data) VALUES (?, ?, ?, ?, ?)')
        for (let i = 0; i < arr.length; i++) {
          const it = arr[i]
          if (!it || typeof it !== 'object') continue
          const id = String(it.id || `h_${Date.now()}_${i}`)
          ins.run(id, String(it.kind || 'image'), String(it.model || ''), String(it.createdAt || now), JSON.stringify(it))
          count++
        }
      } else if (name === 'gallery') {
        const ins = db.prepare('INSERT OR REPLACE INTO gallery (id, kind, favorite, created_at, data) VALUES (?, ?, ?, ?, ?)')
        for (let i = 0; i < arr.length; i++) {
          const it = arr[i]
          if (!it || typeof it !== 'object') continue
          const id = String(it.id || `g_${Date.now()}_${i}`)
          ins.run(id, String(it.kind || 'image'), it.favorite ? 1 : 0, String(it.createdAt || now), JSON.stringify(it))
          count++
        }
      } else if (name === 'canvases' || name === 'dramas') {
        const ins = db.prepare(`INSERT OR REPLACE INTO ${name} (id, title, updated_at, data) VALUES (?, ?, ?, ?)`)
        for (let i = 0; i < arr.length; i++) {
          const it = arr[i]
          if (!it || typeof it !== 'object') continue
          const id = String(it.id || `${name}_${Date.now()}_${i}`)
          ins.run(id, String(it.title || ''), String(it.updatedAt || it.createdAt || now), JSON.stringify(it))
          count++
        }
      }
      return count
    })
  }

  function getDramaItem(id) {return safeJsonParse(db.prepare('SELECT data FROM dramas WHERE id=?').get(id)?.data,null)}

  function upsertCollectionItem(name, item) {
    if (!ALLOWED_COLLECTIONS.has(name)) throw new Error(`不支持的集合：${name}`)
    if (!item || typeof item !== 'object') throw new Error('无效的记录对象')
    const now = nowIso()
    if (name === 'history') {
      const id = String(item.id || `h_${Date.now()}`)
      db.prepare('INSERT OR REPLACE INTO history (id, kind, model, created_at, data) VALUES (?, ?, ?, ?, ?)')
        .run(id, String(item.kind || 'image'), String(item.model || ''), String(item.createdAt || now), JSON.stringify(item))
      // 保留最新 300 条，避免无限增长
      db.prepare('DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY created_at DESC LIMIT 300)').run()
      return id
    }
    if (name === 'gallery') {
      const id = String(item.id || `g_${Date.now()}`)
      db.prepare('INSERT OR REPLACE INTO gallery (id, kind, favorite, created_at, data) VALUES (?, ?, ?, ?, ?)')
        .run(id, String(item.kind || 'image'), item.favorite ? 1 : 0, String(item.createdAt || now), JSON.stringify(item))
      return id
    }
    const id = String(item.id || `${name}_${Date.now()}`)
    db.prepare(`INSERT OR REPLACE INTO ${name} (id, title, updated_at, data) VALUES (?, ?, ?, ?)`)
      .run(id, String(item.title || ''), String(item.updatedAt || item.createdAt || now), JSON.stringify(item))
    return id
  }

  function deleteCollectionItem(name, id) {
    if (!ALLOWED_COLLECTIONS.has(name)) throw new Error(`不支持的集合：${name}`)
    db.prepare(`DELETE FROM ${name} WHERE id = ?`).run(String(id || ''))
  }

  function clearCollection(name) {
    if (!ALLOWED_COLLECTIONS.has(name)) throw new Error(`不支持的集合：${name}`)
    db.prepare(`DELETE FROM ${name}`).run()
  }

  /* ------------------------------ 资产索引 ------------------------------ */

  const stmtInsertAsset = db.prepare(`
    INSERT OR REPLACE INTO assets (id, kind, rel_path, mime, name, size, width, height, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const stmtGetAsset = db.prepare('SELECT * FROM assets WHERE id = ?')
  const stmtDeleteAsset = db.prepare('DELETE FROM assets WHERE id = ?')
  const stmtListAssets = db.prepare('SELECT * FROM assets ORDER BY created_at DESC')

  function putAssetRecord(rec) {
    stmtInsertAsset.run(
      String(rec.id),
      String(rec.kind || 'image'),
      String(rec.relPath || rec.rel_path || ''),
      String(rec.mime || ''),
      String(rec.name || ''),
      Number(rec.size || 0),
      Number(rec.width || 0),
      Number(rec.height || 0),
      String(rec.createdAt || rec.created_at || nowIso()),
    )
    return getAssetRecord(rec.id)
  }

  function getAssetRecord(id) {
    const r = stmtGetAsset.get(String(id || ''))
    if (!r) return null
    return {
      id: r.id,
      kind: r.kind,
      relPath: r.rel_path,
      url: `/storage/${r.rel_path}`,
      mime: r.mime,
      name: r.name,
      size: r.size,
      width: r.width,
      height: r.height,
      createdAt: r.created_at,
    }
  }

  function listAssets() {
    return stmtListAssets.all().map((r) => ({
      id: r.id,
      kind: r.kind,
      relPath: r.rel_path,
      url: `/storage/${r.rel_path}`,
      mime: r.mime,
      name: r.name,
      size: r.size,
      width: r.width,
      height: r.height,
      createdAt: r.created_at,
    }))
  }

  function deleteAssetRecord(id) {
    const existing = getAssetRecord(id)
    if (!existing) return null
    stmtDeleteAsset.run(String(id))
    return existing
  }

  /* ------------------------------ 启动引导 / 统计 / 清空 ------------------------------ */

  function getBootstrap() {
    const kv = {}
    for (const row of stmtAllKv.all()) {
      if (!ALLOWED_KV_KEYS.has(row.key)) continue
      kv[row.key] = safeJsonParse(row.value, null)
    }
    const history = listCollection('history')
    const gallery = listCollection('gallery')
    const canvases = listCollection('canvases')
    const dramas = listCollection('dramas')
    const assets = listAssets()
    const hasData = Boolean(
      Object.keys(kv).some((k) => k !== 'activeCanvas' && k !== 'activeDrama' && k !== 'activeEpisode' && kv[k] != null)
      || history.length
      || gallery.length
      || canvases.length
      || dramas.length
      || assets.length,
    )
    return { kv, history, gallery, canvases, dramas, assets, hasData }
  }

  function getStats() {
    const countOf = (table) => Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get()?.c || 0)
    return {
      history: countOf('history'),
      gallery: countOf('gallery'),
      canvases: countOf('canvases'),
      dramas: countOf('dramas'),
      assets: countOf('assets'),
      dbPath,
    }
  }

  function clearAll() {
    return withTx(() => {
      db.prepare('DELETE FROM kv_store WHERE key != ?').run(INTERNAL_SECRET_KEY)
      db.exec('DELETE FROM history; DELETE FROM gallery; DELETE FROM canvases; DELETE FROM dramas; DELETE FROM assets;')
    })
  }

  /* ------------------------------ 旧版 JSON 自动迁移 ------------------------------ */

  function migrateLegacyJson() {
    if (!storageDir) return
    const dramasFile = path.join(storageDir, 'dramas.json')
    if (fs.existsSync(dramasFile)) {
      const existingCount = Number(db.prepare('SELECT COUNT(*) AS c FROM dramas').get()?.c || 0)
      if (existingCount === 0) {
        try {
          const data = JSON.parse(fs.readFileSync(dramasFile, 'utf8'))
          const list = Array.isArray(data?.dramas) ? data.dramas : (Array.isArray(data) ? data : [])
          if (list.length) {
            replaceCollection('dramas', list)
            console.log(`[db] 已自动迁移 storage/dramas.json (${list.length} 个短剧)`)
          }
          fs.renameSync(dramasFile, `${dramasFile}.migrated.bak`)
        } catch (err) {
          console.warn('[db] 迁移 dramas.json 失败:', err.message)
        }
      }
    }

    const templatesFile = path.join(storageDir, 'templates.json')
    if (fs.existsSync(templatesFile)) {
      const existing = getKvRaw('templates', null)
      if (!existing) {
        try {
          const data = JSON.parse(fs.readFileSync(templatesFile, 'utf8'))
          const categories = Array.isArray(data?.categories) ? data.categories : []
          const items = Array.isArray(data?.items) ? data.items : []
          if (categories.length || items.length) {
            setKvRaw('templates', { categories, items, updatedAt: nowIso() })
            console.log(`[db] 已自动迁移 storage/templates.json (${items.length} 条模板)`)
          }
          fs.renameSync(templatesFile, `${templatesFile}.migrated.bak`)
        } catch (err) {
          console.warn('[db] 迁移 templates.json 失败:', err.message)
        }
      }
    }
  }

  /* ------------------------------ 长篇流水线 & 后台任务 DAO ------------------------------ */

  const chunkSections = new Set(['chapters','chunks','analyzed','parts','volumeSummaries','episodesByVolume','extractedByChunk','completedChunks','memoryByChunk'])
  const checkpointCache = new Map()

  function hydrateCheckpoint(id, raw) {
    const cp = safeJsonParse(raw, {})
    const sections = cp._sections
    if (!sections) return cp // 兼容旧版未分表的断点
    delete cp._sections
    for (const [section, type] of Object.entries(sections)) cp[section] = type === 'array' ? [] : {}
    for (const row of db.prepare('SELECT section, chunk_key, data_json FROM pipeline_task_chunks WHERE task_id=?').all(id)) {
      if (cp[row.section]) cp[row.section][row.chunk_key] = safeJsonParse(row.data_json, null)
    }
    return cp
  }

  function writeCheckpoint(id, cp) {
    const previous = checkpointCache.get(id) || new Map()
    const next = new Map()
    const meta = { _sections: {} }
    const upsert = db.prepare(`INSERT INTO pipeline_task_chunks(task_id,section,chunk_key,data_json) VALUES(?,?,?,?)
      ON CONFLICT(task_id,section,chunk_key) DO UPDATE SET data_json=excluded.data_json`)
    const remove = db.prepare('DELETE FROM pipeline_task_chunks WHERE task_id=? AND section=? AND chunk_key=?')
    for (const [section, value] of Object.entries(cp || {})) {
      if (!chunkSections.has(section) || !value || typeof value !== 'object') { meta[section] = value; continue }
      meta._sections[section] = Array.isArray(value) ? 'array' : 'object'
      for (const [key, item] of Object.entries(value)) {
        const composite = section + ':' + key
        // 同一批次对象引用不变；仅新增或替换的块序列化写库。
        const prior = previous.get(composite)
        if (!prior || prior.item !== item) {
          const json = JSON.stringify(item)
          if (!prior || prior.json !== json) upsert.run(id, section, key, json)
          next.set(composite, { item, json, section, key })
        } else next.set(composite, prior)
      }
    }
    // 进程重启时没有内存缓存；依据数据库真实 key 清理被删除的旧分块。
    const oldKeys = checkpointCache.has(id) ? previous.values() : db.prepare('SELECT section,chunk_key AS key FROM pipeline_task_chunks WHERE task_id=?').all(id)
    for (const entry of oldKeys) if (!next.has(entry.section + ':' + entry.key)) remove.run(id, entry.section, entry.key)
    return { meta: JSON.stringify(meta), next }
  }

  function rowToTask(r) {
    if (!r) return null
    return {
      id: r.id,
      projectId: r.project_id,
      kind: r.kind,
      status: r.status,
      priority: r.priority,
      payload: safeJsonParse(r.payload_json, {}),
      checkpoint: hydrateCheckpoint(r.id, r.checkpoint_json),
      result: safeJsonParse(r.result_json, null),
      progressCurrent: r.progress_current,
      progressTotal: r.progress_total,
      progressMsg: r.progress_msg,
      error: r.error,
      attempts: r.attempts,
      maxAttempts: r.max_attempts,
      createdAt: r.created_at,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      updatedAt: r.updated_at,
    }
  }

  function createPipelineTask({ id, projectId = '', kind, payload = {}, priority = 0, maxAttempts = 3 }) {
    const taskId = String(id || `task_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`)
    const now = nowIso()
    db.prepare(`
      INSERT INTO pipeline_tasks (
        id, project_id, kind, status, priority, payload_json, checkpoint_json, result_json,
        progress_current, progress_total, progress_msg, error, attempts, max_attempts,
        created_at, started_at, finished_at, updated_at
      ) VALUES (?, ?, ?, 'queued', ?, ?, '{}', 'null', 0, 0, '已加入后台队列', '', 0, ?, ?, '', '', ?)
    `).run(taskId, String(projectId || ''), String(kind), Number(priority) || 0, JSON.stringify(payload ?? {}), Math.max(1, Number(maxAttempts) || 3), now, now)
    return getPipelineTaskSummary(taskId)
  }

  function getPipelineTask(id) {
    return rowToTask(db.prepare('SELECT * FROM pipeline_tasks WHERE id = ?').get(String(id || '')))
  }

  // 列表及 SSE 不携带原文、完整断点或结果，只保留 UI 需要的元数据。
  const summaryColumns = `id, project_id, kind, status, priority, progress_current, progress_total,
    progress_msg, error, attempts, max_attempts, created_at, started_at, finished_at, updated_at,
    json_extract(payload_json,'$.episodeId') AS episode_id,
    json_extract(payload_json,'$.dramaId') AS drama_id,
    json_extract(payload_json,'$.channelId') AS channel_id,
    json_extract(payload_json,'$.title') AS title,
    COALESCE((SELECT COUNT(*) FROM pipeline_task_chunks c WHERE c.task_id=pipeline_tasks.id AND c.section='completedChunks'),0)
      + CASE WHEN json_extract(checkpoint_json,'$._sections') IS NULL
        THEN (SELECT COUNT(*) FROM json_each(checkpoint_json,'$.completedChunks')) ELSE 0 END AS chunk_count`

  function summaryRow(r) {
    if (!r) return null
    return {
      id:r.id, projectId:r.project_id, kind:r.kind, status:r.status, priority:r.priority,
      payload:{ episodeId:r.episode_id, dramaId:r.drama_id, channelId:r.channel_id, title:r.title },
      checkpoint:{ completedChunks:r.chunk_count ? { saved:true } : {}, completedChunkCount:r.chunk_count },
      progressCurrent:r.progress_current, progressTotal:r.progress_total, progressMsg:r.progress_msg,
      error:r.error, attempts:r.attempts, maxAttempts:r.max_attempts, createdAt:r.created_at,
      startedAt:r.started_at, finishedAt:r.finished_at, updatedAt:r.updated_at,
    }
  }
  function getPipelineTaskSummary(id, { result = false } = {}) {
    const summary = summaryRow(db.prepare(`SELECT ${summaryColumns} FROM pipeline_tasks WHERE id=?`).get(id))
    if (summary && result && summary.status === 'done') summary.result = safeJsonParse(db.prepare('SELECT result_json FROM pipeline_tasks WHERE id=?').get(id)?.result_json, null)
    return summary
  }
  // Only validated result blocks may be read; SSE never carries script or checkpoint bodies.
  function getPipelineTaskParts(id, key=null) {
    const row=db.prepare('SELECT kind,checkpoint_json FROM pipeline_tasks WHERE id=?').get(id)
    if(!row)return null
    const section={'scene.expand':'parts','asset.extract':'extractedByChunk','storyboard.split':'completedChunks'}[row.kind]
    if(!section)return {keys:[]}
    const cp=safeJsonParse(row.checkpoint_json,{})
    if(key!==null){
      if(!/^\d+$/.test(String(key)))return {part:null}
      const stored=db.prepare('SELECT data_json FROM pipeline_task_chunks WHERE task_id=? AND section=? AND chunk_key=?').get(id,section,String(key))
      return {part:stored?safeJsonParse(stored.data_json,null):cp[section]?.[key]??null}
    }
    const keys=cp._sections?db.prepare('SELECT chunk_key FROM pipeline_task_chunks WHERE task_id=? AND section=? ORDER BY CAST(chunk_key AS INTEGER)').all(id,section).map(r=>r.chunk_key):Object.keys(cp[section]||{})
    return {keys}
  }

  function findActivePipelineTask(projectId, kind, episodeId = '') {
    const row = db.prepare(`SELECT id FROM pipeline_tasks WHERE project_id=? AND kind=?
      AND status IN ('queued','running') AND (kind='asset.extract' OR COALESCE(json_extract(payload_json,'$.episodeId'),'')=?) ORDER BY created_at DESC LIMIT 1`)
      .get(projectId, kind, episodeId)
    return row ? getPipelineTaskSummary(row.id) : null
  }

  function listPipelineTasks({ projectId = '', status = '', limit = 50 } = {}) {
    const clauses = [], params = []
    if (projectId) { clauses.push('project_id = ?'); params.push(String(projectId)) }
    if (status) { clauses.push('status = ?'); params.push(String(status)) }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const cap = Math.max(1, Math.min(200, Number(limit) || 50))
    return db.prepare(`SELECT ${summaryColumns} FROM pipeline_tasks ${where} ORDER BY created_at DESC LIMIT ?`).all(...params, cap).map(summaryRow)
  }

  function updatePipelineTask(id, patch = {}) {
    if (!db.prepare('SELECT 1 FROM pipeline_tasks WHERE id=?').get(id)) return null
    const fields = { status:'status', result:'result_json', progressCurrent:'progress_current', progressTotal:'progress_total',
      progressMsg:'progress_msg', error:'error', attempts:'attempts', startedAt:'started_at', finishedAt:'finished_at' }
    let checkpoint
    withTx(() => {
      const sets = ['updated_at=?'], args = [nowIso()]
      if (patch.checkpoint !== undefined) {
        checkpoint = writeCheckpoint(id, patch.checkpoint)
        sets.push('checkpoint_json=?'); args.push(checkpoint.meta)
      }
      for (const [key, col] of Object.entries(fields)) {
        if (patch[key] === undefined) continue
        sets.push(col + '=?')
        args.push(key === 'result' ? JSON.stringify(patch[key] ?? null) : patch[key])
      }
      db.prepare(`UPDATE pipeline_tasks SET ${sets.join(',')} WHERE id=?`).run(...args,id)
    })
    if (checkpoint) checkpointCache.set(id, checkpoint.next)
    if (['done','failed','cancelled'].includes(patch.status)) checkpointCache.delete(id)
    return getPipelineTaskSummary(id)
  }

  function claimNextQueuedTask() {
    return withTx(() => {
      const row = db.prepare(`
        SELECT q.* FROM pipeline_tasks q
        WHERE q.status = 'queued' AND (q.project_id='' OR NOT EXISTS(SELECT 1 FROM pipeline_tasks r WHERE r.status='running' AND r.project_id=q.project_id))
        ORDER BY q.priority DESC, q.created_at ASC
        LIMIT 1
      `).get()
      if (!row) return null
      const now = nowIso()
      db.prepare(`
        UPDATE pipeline_tasks
        SET status = 'running', attempts = attempts + 1, started_at = CASE WHEN started_at = '' THEN ? ELSE started_at END,
            error = '', updated_at = ?
        WHERE id = ? AND status = 'queued'
      `).run(now, now, row.id)
      return getPipelineTask(row.id)
    })
  }

  function requeueInterruptedTasks() {
    const now = nowIso()
    const rows = db.prepare("SELECT id FROM pipeline_tasks WHERE status = 'running'").all()
    if (!rows.length) return 0
    db.prepare(`
      UPDATE pipeline_tasks
      SET status = 'queued', progress_msg = '服务重启，准备从断点恢复…', updated_at = ?
      WHERE status = 'running'
    `).run(now)
    return rows.length
  }

  /* ------------------------------ 长篇项目 / 场次 / 资产 / 状态查询 ------------------------------ */

  function getNovelProject(id) {
    const r = db.prepare('SELECT * FROM novel_projects WHERE id = ?').get(String(id || ''))
    if (!r) return null
    return {
      id: r.id,
      title: r.title,
      styleId: r.style_id,
      stylePrompt: r.style_prompt,
      aspect: r.aspect,
      maxShotSeconds: r.max_shot_seconds,
      worldBible: safeJsonParse(r.world_bible, {}),
      volumeOutline: safeJsonParse(r.volume_outline, []),
      episodeOutline: safeJsonParse(r.episode_outline, []),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }
  }

  function upsertNovelProject(proj) {
    const now = nowIso()
    const id = String(proj.id || `np_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`)
    const existing = getNovelProject(id)
    db.prepare(`
      INSERT INTO novel_projects (id, title, style_id, style_prompt, aspect, max_shot_seconds, world_bible, volume_outline, episode_outline, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, style_id = excluded.style_id, style_prompt = excluded.style_prompt,
        aspect = excluded.aspect, max_shot_seconds = excluded.max_shot_seconds,
        world_bible = excluded.world_bible, volume_outline = excluded.volume_outline,
        episode_outline = excluded.episode_outline, updated_at = excluded.updated_at
    `).run(
      id,
      String(proj.title ?? existing?.title ?? '未命名长篇'),
      String(proj.styleId ?? existing?.styleId ?? 'cinematic'),
      String(proj.stylePrompt ?? existing?.stylePrompt ?? ''),
      String(proj.aspect ?? existing?.aspect ?? '9:16'),
      Number(proj.maxShotSeconds ?? existing?.maxShotSeconds ?? 10) || 10,
      JSON.stringify(proj.worldBible ?? existing?.worldBible ?? {}),
      JSON.stringify(proj.volumeOutline ?? existing?.volumeOutline ?? []),
      JSON.stringify(proj.episodeOutline ?? existing?.episodeOutline ?? []),
      existing?.createdAt || now,
      now,
    )
    return getNovelProject(id)
  }

  function listStoryAssets(projectId) {
    const assets = db.prepare('SELECT * FROM story_assets WHERE project_id = ? ORDER BY code ASC').all(String(projectId || ''))
    const variants = db.prepare('SELECT * FROM story_asset_variants WHERE project_id = ? ORDER BY code ASC').all(String(projectId || ''))
    const varMap = new Map()
    for (const v of variants) {
      if (!varMap.has(v.asset_id)) varMap.set(v.asset_id, [])
      varMap.get(v.asset_id).push({
        id: v.id,
        projectId: v.project_id,
        assetId: v.asset_id,
        code: v.code,
        label: v.label,
        promptDelta: v.prompt_delta,
        refAssetId: v.ref_asset_id,
        refUrl: v.ref_url,
        updatedAt: v.updated_at,
      })
    }
    return assets.map((a) => ({
      id: a.id,
      projectId: a.project_id,
      code: a.code,
      kind: a.kind,
      name: a.name,
      aliases: safeJsonParse(a.aliases_json, []),
      basePrompt: a.base_prompt,
      refAssetId: a.ref_asset_id,
      refUrl: a.ref_url,
      voiceId: a.voice_id,
      meta: safeJsonParse(a.meta_json, {}),
      variants: varMap.get(a.id) || [],
      updatedAt: a.updated_at,
    }))
  }

  function getStoryScene(projectId, episodeNum, sceneNum) {
    const r = db.prepare('SELECT * FROM story_scenes WHERE project_id = ? AND episode_num = ? AND scene_num = ?')
      .get(String(projectId || ''), Number(episodeNum) || 0, Number(sceneNum) || 0)
    if (!r) return null
    return {
      id: r.id,
      projectId: r.project_id,
      episodeNum: r.episode_num,
      sceneNum: r.scene_num,
      sceneCode: r.scene_code,
      title: r.title,
      outline: r.outline,
      scriptText: r.script_text,
      summary: r.summary,
      locationVariantId: r.location_variant_id,
      characterVariantIds: safeJsonParse(r.character_variant_ids, []),
      propIds: safeJsonParse(r.prop_ids, []),
      status: r.status,
      updatedAt: r.updated_at,
    }
  }

  function getPreviousStoryScene(projectId, episodeNum, sceneNum) {
    const row = db.prepare(`SELECT episode_num, scene_num FROM story_scenes WHERE project_id = ? AND status != 'obsolete'
      AND (episode_num < ? OR (episode_num = ? AND scene_num < ?))
      ORDER BY episode_num DESC, scene_num DESC LIMIT 1`).get(projectId, episodeNum, episodeNum, sceneNum)
    return row ? getStoryScene(projectId, row.episode_num, row.scene_num) : null
  }

  function listStoryStates(projectId, { upToEpisode = 999999, beforeEpisode, beforeScene = 1, unresolvedOnly = false } = {}) {
    const extra = unresolvedOnly ? ' AND resolved = 0' : ''
    const condition = beforeEpisode == null ? 'episode_num <= ?' : '(episode_num < ? OR (episode_num = ? AND scene_num < ?))'
    const args = beforeEpisode == null ? [Number(upToEpisode) || 999999] : [Number(beforeEpisode), Number(beforeEpisode), Number(beforeScene)]
    return db.prepare(`SELECT * FROM story_states WHERE project_id = ? AND ${condition}${extra}
      ORDER BY episode_num ASC, scene_num ASC, created_at ASC`).all(String(projectId || ''), ...args).map((r) => ({
      id: r.id, projectId: r.project_id, episodeNum: r.episode_num, sceneNum: r.scene_num,
      entityCode: r.entity_code, stateType: r.state_type, content: r.content, resolved: Boolean(r.resolved), createdAt: r.created_at,
    }))
  }

  migrateLegacyJson()

  return {
    db,
    dbPath,
    withTx,
    getKv,
    setKv,
    listCollection,
    replaceCollection,
    upsertCollectionItem,
    getDramaItem,
    deleteCollectionItem,
    clearCollection,
    putAssetRecord,
    getAssetRecord,
    listAssets,
    deleteAssetRecord,
    getBootstrap,
    getStats,
    clearAll,
    getOrCreateSessionSecret,
    // Phase 1: 规范化长篇表 & 持久化后台任务
    createPipelineTask,
    getPipelineTask,
    getPipelineTaskSummary,
    getPipelineTaskParts,
    findActivePipelineTask,
    listPipelineTasks,
    updatePipelineTask,
    claimNextQueuedTask,
    requeueInterruptedTasks,
    getNovelProject,
    upsertNovelProject,
    listStoryAssets,
    getStoryScene,
    getPreviousStoryScene,
    listStoryStates,
    close: () => db.close(),
  }
}
