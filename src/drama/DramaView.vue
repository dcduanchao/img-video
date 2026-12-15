<script setup>
import { computed, ref } from 'vue'
import { state, createCanvas, addAssetObjectToCanvas, textGroups, imageGroups, videoGroups, srcOf, importImageFiles } from '../store.js'
import { film, newProject, newAsset, newShot, writeScript, extractAssets, splitShots, generateAsset, generateShotImage, generateShotVideo, compose, generateAssetPrompt, generateImagePrompt, generateVideoPrompt } from './filmStore.js'
import { skillIds, readSkill, saveSkill, resetSkill } from './skillRunner.js'
const selectedSkill=ref(skillIds[0] || '')
const skillText=ref(readSkill(selectedSkill.value))
function selectSkill(id) { selectedSkill.value=id; skillText.value=readSkill(id) }
function saveCurrentSkill() { run('保存技能…',()=>saveSkill(selectedSkill.value,skillText.value)) }
function restoreSkill() { run('恢复技能…',()=>{resetSkill(selectedSkill.value);skillText.value=readSkill(selectedSkill.value)}) }
const p = computed(() => film.projects.find(x => x.id === film.activeId))
const tab = ref('script')
const kinds = {character:'角色',scene:'场景',prop:'道具'}
const tabs = {script:'剧本创作',assets:'角色 / 场景 / 道具',shots:'智能分镜',export:'成片导出',skills:'影视 Skills'}
const options = groups => groups.flatMap(g => g.models.map(model => ({value:JSON.stringify({channelId:g.id,model}),label:g.name+' / '+model})))
const selectors = computed(() => [{key:'textChoice',label:'文本模型',items:options(textGroups.value)},{key:'imageChoice',label:'生图模型',items:options(imageGroups.value)},{key:'videoChoice',label:'视频模型',items:options(videoGroups.value)}])
async function run(label, fn) {
  if (film.busy) return
  film.busy = true; film.progress = label; film.error = ''
  try { await fn(); film.progress = '操作完成' }
  catch(e) { film.error = String(e.message || e); film.progress = '' }
  finally { film.busy = false }
}
function addProject() { newProject(); tab.value = 'script' }
function removeProject() {
  if (!p.value || !confirm('删除当前影视项目？已有素材库作品不会删除。')) return
  film.projects = film.projects.filter(x => x.id !== film.activeId)
  film.activeId = film.projects[0]?.id || ''
}
function removeAsset(a) {
  p.value.assets = p.value.assets.filter(x => x.id !== a.id)
  for (const s of p.value.shots) s.assetIds = s.assetIds.filter(id => id !== a.id)
}
function move(i,d) {
  const list = p.value.shots
  if (i+d < 0 || i+d >= list.length) return
  const [s] = list.splice(i,1); list.splice(i+d,0,s); p.value.output = ''
}
function removeShot(s) { p.value.shots = p.value.shots.filter(x=>x.id!==s.id); p.value.output='' }
function split() {
  if (p.value.shots.length && !confirm('重新拆分将替换当前分镜，继续？')) return
  run('正在拆分分镜…', async()=>{ await splitShots(p.value); tab.value='shots' })
}
function upload(target,e) {
  const files = Array.from(e.target.files || []); e.target.value=''
  run('导入参考图…',async()=>{const [item] = await importImageFiles(files,{max:1}); if(item) target.image=item })
}
function exportCanvas() {
  const project = p.value
  createCanvas(project.title + ' · 分镜快照')
  for (const [i,s] of project.shots.entries()) {
    const x = 100 + i * 340
    addAssetObjectToCanvas({type:'text',title:'镜头 '+(i+1)+' · '+s.title,text:[s.scene,s.action,s.camera,s.dialogue,s.videoPrompt].filter(Boolean).join('\n'),x,y:100,meta:{filmShotId:s.id}})
    if (s.image) addAssetObjectToCanvas({...s.image,type:'image',title:'分镜图 '+(i+1),x,y:380,meta:{filmShotId:s.id}})
    if (s.video) addAssetObjectToCanvas({...s.video,type:'video',title:'视频 '+(i+1),x,y:660,meta:{filmShotId:s.id}})
  }
  state.view = 'canvas'
}
function batchPrompts(kind) {
  const project=p.value
  run('批量生成提示词…',async()=>{
    for(const [i,s] of project.shots.entries()) {
      if(kind==='video'?s.videoPrompt:s.imagePrompt) continue
      film.progress='提示词 '+(i+1)+' / '+project.shots.length
      await (kind==='video'?generateVideoPrompt(project,s):generateImagePrompt(project,s))
    }
  })
}
function batch(kind) {
  const project = p.value
  run('批量生成…',async()=>{
    for (const [i,s] of project.shots.entries()) {
      if (kind==='video' ? s.video : s.image) continue
      film.progress = '生成镜头 '+(i+1)+' / '+project.shots.length
      await (kind==='video' ? generateShotVideo(project,s) : generateShotImage(project,s))
    }
  })
}
</script>

