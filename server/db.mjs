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
  `)

  function withTx(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const res = fn()
      db.exec('COMMIT')
      return res
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }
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

  migrateLegacyJson()

  return {
    db,
    dbPath,
    getKv,
    setKv,
    listCollection,
    replaceCollection,
    upsertCollectionItem,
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
    close: () => db.close(),
  }
}
