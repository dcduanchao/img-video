<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  Wand2, Sparkles, Image as ImageIcon, FileText, Presentation, Clapperboard, Layers, Plus, Play,
  Loader2, Copy, Check, X, Upload, Link2, Trash2, Puzzle, Globe, Box, ArrowUpRight, RefreshCw,
  Lightbulb, Zap, ShieldCheck, ChevronRight, Download, Star, Clock3, Settings2, Edit3, Save, Film,
} from 'lucide-vue-next'
import {
  state, uid, toast, enhancePromptText, importImageFiles, srcOf, registerAsset, nowIso,
  refreshLocalSkills, textGroups, resolveChoice, findChannel,
} from '../store.js'
import { chatCompletion } from '../lib/api.js'
import {
  SKILL_STAGES, stageLabelOf, stageToneOf, saveLocalSkill, deleteLocalSkill, importRemoteSkill,
} from '../lib/dramaSkills.js'
import { templatePrompts } from '../lib/skillPrompts.js'

const skills = [
  { id: 'polish', name: '提示词润色', icon: Wand2, tone: 'orange', kind: '轻量', desc: '把一句简单的想法扩写成主体、构图、光线、材质与风格完整的高质量提示词。', input: 'text', placeholder: '写下你的画面想法，例如：雨夜东京街头，撑伞的人…' },
  { id: 'describe', name: '图片描述', icon: ImageIcon, tone: 'blue', kind: '轻量', desc: '读取图片的色彩、亮度与构图信息，生成一段可用于搜索、整理或再创作的中文描述。', input: 'image', placeholder: '也可以补充一句你关心的重点…' },
  { id: 'extract', name: '内容抽取', icon: FileText, tone: 'green', kind: '轻量', desc: '从文本、Markdown、JSON 或代码文件中抽取出干净的正文内容，整理成可复制的段落。', input: 'file', placeholder: '或直接粘贴需要整理的文本…' },
  { id: 'ppt', name: '图片转可编辑 PPT', icon: Presentation, tone: 'purple', kind: '工具', desc: '将最多 12 张图片整理为封面 + 内容页的幻灯片大纲，并导出真正的可编辑 .pptx。', input: 'none', action: 'ppt' },
  { id: 'suite', name: '套图生成', icon: Layers, tone: 'pink', kind: '工具', desc: '把商品图或主题拆解成一组用途不同的图片提示词与文案，适合电商与内容运营。', input: 'text', placeholder: '输入商品名称或主题，例如：极简无线耳机', action: 'suite' },
  { id: 'storyboard', name: '分镜脚本', icon: Clapperboard, tone: 'dark', kind: '轻量', desc: '把一个视频想法拆成 4 个镜头，每个镜头给出景别、运镜、时长与可直接使用的提示词。', input: 'text', placeholder: '输入视频主题或一句话故事，例如：橘猫在雨夜窗边等待主人回家' },
]
const skillRuns = reactive({})
const active = ref(null)
const inputText = ref('')
const output = ref('')
const running = ref(false)
const uploaded = ref(null)
const fileText = ref('')
const fileInput = ref(null)
const style = ref('balanced')
const customUrl = ref('')
const installing = ref(false)
const copied = ref(false)

const installed = computed(() => state.skills || [])
const localSkills = computed(() => state.localSkills || [])
const currentSkill = computed(() => skills.find((s) => s.id === active.value) || null)

/* ------------------------------ 本地 SKILL.md 编辑与试运行 ------------------------------ */
const editingSkill = ref(null)
const savingSkill = ref(false)
const testingSkill = ref(null)
const testInput = ref('')
const testOutput = ref('')
const testRunning = ref(false)

function openLocalSkillEditor(skill = null) {
  if (skill) {
    editingSkill.value = {
      isNew: false,
      id: skill.id,
      name: skill.name,
      stage: skill.stage || 'custom',
      category: skill.category || 'drama',
      description: skill.description || '',
      tags: (skill.tags || []).join(', '),
      builtin: !!skill.builtin,
      body: skill.body || '',
    }
  } else {
    editingSkill.value = {
      isNew: true,
      id: '',
      name: '',
      stage: 'rewrite',
      category: 'drama',
      description: '',
      tags: '短剧, 自定义',
      builtin: false,
      body: '# 角色与目标\n请在这里编写你的 SKILL.md 指令内容…\n',
    }
  }
}

