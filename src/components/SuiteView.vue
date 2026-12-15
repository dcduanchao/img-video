<script setup>
import { computed, reactive, ref, watch, onMounted } from 'vue'
import {
  Flame, ShoppingBag, LayoutTemplate, Upload, Sparkles, Loader2, Wand2, Copy, Check, Image as ImageIcon,
  RefreshCw, Download, FolderPlus, Play, FileText, Hash, Target, Users, AlertCircle, X, Plus,
  Trash2, Layers, ChevronRight, RotateCcw, Lightbulb, Megaphone, Star, Diamond,
} from 'lucide-vue-next'
import {
  state, imageGroups, resolveChoice, srcOf, importImageFiles, runImageGeneration, openLightbox, toast,
  downloadCurrent, addHistoryToGallery,
} from '../store.js'
import ModelPicker from './ModelPicker.vue'
import ReferenceUploader from './ReferenceUploader.vue'

const tabs = [
  { id: 'replica', label: '爆款复刻', icon: Flame, desc: '拆解爆款图文的结构、节奏与视觉语言，生成可复用的创作方案。' },
  { id: 'sales', label: '带货图文', icon: ShoppingBag, desc: '从商品卖点出发，生成封面、场景图与种草文案。' },
  { id: 'aplus', label: 'A+ 详情页', icon: LayoutTemplate, desc: '生成品牌故事、核心卖点、参数对比、场景与保障模块的详情页。' },
]
const tab = computed({
  get: () => state.suiteTab || 'replica',
  set: (v) => { state.suiteTab = v; plan.value = null },
})
const currentTab = computed(() => tabs.find((t) => t.id === tab.value) || tabs[0])

const title = ref('')
const platform = ref('小红书')
const tone = ref('真实分享')
const sellingPoints = ref('')
const audience = ref('')
const extra = ref('')
const refs = ref([])
const ratio = ref('3:4')
const modelChoice = computed({
  get: () => resolveChoice(imageGroups.value, { channelId: state.settings.defaultImage.channelId, model: state.settings.defaultImage.model }, state.settings.defaultImage),
  set: (v) => { state.settings.defaultImage = { channelId: v.channelId, model: v.model } },
})
const generating = ref(false)
const planning = ref(false)
const plan = ref(null) // { title, hook, caption, tags, sections:[{id, title, heading, body, prompt, ratio, status, src, assetId, error}] }
const error = ref('')
const activeSection = ref('')
const newTag = ref('')
const platformsByTab = computed(() => tab.value === 'replica' ? ['小红书', '抖音', '公众号', 'Instagram'] : tab.value === 'sales' ? ['小红书', '抖音带货', '淘宝逛逛', '朋友圈'] : ['淘宝 / 天猫', '京东', '抖音商城', '独立站'])
const tonesByTab = computed(() => tab.value === 'replica' ? ['真实分享', '高级感', '专业测评', '情绪共鸣', '干货教程'] : tab.value === 'sales' ? ['真诚种草', '专业讲解', '生活场景', '高性价比', '礼物推荐'] : ['品牌质感', '科技专业', '温暖生活方式', '极简设计', '高端礼赠'])
watch(title, () => { plan.value = null })
watch(tab, () => {
  platform.value = platformsByTab.value[0] || ''
  tone.value = tonesByTab.value[0] || ''
}, { immediate: false })
watch(platform, () => { plan.value = null })
watch(tone, () => { plan.value = null })
watch([refs, sellingPoints, audience, extra], () => { plan.value = null }, { deep: true })

const statusText = (s) => s === 'done' ? '已完成' : s === 'running' ? '生成中…' : s === 'error' ? '失败' : '待生成'
const doneCount = computed(() => (plan.value?.sections || []).filter((s) => s.status === 'done').length)
const canBuild = computed(() => {
  if (tab.value === 'replica') return refs.value.length > 0 && title.value.trim()
  if (tab.value === 'sales') return title.value.trim() && sellingPoints.value.trim()
  return title.value.trim()
})

