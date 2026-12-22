<script setup>
import { computed, ref } from 'vue'
import {
  Gauge, Image as ImageIcon, Film, Sparkles, TrendingUp, Clock3, Activity, AlertTriangle, Copy,
  Check, Trash2, Server, Database, Layers, HardDrive, BarChart3, PieChart,
  CheckCircle2, XCircle, Loader2, Settings2, History, Search, Download, RotateCcw, Play, Maximize2,
} from 'lucide-vue-next'
import {
  state, srcOf, openLightbox, removeHistory, clearHistory, downloadCurrent, toast, formatElapsed,
} from '../store.js'

const copied = ref(false)
const histSearch = ref('')
const histKind = ref('all')
const histLimit = ref(24)
const confirmClearHist = ref(false)

const dayCount = 7
const days = computed(() => {
  const out = []
  const now = new Date()
  for (let i = dayCount - 1; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const count = state.usage.byDay[key] || 0
    out.push({ key, label: i === 0 ? '今天' : ['日', '一', '二', '三', '四', '五', '六'][d.getDay()], full: `${d.getMonth() + 1}/${d.getDate()}`, count })
  }
  return out
})
const maxDay = computed(() => Math.max(1, ...days.value.map((d) => d.count)))
const totalCreated = computed(() => state.usage.images + state.usage.videos)
const weekTotal = computed(() => days.value.reduce((s, d) => s + d.count, 0))
const modelStats = computed(() => {
  const map = new Map()
  for (const h of state.history) map.set(h.model || '未知模型', (map.get(h.model || '未知模型') || 0) + 1)
  const arr = [...map.entries()].sort((a, b) => b[1] - a[1])
  const max = Math.max(1, ...arr.map((x) => x[1]))
  return arr.slice(0, 7).map(([name, count]) => ({ name, count, pct: Math.round(count / max * 100) }))
})
const typeShare = computed(() => {
  const img = state.history.filter((h) => h.kind !== 'video').length
  const vid = state.history.filter((h) => h.kind === 'video').length
  const total = img + vid || 1
  return { img, vid, imgPct: Math.round(img / total * 100), vidPct: 100 - Math.round(img / total * 100) }
})

const filteredHistory = computed(() => {
  const q = histSearch.value.trim().toLowerCase()
  return state.history.filter((h) => {
    if (histKind.value !== 'all' && (h.kind || 'image') !== histKind.value) return false
    if (q && !`${h.prompt || ''} ${h.model || ''} ${h.channelName || ''} ${h.ratio || ''}`.toLowerCase().includes(q)) return false
    return true
  })
})
const shownHistory = computed(() => filteredHistory.value.slice(0, histLimit.value))

