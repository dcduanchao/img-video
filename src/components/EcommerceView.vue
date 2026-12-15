<script setup>
import { computed, reactive, ref } from 'vue'
import {
  ShoppingBag, Sparkles, Loader2, RefreshCw, Download, FileText, Trash2, Plus, Image as ImageIcon,
  Check, AlertCircle, Wand2, Layers, X, ArrowRight, PackageCheck, Copy, ChevronDown, Play, RotateCcw,
  Maximize2 as MaximizeIcon,
} from 'lucide-vue-next'
import {
  state, imageGroups, resolveChoice, uid, runImageGeneration, srcOf, openLightbox, toast,
  addHistoryToGallery, downloadCurrent, importImageFiles,
} from '../store.js'
import ModelPicker from './ModelPicker.vue'
import ReferenceUploader from './ReferenceUploader.vue'

const productName = ref('')
const productRefs = ref([])
const styleRefs = ref([])
const generating = ref(false)
const exporting = ref(false)
const planCreated = ref(false)
const busyCount = ref(0)
const results = ref([])
const ratioPresets = [
  { key: 'main', title: '主图', ratio: '1:1', prompt: '基于商品参考图，生成一张干净高级的电商主图：保持商品外观、颜色、材质与细节完全一致，纯白或浅米色背景，柔和棚拍光，主体居中，商业摄影质感，画面中不出现多余文字。' },
  { key: 'selling', title: '卖点图', ratio: '1:1', prompt: '基于商品参考图生成电商卖点信息图：商品主体与参考图完全一致，干净的浅色背景上以留白版式排布 3 个简洁卖点图标与短文案，信息层级清晰，商业设计感，中文文案简洁克制。' },
  { key: 'scene', title: '场景图', ratio: '4:3', prompt: '把参考图中的商品放入真实高级的生活场景中：保持商品外观、颜色、材质与细节完全一致，自然光从侧面进入，氛围安静有质感，浅景深，商业场景摄影。' },
  { key: 'detail', title: '细节图', ratio: '1:1', prompt: '基于商品参考图拍摄一张微距细节图：聚焦商品材质、纹理与工艺细节，保持颜色与设计一致，柔和侧光，浅景深，高级商业摄影质感。' },
  { key: 'compare', title: '对比图', ratio: '1:1', prompt: '基于商品参考图生成一张左右分栏对比卖点图：左侧为商品细节特写与简短卖点文案，右侧为商品完整外观，配色统一、版式干净、中文文案清晰，保持商品本身与参考图一致。' },
  { key: 'white', title: '白底图', ratio: '1:1', prompt: '生成一张标准电商平台白底图：纯白背景，商品完整居中，保留参考图中的版型、颜色、图案与材质，无杂物、无文字、无阴影干扰，清晰的商业棚拍质感。' },
]
const modelChoice = computed({
  get: () => resolveChoice(imageGroups.value, { channelId: state.settings.defaultImage.channelId, model: state.settings.defaultImage.model }, state.settings.defaultImage),
  set: (v) => { state.settings.defaultImage = { channelId: v.channelId, model: v.model } },
})
const doneCount = computed(() => results.value.filter((r) => r.status === 'done').length)
const errorCount = computed(() => results.value.filter((r) => r.status === 'error').length)
const totalRefs = computed(() => productRefs.value.length + styleRefs.value.length)

function createPlan(silent = false) {
  if (planCreated.value && results.value.length) return
  results.value = ratioPresets.map((p) => ({
    id: uid('eco'), key: p.key, title: p.title, ratio: p.ratio, prompt: p.prompt, status: 'idle', src: '', assetId: '', historyId: '', error: '',
    titleEdited: false,
  }))
  planCreated.value = true
  if (!silent) toast(`已生成 ${results.value.length} 张套图计划，可逐张调整提示词`, 'success')
}
function resetProduct() {
  productName.value = ''; productRefs.value = []; styleRefs.value = []; results.value = []; planCreated.value = false; results.value = []
  toast('已开始新商品', 'info', 1300)
}
function updateTitle(item) { item.title = item.title.trim() || '未命名' }