<template>
  <section class="film">
    <header class="heading"><div><h1>影视创作</h1><p>从剧本、视觉资产、分镜到成片</p></div><button class="primary" :disabled="film.busy" @click="addProject">＋ 新建项目</button></header>
    <div v-if="film.storageError" role="alert" class="error">{{film.storageError}}</div>
    <div v-if="film.error" role="alert" class="error">{{film.error}}</div>
    <p v-if="film.progress" aria-live="polite">{{film.progress}}</p>
    <div v-if="!p" class="empty">还没有影视项目。点击「新建项目」开始创作。</div>
    <template v-else>
      <fieldset :disabled="film.busy">
        <div class="panel settings">
          <label>当前项目<select v-model="film.activeId"><option v-for="x in film.projects" :key="x.id" :value="x.id">{{x.title}}</option></select></label>
          <label>项目名称<input v-model="p.title"></label>
          <label>视觉风格<input v-model="p.style"></label>
          <label>画幅<select v-model="p.aspect"><option>16:9</option><option>9:16</option><option>1:1</option></select></label>
          <label v-for="s in selectors" :key="s.key">{{s.label}}<select v-model="p[s.key]"><option value="">选择模型</option><option v-for="o in s.items" :key="o.value" :value="o.value">{{o.label}}</option></select></label>
          <label>视频提示词 Skill<select :value="p.videoSkill || 'auto'" @change="p.videoSkill=$event.target.value"><option value="auto">自动选择</option><option value="video-prompt">通用</option><option value="video-prompt-minimax-h3">MiniMax H3</option></select></label><button @click="removeProject">删除项目</button>
        </div>
        <nav class="tabs"><button v-for="(label,key) in tabs" :key="key" :class="{active:tab===key}" @click="tab=key">{{label}}</button></nav>
        <div v-if="tab==='script'" class="panel">
          <h2>剧本 / 故事梗概</h2>
          <textarea v-model="p.script" rows="15" placeholder="输入原创故事、剧本或分场描述…"></textarea>
          <div class="actions"><button @click="run('AI 编写剧本…',()=>writeScript(p))">AI 改写剧本</button><button @click="run('提取视觉资产…',async()=>{await extractAssets(p);tab='assets'})">AI 提取资产</button><button class="primary" @click="split">AI 拆分分镜</button></div>
        </div>
        <div v-if="tab==='skills'" class="panel">
          <h2>影视 Skill 管理</h2><p>修改 Markdown 技能规范后立即用于下一次 AI 调用；本地保存，不修改仓库默认文件。</p>
          <label>技能<select :value="selectedSkill" @change="selectSkill($event.target.value)"><option v-for="id in skillIds" :key="id" :value="id">{{id}}</option></select></label>
          <textarea v-model="skillText" rows="18"></textarea><div class="actions"><button class="primary" @click="saveCurrentSkill">保存技能</button><button @click="restoreSkill">恢复默认</button></div>
        </div>
        <div v-if="tab==='assets'">
          <div class="actions"><button v-for="(label,kind) in kinds" :key="kind" @click="p.assets.push(newAsset(kind))">＋ {{label}}</button><button @click="run('提取资产…',()=>extractAssets(p))">AI 提取全部资产</button><button v-for="(label,kind) in kinds" :key="'extract-'+kind" @click="run('提取'+label,()=>extractAssets(p,kind))">AI 提取{{label}}</button></div>
          <div class="cards"><article v-for="a in p.assets" :key="a.id" class="panel">
            <label>{{kinds[a.kind]}}名称<input v-model="a.name"></label><label>外观描述<textarea v-model="a.description" rows="4"></textarea></label><label v-if="a.kind==='scene'">时间段<input v-model="a.time"></label><label>最终生图提示词<textarea v-model="a.finalPrompt" rows="4"></textarea></label><button @click="run('生成资产提示词…',()=>generateAssetPrompt(p,a))">AI 生成资产提示词</button>
            <img v-if="srcOf(a.image)" :src="srcOf(a.image)" :alt="a.name">
            <label>上传参考图<input type="file" accept="image/png,image/jpeg,image/webp" @change="upload(a,$event)"></label>
            <div class="actions"><button class="primary" @click="run('生成资产…',()=>generateAsset(p,a))">生成参考图</button><button @click="removeAsset(a)">移除</button></div>
          </article></div>
        </div>
        <div v-if="tab==='shots'">
          <div class="actions"><button @click="p.shots.push(newShot());p.output=''">＋ 添加镜头</button><button @click="split">AI 拆分</button><button :disabled="!p.shots.length" @click="exportCanvas">导出分镜到画布</button><button @click="batchPrompts('image')">批量生成生图脚本</button><button @click="batchPrompts('video')">批量生成视频脚本</button><button @click="batch('image')">批量补齐分镜图</button><button class="primary" @click="batch('video')">批量补齐视频</button></div>
          <article v-for="(s,i) in p.shots" :key="s.id" class="panel shot">
            <div class="actions"><strong>镜头 {{i+1}}</strong><span>{{s.status}}</span><button :disabled="i===0" @click="move(i,-1)">↑</button><button :disabled="i===p.shots.length-1" @click="move(i,1)">↓</button><button @click="removeShot(s)">移除</button></div>
            <div class="settings"><label>镜头名称<input v-model="s.title"></label><label>场景<input v-model="s.scene"></label><label>景别 / 运镜<input v-model="s.camera"></label><label>秒数<input type="number" min="1" max="15" v-model.number="s.seconds"></label></div>
            <label>动作<textarea v-model="s.action" rows="2"></textarea></label><label>对白<textarea v-model="s.dialogue" rows="2"></textarea></label>
            <div class="actions"><label v-for="a in p.assets" :key="a.id" class="check"><input type="checkbox" v-model="s.assetIds" :value="a.id">{{a.name || kinds[a.kind]}}</label></div>
            <label>开场站位<textarea v-model="s.blockingStart" rows="2"></textarea></label><label>结尾站位<textarea v-model="s.blockingEnd" rows="2"></textarea></label><label>氛围 / 光线<input v-model="s.atmosphere"></label><label>环境音<input v-model="s.sound"></label>
            <div v-if="s.subshots?.length" class="panel"><strong>子镜头时间轴</strong><div v-for="(sub,j) in s.subshots" :key="j" class="settings"><label>开始<input type="number" v-model.number="sub.start"></label><label>结束<input type="number" v-model.number="sub.end"></label><label>景别<input v-model="sub.framing"></label><label>运镜<input v-model="sub.camera"></label><label>动作<textarea v-model="sub.action" rows="2"></textarea></label><label>对白<textarea v-model="sub.dialogue" rows="2"></textarea></label></div></div>
            <button @click="run('生成生图脚本…',()=>generateImagePrompt(p,s))">AI 生成生图脚本</button><button @click="run('生成视频脚本…',()=>generateVideoPrompt(p,s))">AI 生成视频脚本</button>
            <label>生图提示词<textarea v-model="s.imagePrompt" rows="3"></textarea></label><label>视频提示词<textarea v-model="s.videoPrompt" rows="3"></textarea></label>
            <label class="check"><input type="checkbox" v-model="s.continuity" :disabled="i===0">使用上一镜尾帧接戏（需支持首帧的模型）</label>
            <div class="media"><img v-if="srcOf(s.image)" :src="srcOf(s.image)" alt="分镜图"><video v-if="s.video?.src" :src="s.video.src" controls preload="metadata"></video></div>
            <label>上传分镜图<input type="file" accept="image/png,image/jpeg,image/webp" @change="upload(s,$event)"></label>
            <p v-if="s.error" class="error">{{s.error}}</p>
            <div class="actions"><button @click="run('生成分镜图…',()=>generateShotImage(p,s))">生成分镜图</button><button class="primary" @click="run('生成视频…',()=>generateShotVideo(p,s))">生成视频</button></div>
          </article>
        </div>
        <div v-if="tab==='export'" class="panel">
          <h2>镜头时间线</h2>
          <div class="timeline"><div v-for="(s,i) in p.shots" :key="s.id" :style="{flexGrow:Math.max(1,s.video?.duration||s.seconds||5)}">{{i+1}} · {{s.title || '镜头'}}<small>{{s.video?.duration||s.seconds}} 秒 · {{s.video?'已生成':'待生成'}}</small></div></div>
          <p>共 {{p.shots.length}} 个镜头；计划时长 {{p.shots.reduce((n,s)=>n+(Number(s.video?.duration||s.seconds)||0),0)}} 秒。</p>
          <button class="primary" @click="run('FFmpeg 合成…',()=>compose(p))">合成全部镜头</button>
          <video v-if="p.output" :src="p.output" controls preload="metadata"></video>
          <a v-if="p.output" :href="p.output" download>下载成片</a>
        </div>
      </fieldset>
    </template>
  </section>
