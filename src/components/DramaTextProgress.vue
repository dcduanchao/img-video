<script setup>
import { computed } from 'vue'
const props=defineProps({job:Object,kind:String})
const entries=computed(()=>Object.entries(props.job?.parts||{}).sort((a,b)=>Number(a[0])-Number(b[0])))
</script>
<template>
  <section v-if="job.running||job.error" class="text-progress">
    <div class="progress-heading"><strong>{{ job.running?'实时任务结果（草稿，全部成功后正式保存）':'任务未完成，已完成块保留' }}</strong><span>{{ job.completed }}/{{ job.total || '?' }} 块</span></div>
    <progress :value="job.completed" :max="job.total||1"></progress>
    <small>{{ job.error || job.progress }}</small>
    <details v-for="[key,part] in entries" :key="key">
      <summary>第 {{ Number(key)+1 }} 块 · {{ typeof part==='string'?part.length+' 字':part.length+' 项' }} · 已返回</summary>
      <pre v-if="typeof part==='string'">{{ part }}</pre>
      <ul v-else><li v-for="(item,i) in part" :key="i"><strong>{{ item.name || item.title || '镜头 '+(i+1) }}</strong> {{ item.description || item.summary || item.appearance }} <span v-if="item.duration"> · {{ item.duration }}s</span></li></ul>
    </details>
  </section>
</template>
<style scoped>
.text-progress{border:1px solid var(--border,#dadada);border-radius:10px;padding:12px;margin:8px 14px;max-height:340px;overflow:auto;display:grid;gap:7px}
.progress-heading{display:flex;justify-content:space-between;gap:12px;font-size:13px}
progress{width:100%;height:8px;accent-color:#39a56c}
details{border-top:1px solid var(--border,#ddd);padding-top:8px;font-size:12px}summary{cursor:pointer}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;max-height:240px;overflow:auto}
ul{padding-left:18px;margin:8px 0}li{padding:4px}
</style>