async function generateOne(item) {
  if (item.status === 'running') return
  item.status = 'running'; item.error = ''
  busyCount.value++
  try {
    const refs = [...productRefs.value, ...styleRefs.value]
    const prompt = `商品名称：${productName.value || '未命名商品'}。\n${item.prompt}${styleRefs.value.length ? '\n风格参考图仅用于参考光影、构图与氛围，不要改变商品主体。' : ''}`
    const [it] = await runImageGeneration({
      prompt, ratio: item.ratio, quality: '1k', count: 1, channelId: modelChoice.value.channelId, model: modelChoice.value.model,
      refs, mode: refs.length ? 'edit' : 'text', source: 'ecommerce', gallery: true,
    })
    item.status = 'done'; item.src = it.src; item.assetId = it.assetId; item.historyId = it.id; item.promptUsed = prompt; item.model = it.model
  } catch (e) {
    item.status = 'error'; item.error = String(e.message || e)
  } finally {
    busyCount.value = Math.max(0, busyCount.value - 1)
  }
}
async function generateAll() {
  if (generating.value) return
  if (!productRefs.value.length) { toast('请先上传至少 1 张商品主体图', 'info'); return }
  if (!productName.value.trim()) { toast('请填写商品名称', 'info'); return }
  if (!planCreated.value) createPlan(true)
  generating.value = true
  const started = Date.now()
  results.value.forEach((r) => { if (r.status === 'error') r.status = 'idle' })
  for (const item of results.value) {
    if (item.status === 'done') continue
    await generateOne(item)
  }
  generating.value = false
  const ok = results.value.filter((r) => r.status === 'done').length
  toast(`套图生成完成：${ok} / ${results.value.length} 张成功 · 用时 ${Math.max(1, Math.round((Date.now() - started) / 1000))}s`, ok === results.value.length ? 'success' : 'info', 3200)
}
async function generateSingle(item) {
  if (!productRefs.value.length) { toast('请先上传至少 1 张商品主体图', 'info'); return }
  if (!productName.value.trim()) { toast('请填写商品名称', 'info'); return }
  await generateOne(item)
}
function regenerateOne(item) { item.status = 'idle'; generateSingle(item) }
function copyPlan() {
  const text = results.value.map((r, i) => `${i + 1}. ${r.title}（${r.ratio}）\n${r.prompt}\n状态：${r.status === 'done' ? '已生成' : r.status === 'error' ? '失败' : '待生成'}`).join('\n\n')
  navigator.clipboard?.writeText(text).then(() => toast('套图清单已复制', 'info', 1500)).catch(() => toast('复制失败', 'error'))
}
function exportList() {
  const text = `商品：${productName.value}\n套图数量：${results.value.length}\n完成：${doneCount.value} / ${results.value.length}\n\n` + results.value.map((r, i) => `【${i + 1}. ${r.title}】${r.ratio}\n提示词：${r.prompt}\n模型：${r.model || modelChoice.value.model}\n状态：${r.status === 'done' ? '已完成' : r.status === 'error' ? `失败：${r.error}` : '待生成'}\n`).join('\n')
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `套图清单-${productName.value || '商品'}.txt`; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1200)
  toast('套图清单已导出')
}
const statusText = (s) => s === 'done' ? '已完成' : s === 'running' ? '生成中…' : s === 'error' ? '失败' : '待生成'
function openImage(item) {
  openLightbox({ kind: 'image', src: item.src, assetId: item.assetId, prompt: item.promptUsed || item.prompt, model: item.model, channelName: '电商套图', ratio: item.ratio, width: 0, height: 0, id: item.historyId || item.id })
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('提示词已复制', 'info', 1300) } catch { toast('复制失败', 'error') }
}
</script>

