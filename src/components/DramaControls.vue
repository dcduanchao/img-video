<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { isComfyChannelId, isComfyHostAlive } from '../lib/concurrency.js'
import ModelPicker from './ModelPicker.vue'
import { state, textGroups, persistDramas } from '../store.js'
const props = defineProps({ project:Object, episode:Object, hosts:Array, jobs:Array, text:Object, image:Object, video:Object, working:Function })
const autoKinds = computed(()=>[
  ...(isComfyChannelId(props.image?.channelId)?['imageHosts']:[]),
  ...(isComfyChannelId(props.video?.channelId)?['videoHosts']:[]),
])
const live=ref({}),checking=ref(false)
let generation=0,timer
async function refreshOnline(){
  if(!autoKinds.value.length||checking.value)return
  const current=++generation, hosts=[...(props.hosts||[])]
  checking.value=true
  try {
    const results=await Promise.all(hosts.map(async h=>[h.url,await isComfyHostAlive(h.url)]))
    if(current===generation)live.value=Object.fromEntries(results)
  }finally{if(current===generation)checking.value=false}
}
watch(()=>[...autoKinds.value,...(props.hosts||[]).map(h=>h.url)].join('|'),()=>{
  generation++;checking.value=false;live.value={};void refreshOnline()
},{immediate:true})
onMounted(()=>{timer=setInterval(refreshOnline,10000)})
onBeforeUnmount(()=>{generation++;clearInterval(timer)})
const selected=key=>Array.isArray(props.project?.[key])?props.project[key]:[]
function selectAll(key){props.project[key]=[];persistDramas()}
function toggleHost(key,url,checked){
  const urls=new Set(selected(key))
  if(checked)urls.add(url);else urls.delete(url)
  props.project[key]=[...urls];persistDramas()
}
function liveSelected(key){
  const urls=selected(key)
  return (props.hosts||[]).filter(h=>live.value[h.url]&&(!urls.length||urls.includes(h.url))).length
}
defineEmits(['resume','forget','resume-all','inspect-all'])
</script>
<template>
<details class="production" :open="!!jobs.length">
  <summary>本地制作设置 · {{ project.autoRoute && autoKinds.length ? 'ComfyUI 自动选流' : '跟随顶栏模型' }} · {{ jobs.length }} 个 ComfyUI 任务</summary>
  <div class="prod-row">
    <label><input type="checkbox" v-model="project.autoRoute" :disabled="!autoKinds.length" /> 仅 ComfyUI 渠道自动选择工作流</label>
    <small>仅 ComfyUI 渠道生效；其他渠道严格跟随顶栏。</small>
  </div>
  <template v-if="autoKinds.length">
    <div class="prod-row">
      <button class="btn btn-xs" :disabled="checking" @click="refreshOnline">{{ checking ? '检测中…' : '检测实例状态' }}</button>
      <small>配置 {{ hosts.length }} 台，当前在线 {{ hosts.filter(h=>live[h.url]).length }} 台；提交前还会验证工作流节点。已提交任务仍在原实例运行。</small>
    </div>
    <div v-for="key in autoKinds" :key="key" class="prod-row node-pool-row">
      <strong>{{ key==='imageHosts'?'生图实例':'视频实例' }}</strong>
      <button class="btn btn-xs" :class="{'btn-dark':!selected(key).length}" @click="selectAll(key)">全部在线</button>
      <label v-for="h in hosts" :key="h.url" class="host-check">
        <input type="checkbox" :checked="selected(key).includes(h.url)" :disabled="live[h.url]===false&&!selected(key).includes(h.url)" @change="toggleHost(key,h.url,$event.target.checked)" />
        {{ h.name }} <span :class="live[h.url]?'host-up':'host-down'">{{ live[h.url]===undefined?'待检测':live[h.url]?'在线':'离线' }}</span>
      </label>
      <small>可用已选 {{ liveSelected(key) }} 台 / 并发最多 {{ liveSelected(key)*(Number(state.settings.comfyui?.perHostConcurrent)||1) }}。清空指定实例即恢复全部在线。</small>
    </div>
  </template>
  <div class="prod-row" v-if="episode.step === 'video'">
    <label><input type="checkbox" v-model="episode.autoReview" /> 出片后自动质检</label>
    <ModelPicker :groups="textGroups" :model-value="episode.reviewModel || text" compact placeholder="选择视觉模型" @update:model-value="episode.reviewModel = $event" />
    <button class="btn btn-xs" @click="$emit('inspect-all')" >质检未检查的片段</button>
    <small>质检会向所选模型发送提示词、对白、最多 4 张参考图和 5 帧截图，不含音频。</small>
  </div>
  <button v-if="jobs.length" class="btn btn-xs" @click="$emit('resume-all')" >恢复所有中断任务</button>
  <div v-for="j in jobs" :key="j.id" class="prod-row">
    <span>{{ j.title || j.name }} · {{ j.pendingJob.model }} · {{ j.pendingJob.promptId }}</span>
    <button class="btn btn-xs" :disabled="working(j)" @click="$emit('resume',j)">恢复查询</button>
    <button class="btn btn-xs" :disabled="working(j)" @click="$emit('forget',j)">解除关联</button>
  </div>
</details>
</template>
<style scoped>
.production { border:1px solid var(--line); border-radius:10px; padding:12px; margin-bottom:14px; font-size:13px; }
summary { cursor:pointer; font-weight:600; }
.prod-row { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin:10px 0; overflow-wrap:anywhere; }
.prod-row select { width:auto; max-width:200px; }
.host-up{color:#15935d}.host-down{color:var(--muted)}.host-check{display:flex;gap:5px;align-items:center;padding:4px 8px;border:1px solid var(--line);border-radius:6px}
</style>