async function saveEditingSkill() {
  const ed = editingSkill.value
  if (!ed || savingSkill.value) return
  const id = String(ed.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
  if (!id) { toast('请填写英文技能 ID（如 my-rewrite-skill）', 'error'); return }
  if (!ed.body.trim()) { toast('SKILL.md 正文不能为空', 'error'); return }
  savingSkill.value = true
  try {
    await saveLocalSkill(id, {
      name: ed.name.trim() || id,
      stage: ed.stage || 'custom',
      category: ed.category || 'drama',
      description: ed.description.trim(),
      tags: ed.tags,
      builtin: ed.builtin,
      body: ed.body,
    })
    await refreshLocalSkills()
    editingSkill.value = null
    toast(`已保存到 skills/${id}/SKILL.md`, 'success')
  } catch (err) {
    toast('保存失败：' + (err.message || err), 'error', 4000)
  } finally {
    savingSkill.value = false
  }
}

async function removeLocalSkillItem(skill) {
  if (!confirm(`确定删除本地技能「${skill.name}」（skills/${skill.id}/SKILL.md）？`)) return
  try {
    await deleteLocalSkill(skill.id)
    await refreshLocalSkills()
    toast('已删除本地技能', 'info', 1500)
  } catch (err) {
    toast('删除失败：' + (err.message || err), 'error')
  }
}

function openTestLocalSkill(skill) {
  testingSkill.value = skill
  testInput.value = ''
  testOutput.value = ''
}
async function runTestLocalSkill() {
  if (!testingSkill.value || testRunning.value) return
  if (!testInput.value.trim()) { toast('请先输入测试文本', 'info'); return }
  const choice = resolveChoice(textGroups.value, state.settings.promptEnhance)
  const channel = findChannel(choice.channelId)
  if (!channel || !choice.model) { toast('请先在设置中配置至少一个文本模型', 'error'); return }
  testRunning.value = true
  testOutput.value = ''
  try {
    const res = await chatCompletion(channel, choice.model, [
      { role: 'system', content: testingSkill.value.body || '' },
      { role: 'user', content: testInput.value.trim() },
    ], { temperature: 0.6, maxTokens: 12288 })
    testOutput.value = String(res || '').trim()
  } catch (err) {
    toast('试运行失败：' + (err.message || err), 'error', 4000)
  } finally {
    testRunning.value = false
  }
}

onMounted(async () => {
  await refreshLocalSkills()
  if (state.skillEditorId) {
    const target = state.localSkills.find((s) => s.id === state.skillEditorId)
    state.skillEditorId = ''
    if (target) openLocalSkillEditor(target)
  }
})
watch(() => state.skillEditorId, (id) => {
  if (!id) return
  const target = state.localSkills.find((s) => s.id === id)
  state.skillEditorId = ''
  if (target) openLocalSkillEditor(target)
})

function openSkill(s) {
  if (s.action && s.id === 'ppt') { state.view = 'ppt'; toast('已打开图片转 PPT 工具', 'info', 1400); return }
  active.value = s.id; output.value = ''; inputText.value = ''; uploaded.value = null; fileText.value = ''; running.value = false
  if (fileInput.value) fileInput.value.value = ''
}
function closeModal() { active.value = null; output.value = '' }
async function onFile(e) {
  const file = e.target.files?.[0]; e.target.value = ''
  if (!file) return
  if (currentSkill.value?.input === 'image') {
    if (!/^image\//.test(file.type)) { toast('请选择图片文件', 'error'); return }
    if (file.size > 10 * 1024 * 1024) { toast('图片不能超过 10MB', 'error'); return }
    try {
      const assetId = await registerAsset(file, { name: file.name, mime: file.type })
      uploaded.value = { assetId, name: file.name, type: file.type, src: srcOf({ assetId }) }
      const refs = await importImageFiles([file], { max: 1 })
      if (refs[0]) uploaded.value.raw = refs[0]
    } catch (err) { toast('读取图片失败：' + (err.message || err), 'error') }
  } else {
    if (file.size > 2 * 1024 * 1024) { toast('文本文件不能超过 2MB', 'error'); return }
    fileText.value = (await file.text()).slice(0, 60000)
    uploaded.value = { name: file.name, size: file.size, type: file.type }
    toast(`已读取文件：${file.name}`, 'info', 1400)
  }
}
async function analyzeImageColor() {
  if (!uploaded.value?.src) return null
  try {
    const img = new Image(); await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = uploaded.value.src })
    const c = document.createElement('canvas'); c.width = 32; c.height = 32
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 32, 32)
    const d = ctx.getImageData(0, 0, 32, 32).data; let r = 0, g = 0, b = 0, n = 0, lum = 0
    for (let i = 0; i < d.length; i += 8) { r += d[i]; g += d[i + 1]; b += d[i + 2]; lum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++ }
    return { r: r / n, g: g / n, b: b / n, lum: lum / n, w: img.naturalWidth, h: img.naturalHeight }
  } catch { return null }
}
async function run() {
  if (running.value) return
  const s = currentSkill.value; if (!s) return
  if (s.action === 'suite') {
    if (!inputText.value.trim()) { toast('请先输入商品名称或主题', 'info'); return }
    state.suiteTab = 'sales'; state.suiteTitleSeed = inputText.value.trim(); state.view = 'suite'; closeModal(); toast('已把主题带入带货图文', 'info', 1500); return
  }
  if (s.input === 'image' && !uploaded.value) { toast('请先上传一张图片', 'info'); return }
  if (s.input === 'file' && !uploaded.value && !inputText.value.trim()) { toast('请上传文件或粘贴文本', 'info'); return }
  if (s.input === 'text' && !inputText.value.trim()) { toast('请先输入内容', 'info'); return }
  running.value = true; output.value = ''
  try {
    await new Promise((r) => setTimeout(r, 500))
    if (s.id === 'polish') {
      try {
        const res = await enhancePromptText(inputText.value.trim())
        output.value = res.prompt + `\n\n—— 增强来源：${res.source}${style.value === 'cinematic' ? ' · 电影感倾向' : style.value === 'product' ? ' · 商业产品倾向' : ''}`
      } catch (e) {
        output.value = templatePrompts.polish(inputText.value.trim(), style.value) + '\n\n（增强模型调用失败，已使用本地润色）'
      }
    } else if (s.id === 'describe') {
      const info = await analyzeImageColor()
      const warm = info ? (info.r > info.b + 12 ? '整体偏暖，带有舒适的日光或胶片色调' : info.b > info.r + 12 ? '整体偏冷，带有清透的蓝青色调' : '色彩中性克制，层次干净') : '色彩层次自然'
      const bright = info ? (info.lum > 165 ? '画面明亮通透' : info.lum < 80 ? '画面偏暗，明暗对比强烈' : '曝光适中，光影柔和') : '光影柔和'
      const orient = info ? (info.w >= info.h ? (info.w / info.h > 1.5 ? '横幅宽画幅' : '横向构图') : (info.h / info.w > 1.5 ? '竖向长画幅' : '竖向构图')) : ''
      output.value = `这是一张${orient}图片《${uploaded.value.name}》。${warm}，${bright}。画面主体聚焦清晰，留白与视觉重心安排自然；${uploaded.value.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]/g, ' ')}。${inputText.value.trim() ? '补充观察：' + inputText.value.trim() + '。' : ''}\n\n建议用途：适合作为视觉灵感参考、内容配图或图生图的风格参考。`
    } else if (s.id === 'extract') {
      const raw = fileText.value || inputText.value.trim()
      let text = raw.replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '').replace(/^#{1,6}\s*/gm, '').replace(/[*_`>]/g, '').replace(/\n{3,}/g, '\n\n').trim()
      if (/^\s*[\[{]/.test(raw)) { try { const j = JSON.parse(raw); text = JSON.stringify(j, null, 2) } catch {} }
      if (!text) { toast('没有可抽取的文本内容', 'info'); running.value = false; return }
      output.value = `抽取完成：共 ${text.length} 个字符，${text.split(/\n+/).filter(Boolean).length} 个段落。\n\n${text.slice(0, 5000)}${text.length > 5000 ? '\n\n…（内容较长，已截取前 5000 字）' : ''}`
    } else if (s.id === 'storyboard') {
      output.value = templatePrompts.storyboard(inputText.value.trim())
    }
  } catch (e) { toast(String(e.message || e), 'error', 3800) } finally { running.value = false }
}
async function copyOutput() {
  try { await navigator.clipboard.writeText(output.value); copied.value = true; toast('结果已复制', 'info', 1300); setTimeout(() => copied.value = false, 1600) } catch { toast('复制失败', 'error') }
}
function useOutputInStudio() {
  if (!output.value) return
  state.studioTab = 'text'; state.studio.mode = 'text'; state.studio.prompt = output.value.replace(/\n\n—— 增强来源：[\s\S]*$/, '')
  state.view = 'studio'; closeModal(); toast('已带入生图工作台', 'info', 1400)
}
async function installSkill() {
  const url = customUrl.value.trim()
  if (!url) { toast('请粘贴技能仓库、压缩包或 SKILL.md 地址', 'info'); return }
  if (!/^https?:\/\//.test(url) && !/^[\w.-]+\/[\w.-]+/.test(url)) { toast('请输入有效的仓库地址或 SKILL.md 链接', 'error'); return }
  installing.value = true
  try {
    if (state.server.ok && /^https?:\/\//.test(url) && /\.md(\?.*)?$/i.test(url)) {
      const skill = await importRemoteSkill(url)
      await refreshLocalSkills()
      customUrl.value = ''
      toast(`已导入为本地技能：skills/${skill.id}/SKILL.md`, 'success')
      return
    }
    await new Promise((r) => setTimeout(r, 450))
    const name = url.split('/').filter(Boolean).pop()?.replace(/\.(zip|git)$/i, '').replace(/SKILL\.md$/i, '') || '自定义技能'
    const id = uid('skill')
    state.skills.push({ id, name, url, source: '外部链接', installedAt: nowIso(), status: '已登记', note: '提示：粘贴 raw SKILL.md 或 GitHub SKILL.md 文件链接可直接下载到本地 skills/ 目录生效。' })
    customUrl.value = ''
    toast(`技能「${name}」已加入技能库`, 'success')
  } catch (err) {
    toast('导入技能失败：' + (err.message || err), 'error', 4000)
  } finally {
    installing.value = false
  }
}
function removeSkill(id) { state.skills = state.skills.filter((s) => s.id !== id); toast('已移除技能', 'info', 1300) }
function runsOf(id) { return skillRuns[id] || 0 }
</script>

<template>
  <div class="skills page">
    <div class="page-head">
      <div>
        <h1 class="page-title">技能工坊</h1>
        <p class="page-sub">把重复的创作动作变成一句话就能调用的技能。内置轻量技能直接调用本地规则或对话模型；重任务技能可在本机宿主环境中运行。</p>
      </div>
      <div class="skills-stats"><div><span>本地 SKILL.md</span><strong>{{ localSkills.length }}</strong></div><div><span>内置工具</span><strong>{{ skills.length }}</strong></div><div><span>本机服务</span><strong class="ok">{{ state.server.ok ? '在线' : '离线' }}</strong></div></div>
    </div>

    <div class="skills-body">
      <!-- 新增：本地 SKILL.md 短剧与自定义技能库 -->
      <section style="margin-bottom: 24px">
        <div class="skills-sec-head">
          <h2><Film :size="16" /> 短剧流水线 SKILL.md 技能库 <span class="count">{{ localSkills.length }}</span></h2>
          <span>直接读写本机 <code>skills/*/SKILL.md</code>，修改后在「短剧工坊」立即生效</span>
          <div style="margin-left: auto; display: flex; gap: 6px">
            <button class="btn btn-sm" @click="state.view = 'drama'"><Film :size="13" /> 去短剧工坊</button>
            <button class="btn btn-dark btn-sm" @click="openLocalSkillEditor(null)"><Plus :size="13" /> 新建 SKILL.md</button>
          </div>
        </div>
        <div class="skill-grid">
          <article v-for="s in localSkills" :key="s.id" class="skill-card">
            <div class="skill-top">
              <div class="skill-icon" :class="stageToneOf(s.stage)"><FileText :size="20" /></div>
              <div class="skill-badges">
                <span class="badge badge-accent">{{ stageLabelOf(s.stage) }}</span>
              </div>
            </div>
            <h3>{{ s.name }}</h3>
            <p>{{ s.description || s.filePath }}</p>
            <div class="skill-foot">
              <span class="skill-meta">{{ s.filePath }}</span>
              <div style="display: flex; gap: 5px">
                <button class="btn btn-xs" title="编辑 SKILL.md" @click="openLocalSkillEditor(s)"><Edit3 :size="12" /> 编辑</button>
                <button class="skill-run" @click="openTestLocalSkill(s)">试跑 <ChevronRight :size="12" /></button>
                <button v-if="!s.builtin" class="icon-btn" title="删除" @click="removeLocalSkillItem(s)"><Trash2 :size="13" /></button>
              </div>
            </div>
          </article>
        </div>
      </section>

      <section>
        <div class="skills-sec-head"><h2><Sparkles :size="16" /> 内置技能</h2><span>所有技能都可以在画布的文本、图片或文件节点上使用</span></div>
        <div class="skill-grid">
          <article v-for="s in skills" :key="s.id" class="skill-card" @click="openSkill(s)">
            <div class="skill-top"><div class="skill-icon" :class="s.tone"><component :is="s.icon" :size="21" /></div><div class="skill-badges"><span class="badge" :class="s.kind === '轻量' ? 'badge-green' : s.kind === '工具' ? 'badge-accent' : ''">{{ s.kind }}</span></div></div>
            <h3>{{ s.name }}</h3>
            <p>{{ s.desc }}</p>
            <div class="skill-foot"><span class="skill-meta"><Zap :size="12" /> 即开即用 · 无需安装</span><button class="skill-run" @click.stop="openSkill(s)">运行 <ChevronRight :size="13" /></button></div>
          </article>
        </div>
      </section>

      <section class="skills-two-col">
        <div>
          <div class="skills-sec-head"><h2><Link2 :size="16" /> 安装外部技能</h2><span>支持 GitHub 仓库、裸 git、raw SKILL.md 或 zip 压缩包地址</span></div>
          <div class="install-card">
            <div class="install-input"><Link2 :size="16" /><input v-model="customUrl" placeholder="https://github.com/your-name/your-skill 或 …/SKILL.md" @keyup.enter="installSkill" /><button class="btn btn-dark btn-sm" :disabled="installing" @click="installSkill"><Loader2 v-if="installing" :size="13" class="spin" /><Plus v-else :size="13" /> {{ installing ? '登记中…' : '安装技能' }}</button></div>
            <div class="install-hints"><span><Check :size="12" /> 技能会显示在画布技能入口中</span><span><Check :size="12" /> 轻量技能复用提示词增强模型</span><span><Check :size="12" /> 重任务技能需要本机执行环境</span></div>
            <div class="install-warning"><ShieldCheck :size="15" /><p>外部重任务技能可能读写本机文件并执行命令。在浏览器版中仅登记来源，不会自动下载或执行仓库代码；请核对来源可信后再接入宿主运行时。</p></div>
          </div>
        </div>
        <div>
          <div class="skills-sec-head"><h2><Puzzle :size="16" /> 已登记技能 <span class="count">{{ installed.length }}</span></h2><span>保存在本机浏览器</span></div>
          <div class="installed-list">
            <div v-if="!installed.length" class="installed-empty"><Box :size="22" /><strong>还没有外部技能</strong><span>粘贴一个技能地址，或从左侧内置技能开始体验。</span></div>
            <div v-for="s in installed" :key="s.id" class="installed-item">
              <div class="ii-icon"><Puzzle :size="16" /></div>
              <div class="ii-main"><strong>{{ s.name }} <span class="badge">{{ s.status }}</span></strong><span class="ii-url">{{ s.url }}</span><small>{{ s.note }}</small></div>
              <button class="icon-btn" title="移除技能" @click="removeSkill(s.id)"><Trash2 :size="14" /></button>
            </div>
          </div>
        </div>
      </section>

      <section class="skills-footer-note">
        <div class="fn-icon"><Lightbulb :size="17" /></div>
        <div><strong>在画布里使用技能</strong><p>任意图片、文本或文件节点选中后，可在工具条或右键菜单里打开「技能」。例如给文本节点做润色、用图片节点生成描述，或把整组页面转成可编辑 PPT。</p></div>
        <button class="btn btn-sm" @click="state.view = 'canvas'"><ArrowUpRight :size="13" /> 去无限画布</button>
      </section>
    </div>

    <!-- 运行技能 -->
    <Transition name="fade">
      <div v-if="currentSkill" class="skill-modal-layer" @click.self="closeModal">
        <div class="skill-modal">
          <div class="sm-head"><div class="sm-title"><div class="skill-icon" :class="currentSkill.tone"><component :is="currentSkill.icon" :size="20" /></div><div><h3>{{ currentSkill.name }} <span class="badge">{{ currentSkill.kind }}</span></h3><p>{{ currentSkill.desc }}</p></div></div><button class="icon-btn" @click="closeModal"><X :size="18" /></button></div>
          <div class="sm-body">
            <template v-if="currentSkill.input === 'image'">
              <div class="sm-upload" @click="fileInput?.click()">
                <template v-if="uploaded"><img :src="uploaded.src" alt="" /><div class="sm-upload-info"><strong>{{ uploaded.name }}</strong><span>点击更换图片</span></div></template>
                <template v-else><div class="sm-up-ico"><Upload :size="22" /></div><strong>点击上传需要描述的图片</strong><span>支持 PNG / JPG / WEBP，不超过 10MB</span></template>
              </div>
              <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onFile" />
              <div class="form-row" style="margin-top: 11px"><label>补充关注点 <span class="muted">可选</span></label><input v-model="inputText" class="input" :placeholder="currentSkill.placeholder" /></div>
            </template>
            <template v-else-if="currentSkill.input === 'file'">
              <div class="sm-upload compact" @click="fileInput?.click()"><div class="sm-up-ico"><FileText :size="21" /></div><strong>{{ uploaded ? uploaded.name : '上传文本 / Markdown / JSON / 代码文件' }}</strong><span>{{ uploaded ? `${Math.round((uploaded.size || 0) / 1024)} KB · 点击更换` : '最大 2MB，内容只在本地处理' }}</span></div>
              <input ref="fileInput" type="file" accept=".txt,.md,.json,.csv,.js,.ts,.html,.css,.py,.yml,.yaml" hidden @change="onFile" />
              <div class="form-row" style="margin-top: 11px"><label>或者直接粘贴文本</label><textarea v-model="inputText" class="textarea" rows="4" placeholder="粘贴需要抽取和整理的文本…"></textarea></div>
            </template>
            <template v-else>
              <div class="form-row"><label>{{ currentSkill.id === 'polish' ? '你的画面想法' : currentSkill.id === 'storyboard' ? '视频主题 / 一句话故事' : '商品或主题' }}</label><textarea v-model="inputText" class="textarea" rows="4" :placeholder="currentSkill.placeholder"></textarea></div>
              <div v-if="currentSkill.id === 'polish'" class="form-row"><label>润色倾向</label><div class="chip-row"><button v-for="s in [{id:'balanced',l:'均衡完整'},{id:'cinematic',l:'电影感'},{id:'product',l:'商业产品'}]" :key="s.id" class="chip chip-soft" :class="{ active: style === s.id }" @click="style = s.id">{{ s.l }}</button></div></div>
            </template>
            <div v-if="output" class="sm-output">
              <div class="sm-out-head"><span><Sparkles :size="13" /> 运行结果</span><div><button class="tiny" @click="copyOutput"><Check v-if="copied" :size="12" /><Copy v-else :size="12" /> {{ copied ? '已复制' : '复制' }}</button></div></div>
              <pre>{{ output }}</pre>
            </div>
          </div>
          <div class="sm-foot"><span class="muted small">{{ currentSkill.id === 'polish' ? '提示词增强未配置时自动使用本地润色' : '全部处理在本地浏览器完成' }}</span><div><button class="btn" @click="closeModal">关闭</button><button class="btn btn-dark" :disabled="running" @click="run"><Loader2 v-if="running" :size="14" class="spin" /><Play v-else :size="13" fill="currentColor" /> {{ running ? '运行中…' : (output ? '重新运行' : '运行技能') }}</button><button v-if="output && ['polish','storyboard'].includes(currentSkill.id)" class="btn btn-accent" @click="useOutputInStudio"><Sparkles :size="13" /> 带去生图</button></div></div>
        </div>
      </div>
    </Transition>
    <!-- 编辑本地 SKILL.md 弹窗 -->
    <Transition name="fade">
      <div v-if="editingSkill" class="skill-modal-layer" @click.self="editingSkill = null">
        <div class="skill-modal" style="width: min(820px, 100%)">
          <div class="sm-head">
            <div class="sm-title">
              <div class="skill-icon orange"><Edit3 :size="20" /></div>
              <div>
                <h3>{{ editingSkill.isNew ? '新建本地 SKILL.md' : `编辑技能 · ${editingSkill.id}` }}</h3>
                <p>保存后将直接写入 <code>skills/{{ editingSkill.id || '<id>' }}/SKILL.md</code>，短剧工坊立即生效</p>
              </div>
            </div>
            <button class="icon-btn" @click="editingSkill = null"><X :size="18" /></button>
          </div>
          <div class="sm-body">
            <div style="display: grid; grid-template-columns: 1fr 1.2fr 1fr; gap: 10px">
              <div class="form-row">
                <label>技能 ID（英文目录名）</label>
                <input v-model="editingSkill.id" class="input" :disabled="!editingSkill.isNew" placeholder="例如：drama-custom-rewrite" />
              </div>
              <div class="form-row">
                <label>技能名称</label>
                <input v-model="editingSkill.name" class="input" placeholder="例如：短剧改写 · 悬疑快节奏" />
              </div>
              <div class="form-row">
                <label>挂载阶段</label>
                <select v-model="editingSkill.stage" class="input">
                  <option v-for="st in SKILL_STAGES" :key="st.id" :value="st.id">{{ st.label }}</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <label>简介</label>
              <input v-model="editingSkill.description" class="input" placeholder="一句话说明该技能的用途和输出格式" />
            </div>
            <div class="form-row">
              <label>SKILL.md 提示词正文（Markdown）</label>
              <textarea v-model="editingSkill.body" class="textarea" rows="13" style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; line-height: 1.6"></textarea>
            </div>
          </div>
          <div class="sm-foot">
            <span class="muted small">支持完整 Markdown 格式，调用文本模型时将作为 System Prompt 注入</span>
            <div>
              <button class="btn" @click="editingSkill = null">取消</button>
              <button class="btn btn-dark" :disabled="savingSkill" @click="saveEditingSkill">
                <Loader2 v-if="savingSkill" :size="13" class="spin" />
                <Save v-else :size="13" />
                保存 SKILL.md
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 试运行本地 SKILL.md 弹窗 -->
    <Transition name="fade">
      <div v-if="testingSkill" class="skill-modal-layer" @click.self="testingSkill = null">
        <div class="skill-modal">
          <div class="sm-head">
            <div class="sm-title">
              <div class="skill-icon" :class="stageToneOf(testingSkill.stage)"><Play :size="18" /></div>
              <div>
                <h3>试运行 · {{ testingSkill.name }}</h3>
                <p>{{ testingSkill.description }}</p>
              </div>
            </div>
            <button class="icon-btn" @click="testingSkill = null"><X :size="18" /></button>
          </div>
          <div class="sm-body">
            <div class="form-row">
              <label>输入测试素材</label>
              <textarea v-model="testInput" class="textarea" rows="5" placeholder="粘贴一段小说原文、剧本或镜头描述进行测试…"></textarea>
            </div>
            <div v-if="testOutput" class="sm-output">
              <div class="sm-out-head"><span><Sparkles :size="13" /> 模型输出</span></div>
              <pre>{{ testOutput }}</pre>
            </div>
          </div>
          <div class="sm-foot">
            <span class="muted small">使用「设置 → 提示词增强」里配置的默认文本模型运行</span>
            <div>
              <button class="btn" @click="testingSkill = null">关闭</button>
              <button class="btn btn-dark" :disabled="testRunning" @click="runTestLocalSkill">
                <Loader2 v-if="testRunning" :size="13" class="spin" />
                <Play v-else :size="13" />
                {{ testRunning ? '运行中…' : '运行测试' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.skills { background: #f7f6f3; }
.skills-stats { display: flex; gap: 8px; flex-shrink: 0; }
.skills-stats > div { background: #fff; border: 1px solid var(--line); border-radius: 11px; padding: 7px 12px; display: flex; flex-direction: column; gap: 1px; min-width: 78px; box-shadow: var(--shadow-sm); }
.skills-stats span { font-size: 9.5px; color: var(--muted-2); }
.skills-stats strong { font-size: 15px; font-weight: 800; letter-spacing: -.02em; }
.skills-stats strong.ok { color: #1b8a51; }
.skills-body { flex: 1; overflow-y: auto; padding: 0 24px 28px; }
.skills-sec-head { display: flex; align-items: baseline; gap: 10px; margin: 4px 0 11px; flex-wrap: wrap; }
.skills-sec-head h2 { margin: 0; font-size: 15px; font-weight: 800; display: inline-flex; align-items: center; gap: 6px; }
.skills-sec-head > span { font-size: 10.5px; color: var(--muted-2); }
.skills-sec-head .count { font-size: 10px; font-weight: 500; background: #f1ede7; color: var(--muted); border-radius: 99px; padding: 1px 7px; }
.skill-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.skill-card { background: #fff; border: 1px solid var(--line); border-radius: 15px; padding: 16px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; transition: .2s; min-height: 186px; }
.skill-card:hover { box-shadow: var(--shadow); transform: translateY(-2px); border-color: #e0d9cf; }
.skill-top { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 11px; }
.skill-icon { width: 42px; height: 42px; border-radius: 12px; display: grid; place-items: center; flex-shrink: 0; }
.skill-icon.orange { background: #fff0e6; color: #e66031; } .skill-icon.blue { background: #ebf2fd; color: #4176d4; } .skill-icon.green { background: #eaf7ef; color: #1e955b; } .skill-icon.purple { background: #f1edff; color: #6d55cc; } .skill-icon.pink { background: #ffedf3; color: #d34e80; } .skill-icon.dark { background: #eeedea; color: #33302b; }
.skill-badges { display: flex; gap: 4px; }
.skill-card h3 { margin: 0; font-size: 14.5px; font-weight: 800; letter-spacing: -.01em; }
.skill-card > p { margin: 6px 0 13px; font-size: 11.5px; color: var(--muted); line-height: 1.65; flex: 1; }
.skill-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.skill-meta { display: inline-flex; align-items: center; gap: 4px; font-size: 9.5px; color: var(--muted-2); }
.skill-run { height: 29px; padding: 0 10px; border-radius: 8px; background: #171614; color: #fff; font-size: 11px; font-weight: 600; display: inline-flex; align-items: center; gap: 3px; transition: .15s; }
.skill-run:hover { background: var(--accent); }
.skills-two-col { display: grid; grid-template-columns: 1.05fr .95fr; gap: 18px; margin-top: 26px; }
.install-card { background: #fff; border: 1px solid var(--line); border-radius: 15px; padding: 15px; box-shadow: var(--shadow-sm); }
.install-input { display: flex; align-items: center; gap: 7px; background: #faf8f5; border: 1px solid var(--line); border-radius: 10px; padding: 5px 6px 5px 11px; color: var(--muted); }
.install-input:focus-within { border-color: #ffb69e; background: #fff; box-shadow: 0 0 0 3px rgba(255,106,61,.08); }
.install-input input { border: 0; background: transparent; outline: none; flex: 1; min-width: 0; font-size: 12px; }
.install-hints { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 11px; font-size: 10px; color: var(--muted); }
.install-hints span { display: inline-flex; align-items: center; gap: 4px; }
.install-hints svg { color: #22a05b; }
.install-warning { display: flex; gap: 7px; margin-top: 12px; padding: 9px 10px; background: #fff9f2; border: 1px solid #ffead8; border-radius: 10px; color: #99704d; }
.install-warning svg { flex-shrink: 0; margin-top: 1px; }
.install-warning p { margin: 0; font-size: 10.5px; line-height: 1.65; }
.installed-list { display: flex; flex-direction: column; gap: 7px; }
.installed-empty { min-height: 162px; background: rgba(255,255,255,.5); border: 1px dashed var(--line-strong); border-radius: 14px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; color: var(--muted-2); font-size: 11px; text-align: center; padding: 16px; }
.installed-empty strong { color: var(--ink-2); font-size: 12.5px; }
.installed-item { display: flex; gap: 9px; align-items: flex-start; background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 10px; box-shadow: var(--shadow-sm); }
.ii-icon { width: 31px; height: 31px; border-radius: 9px; background: #f5f1ec; color: var(--ink-2); display: grid; place-items: center; flex-shrink: 0; }
.ii-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ii-main strong { font-size: 12px; display: flex; align-items: center; gap: 5px; }
.ii-main strong .badge { font-size: 8.5px; padding: 1px 5px; }
.ii-url { font-size: 9.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ii-main small { font-size: 9.5px; color: var(--muted-2); line-height: 1.45; }
.skills-footer-note { display: flex; align-items: center; gap: 10px; margin-top: 22px; background: #fff; border: 1px solid var(--line); border-radius: 14px; padding: 13px 15px; box-shadow: var(--shadow-sm); flex-wrap: wrap; }
.fn-icon { width: 35px; height: 35px; border-radius: 10px; background: #fff1e7; color: var(--accent-deep); display: grid; place-items: center; flex-shrink: 0; }
.skills-footer-note > div:nth-child(2) { flex: 1; min-width: 240px; }
.skills-footer-note strong { font-size: 12px; }
.skills-footer-note p { margin: 2px 0 0; font-size: 10.5px; line-height: 1.55; color: var(--muted); }
.skill-modal-layer { position: fixed; inset: 0; z-index: 480; background: rgba(20,18,15,.38); backdrop-filter: blur(4px); display: grid; place-items: center; padding: 20px; }
.skill-modal { width: min(690px, 100%); max-height: 88vh; background: #fff; border-radius: 18px; box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden; }
.sm-head { display: flex; align-items: flex-start; justify-content: space-between; padding: 17px 19px 13px; border-bottom: 1px solid var(--line); gap: 10px; }
.sm-title { display: flex; gap: 10px; align-items: flex-start; }
.sm-title h3 { margin: 0; font-size: 15.5px; font-weight: 800; display: flex; align-items: center; gap: 6px; }
.sm-title p { margin: 4px 0 0; font-size: 11px; color: var(--muted); line-height: 1.55; }
.sm-body { flex: 1; overflow-y: auto; padding: 15px 19px; }
.form-row { margin-bottom: 11px; }
.form-row label { display: block; font-size: 11px; font-weight: 600; color: var(--ink-2); margin-bottom: 5px; }
.form-row .input, .form-row .textarea { font-size: 12.5px; padding: 9px 10px; border-radius: 9px; }
.chip-row { display: flex; gap: 5px; }
.chip-row .chip { height: 28px; font-size: 11px; }
.sm-upload { border: 1.5px dashed #d7cfc4; border-radius: 12px; background: #fbfaf8; padding: 22px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; text-align: center; cursor: pointer; color: var(--muted); transition: .15s; }
.sm-upload.compact { padding: 16px; }
.sm-upload:hover { border-color: #ffb596; background: #fff8f3; }
.sm-upload > img { max-height: 180px; border-radius: 8px; object-fit: contain; margin-bottom: 5px; }
.sm-upload-info strong { font-size: 11px; color: var(--ink-2); display: block; }
.sm-upload-info span { font-size: 10px; color: var(--muted-2); }
.sm-up-ico { width: 42px; height: 42px; border-radius: 12px; background: #fff0e6; color: var(--accent-deep); display: grid; place-items: center; margin-bottom: 3px; }
.sm-upload strong { font-size: 12px; color: var(--ink-2); }
.sm-upload span { font-size: 10px; color: var(--muted-2); }
.sm-output { margin-top: 13px; border: 1px solid #ffe0d2; border-radius: 12px; background: #fffaf6; overflow: hidden; }
.sm-out-head { display: flex; align-items: center; justify-content: space-between; padding: 9px 11px; border-bottom: 1px solid #ffe9dd; font-size: 11px; font-weight: 700; color: #a85b3b; }
.sm-out-head > span { display: inline-flex; align-items: center; gap: 5px; }
.sm-out-head .tiny { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; color: var(--accent-deep); font-weight: 500; }
.sm-output pre { margin: 0; padding: 12px; white-space: pre-wrap; word-break: break-word; font-family: var(--sans); font-size: 12px; line-height: 1.75; color: var(--ink-2); max-height: 280px; overflow-y: auto; }
.sm-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 19px; border-top: 1px solid var(--line); background: #fcfbf9; flex-wrap: wrap; }
.sm-foot > div { display: flex; gap: 6px; margin-left: auto; flex-wrap: wrap; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
@media (max-width: 1100px) { .skill-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .skills-two-col { grid-template-columns: 1fr; } }
@media (max-width: 760px) {
  .skills-stats { display: none; }
  .skills-body { padding: 0 14px 20px; }
  .skill-grid { grid-template-columns: 1fr; }
  .skill-card { min-height: 0; }
}
</style>