function buildPlan() {
  if (!canBuild.value) {
    if (tab.value === 'replica' && !refs.value.length) { error.value = '请上传至少 1 张爆款参考图'; toast(error.value, 'info'); return }
    if (!title.value.trim()) { error.value = tab.value === 'replica' ? '请填写参考作品的标题或主题' : '请填写商品名称 / 主题'; toast(error.value, 'info'); return }
    if (tab.value === 'sales' && !sellingPoints.value.trim()) { error.value = '请至少写下 1 个商品卖点'; toast(error.value, 'info'); return }
  }
  error.value = ''; planning.value = true
  setTimeout(() => {
    const t = title.value.trim()
    const pts = sellingPoints.value.split(/[\n,，;；]+/).map((s) => s.trim()).filter(Boolean)
    let sections = []
    if (tab.value === 'replica') {
      sections = [
        { id: 'cover', kind: '封面', title: '封面图', heading: `${t}｜第一次看到就想点开`, body: `参考原图的构图、光线与情绪，替换成「${t}」的主体与场景，保留高点击率的视觉钩子。`, prompt: `复刻参考图的封面构图、色彩氛围与光影语言，但替换为「${t}」的主题内容。${tone.value}风格，适配${platform.value}封面，画面有明确视觉焦点，主体突出，留白干净，高完播率的封面构图，${ratio.value} 画幅，不直接照抄原图文字与品牌元素。`, ratio: ratio.value },
        { id: 'scene', kind: '内容图', title: '场景代入', heading: '把读者放进真实场景', body: '用生活化场景承载内容，降低广告感，增强可信度。', prompt: `为「${t}」生成一张${platform.value}${tone.value}风格的生活场景配图：真实使用场景，自然光，镜头略有呼吸感，不要过度摆拍，${ratio.value} 画幅，画面干净，不添加文字水印。`, ratio: ratio.value },
        { id: 'detail', kind: '内容图', title: '细节种草', heading: '用一个细节建立信任', body: '放大材质、做工或关键使用瞬间，让卖点可被看见。', prompt: `为「${t}」生成一张细节特写配图：突出材质与工艺细节，浅景深，柔和侧光，${tone.value}的视觉调性，商业摄影质感，${ratio.value} 画幅，不要添加文字。`, ratio: ratio.value },
        { id: 'cta', kind: '结尾图', title: '行动引导', heading: '给读者一个收藏 / 评论的理由', body: '总结核心价值，用一句自然的行动引导结尾。', prompt: `为「${t}」生成一张总结页配图：画面留出文字版式空间，简洁高级，氛围延续前几张图，视觉上有收束感，${ratio.value} 画幅，不直接绘制大段文字。`, ratio: ratio.value },
      ]
    } else if (tab.value === 'sales') {
      sections = [
        { id: 'cover', kind: '封面', title: '种草封面', heading: `${pts[0] || t}，一眼就想了解`, body: '封面只讲一个最有力的利益点，主体占画面 60% 以上。', prompt: `为商品「${t}」生成一张${platform.value}带货封面图，核心卖点：${pts[0] || '高品质'}。保持商品外观、颜色、材质与结构一致，真实可感的使用场景，${tone.value}风格，画面明亮干净，主体清晰，${ratio.value} 画幅。`, ratio: ratio.value },
        { id: 'scene', kind: '场景图', title: '使用场景', heading: '让卖点发生在生活里', body: (pts[1] || '突出使用体验') + '，用真实场景带来代入感。', prompt: `把商品「${t}」放进真实生活场景，体现卖点：${pts.slice(0, 3).join('、') || '品质与实用性'}；商品保持与参考图一致，自然光，真实抓拍感，${tone.value}，${ratio.value} 画幅。`, ratio: ratio.value },
        { id: 'compare', kind: '卖点图', title: '对比与信任', heading: '把优势摆在一起看', body: '用对比、细节或数据可视化降低决策成本。', prompt: `为商品「${t}」生成一张卖点对比图：以干净的信息版式展示 ${pts.slice(0, 3).join(' / ') || '核心优势'}，不直接生成乱码文字，以图标、色块与商品主体表达信息层级，${tone.value}风格，${ratio.value} 画幅。`, ratio: ratio.value },
      ]
    } else {
      sections = [
        { id: 'brand', kind: '品牌故事', title: '品牌故事', heading: '为什么是这件商品', body: '用品牌理念或产品初心开场，建立情绪连接。', prompt: `为「${t}」生成 A+ 详情页品牌故事配图：品牌理念与产品初心，画面有电影感与留白，质感高级，${tone.value}，16:9 横版。`, ratio: '16:9' },
        { id: 'hero', kind: '主视觉', title: '主视觉海报', heading: '核心价值的第一次亮相', body: (pts[0] || '核心卖点') + '，用一张主视觉传达产品定位。', prompt: `为商品「${t}」生成 A+ 详情页主视觉海报：突出 ${pts[0] || '核心价值'}，保持商品外观一致，高级商业棚拍，留出版式空间，${tone.value}，16:9 横版。`, ratio: '16:9' },
        { id: 'points', kind: '核心卖点', title: '核心卖点拆解', heading: '三个理由，让人放心选择', body: pts.slice(0, 3).join(' / ') || '材质、功能与体验。', prompt: `为商品「${t}」生成卖点展示页：以实物细节、图标与色块呈现 ${pts.slice(0, 3).join(' / ') || '核心卖点'}，版式干净，信息清楚，${tone.value}，16:9 横版。`, ratio: '16:9' },
        { id: 'scene', kind: '场景展示', title: '使用场景', heading: '它在你的生活里是什么样', body: '通过真实场景让用户想象拥有后的体验。', prompt: `为商品「${t}」生成 A+ 详情页使用场景图：真实生活场景，自然光，人物与商品自然互动，真实抓拍质感，${tone.value}，16:9 横版。`, ratio: '16:9' },
        { id: 'service', kind: '保障模块', title: '参数与保障', heading: '把最后的顾虑也照顾到', body: '用简洁的参数要点与售后承诺完成收尾。', prompt: `为商品「${t}」生成 A+ 详情页收尾画面：干净的版式空间与产品全家福，表现专业、可靠、值得信赖的氛围，${tone.value}，16:9 横版，不直接生成文字。`, ratio: '16:9' },
      ]
    }
    sections = sections.map((s) => ({ ...s, id: `${s.id}_${Date.now()}`, status: 'idle', src: '', assetId: '', error: '', historyId: '' }))
    const caption = tab.value === 'aplus'
      ? `${t}｜A+ 详情页结构\n1. 品牌故事：${tone.value}开场，建立信任\n2. 核心卖点：${pts.slice(0, 3).join(' / ') || '从材质、功能与体验三方面展开'}\n3. 场景展示：让用户想象使用后的感受\n4. 参数与保障：把最后的顾虑讲清楚`
      : `${t}\n${tab.value === 'replica' ? '把参考图的节奏拆开，再长出自己的内容：' : '不是硬广，是把好东西讲清楚：'}\n${pts.slice(0, 3).map((p, i) => `${i + 1}. ${p}`).join('\n') || `1. ${tone.value}的真实体验\n2. 一个让人记住的细节\n3. 一个自然的行动理由`}\n${audience.value.trim() ? `写给：${audience.value.trim()}` : ''}\n${extra.value.trim() ? `补充：${extra.value.trim()}` : ''}`
    plan.value = {
      title: t, platform: platform.value, tone: tone.value, kind: tab.value, caption, captionEdited: false,
      tags: ['#' + tone.value, '#' + platform.value.replace(/\s|\//g, ''), '#' + t.replace(/\s/g, ''), '#内容创作', tab.value === 'sales' ? '#好物分享' : tab.value === 'replica' ? '#爆款拆解' : '#详情页设计'],
      sections, coverRatio: tab.value === 'aplus' ? '16:9' : ratio.value,
    }
    activeSection.value = sections[0].id
    planning.value = false
    toast(`方案已生成：${sections.length} 个视觉模块 + 文案`, 'success')
  }, 420)
}
function sectionsPromptText(s) { return s.prompt }

async function generateSection(section) {
  if (!plan.value || section.status === 'running') return
  if (tab.value === 'replica' && !refs.value.length) { toast('爆款复刻需要至少 1 张参考图', 'info'); return }
  section.status = 'running'; section.error = ''
  try {
    const [item] = await runImageGeneration({
      prompt: section.prompt, ratio: section.ratio || plan.value.coverRatio, quality: '1k', count: 1, channelId: modelChoice.value.channelId, model: modelChoice.value.model,
      refs: [...refs.value], mode: refs.value.length ? 'edit' : 'text', source: 'suite', gallery: true,
    })
    section.status = 'done'; section.src = item.src; section.assetId = item.assetId; section.historyId = item.id
  } catch (e) { section.status = 'error'; section.error = String(e.message || e) }
}
async function generateAll() {
  if (!plan.value || generating.value) return
  generating.value = true
  for (const s of plan.value.sections) {
    if (s.status === 'done') continue
    if (s.status === 'error') s.status = 'idle'
    await generateSection(s)
  }
  generating.value = false
  const done = plan.value.sections.filter((s) => s.status === 'done').length
  toast(`视觉模块生成完成：${done} / ${plan.value.sections.length}`, done === plan.value.sections.length ? 'success' : 'info', 2800)
}
async function regenerateSection(section) { section.status = 'idle'; await generateSection(section) }
async function copyText(text, label = '内容') {
  try { await navigator.clipboard.writeText(text); toast(`${label}已复制`, 'info', 1400) } catch { toast('复制失败', 'error') }
}
function openImage(section) {
  openLightbox({ kind: 'image', src: section.src, assetId: section.assetId, prompt: section.prompt, model: plan.value.sections.find((s) => s.status === 'done')?.model || modelChoice.value.model, channelName: '内容套件', ratio: section.ratio, width: 0, height: 0, id: section.historyId })
}
function resetPlan() { plan.value = null; error.value = '' }
onMounted(() => {
  if (state.suiteTitleSeed) { title.value = String(state.suiteTitleSeed); state.suiteTitleSeed = '' }
})
</script>

<template>
  <div class="suite page">
    <div class="page-head">
      <div>
        <h1 class="page-title">内容创作套件</h1>
        <p class="page-sub">{{ currentTab.desc }} 从参考图、商品信息到文案与配图，在一个工作流里完成。</p>
      </div>
      <div class="suite-head-actions"><button class="btn btn-sm" :disabled="!plan" @click="resetPlan"><RotateCcw :size="13" /> 重新开始</button></div>
    </div>

    <div class="suite-tabs">
      <button v-for="t in tabs" :key="t.id" :class="{ active: tab === t.id }" @click="tab = t.id"><component :is="t.icon" :size="15" /> {{ t.label }}</button>
      <div class="suite-tab-hint">{{ tab === 'replica' ? '上传爆款截图，拆解后换主题重做' : tab === 'sales' ? '输入卖点，生成带货图文' : '五个模块，搭好一张详情页' }}</div>
    </div>

    <div class="suite-layout">
      <!-- 输入 -->
      <aside class="suite-left">
        <div class="left-scroll">
          <div class="field-block" v-if="tab === 'replica'">
            <div class="field-label"><span>爆款参考图 <small>必选</small></span><span class="counter">{{ refs.length }}/4</span></div>
            <ReferenceUploader v-model="refs" :max="4" title="" compact hint="上传封面、内页或评论区截图；参考结构而不是照抄" />
            <p class="field-tip">参考图只用于分析构图、节奏与情绪，不会直接复制其中的文字和品牌元素。</p>
          </div>
          <div class="field-block" v-else>
            <div class="field-label"><span>{{ tab === 'aplus' ? '商品 / 品牌参考图' : '商品参考图' }} <small>可选，越清晰越一致</small></span><span class="counter">{{ refs.length }}/4</span></div>
            <ReferenceUploader v-model="refs" :max="4" title="" compact hint="上传商品图，生成时保持外观一致；也可以不传直接生成" />
          </div>

          <div class="field-block">
            <div class="field-label"><span>{{ tab === 'replica' ? '参考作品的主题 / 标题' : '商品名称 / 主题' }} <small>必填</small></span></div>
            <input v-model="title" class="input" :placeholder="tab === 'replica' ? '例如：通勤包里到底装了什么' : '例如：极简无线降噪耳机'" maxlength="60" />
          </div>
          <div class="two-col">
            <div class="field-block"><div class="field-label"><span>平台</span></div><select v-model="platform" class="select"><option v-for="p in platformsByTab" :key="p">{{ p }}</option></select></div>
            <div class="field-block"><div class="field-label"><span>风格调性</span></div><select v-model="tone" class="select"><option v-for="t in tonesByTab" :key="t">{{ t }}</option></select></div>
          </div>
          <div class="field-block" v-if="tab !== 'aplus'">
            <div class="field-label"><span>{{ tab === 'replica' ? '原作品的核心亮点 / 卖点' : '商品卖点' }} <small v-if="tab === 'sales'">至少 1 条</small></span></div>
            <textarea v-model="sellingPoints" class="textarea" rows="3" placeholder="每行一条，例如：&#10;主动降噪 45dB&#10;单次续航 8 小时&#10;轻至 4.2g"></textarea>
          </div>
          <div class="field-block" v-else>
            <div class="field-label"><span>核心卖点 <small>每行一条，用于详情页卖点模块</small></span></div>
            <textarea v-model="sellingPoints" class="textarea" rows="3" placeholder="例如：&#10;航空级铝合金机身&#10;45dB 主动降噪&#10;8 小时续航"></textarea>
          </div>
          <div class="field-block">
            <div class="field-label"><span>目标人群 <small>可选</small></span></div>
            <input v-model="audience" class="input" placeholder="例如：通勤族 / 学生党 / 新手妈妈" maxlength="40" />
          </div>
          <div class="field-block">
            <div class="field-label"><span>补充要求 <small>可选</small></span></div>
            <textarea v-model="extra" class="textarea" rows="2" placeholder="例如：不要夸张促销感；整体偏暖；避开竞品元素…"></textarea>
          </div>
          <div class="two-col">
            <div class="field-block"><div class="field-label"><span>画幅比例</span></div><div class="chip-row"><button v-for="r in ['3:4','4:5','1:1','9:16']" :key="r" class="chip chip-soft" :class="{ active: ratio === r }" @click="ratio = r">{{ r }}</button></div></div>
            <div class="field-block"><div class="field-label"><span>生成模型</span></div><ModelPicker v-model="modelChoice" :groups="imageGroups" compact /></div>
          </div>
          <div v-if="error" class="suite-error"><AlertCircle :size="14" /><span>{{ error }}</span></div>
        </div>
        <div class="suite-left-bottom">
          <button class="btn btn-dark btn-lg" style="width: 100%" :disabled="planning" @click="buildPlan"><Loader2 v-if="planning" :size="15" class="spin" /><Wand2 v-else :size="15" /> {{ plan ? '重新生成方案' : (tab === 'replica' ? '解析并生成复刻方案' : tab === 'sales' ? '生成带货图文方案' : '生成 A+ 详情页方案') }}</button>
          <div class="gen-note"><Sparkles :size="11" /> 方案由本地规则生成，可逐项编辑后再出图</div>
        </div>
      </aside>

      <!-- 输出 -->
      <main class="suite-main">
        <div v-if="!plan" class="suite-empty">
          <div class="empty-art"><component :is="currentTab.icon" :size="34" /></div>
          <h2>{{ tab === 'replica' ? '把爆款的骨架，换成你的故事。' : tab === 'sales' ? '把好东西，讲得让人想拥有。' : '一张详情页，就是一次完整的说服。' }}</h2>
          <p>{{ tab === 'replica' ? '上传你喜欢的爆款作品，填写想做的主题。我们会给出封面与内容图的提示词、标题钩子与发布文案，再一键生成视觉。' : tab === 'sales' ? '输入商品与卖点，生成封面、场景图、对比图及对应种草文案，让内容从卖点出发而不是从模板出发。' : '输入商品信息，规划品牌故事、主视觉、核心卖点、使用场景与参数保障五个模块，再逐步生成配图。' }}</p>
          <div class="suite-flow">
            <div><span>1</span><strong>输入素材</strong><small>参考图 / 商品信息</small></div><ChevronRight :size="16" /><div><span>2</span><strong>生成方案</strong><small>文案 + 每个模块的提示词</small></div><ChevronRight :size="16" /><div><span>3</span><strong>批量出图</strong><small>结果自动进入素材库</small></div>
          </div>
        </div>

        <template v-else>
          <div class="plan-head">
            <div>
              <h2>{{ plan.title }} <span class="badge badge-accent">{{ tabs.find(t => t.id === plan.kind)?.label }}</span></h2>
              <p>{{ plan.platform }} · {{ plan.tone }} · {{ plan.sections.length }} 个视觉模块 · 已完成 {{ doneCount }}/{{ plan.sections.length }}</p>
            </div>
            <div class="plan-head-actions">
              <button class="btn btn-sm" @click="resetPlan"><RotateCcw :size="13" /> 修改输入</button>
              <button class="btn btn-accent btn-sm" :disabled="generating" @click="generateAll"><Loader2 v-if="generating" :size="13" class="spin" /><Sparkles v-else :size="13" /> {{ generating ? `正在生成 ${doneCount}/${plan.sections.length}…` : '一键生成全部配图' }}</button>
            </div>
          </div>

          <div class="suite-plan-grid">
            <section class="plan-main">
              <div class="plan-section-title"><Layers :size="15" /> 视觉模块 <span>{{ plan.sections.length }}</span><em>点击模块后可在下方编辑提示词</em></div>
              <div class="module-list">
                <div v-for="(s, i) in plan.sections" :key="s.id" class="module-card" :class="[s.status, { active: activeSection === s.id }]" @click="activeSection = s.id">
                  <div class="module-art" :class="{ clickable: s.status === 'done' }" @click.stop="s.status === 'done' && openImage(s)">
                    <template v-if="s.status === 'done'"><img :src="srcOf(s)" alt="" /><div class="mod-hover"><span>查看大图</span></div></template>
                    <div v-else-if="s.status === 'running'" class="mod-wait"><Loader2 :size="25" class="spin" /><span>正在生成…</span></div>
                    <div v-else-if="s.status === 'error'" class="mod-error"><AlertCircle :size="22" /><span>生成失败</span><small>{{ s.error }}</small></div>
                    <div v-else class="mod-idle"><ImageIcon :size="25" /><span>{{ s.ratio }}</span></div>
                    <span class="mod-kind">{{ s.kind }}</span>
                  </div>
                  <div class="module-info">
                    <div class="mod-top"><span class="mod-no">{{ String(i + 1).padStart(2, '0') }}</span><h3>{{ s.title }}</h3><span class="badge" :class="s.status === 'done' ? 'badge-green' : s.status === 'error' ? 'badge-red' : s.status === 'running' ? 'badge-accent' : ''">{{ statusText(s.status) }}</span></div>
                    <strong class="mod-heading">{{ s.heading }}</strong>
                    <p>{{ s.body }}</p>
                    <div class="mod-actions">
                      <button v-if="s.status !== 'done'" class="btn btn-sm btn-dark" :disabled="generating || s.status === 'running'" @click.stop="generateSection(s)"><Play :size="12" fill="currentColor" /> {{ s.status === 'error' ? '重试' : '生成这张' }}</button>
                      <template v-else>
                        <button class="btn btn-sm" @click.stop="regenerateSection(s)" :disabled="generating"><RefreshCw :size="12" /> 重新生成</button>
                        <button class="btn btn-sm" @click.stop="downloadCurrent(srcOf(s), 'suite-' + s.title)"><Download :size="12" /> 下载</button>
                        <button class="btn btn-sm" @click.stop="openImage(s)"><ImageIcon :size="12" /> 查看</button>
                      </template>
                    </div>
                  </div>
                </div>
              </div>

              <div class="prompt-editor" v-if="plan.sections.find(x => x.id === activeSection)">
                <div class="pe-head"><span><Sparkles :size="13" /> 提示词编辑 · {{ plan.sections.find(x => x.id === activeSection)?.title }}</span><button class="tiny-link" @click="copyText(plan.sections.find(x => x.id === activeSection).prompt, '提示词')"><Copy :size="11" /> 复制</button></div>
                <textarea v-model="plan.sections.find(x => x.id === activeSection).prompt" class="textarea" rows="4"></textarea>
                <div class="pe-foot"><span>修改提示词不会自动重新生成，点击对应模块的「重新生成」即可生效。</span><button class="btn btn-sm" @click="regenerateSection(plan.sections.find(x => x.id === activeSection))" :disabled="generating || plan.sections.find(x => x.id === activeSection).status === 'running'"><RefreshCw :size="12" /> 用新提示词重新生成</button></div>
              </div>
            </section>

            <aside class="plan-side">
              <div class="caption-card">
                <div class="cc-head"><span><FileText :size="14" /> {{ plan.kind === 'aplus' ? '详情页脚本' : '发布文案' }}</span><button class="tiny-link" @click="copyText(plan.caption, '文案')"><Copy :size="11" /> 复制全文</button></div>
                <textarea v-model="plan.caption" class="caption-area" rows="12"></textarea>
                <div class="cc-tags"><span v-for="t in plan.tags" :key="t" class="cc-tag">{{ t }} <button @click="plan.tags = plan.tags.filter(x => x !== t)"><X :size="9" /></button></span></div>
                <div class="tag-add"><Hash :size="12" /><input v-model="newTag" placeholder="添加话题标签，回车确认" @keyup.enter="plan.tags.push('#' + newTag.replace(/^#/, '')); newTag = ''" /></div>
                <button class="btn btn-sm" style="width: 100%; margin-top: 9px" @click="plan.tags.push('#原创'); copyText(plan.caption + '\n' + plan.tags.join(' '), '文案与标签')"><Copy :size="12" /> 复制文案 + 标签</button>
              </div>
              <div class="tips-card">
                <div class="tc-title"><Lightbulb :size="14" /> 发布小建议</div>
                <ul>
                  <li>封面只讲一件事，主体占画面 60% 以上。</li>
                  <li>标题里的数字或具体场景，比形容词更容易被记住。</li>
                  <li>结尾给一个自然的问题，评论会比「求点赞」更多。</li>
                  <li v-if="tab === 'replica'">复刻的是结构与节奏，不要照搬原图的品牌与文案。</li>
                </ul>
              </div>
              <div class="summary-card">
                <div><span>视觉模块</span><strong>{{ plan.sections.length }}</strong></div>
                <div><span>已完成</span><strong>{{ doneCount }}</strong></div>
                <div><span>使用模型</span><strong class="truncate">{{ modelChoice.model }}</strong></div>
              </div>
            </aside>
          </div>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.suite { background: #f7f6f3; }
.suite-head-actions { flex-shrink: 0; }
.suite-tabs { display: flex; align-items: center; gap: 5px; padding: 0 24px 12px; flex-shrink: 0; flex-wrap: wrap; }
.suite-tabs button { height: 34px; padding: 0 13px; border-radius: 10px; display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; color: var(--muted); background: #fff; border: 1px solid var(--line); transition: .15s; }
.suite-tabs button:hover { color: var(--ink); border-color: var(--line-strong); }
.suite-tabs button.active { background: #171614; color: #fff; border-color: #171614; font-weight: 600; box-shadow: 0 5px 14px rgba(20,18,15,.15); }
.suite-tab-hint { margin-left: auto; font-size: 10.5px; color: var(--muted-2); }
.suite-layout { flex: 1; min-height: 0; display: flex; gap: 16px; padding: 0 24px 22px; overflow: hidden; }
.suite-left { width: 326px; flex-shrink: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; overflow: hidden; }
.left-scroll { flex: 1; overflow-y: auto; padding: 14px 13px 8px; display: flex; flex-direction: column; gap: 13px; }
.field-block { display: block; }
.field-label { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; font-weight: 600; color: var(--ink-2); margin-bottom: 6px; }
.field-label small { font-size: 9.5px; color: var(--muted-2); font-weight: 400; }
.field-tip { margin: 7px 0 0; font-size: 10px; line-height: 1.55; color: var(--muted-2); }
.counter { font-size: 10px; color: var(--muted-2); background: #f7f4ef; border-radius: 6px; padding: 1px 6px; font-weight: 400; }
.left-scroll .input, .left-scroll .select { height: 36px; font-size: 12px; padding: 7px 9px; border-radius: 9px; }
.left-scroll .select { padding-right: 4px; }
.left-scroll .textarea { font-size: 12px; padding: 8px 9px; border-radius: 9px; line-height: 1.6; }
.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
.two-col .chip-row { display: flex; gap: 4px; flex-wrap: wrap; }
.two-col .chip { height: 26px; padding: 0 7px; font-size: 10px; }
.left-scroll :deep(.ru-add) { height: 82px; }
.suite-error { display: flex; gap: 6px; font-size: 11px; color: #b1393d; background: #fdf1f1; border-radius: 9px; padding: 8px 9px; line-height: 1.5; }
.suite-left-bottom { border-top: 1px solid #f2efea; padding: 10px 13px 11px; flex-shrink: 0; background: #fff; }
.suite-left-bottom .btn { height: 40px; font-size: 12.5px; border-radius: 11px; }
.gen-note { display: flex; align-items: center; justify-content: center; gap: 4px; margin-top: 7px; font-size: 9.5px; color: var(--muted-2); }

.suite-main { flex: 1; min-width: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); overflow-y: auto; padding: 20px 22px 24px; }
.suite-empty { min-height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 30px 20px; }
.empty-art { width: 76px; height: 76px; border-radius: 23px; background: linear-gradient(135deg, #fff1e6, #ffe1d0); color: var(--accent-deep); display: grid; place-items: center; margin-bottom: 13px; }
.suite-empty h2 { margin: 0; font-size: 24px; font-weight: 800; letter-spacing: -.03em; line-height: 1.35; }
.suite-empty > p { margin: 10px auto 22px; max-width: 540px; font-size: 12.5px; line-height: 1.8; color: var(--muted); }
.suite-flow { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; justify-content: center; }
.suite-flow > div { display: flex; align-items: center; gap: 8px; background: #fbf9f6; border: 1px solid #f0ece5; border-radius: 12px; padding: 10px 13px; text-align: left; }
.suite-flow > div > span { width: 22px; height: 22px; border-radius: 7px; background: #171614; color: #fff; font-size: 10px; font-weight: 700; display: grid; place-items: center; flex-shrink: 0; }
.suite-flow strong { display: block; font-size: 11.5px; }
.suite-flow small { display: block; font-size: 9.5px; color: var(--muted-2); margin-top: 1px; }
.suite-flow > svg { color: #c9c2b8; }
.plan-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 15px; flex-wrap: wrap; }
.plan-head h2 { margin: 0; font-size: 19px; font-weight: 800; letter-spacing: -.02em; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.plan-head p { margin: 5px 0 0; font-size: 11.5px; color: var(--muted); }
.plan-head-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.suite-plan-grid { display: flex; gap: 16px; align-items: flex-start; }
.plan-main { flex: 1; min-width: 0; }
.plan-section-title { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; color: var(--ink-2); margin-bottom: 9px; }
.plan-section-title span { font-size: 9.5px; background: #f2efea; color: var(--muted); border-radius: 99px; padding: 1px 6px; font-weight: 500; }
.plan-section-title em { font-style: normal; font-weight: 400; font-size: 10px; color: var(--muted-2); margin-left: auto; }
.module-list { display: flex; flex-direction: column; gap: 9px; }
.module-card { display: flex; gap: 12px; border: 1px solid var(--line); border-radius: 13px; padding: 9px; background: #fff; transition: .15s; cursor: pointer; }
.module-card:hover { border-color: #e0d9cf; }
.module-card.active { border-color: #ffb698; box-shadow: 0 0 0 2px rgba(255,106,61,.08); }
.module-art { width: 170px; flex-shrink: 0; aspect-ratio: 4/3; border-radius: 9px; overflow: hidden; background: #f2eee8; position: relative; display: grid; place-items: center; }
.module-art.clickable { cursor: zoom-in; }
.module-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
.module-art .mod-hover { position: absolute; inset: 0; background: rgba(15,12,10,.25); display: flex; align-items: center; justify-content: center; opacity: 0; transition: .18s; }
.module-art.clickable:hover .mod-hover { opacity: 1; }
.mod-hover span { background: rgba(255,255,255,.92); color: var(--ink); border-radius: 99px; padding: 4px 10px; font-size: 10px; font-weight: 600; }
.mod-idle, .mod-wait, .mod-error { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; color: #aca396; font-size: 10px; text-align: center; padding: 8px; }
.mod-wait { color: #a66b4e; background: linear-gradient(150deg, #fff8f3, #f8ede3); }
.mod-error { color: #b33b3f; background: #fdf2f2; }
.mod-error small { font-size: 8.5px; line-height: 1.4; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mod-kind { position: absolute; left: 6px; top: 6px; background: rgba(16,14,12,.58); color: #fff; backdrop-filter: blur(5px); border-radius: 5px; font-size: 8.5px; padding: 2px 5px; font-weight: 500; }
.module-info { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; }
.mod-top { display: flex; align-items: center; gap: 5px; }
.mod-no { font-size: 9px; font-weight: 800; color: var(--accent-deep); }
.mod-top h3 { margin: 0; font-size: 12.5px; font-weight: 700; }
.mod-top .badge { margin-left: auto; font-size: 9px; padding: 1px 6px; }
.mod-heading { display: block; font-size: 11.5px; font-weight: 600; color: var(--ink-2); margin-top: 5px; }
.module-info p { margin: 3px 0 0; font-size: 10.5px; color: var(--muted); line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.mod-actions { display: flex; gap: 5px; margin-top: 7px; flex-wrap: wrap; }
.mod-actions .btn { height: 27px; font-size: 10px; padding: 0 8px; border-radius: 7px; gap: 3px; }
.prompt-editor { margin-top: 12px; background: #fbfaf8; border: 1px solid #f0ece5; border-radius: 13px; padding: 12px; }
.pe-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 7px; font-size: 11.5px; font-weight: 600; color: var(--ink-2); }
.pe-head span { display: inline-flex; align-items: center; gap: 5px; }
.tiny-link { display: inline-flex; align-items: center; gap: 3px; font-size: 10.5px; color: var(--accent-deep); font-weight: 500; }
.tiny-link:hover { text-decoration: underline; }
.prompt-editor .textarea { font-size: 11.5px; line-height: 1.65; padding: 8px 9px; border-radius: 9px; background: #fff; }
.pe-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 7px; flex-wrap: wrap; }
.pe-foot span { font-size: 9.5px; color: var(--muted-2); }
.pe-foot .btn { height: 29px; font-size: 10.5px; gap: 4px; }
.plan-side { width: 270px; flex-shrink: 0; display: flex; flex-direction: column; gap: 11px; }
.caption-card { border: 1px solid var(--line); border-radius: 13px; padding: 12px; background: #fff; }
.cc-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 7px; font-size: 11.5px; font-weight: 700; color: var(--ink-2); }
.cc-head > span { display: inline-flex; align-items: center; gap: 5px; }
.caption-area { width: 100%; border: 1px solid #efebe5; border-radius: 9px; padding: 8px 9px; background: #fbfaf8; font-size: 11px; line-height: 1.7; color: var(--ink-2); resize: vertical; outline: none; min-height: 185px; }
.caption-area:focus { border-color: #ffbea4; background: #fff; }
.cc-tags { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 8px; }
.cc-tag { display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; background: #fff2ea; color: #b45531; border-radius: 5px; padding: 2px 5px; }
.cc-tag button { opacity: .5; display: grid; place-items: center; }
.cc-tag button:hover { opacity: 1; }
.tag-add { display: flex; align-items: center; gap: 5px; border: 1px solid var(--line); border-radius: 8px; height: 30px; padding: 0 8px; margin-top: 7px; color: var(--muted-2); }
.tag-add input { border: 0; background: transparent; outline: none; font-size: 10.5px; width: 100%; }
.tips-card { background: #fff8f3; border: 1px solid #ffe4d5; border-radius: 13px; padding: 12px; }
.tc-title { display: flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 700; color: #8d4b30; margin-bottom: 6px; }
.tips-card ul { margin: 0; padding-left: 15px; font-size: 10.5px; line-height: 1.75; color: #916a58; }
.summary-card { border: 1px solid var(--line); border-radius: 13px; padding: 11px 12px; background: #fff; display: flex; flex-direction: column; gap: 6px; }
.summary-card > div { display: flex; justify-content: space-between; gap: 10px; font-size: 10.5px; }
.summary-card span { color: var(--muted); }
.summary-card strong { font-weight: 600; color: var(--ink-2); }
.truncate { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
@media (max-width: 1180px) { .suite-plan-grid { flex-direction: column; } .plan-side { width: 100%; flex-direction: row; flex-wrap: wrap; } .caption-card { flex: 1; min-width: 250px; } .tips-card, .summary-card { flex: 1; min-width: 200px; } }
@media (max-width: 950px) {
  .suite-layout { padding: 0 14px 18px; flex-direction: column; overflow-y: auto; }
  .suite-left { width: 100%; flex: none; }
  .suite-main { overflow: visible; flex: none; }
  .suite-tabs { padding: 0 14px 10px; }
  .suite-tab-hint { width: 100%; margin-left: 0; }
  .module-card { flex-direction: column; }
  .module-art { width: 100%; aspect-ratio: 16/10; }
}
</style>
