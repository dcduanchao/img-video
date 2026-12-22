<script setup>
import ModelPicker from './ModelPicker.vue'
import { textGroups } from '../store.js'
defineProps({ project: Object, episode: Object, hosts: Array, jobs: Array, text: Object, working: Function })
defineEmits(['resume', 'forget', 'resume-all', 'inspect-all'])
</script>
<template>
<details class="production" :open="!!jobs.length">
  <summary>本地制作设置 · {{ project.autoRoute ? '自动选流' : '手动选流' }} · {{ jobs.length }} 个 ComfyUI 任务</summary>
  <div class="prod-row">
    <label><input type="checkbox" v-model="project.autoRoute" /> 自动选择 ComfyUI 工作流</label>
    <template v-if="project.autoRoute">
      <label v-for="key in ['imageHost','videoHost']" :key="key">{{ key === 'imageHost' ? '生图' : '视频' }}
        <select v-model="project[key]" class="input sm">
          <option value="">空闲实例</option>
          <option v-for="h in hosts" :key="h.url" :value="h.url">{{ h.name }}</option>
        </select>
      </label>
      <small>按实例分配，单镜和资产手选优先。首尾帧模式可用 FL2VA，多图用 Ref2VA。</small>
    </template>
  </div>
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
</style>