<template>
  <div class="eco page">
    <div class="page-head">
      <div>
        <h1 class="page-title">电商套图 <span class="badge badge-accent" style="vertical-align: middle; margin-left: 6px">Beta</span></h1>
        <p class="page-sub">从商品主体出发，一次规划主图、卖点图、场景图、细节图等成套素材。保持商品外观一致，逐张可控。</p>
      </div>
      <div class="head-steps"><span :class="{ on: productRefs.length }"><i>1</i> 商品图</span><em></em><span :class="{ on: planCreated }"><i>2</i> 套图计划</span><em></em><span :class="{ on: doneCount === results.length && doneCount > 0 }"><i>3</i> 批量生成</span></div>
    </div>

    <div class="eco-layout">
      <aside class="eco-left">
        <div class="eco-scroll">
          <div class="eco-card">
            <div class="eco-card-head"><div><h3>商品主体图 <span class="req">必选</span></h3><p>上传商品正面、侧面或细节图，最多 4 张</p></div><span class="counter">{{ productRefs.length }}/4</span></div>
            <ReferenceUploader v-model="productRefs" :max="4" title="" hint="建议上传清晰、无遮挡的商品图；多张会作为一致性参考。" />
          </div>

          <div class="eco-card">
            <div class="eco-card-head"><div><h3>风格参考图 <span class="optional">可选</span></h3><p>只参考光影、构图、氛围，不替换商品主体</p></div><span class="counter">{{ styleRefs.length }}/1</span></div>
            <ReferenceUploader v-model="styleRefs" :max="1" title="" compact hint="上传一张喜欢的风格参考图" />
          </div>

          <div class="eco-card">
            <div class="eco-card-head"><div><h3>商品名称 <span class="req">必填</span></h3></div></div>
            <input v-model="productName" class="input" placeholder="例如：小米 17 手机壳 / 极简无线耳机" maxlength="60" />
            <div class="name-hint"><Sparkles :size="12" /> 名称会写入每张图的提示词，帮助模型理解商品定位。</div>
          </div>

          <div class="eco-card">
            <div class="eco-card-head"><div><h3>生成模型</h3><p>整套素材使用同一个模型，保持风格统一</p></div></div>
            <ModelPicker v-model="modelChoice" :groups="imageGroups" />
          </div>

          <div class="eco-plan-note">
            <Layers :size="15" />
            <div><strong>将生成 {{ results.length || 6 }} 张套图</strong><span>主图 / 卖点图 / 场景图 / 细节图 / 对比图 / 白底图。生成前可逐张修改提示词。</span></div>
          </div>
        </div>
        <div class="eco-left-bottom">
          <button class="eco-outline-btn" @click="styleRefs = productRefs.slice(0, 1); createPlan()"><Layers :size="14" /> 生成套图预览</button>
          <button class="eco-main-btn" :disabled="generating || !productRefs.length" @click="generateAll">
            <Loader2 v-if="generating" :size="16" class="spin" /><Sparkles v-else :size="15" />
            {{ generating ? `正在生成 ${doneCount}/${results.length}…` : (doneCount === results.length && doneCount ? '重新生成全部套图' : '生成全部套图') }}
          </button>
        </div>
      </aside>

      <main class="eco-main">
        <div class="eco-stage-head">
          <div>
            <h2>套图结果 <span class="stage-sub">{{ productName || '新商品' }} · {{ doneCount }}/{{ results.length }} 已完成</span></h2>
            <p>每张图都会进入素材库与历史记录，可继续作为其他图的风格或一致性参考。</p>
          </div>
          <div class="stage-actions">
            <button class="btn btn-sm" :disabled="!results.length" @click="exportList"><Download :size="13" /> 导出清单</button>
            <button class="btn btn-sm" :disabled="!results.length" @click="copyPlan"><Copy :size="13" /> 复制提示词</button>
            <button class="btn btn-sm" @click="resetProduct"><Plus :size="13" /> 新商品</button>
          </div>
        </div>

        <div v-if="!results.length" class="eco-empty">
          <div class="eco-empty-art"><ShoppingBag :size="34" /></div>
          <h3>准备生成一套会讲故事的商品图</h3>
          <p>先在左侧上传商品图并填写名称，再点「生成套图预览」。你可以逐张调整提示词，确认后再一次性批量生成。</p>
          <div class="eco-preview-steps">
            <div><span>01</span><strong>上传商品图</strong><small>保持商品外观一致</small></div>
            <div><span>02</span><strong>预览套图计划</strong><small>6 个用途各一张</small></div>
            <div><span>03</span><strong>一键批量生成</strong><small>自动存入素材库</small></div>
          </div>
          <button class="btn btn-dark" @click="createPlan()"><Wand2 :size="14" /> 生成套图计划</button>
        </div>

        <template v-else>
          <div class="eco-progress-bar"><div class="eco-progress-fill" :style="{ width: (doneCount / results.length * 100) + '%' }"></div></div>
          <div class="eco-grid">
            <article v-for="(item, idx) in results" :key="item.id" class="eco-item" :class="item.status">
              <div class="eco-item-head">
                <div class="eco-item-title"><span class="eco-num">{{ String(idx + 1).padStart(2, '0') }}</span><input v-model="item.title" class="title-input" @blur="updateTitle(item)" /><span class="badge">{{ item.ratio }}</span></div>
                <div class="eco-item-status">
                  <span v-if="item.status === 'done'" class="badge badge-green"><Check :size="10" /> 已完成</span>
                  <span v-else-if="item.status === 'running'" class="badge badge-accent"><Loader2 :size="10" class="spin" /> 生成中…</span>
                  <span v-else-if="item.status === 'error'" class="badge badge-red"><AlertCircle :size="10" /> 失败</span>
                  <span v-else class="badge">待生成</span>
                  <button class="icon-btn" title="重新生成" :disabled="generating || item.status === 'running'" @click="regenerateOne(item)"><RefreshCw :size="14" /></button>
                </div>
              </div>
              <div class="eco-art" :class="{ done: item.status === 'done', running: item.status === 'running' }" @click="item.status === 'done' && openImage(item)">
                <template v-if="item.status === 'done'">
                  <img :src="srcOf(item)" alt="" />
                  <div class="eco-art-hover"><span><ImageIcon :size="14" /> 点击查看大图</span></div>
                </template>
                <div v-else-if="item.status === 'running'" class="eco-art-wait"><Loader2 :size="26" class="spin" /><strong>正在生成{{ item.title }}…</strong><span>保持商品外观并渲染尺寸 {{ item.ratio }}</span><div class="mini-shimmer"></div></div>
                <div v-else-if="item.status === 'error'" class="eco-art-error"><AlertCircle :size="24" /><strong>{{ item.title }}生成失败</strong><span>{{ item.error }}</span><button class="btn btn-sm" @click.stop="generateSingle(item)">重试</button></div>
                <div v-else class="eco-art-idle"><div class="art-placeholder"><ImageIcon :size="26" /><span>{{ item.title }} · {{ item.ratio }}</span></div><div class="placeholder-lines"><i></i><i></i></div></div>
              </div>
              <div v-if="item.status !== 'error'" class="eco-prompt-box">
                <div class="eco-prompt-label"><span>提示词 <button class="reset-link" @click="item.prompt = ratioPresets.find(p => p.key === item.key)?.prompt || item.prompt">恢复默认</button></span></div>
                <textarea v-model="item.prompt" class="eco-prompt" rows="3" :disabled="item.status === 'running'"></textarea>
              </div>
              <div class="eco-item-foot">
                <template v-if="item.status === 'done'">
                  <div class="eco-done-actions"><button @click="openImage(item)"><MaximizeIcon :size="12" /> 查看</button><button @click="downloadCurrent(srcOf(item), 'ecommerce-' + item.title)"><Download :size="12" /> 下载</button><button @click="copyText(item.prompt)"><Copy :size="12" /> 复制提示词</button></div>
                    <button class="btn btn-sm" @click="generateSingle(item)" :disabled="generating"><RefreshCw :size="12" /> 重生成</button>
                </template>
                <template v-else>
                  <span class="muted small">{{ item.status === 'running' ? '生成中，请稍候…' : (item.status === 'error' ? '调整后重新生成' : '确认提示词后开始生成') }}</span>
                  <button v-if="item.status === 'idle' || item.status === 'error'" class="btn btn-sm btn-dark" :disabled="generating || busyCount > 0" @click="generateSingle(item)"><Play :size="12" fill="currentColor" /> 生成这张</button>
                </template>
              </div>
            </article>
          </div>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.eco { background: #f7f6f3; }
.page-head { align-items: center; }
.head-steps { display: flex; align-items: center; gap: 7px; background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 7px 10px; flex-shrink: 0; box-shadow: var(--shadow-sm); }
.head-steps span { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--muted); white-space: nowrap; }
.head-steps i { width: 17px; height: 17px; border-radius: 50%; background: #f0ece6; color: var(--muted); font-style: normal; font-size: 9px; font-weight: 700; display: grid; place-items: center; }
.head-steps span.on { color: var(--ink); font-weight: 600; }
.head-steps span.on i { background: var(--ink); color: #fff; }
.head-steps em { width: 14px; height: 1px; background: #ddd7ce; }
.eco-layout { flex: 1; min-height: 0; display: flex; gap: 16px; padding: 2px 24px 22px; overflow: hidden; }
.eco-left { width: 318px; flex-shrink: 0; display: flex; flex-direction: column; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); overflow: hidden; }
.eco-scroll { flex: 1; overflow-y: auto; padding: 13px; display: flex; flex-direction: column; gap: 11px; }
.eco-card { border: 1px solid #efebe5; border-radius: 12px; padding: 12px; background: #fff; }
.eco-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 9px; }
.eco-card-head h3 { margin: 0; font-size: 12.5px; font-weight: 700; display: flex; align-items: center; gap: 5px; }
.eco-card-head p { margin: 3px 0 0; font-size: 10.5px; color: var(--muted); line-height: 1.5; }
.req { font-size: 9px; font-weight: 600; color: #c95732; background: #fff0e8; border-radius: 4px; padding: 1px 5px; }
.optional { font-size: 9px; font-weight: 600; color: var(--muted); background: #f3f0eb; border-radius: 4px; padding: 1px 5px; }
.counter { font-size: 10.5px; color: var(--muted-2); background: #f7f4ef; border-radius: 6px; padding: 2px 7px; flex-shrink: 0; }
.sample-btn { margin-top: 8px; width: 100%; height: 31px; border: 1px dashed #d8d1c7; border-radius: 9px; display: flex; align-items: center; justify-content: center; gap: 5px; font-size: 10.5px; color: var(--muted); transition: .15s; }
.sample-btn:hover { border-color: #ffb89f; color: var(--accent-deep); background: #fff7f3; }
.name-hint { display: flex; gap: 5px; align-items: center; margin-top: 7px; font-size: 10px; color: var(--muted-2); line-height: 1.5; }
.eco-plan-note { display: flex; gap: 8px; padding: 10px 11px; border-radius: 11px; background: #fff8f3; border: 1px solid #ffe4d6; color: #a75b3e; }
.eco-plan-note strong { display: block; font-size: 11.5px; }
.eco-plan-note span { font-size: 10.5px; line-height: 1.55; }
.eco-left-bottom { padding: 10px 13px 13px; border-top: 1px solid #f2efea; display: flex; flex-direction: column; gap: 7px; flex-shrink: 0; }
.eco-outline-btn { width: 100%; height: 35px; border: 1px solid var(--line); border-radius: 10px; display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 12px; font-weight: 600; color: var(--ink-2); background: #fff; }
.eco-outline-btn:hover { background: #faf8f5; }
.eco-main-btn { width: 100%; height: 41px; border-radius: 11px; background: #171614; color: #fff; font-weight: 600; font-size: 13px; display: flex; align-items: center; justify-content: center; gap: 6px; box-shadow: 0 6px 16px rgba(20,18,15,.18); }
.eco-main-btn:hover:not(:disabled) { background: #2a2824; }
.eco-main-btn:disabled { opacity: .55; }
.eco-main { flex: 1; min-width: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); overflow-y: auto; padding: 18px 20px 24px; }
.eco-stage-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.eco-stage-head h2 { margin: 0; font-size: 17px; font-weight: 800; letter-spacing: -.02em; }
.stage-sub { font-size: 11px; color: var(--muted); font-weight: 500; margin-left: 7px; }
.eco-stage-head p { margin: 4px 0 0; font-size: 11px; color: var(--muted); }
.stage-actions { display: flex; gap: 5px; }
.eco-progress-bar { height: 4px; border-radius: 99px; background: #f1ede6; overflow: hidden; margin-bottom: 15px; }
.eco-progress-fill { height: 100%; background: linear-gradient(90deg, #ffb24a, #ff6a3d); transition: width .4s; }
.eco-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 42px 20px 20px; }
.eco-empty-art { width: 76px; height: 76px; border-radius: 23px; background: linear-gradient(135deg, #fff1e5, #ffe2d2); color: var(--accent-deep); display: grid; place-items: center; margin-bottom: 13px; }
.eco-empty h3 { margin: 0; font-size: 18px; font-weight: 800; letter-spacing: -.02em; }
.eco-empty > p { margin: 7px auto 17px; font-size: 12px; color: var(--muted); line-height: 1.7; max-width: 430px; }
.eco-preview-steps { display: flex; gap: 10px; margin-bottom: 18px; flex-wrap: wrap; justify-content: center; }
.eco-preview-steps > div { width: 140px; background: #fbf9f6; border: 1px solid #f0ece5; border-radius: 12px; padding: 12px; text-align: left; display: flex; flex-direction: column; gap: 3px; }
.eco-preview-steps span { font-size: 9px; font-weight: 800; color: var(--accent-deep); letter-spacing: .05em; }
.eco-preview-steps strong { font-size: 12px; }
.eco-preview-steps small { font-size: 10px; color: var(--muted); }
.eco-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.eco-item { border: 1px solid var(--line); border-radius: 14px; overflow: hidden; background: #fff; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; min-width: 0; transition: .18s; }
.eco-item.done { border-color: #e1ddd5; }
.eco-item.running { border-color: #ffc8af; }
.eco-item.error { border-color: #f2ced0; }
.eco-item-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 11px 8px; }
.eco-item-title { display: flex; align-items: center; gap: 6px; min-width: 0; }
.eco-num { font-size: 9px; font-weight: 800; color: var(--accent-deep); letter-spacing: .03em; }
.title-input { border: 1px solid transparent; background: transparent; font-size: 13px; font-weight: 700; color: var(--ink); width: 82px; min-width: 0; border-radius: 6px; padding: 2px 4px; outline: none; }
.title-input:hover, .title-input:focus { border-color: var(--line); background: #fbfaf8; }
.eco-item-status { display: flex; align-items: center; gap: 3px; flex-shrink: 0; }
.eco-item-status .icon-btn { width: 27px; height: 27px; }
.eco-art { position: relative; aspect-ratio: 1 / 1; background: #f2eee8; overflow: hidden; }
.eco-item:nth-child(2) .eco-art, .eco-item:nth-child(3) .eco-art { aspect-ratio: 1.12 / 1; }
.eco-art img { width: 100%; height: 100%; object-fit: cover; display: block; cursor: zoom-in; transition: transform .4s; }
.eco-art:hover img { transform: scale(1.025); }
.eco-art-hover { position: absolute; inset: 0; background: rgba(20,16,12,.2); display: flex; align-items: flex-end; justify-content: center; padding: 12px; opacity: 0; transition: .2s; }
.eco-art:hover .eco-art-hover { opacity: 1; }
.eco-art-hover span { background: rgba(255,255,255,.93); color: var(--ink); border-radius: 99px; font-size: 10.5px; font-weight: 600; padding: 5px 11px; display: inline-flex; align-items: center; gap: 5px; }
.eco-art-idle { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 11px; background: linear-gradient(150deg, #f7f4ef, #efeae3); }
.art-placeholder { display: flex; flex-direction: column; align-items: center; gap: 5px; color: #aea699; font-size: 10.5px; }
.placeholder-lines { display: flex; flex-direction: column; align-items: center; gap: 5px; }
.placeholder-lines i { height: 5px; border-radius: 5px; background: #e7e1d8; display: block; }
.placeholder-lines i:first-child { width: 120px; } .placeholder-lines i:last-child { width: 78px; }
.eco-art-wait { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; color: #a2674d; background: linear-gradient(150deg, #fff8f3, #f9eee4); overflow: hidden; }
.eco-art-wait strong { font-size: 12.5px; }
.eco-art-wait span { font-size: 10.5px; color: #b08a77; }
.mini-shimmer { position: absolute; inset: 0; background: linear-gradient(100deg, transparent 25%, rgba(255,255,255,.55) 50%, transparent 75%); transform: translateX(-100%); animation: shrink 1.6s infinite; }
@keyframes shrink { to { transform: translateX(100%); } }
.eco-art-error { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 20px; color: #b43c40; background: #fdf3f3; text-align: center; }
.eco-art-error strong { font-size: 12.5px; }
.eco-art-error span { font-size: 10.5px; opacity: .8; line-height: 1.5; max-width: 280px; }
.eco-prompt-box { padding: 9px 11px 2px; }
.eco-prompt-label { display: flex; justify-content: space-between; font-size: 10px; color: var(--muted-2); margin-bottom: 4px; }
.reset-link { font-size: 10px; color: var(--muted); margin-left: 5px; }
.reset-link:hover { color: var(--accent-deep); }
.eco-prompt { width: 100%; border: 1px solid #efebe5; border-radius: 8px; background: #fbfaf8; font-size: 10.5px; line-height: 1.6; color: var(--ink-2); padding: 7px 8px; resize: vertical; outline: none; min-height: 58px; }
.eco-prompt:focus { border-color: #ffbfa5; background: #fff; }
.eco-item-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 11px 10px; }
.eco-done-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.eco-done-actions button { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; color: var(--muted); }
.eco-done-actions button:hover { color: var(--ink); }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
@media (max-width: 1120px) { .head-steps { display: none; } .eco-grid { gap: 10px; } }
@media (max-width: 980px) {
  .eco-layout { padding: 0 14px 18px; flex-direction: column; overflow-y: auto; }
  .eco-left { width: 100%; flex: none; }
  .eco-main { overflow: visible; flex: none; }
}
@media (max-width: 700px) { .eco-grid { grid-template-columns: 1fr; } }
</style>