const storageEstimate = ref(null)
async function estimateStorage() {
  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate()
      storageEstimate.value = { usage: est.usage || 0, quota: est.quota || 0 }
    }
  } catch { /* ignore */ }
}
estimateStorage()
function bytes(n) {
  if (!n) return '0 KB'
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
function copyDiagnostics() {
  const text = state.diagnostics.length ? state.diagnostics.map((d) => `[${d.time}] ${d.kind} · ${d.channel || ''} · ${d.model || ''}\n${d.message}`).join('\n\n') : '暂无失败诊断记录。'
  navigator.clipboard?.writeText(text).then(() => { copied.value = true; toast('诊断信息已复制', 'info', 1400); setTimeout(() => { copied.value = false }, 1800) }).catch(() => toast('复制失败', 'error'))
}
function fmtTime(t) {
  if (!t) return '—'
  const d = new Date(t)
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}
function fmtDateTime(t) {
  if (!t) return '—'
  const d = new Date(t)
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
function specText(item) {
  const parts = []
  if (item.ratio && item.ratio !== 'auto') parts.push(item.ratio)
  if (item.width && item.height) parts.push(`${item.width}×${item.height}`)
  else if (item.resolution) parts.push(item.resolution)
  return parts.join(' · ')
}
function reusePrompt(item) {
  if (item.kind === 'video') {
    state.view = 'studio'
    state.studioTab = 'video'
    state.studio.mode = 'video'
    state.studio.videoPrompt = item.prompt || ''
  } else {
    state.view = 'studio'
    state.studioTab = 'text'
    state.studio.mode = 'text'
    state.studio.prompt = item.prompt || ''
    if (item.ratio) state.studio.ratio = item.ratio
  }
  toast('已带入工作台', 'info', 1400)
}
function doClearAllHistory() {
  clearHistory()
  confirmClearHist.value = false
  histLimit.value = 24
}
</script>

<template>
  <div class="usage page">
    <div class="page-head">
      <div>
        <h1 class="page-title">用量与诊断</h1>
        <p class="page-sub">查看创作统计、历史生成记录、任务状态与失败请求诊断。</p>
      </div>
      <div class="usage-head-actions">
        <button class="btn btn-sm" @click="state.view = 'settings'; state.ui.settingsTab = 'channels'"><Settings2 :size="13" /> 渠道配置</button>
        <button class="btn btn-sm btn-dark" @click="state.view = 'studio'; state.studioTab = 'text'"><Sparkles :size="13" /> 去创作</button>
      </div>
    </div>

    <div class="usage-body">
      <div class="stat-grid">
        <div class="stat-card primary"><div class="sc-top"><span class="sc-icon"><Gauge :size="18" /></span><span class="badge badge-green"><TrendingUp :size="10" /> {{ state.server.db ? 'SQLite' : '本地统计' }}</span></div><div class="sc-num">{{ totalCreated }}<small> 件</small></div><div class="sc-label">累计生成作品</div><div class="sc-sub">近 7 天 {{ weekTotal }} 件 · 历史保留 {{ state.history.length }} 条</div></div>
        <div class="stat-card"><div class="sc-top"><span class="sc-icon warm"><ImageIcon :size="18" /></span></div><div class="sc-num">{{ state.usage.images }}<small> 张</small></div><div class="sc-label">已生成图片</div><div class="sc-sub">其中 {{ state.gallery.filter(g => g.kind !== 'video').length }} 件已进入素材库</div></div>
        <div class="stat-card"><div class="sc-top"><span class="sc-icon cool"><Film :size="18" /></span></div><div class="sc-num">{{ state.usage.videos }}<small> 段</small></div><div class="sc-label">已生成视频</div><div class="sc-sub">含 API 生成、分镜与画布视频</div></div>
        <div class="stat-card"><div class="sc-top"><span class="sc-icon green"><Database :size="18" /></span></div><div class="sc-num">{{ Object.keys(state.assets).length }}<small> 个</small></div><div class="sc-label">资产文件</div><div class="sc-sub">{{ state.server.db ? '服务端 SQLite + 磁盘持久化' : (storageEstimate ? `浏览器占用约 ${bytes(storageEstimate.usage)}` : '保存在 IndexedDB') }}</div></div>
      </div>

      <!-- 历史生成记录管理 -->
      <section class="history-card-sec">
        <div class="hist-head">
          <div class="card-title" style="margin: 0">
            <div>
              <h2><History :size="16" /> 历史生成记录 <span class="count">{{ filteredHistory.length }} / {{ state.history.length }}</span></h2>
              <p>管理全部历史生图与生视频记录，支持预览、复用、单条删除或一键清空</p>
            </div>
          </div>
          <div class="hist-controls">
            <div class="hist-search">
              <Search :size="13" />
              <input v-model="histSearch" placeholder="搜索提示词 / 模型…" />
            </div>
            <div class="hist-filter-group">
              <button class="chip" :class="{ active: histKind === 'all' }" @click="histKind = 'all'">全部</button>
              <button class="chip" :class="{ active: histKind === 'image' }" @click="histKind = 'image'">图片</button>
              <button class="chip" :class="{ active: histKind === 'video' }" @click="histKind = 'video'">视频</button>
            </div>
            <div v-if="confirmClearHist" class="clear-confirm">
              <button class="btn btn-sm danger-solid" @click="doClearAllHistory"><Trash2 :size="12" /> 确认清空</button>
              <button class="btn btn-sm" @click="confirmClearHist = false">取消</button>
            </div>
            <button v-else class="btn btn-sm danger-outline" :disabled="!state.history.length" @click="confirmClearHist = true">
              <Trash2 :size="13" /> 一键清空
            </button>
          </div>
        </div>

        <div v-if="!filteredHistory.length" class="mini-empty big">
          <History :size="22" />
          <strong>{{ state.history.length ? '没有匹配的历史记录' : '暂无历史生成记录' }}</strong>
          <span>{{ state.history.length ? '试试换个关键词或切换类型筛选。' : '在工作台、短剧工坊或无限画布生成的作品会自动记录在这里。' }}</span>
        </div>

        <template v-else>
          <div class="hist-list">
            <article v-for="item in shownHistory" :key="item.id" class="hist-item">
              <button class="hist-thumb" @click="openLightbox(item, filteredHistory)">
                <video v-if="item.kind === 'video'" :src="srcOf(item)" muted preload="metadata"></video>
                <img v-else :src="srcOf(item)" alt="" loading="lazy" />
                <span v-if="item.kind === 'video'" class="hist-play"><Play :size="13" fill="currentColor" /></span>
              </button>
              <div class="hist-info">
                <button class="hist-prompt" @click="openLightbox(item, filteredHistory)">{{ item.prompt || '（无提示词）' }}</button>
                <div class="hist-meta">
                  <span class="badge">{{ item.kind === 'video' ? '视频' : (item.mode === 'edit' ? '图生图' : '文生图') }}</span>
                  <span v-if="specText(item)" class="badge">{{ specText(item) }}</span>
                  <span v-if="item.elapsedMs" class="badge badge-elapsed">耗时 {{ formatElapsed(item.elapsedMs) }}</span>
                  <span class="hist-model">{{ item.model || '未知模型' }}</span>
                  <span class="hist-time">{{ fmtDateTime(item.createdAt) }}</span>
                </div>
              </div>
              <div class="hist-actions">
                <button class="icon-btn" title="全屏预览" @click="openLightbox(item, filteredHistory)"><Maximize2 :size="14" /></button>
                <button class="icon-btn" title="复用提示词" @click="reusePrompt(item)"><RotateCcw :size="14" /></button>
                <button class="icon-btn" title="下载" @click="downloadCurrent(srcOf(item), 'wanxiang-' + item.id)"><Download :size="14" /></button>
                <button class="icon-btn danger-ico" title="删除此条" @click="removeHistory(item)"><Trash2 :size="14" /></button>
              </div>
            </article>
          </div>
          <div v-if="shownHistory.length < filteredHistory.length" class="hist-more">
            <button class="btn btn-sm" @click="histLimit += 24">加载更多（剩余 {{ filteredHistory.length - shownHistory.length }} 条）</button>
          </div>
        </template>
      </section>

      <div class="usage-grid">
        <section class="chart-card">
          <div class="card-title"><div><h2><BarChart3 :size="16" /> 最近 7 天创作</h2><p>按生成日期统计图片与视频数量</p></div><span class="chart-total">共 {{ weekTotal }} 件</span></div>
          <div class="bar-chart">
            <div v-for="d in days" :key="d.key" class="bar-col">
              <div class="bar-value">{{ d.count || '' }}</div>
              <div class="bar-track"><div class="bar-fill" :style="{ height: Math.max(4, d.count / maxDay * 100) + '%' }" :class="{ zero: !d.count }"></div></div>
              <div class="bar-label">{{ d.label }}<small>{{ d.full }}</small></div>
            </div>
          </div>
          <div class="chart-foot"><span><i class="dot warm"></i> 每日生成数量</span><span>{{ state.server.db ? '同步保存至服务端 SQLite' : '保存在当前浏览器' }}</span></div>
        </section>

        <section class="share-card">
          <div class="card-title"><div><h2><PieChart :size="16" /> 作品构成</h2><p>图片与视频在历史记录中的占比</p></div></div>
          <div class="donut-wrap">
            <div class="donut" :style="{ background: `conic-gradient(#ff6a3d 0 ${typeShare.imgPct}%, #4e76d8 ${typeShare.imgPct}% 100%)` }"><div class="donut-hole"><strong>{{ state.history.length }}</strong><span>件作品</span></div></div>
            <div class="legend">
              <div><span class="lg-dot img"></span><div><strong>图片</strong><small>{{ typeShare.img }} 件</small></div><em>{{ typeShare.imgPct }}%</em></div>
              <div><span class="lg-dot vid"></span><div><strong>视频</strong><small>{{ typeShare.vid }} 件</small></div><em>{{ typeShare.vidPct }}%</em></div>
            </div>
          </div>
          <div class="share-note"><Layers :size="13" /> 素材库 {{ state.gallery.length }} 件 · 画布 {{ state.canvases.length }} 张</div>
        </section>
      </div>

      <div class="usage-grid lower">
        <section class="model-card">
          <div class="card-title"><div><h2><Sparkles :size="16" /> 模型使用分布</h2><p>按历史记录中使用的模型统计</p></div></div>
          <div v-if="!modelStats.length" class="mini-empty">还没有使用记录</div>
          <div v-else class="model-list">
            <div v-for="m in modelStats" :key="m.name" class="model-row">
              <div class="model-name">{{ m.name }}</div>
              <div class="model-track"><div class="model-fill" :style="{ width: m.pct + '%' }"></div></div>
              <div class="model-count">{{ m.count }}</div>
            </div>
          </div>
        </section>

        <section class="env-card">
          <div class="card-title"><div><h2><Server :size="16" /> 运行状态</h2><p>本地服务与本机工具</p></div></div>
          <div class="env-list">
            <div><span class="env-ico"><Activity :size="14" /></span><div><strong>本地 API 服务</strong><small>同源转发、文件上传与拼接</small></div><span class="env-state" :class="{ on: state.server.ok }"><i></i>{{ state.server.ok ? '在线' : '离线' }}</span></div>
            <div><span class="env-ico"><Film :size="14" /></span><div><strong>ffmpeg 视频拼接</strong><small>片段拼接为 H.264 + AAC 成片</small></div><span class="env-state" :class="{ on: state.server.ffmpeg }"><i></i>{{ state.server.ffmpeg ? '可用' : '未检测到' }}</span></div>
            <div><span class="env-ico"><HardDrive :size="14" /></span><div><strong>数据存储</strong><small>{{ state.server.db ? '服务端 SQLite + 磁盘持久化' : 'IndexedDB + localStorage' }}</small></div><span class="env-state on"><i></i>正常</span></div>
          </div>
        </section>
      </div>

      <section class="tasks-card">
        <div class="card-title"><div><h2><Clock3 :size="16" /> 本次会话任务 <span class="count">{{ state.tasks.length }}</span></h2><p>刷新页面后会清空，只保留历史记录中的成品</p></div></div>
        <div v-if="!state.tasks.length" class="mini-empty big"><Clock3 :size="22" /><strong>还没有运行过任务</strong><span>在工作台或画布中生成后，这里会显示每次运行的状态与耗时。</span></div>
        <div v-else class="task-list">
          <div v-for="t in state.tasks" :key="t.id" class="task-row">
            <span class="task-ico" :class="t.kind"><ImageIcon v-if="t.kind === 'image'" :size="15" /><Film v-else :size="15" /></span>
            <div class="task-main"><strong>{{ t.prompt }}</strong><small>{{ t.channelName }} · {{ t.model }} · {{ fmtTime(t.startedAt) }} 开始</small><p v-if="t.error" class="task-err">{{ t.error }}</p></div>
            <div class="task-right"><span class="badge" :class="t.status === 'done' ? 'badge-green' : t.status === 'failed' ? 'badge-red' : 'badge-accent'"><CheckCircle2 v-if="t.status === 'done'" :size="10" /><XCircle v-else-if="t.status === 'failed'" :size="10" /><Loader2 v-else :size="10" class="spin" /> {{ t.status === 'done' ? '已完成' : t.status === 'failed' ? '失败' : '运行中' }}</span><small v-if="t.finishedAt">{{ Math.max(1, Math.round((t.finishedAt - t.startedAt) / 1000)) }}s</small></div>
          </div>
        </div>
      </section>

      <section class="diag-card">
        <div class="diag-head"><div class="card-title" style="margin: 0"><div><h2><AlertTriangle :size="16" /> 失败请求诊断 <span class="count">{{ state.diagnostics.length }}</span></h2><p>记录失败请求的渠道、模型与错误摘要（最多 100 条），诊断中的密钥与内联图片不会保存</p></div></div><div class="diag-btns"><button class="btn btn-sm" :disabled="!state.diagnostics.length" @click="copyDiagnostics"><Check v-if="copied" :size="13" /><Copy v-else :size="13" /> {{ copied ? '已复制' : '复制全部' }}</button><button class="btn btn-sm" :disabled="!state.diagnostics.length" @click="state.diagnostics.splice(0)"><Trash2 :size="13" /> 清空</button></div></div>
        <div v-if="!state.diagnostics.length" class="mini-empty big success"><CheckCircle2 :size="22" /><strong>暂无失败请求</strong><span>如果遇到生成失败，错误摘要会自动出现在这里，便于排查渠道和模型配置。</span></div>
        <div v-else class="diag-list">
          <div v-for="d in state.diagnostics" :key="d.id" class="diag-row"><div class="diag-ico"><AlertTriangle :size="15" /></div><div class="diag-main"><div class="diag-title"><span class="badge">{{ d.kind === 'video' ? '视频' : '图像' }}</span><strong>{{ d.channel || '未知渠道' }}</strong><span>{{ d.model }}</span><time>{{ fmtDateTime(d.time) }}</time></div><p>{{ d.message }}</p></div></div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.usage { background: var(--bg); }
.usage-head-actions { display: flex; gap: 6px; flex-shrink: 0; }
.usage-body { flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch; padding: 0 24px 28px; display: flex; flex-direction: column; gap: 14px; }
.stat-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.stat-card { background: var(--panel); border: 1px solid var(--line); border-radius: 15px; padding: 15px 16px; box-shadow: var(--shadow-sm); position: relative; overflow: hidden; }
.stat-card.primary { background: linear-gradient(135deg, #24211d 0%, #15130f 100%); color: #fff; border-color: #24211d; }
.stat-card.primary::after { content: ''; position: absolute; right: -30px; top: -30px; width: 130px; height: 130px; border-radius: 50%; background: radial-gradient(circle, rgba(255,106,61,.38), transparent 70%); }
.sc-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; position: relative; z-index: 1; }
.sc-icon { width: 33px; height: 33px; border-radius: 10px; background: rgba(255,255,255,.13); color: #ffb496; display: grid; place-items: center; }
.sc-icon.warm { background: var(--accent-soft); color: var(--accent-deep); } .sc-icon.cool { background: rgba(61, 123, 255, .12); color: var(--blue); } .sc-icon.green { background: rgba(24, 160, 88, .12); color: var(--green); }
.sc-num { font-size: 28px; font-weight: 800; letter-spacing: -.04em; line-height: 1.1; position: relative; z-index: 1; }
.sc-num small { font-size: 12px; font-weight: 500; opacity: .5; letter-spacing: 0; }
.sc-label { font-size: 12px; font-weight: 600; margin-top: 4px; position: relative; z-index: 1; }
.sc-sub { font-size: 10px; color: var(--muted); margin-top: 4px; position: relative; z-index: 1; }
.stat-card.primary .sc-sub { color: rgba(255,255,255,.55); }
.usage-grid { display: grid; grid-template-columns: 1.5fr 1fr; gap: 13px; }
.usage-grid.lower { grid-template-columns: 1.3fr 1fr; }
.chart-card, .share-card, .model-card, .env-card, .tasks-card, .diag-card, .history-card-sec { background: var(--panel); border: 1px solid var(--line); border-radius: 15px; box-shadow: var(--shadow-sm); padding: 16px; }
.card-title { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 13px; }
.card-title h2 { margin: 0; font-size: 14px; font-weight: 800; display: flex; align-items: center; gap: 6px; }
.card-title p { margin: 4px 0 0; font-size: 10.5px; color: var(--muted); line-height: 1.5; }
.card-title .count { font-size: 10px; font-weight: 600; background: var(--panel-hover); color: var(--muted); border-radius: 99px; padding: 1px 7px; }

/* 历史生成记录 */
.hist-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.hist-controls { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.hist-search { display: flex; align-items: center; gap: 6px; height: 30px; padding: 0 9px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel-soft); color: var(--muted); width: 180px; }
.hist-search:focus-within { border-color: var(--accent-border); background: var(--panel); }
.hist-search input { border: 0; background: transparent; outline: none; width: 100%; font-size: 12px; color: var(--ink); }
.hist-filter-group { display: inline-flex; gap: 4px; }
.hist-filter-group .chip { height: 30px; padding: 0 9px; font-size: 11.5px; }
.clear-confirm { display: inline-flex; gap: 5px; }
.danger-outline { color: var(--red); border-color: rgba(229, 72, 77, .35); }
.danger-outline:hover:not(:disabled) { background: rgba(229, 72, 77, .1); border-color: var(--red); color: var(--red); }
.danger-solid { background: var(--red); color: #fff; border-color: var(--red); }
.danger-solid:hover { filter: brightness(1.06); color: #fff; background: var(--red); border-color: var(--red); }
.hist-list { display: flex; flex-direction: column; gap: 6px; max-height: 460px; overflow-y: auto; }
.hist-item { display: flex; align-items: center; gap: 11px; padding: 8px 9px; border-radius: 11px; border: 1px solid var(--line-soft); background: var(--panel-soft); transition: .15s; }
.hist-item:hover { border-color: var(--line-strong); background: var(--panel); }
.hist-thumb { width: 54px; height: 54px; border-radius: 9px; overflow: hidden; background: var(--panel-hover); flex-shrink: 0; position: relative; }
.hist-thumb img, .hist-thumb video { width: 100%; height: 100%; object-fit: cover; }
.hist-play { position: absolute; inset: 0; display: grid; place-items: center; background: rgba(0,0,0,.3); color: #fff; }
.hist-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.hist-prompt { font-size: 12.5px; color: var(--ink); text-align: left; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.hist-prompt:hover { color: var(--accent-deep); }
.hist-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 10.5px; color: var(--muted); }
.hist-model { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hist-time { color: var(--muted-2); font-variant-numeric: tabular-nums; }
.hist-actions { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
.hist-actions .icon-btn { width: 30px; height: 30px; }
.danger-ico:hover { color: var(--red); background: rgba(229, 72, 77, .12); }
.hist-more { display: flex; justify-content: center; margin-top: 12px; }

.chart-total { font-size: 11px; font-weight: 600; color: var(--accent-deep); background: var(--accent-soft); border-radius: 99px; padding: 3px 9px; white-space: nowrap; }
.bar-chart { height: 186px; display: flex; align-items: stretch; gap: 10px; padding: 5px 4px 0; }
.bar-col { flex: 1; display: flex; flex-direction: column; align-items: center; min-width: 0; }
.bar-value { height: 18px; font-size: 10px; font-weight: 700; color: var(--ink-2); }
.bar-track { flex: 1; width: 100%; max-width: 42px; display: flex; align-items: flex-end; justify-content: center; }
.bar-fill { width: 65%; border-radius: 7px 7px 4px 4px; background: linear-gradient(180deg, #ff8a55, #ff5b35); transition: height .45s cubic-bezier(.2,.8,.2,1); min-height: 4px; box-shadow: 0 4px 10px rgba(255,96,52,.18); }
.bar-fill.zero { background: var(--line); box-shadow: none; }
.bar-label { font-size: 10.5px; color: var(--ink-2); font-weight: 500; margin-top: 7px; text-align: center; }
.bar-label small { display: block; font-size: 9px; color: var(--muted-2); font-weight: 400; margin-top: 1px; }
.chart-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 11px; padding-top: 10px; border-top: 1px solid var(--line-soft); font-size: 10px; color: var(--muted-2); }
.chart-foot span { display: inline-flex; align-items: center; gap: 5px; }
.dot.warm { width: 7px; height: 7px; border-radius: 2px; background: #ff6a3d; display: inline-block; }
.donut-wrap { display: flex; align-items: center; gap: 20px; padding: 5px 0 8px; }
.donut { width: 126px; height: 126px; border-radius: 50%; display: grid; place-items: center; flex-shrink: 0; box-shadow: 0 8px 20px rgba(30,24,16,.1); }
.donut-hole { width: 88px; height: 88px; border-radius: 50%; background: var(--panel); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; }
.donut-hole strong { font-size: 22px; font-weight: 800; letter-spacing: -.03em; line-height: 1.1; }
.donut-hole span { font-size: 9.5px; color: var(--muted); }
.legend { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 11px; }
.legend > div { display: flex; align-items: center; gap: 8px; }
.lg-dot { width: 9px; height: 9px; border-radius: 3px; flex-shrink: 0; }
.lg-dot.img { background: #ff6a3d; } .lg-dot.vid { background: #4e76d8; }
.legend > div > div { flex: 1; display: flex; flex-direction: column; gap: 1px; }
.legend strong { font-size: 11.5px; }
.legend small { font-size: 10px; color: var(--muted); }
.legend em { font-style: normal; font-size: 12px; font-weight: 700; color: var(--ink-2); }
.share-note { display: flex; align-items: center; gap: 6px; font-size: 10.5px; color: var(--muted); padding-top: 10px; border-top: 1px solid var(--line-soft); }
.model-list { display: flex; flex-direction: column; gap: 10px; }
.model-row { display: grid; grid-template-columns: 150px 1fr 28px; align-items: center; gap: 9px; }
.model-name { font-size: 10.5px; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: var(--mono, monospace); }
.model-track { height: 7px; border-radius: 99px; background: var(--panel-hover); overflow: hidden; }
.model-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #ffc184, #ff7447); transition: width .4s; }
.model-count { font-size: 10.5px; color: var(--muted); text-align: right; font-variant-numeric: tabular-nums; }
.env-list { display: flex; flex-direction: column; }
.env-list > div { display: flex; align-items: center; gap: 9px; padding: 9px 0; border-top: 1px solid var(--line-soft); }
.env-list > div:first-child { border-top: 0; padding-top: 0; }
.env-ico { width: 29px; height: 29px; border-radius: 9px; background: var(--panel-soft); color: var(--muted); display: grid; place-items: center; flex-shrink: 0; }
.env-list > div > div { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.env-list strong { font-size: 11.5px; }
.env-list small { font-size: 9.5px; color: var(--muted-2); line-height: 1.4; }
.env-state { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: var(--muted-2); white-space: nowrap; flex-shrink: 0; }
.env-state i { width: 6px; height: 6px; border-radius: 50%; background: var(--muted-2); }
.env-state.on { color: var(--green); }
.env-state.on i { background: var(--green); box-shadow: 0 0 0 3px rgba(30,175,89,.15); }
.mini-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; padding: 26px 12px; color: var(--muted-2); font-size: 11px; text-align: center; }
.mini-empty.big { padding: 32px 16px; background: var(--panel-soft); border: 1px dashed var(--line-strong); border-radius: 12px; }
.mini-empty strong { font-size: 12px; color: var(--ink-2); }
.mini-empty.success svg { color: var(--green); }
.task-list, .diag-list { display: flex; flex-direction: column; gap: 5px; max-height: 330px; overflow-y: auto; }
.task-row { display: flex; align-items: flex-start; gap: 9px; padding: 8px 0; border-top: 1px solid var(--line-soft); }
.task-row:first-child { border-top: 0; padding-top: 0; }
.task-ico { width: 29px; height: 29px; border-radius: 9px; display: grid; place-items: center; flex-shrink: 0; }
.task-ico.image { background: var(--accent-soft); color: var(--accent-deep); } .task-ico.video { background: rgba(61, 123, 255, .12); color: var(--blue); }
.task-main { flex: 1; min-width: 0; }
.task-main strong { display: block; font-size: 11.5px; font-weight: 500; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.task-main small { display: block; font-size: 9.5px; color: var(--muted-2); margin-top: 2px; }
.task-err { margin: 4px 0 0; font-size: 10px; color: var(--red); line-height: 1.45; word-break: break-word; }
.task-right { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; flex-shrink: 0; }
.task-right small { font-size: 9px; color: var(--muted-2); }
.diag-card { padding: 16px; }
.diag-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.diag-btns { display: flex; gap: 5px; flex-shrink: 0; }
.diag-row { display: flex; gap: 9px; padding: 10px; background: rgba(229, 72, 77, .06); border: 1px solid rgba(229, 72, 77, .2); border-radius: 11px; margin-bottom: 6px; }
.diag-ico { color: var(--red); padding-top: 2px; }
.diag-main { flex: 1; min-width: 0; }
.diag-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 10.5px; }
.diag-title strong { font-size: 11.5px; }
.diag-title span { color: var(--muted); }
.diag-title time { margin-left: auto; color: var(--muted-2); font-size: 9.5px; }
.diag-main p { margin: 4px 0 0; font-size: 11px; color: var(--red); line-height: 1.55; word-break: break-word; }
.spin { animation: rot 1s linear infinite; }
.badge-elapsed { background: rgba(24, 160, 88, .12); color: #19824a; border-color: rgba(24, 160, 88, .28); font-variant-numeric: tabular-nums; }
@keyframes rot { to { transform: rotate(360deg); } }

@media (max-width: 1100px) {
  .stat-grid { grid-template-columns: 1fr 1fr; }
  .usage-grid, .usage-grid.lower { grid-template-columns: 1fr; }
}
@media (max-width: 680px) {
  .usage-body { padding: 0 12px calc(20px + env(safe-area-inset-bottom, 0px)); gap: 11px; }
  .stat-grid { grid-template-columns: 1fr 1fr; gap: 8px; }
  .stat-card { padding: 12px; }
  .sc-num { font-size: 22px; }
  .chart-card, .share-card, .model-card, .env-card, .tasks-card, .diag-card, .history-card-sec { padding: 13px; }
  .hist-controls { width: 100%; }
  .hist-search { flex: 1; min-width: 130px; width: auto; }
  .hist-item { flex-wrap: wrap; align-items: flex-start; gap: 9px; }
  .hist-actions { width: 100%; justify-content: flex-end; border-top: 1px solid var(--line-soft); padding-top: 6px; margin-top: 2px; }
  .model-row { grid-template-columns: 104px 1fr 24px; }
  .donut-wrap { gap: 14px; }
  .donut { width: 104px; height: 104px; } .donut-hole { width: 72px; height: 72px; }
  .bar-chart { gap: 6px; height: 156px; }
}
</style>