</template>

<style scoped>
.film{height:100%;overflow:auto;padding:24px; color:var(--ink);background:var(--bg)}
.heading,.actions,.tabs{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.heading{justify-content:space-between;margin-bottom:16px}.heading h1{font-size:24px;margin:0}.heading p,p{color:var(--muted);margin:8px 0}
fieldset{border:0;padding:0;margin:0;min-width:0}.panel,.empty{border:1px solid var(--line);background:var(--panel);border-radius:12px;padding:16px;margin:12px 0}.settings,.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:12px}.cards .panel{margin:0}.cards{margin-top:12px}.tabs{margin:16px 0}.film button{border:1px solid var(--line);border-radius:8px;padding:8px 12px;background:var(--panel);color:var(--ink);cursor:pointer}.film button:disabled,fieldset:disabled{opacity:.65}.film .primary,.film .active{background:var(--ink);color:var(--panel)}label{display:grid;gap:5px;font-size:13px;margin:6px 0;min-width:0}.film input:not([type=checkbox]),.film textarea,.film select{width:100%;min-width:0;border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:7px;padding:8px;font:inherit}.film textarea{resize:vertical}.check{display:flex;align-items:center;gap:5px}.film img,.film video{max-width:100%;max-height:320px;border-radius:8px;object-fit:contain}.media{display:flex;gap:10px;flex-wrap:wrap}.media>*{max-width:min(100%,400px)}.timeline{display:flex;gap:5px;overflow:auto;margin:12px 0}.timeline>div{min-width:110px;border:1px solid var(--line);border-radius:8px;padding:10px;background:var(--panel-soft)}small{display:block;color:var(--muted)}.error{color:#d44c43;overflow-wrap:anywhere}.film a{display:block;margin-top:10px;text-decoration:underline}@media(max-width:600px){.film{padding:12px}.settings,.cards{grid-template-columns:1fr}}
</style>
