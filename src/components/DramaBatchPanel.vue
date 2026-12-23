<script setup>
import {computed,ref,watch} from 'vue'
import {phaseLabels,summarizeBatch} from '../lib/dramaBatch.js'
const props=defineProps({batch:Object,title:String})
const emit=defineEmits(['locate'])
const filter=ref('all')
watch(()=>props.batch?.startedAt,()=>{filter.value='all'})
const stats=computed(()=>summarizeBatch(props.batch))
const rank={running:0,saving:1,preparing:2,queued:3,failed:4,skipped:5,done:6}
const rows=computed(()=>{
  const batch=props.batch;if(!batch)return []
  const result=batch.order.map(id=>batch.records[id])
  const filtered=filter.value==='all'?result:result.filter(r=>filter.value==='active'?['running','saving','preparing'].includes(r.phase):r.phase===filter.value)
  return filtered.sort((a,b)=>rank[a.phase]-rank[b.phase])
})
const tabs=computed(()=>[
  ['all','全部',stats.value.total],['active','进行中',stats.value.active+stats.value.preparing],
  ['queued','排队',stats.value.queued],['done','完成',stats.value.done],
  ['failed','失败',stats.value.failed],['skipped','跳过',stats.value.skipped],
])
</script>
<template>
<section v-if="batch" class="batch-panel" aria-label="本批任务进度">
  <div class="batch-head">
    <strong>{{ title }} · {{ batch.running ? '进行中' : '已结束' }}</strong>
    <span class="batch-total">已处理 {{ stats.finished }}/{{ stats.total }}</span>
  </div>
  <div class="batch-bar"><div :style="{width: (stats.total ? stats.finished/stats.total*100 : 0)+'%'}"></div></div>
  <div class="batch-counters">
    <span class="batch-chip running">执行 {{ stats.active }}</span>
    <span class="batch-chip preparing">准备 {{ stats.preparing }}</span>
    <span class="batch-chip queued">排队 {{ stats.queued }}</span>
    <span class="batch-chip done">成功 {{ stats.done }}</span>
    <span class="batch-chip failed">失败 {{ stats.failed }}</span>
    <span v-if="stats.skipped" class="batch-chip skipped">跳过 {{ stats.skipped }}</span>
  </div>
  <div class="batch-tabs">
    <button v-for="[key,label,count] in tabs" :key="key" class="btn btn-xs" :class="{'btn-dark':filter===key}" @click="filter=key">{{ label }} {{ count }}</button>
  </div>
  <div class="batch-rows">
    <div v-for="row in rows" :key="row.id" class="batch-row">
      <span class="batch-chip" :class="row.phase">{{ phaseLabels[row.phase] }}</span>
      <button class="batch-name" :title="row.label" @click="emit('locate',row.ownerId||row.id)">{{ row.label }}</button>
      <span class="batch-model" :title="[row.host,row.model].filter(Boolean).join(' · ')">{{ [row.host,row.model].filter(Boolean).join(' · ') || '等待分配' }}</span>
      <span class="batch-message" :title="row.message">{{ row.message }}</span>
    </div>
    <div v-if="!rows.length" class="batch-empty">当前筛选无任务</div>
  </div>
</section>
</template>
<style scoped>
.batch-panel{border:1px solid var(--line);border-radius:10px;padding:12px;margin-bottom:14px;background:var(--panel);font-size:12.5px}
.batch-head,.batch-counters,.batch-tabs{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.batch-head{justify-content:space-between;font-size:14px}
.batch-total{color:var(--muted);font-size:12px}
.batch-bar{height:5px;background:var(--line);border-radius:10px;overflow:hidden;margin:10px 0}
.batch-bar>div{height:100%;background:#18a058;transition:width .2s}
.batch-chip{font-size:11px;font-weight:600;border-radius:5px;padding:3px 7px;white-space:nowrap;justify-self:start;background:var(--bg);color:var(--muted)}
.batch-chip.running,.batch-chip.saving{background:#dbeafe;color:#1d4ed8}.batch-chip.preparing{background:#e0e7ff;color:#4338ca}.batch-chip.done{background:#dcfce7;color:#166534}.batch-chip.failed{background:#fee2e2;color:#b91c1c}.batch-chip.queued{background:#fef3c7;color:#92400e}
.batch-tabs{margin:9px 0}
.batch-rows{max-height:260px;overflow:auto;border-top:1px solid var(--line)}
.batch-row{display:grid;grid-template-columns:66px minmax(95px,1fr) minmax(120px,1.25fr) minmax(120px,2fr);gap:8px;align-items:center;border-bottom:1px solid var(--line);padding:6px 0}
.batch-row span,.batch-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.batch-name{border:0;background:none;text-align:left;color:var(--ink);font:inherit;cursor:pointer;padding:0}
.batch-name:hover{text-decoration:underline}.batch-model,.batch-message,.batch-empty{color:var(--muted)}
.batch-empty{padding:8px 0}
@media(max-width:700px){.batch-row{grid-template-columns:60px 1fr}.batch-model,.batch-message{grid-column:2}}
</style>
