<script setup>
import { computed } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import { NodeResizer } from '@vue-flow/node-resizer'
import {
  Type, Image as ImageIcon, Video, Sparkles, Clapperboard, FileText, PencilRuler,
  Play, Loader2, Maximize2, FolderPlus, Copy, Trash2, Frame, AlertCircle, Link2, Lock, Unlock,
  Download, Plus, Compass,
} from 'lucide-vue-next'
import ModelPicker from './ModelPicker.vue'
import { srcOf, imageGroups, videoGroups } from '../store.js'

const props = defineProps({
  id: { type: String, required: true },
  data: { type: Object, required: true },
  selected: { type: Boolean, default: false },
})

const node = computed(() => props.data.node)
const actions = computed(() => props.data.actions)
const stats = computed(() => props.data.stats || { texts: 0, refs: 0 })
const isRunning = computed(() => Boolean(props.data.running))
const isLocked = computed(() => Boolean(node.value?.meta?.locked))

const kind = computed(() => {
  const n = node.value
  if (!n) return 'text'
  if (n.type === 'config') return n.meta?.kind === 'video' ? 'video_gen' : 'image_gen'
  return n.type || 'text'
})

const mediaSrc = computed(() => srcOf(node.value))

const headerMeta = computed(() => {
  switch (kind.value) {
    case 'text': return { icon: Type, label: '文本 / 提示词', tone: 'blue' }
    case 'image_gen': return { icon: Sparkles, label: 'AI 图像生成', tone: 'orange' }
    case 'video_gen': return { icon: Clapperboard, label: 'AI 视频生成', tone: 'purple' }
    case 'image': return { icon: ImageIcon, label: node.value.meta?.source === 'generated' ? '生成图片' : '图片素材', tone: 'green' }
    case 'sketch': return { icon: PencilRuler, label: '手绘画板', tone: 'green' }
    case 'video': return { icon: Video, label: node.value.meta?.source === 'compose' ? '拼接成片' : '视频片段', tone: 'pink' }
    case 'storyboard': return { icon: Clapperboard, label: `分镜 (${(node.value.meta?.shots || []).length})`, tone: 'purple' }
    case 'stage': return { icon: Compass, label: '3D 导演台', tone: 'orange' }
    default: return { icon: FileText, label: '文件节点', tone: 'neutral' }
  }
})

const configGroups = computed(() => (kind.value === 'video_gen' ? videoGroups.value : imageGroups.value))
const configModel = computed({
  get: () => ({ channelId: node.value?.channelId || '', model: node.value?.model || '' }),
  set: (v) => {
    if (!node.value) return
    node.value.channelId = v.channelId
    node.value.model = v.model
    actions.value?.touch?.()
  },
})

function onResizeEnd(params) {
  const w = Math.round(params?.params?.width || 0)
  const h = Math.round(params?.params?.height || 0)
  if (w > 120 && h > 80) actions.value?.resize?.(node.value.id, w, h)
}

function setMeta(key, val) {
  if (!node.value) return
  if (!node.value.meta) node.value.meta = {}
  node.value.meta[key] = val
  actions.value?.touch?.()
}
</script>

<template>
  <div
    class="cf-node"
    :class="[`tone-${headerMeta.tone}`, { selected, running: isRunning, locked: isLocked }]"
    @dblclick.stop="actions?.openDefault?.(node)"
  >
    <NodeResizer
      :is-visible="selected && !isLocked"
      :min-width="200"
      :min-height="120"
      color="var(--accent, #ff6a3d)"
      handle-class-name="cf-resize-handle"
      line-class-name="cf-resize-line"
      @resize-end="onResizeEnd"
    />

    <!-- 左侧输入锚点（文本节点通常作为源头，但也保留连入便于扩展） -->
    <Handle
      v-if="kind !== 'text'"
      type="target"
      :position="Position.Left"
      class="cf-handle cf-handle-in"
      title="连入上游文本或参考图"
    />

    <!-- 右侧输出锚点 -->
    <Handle
      type="source"
      :position="Position.Right"
      class="cf-handle cf-handle-out"
      title="拖出连线到下游生成节点"
    />

    <!-- 顶部标题栏（拖动句柄） -->
    <header class="cf-head">
      <span class="cf-ico" :class="`tone-${headerMeta.tone}`">
        <component :is="headerMeta.icon" :size="13" />
      </span>
      <input
        v-model="node.title"
        class="cf-title nodrag"
        :placeholder="headerMeta.label"
        :disabled="isLocked"
        @change="actions?.touch?.()"
      />
      <div class="cf-head-actions nodrag">
        <button class="cf-ibtn" :title="isLocked ? '解锁' : '锁定'" @click.stop="actions?.toggleLock?.(node)">
          <Lock v-if="isLocked" :size="11" />
          <Unlock v-else :size="11" />
        </button>
        <button class="cf-ibtn" title="复制节点" @click.stop="actions?.duplicate?.(node)">
          <Copy :size="11" />
        </button>
        <button v-if="!isLocked" class="cf-ibtn danger" title="删除节点" @click.stop="actions?.remove?.(node)">
          <Trash2 :size="11" />
        </button>
      </div>
    </header>

    <!-- 1. 文本节点 -->
    <div v-if="kind === 'text'" class="cf-body cf-text-body">
      <textarea
        v-model="node.text"
        class="cf-textarea nodrag nowheel"
        placeholder="输入画面提示词、剧情描述或角色设定…&#10;从右侧圆点连线到「AI 图像/视频生成」节点即可作为输入。"
        :disabled="isLocked"
        @input="actions?.touch?.()"
      ></textarea>
      <div class="cf-foot-bar nodrag">
        <span>{{ (node.text || '').length }} 字</span>
        <button class="cf-chip-btn" @click.stop="actions?.spawnDownstream?.(node, 'image')">
          <Plus :size="11" /> 接生图
        </button>
        <button class="cf-chip-btn" @click.stop="actions?.spawnDownstream?.(node, 'video')">
          <Plus :size="11" /> 接生视频
        </button>
      </div>
    </div>

    <!-- 2. AI 图像 / 视频生成节点 -->
    <div v-else-if="kind === 'image_gen' || kind === 'video_gen'" class="cf-body cf-gen-body">
      <div class="cf-model-row nodrag">
        <ModelPicker
          v-model="configModel"
          :groups="configGroups"
          :placeholder="kind === 'video_gen' ? '选择视频模型' : '选择图像模型'"
          compact
        />
      </div>

      <textarea
        v-model="node.prompt"
        class="cf-textarea compact nodrag nowheel"
        :placeholder="stats.texts ? `已连入 ${stats.texts} 个文本节点（此处可留空或补充提示词）…` : '输入提示词，或从左侧连入文本/参考图节点…'"
        rows="3"
        @input="actions?.touch?.()"
      ></textarea>

      <div class="cf-param-row nodrag">
        <select :value="node.meta?.ratio || (kind === 'video_gen' ? '16:9' : '1:1')" class="cf-sel" @change="setMeta('ratio', $event.target.value)">
          <option value="1:1">1:1</option>
          <option value="3:4">3:4</option>
          <option value="4:3">4:3</option>
          <option value="9:16">9:16</option>
          <option value="16:9">16:9</option>
          <option value="21:9">21:9</option>
        </select>
        <select v-if="kind === 'image_gen'" :value="node.meta?.count || 1" class="cf-sel" @change="setMeta('count', Number($event.target.value))">
          <option :value="1">1 张</option>
          <option :value="2">2 张</option>
          <option :value="4">4 张</option>
        </select>
        <select v-else :value="node.meta?.duration || 5" class="cf-sel" @change="setMeta('duration', Number($event.target.value))">
          <option :value="5">5 秒</option>
          <option :value="8">8 秒</option>
          <option :value="10">10 秒</option>
          <option :value="15">15 秒</option>
        </select>
        <span v-if="stats.texts || stats.refs" class="cf-link-badge" title="已连入的上游节点">
          <Link2 :size="10" /> {{ stats.texts ? `${stats.texts}文` : '' }} {{ stats.refs ? `${stats.refs}图` : '' }}
        </span>
      </div>

      <div v-if="node.meta?.error" class="cf-err nodrag">
        <AlertCircle :size="12" /> <span>{{ node.meta.error }}</span>
      </div>

      <button
        class="cf-run-btn nodrag"
        :class="{ busy: isRunning }"
        :disabled="isRunning"
        @click.stop="actions?.runConfig?.(node)"
      >
        <Loader2 v-if="isRunning" :size="13" class="spin" />
        <Play v-else :size="13" fill="currentColor" />
        {{ isRunning ? '生成中…' : (kind === 'video_gen' ? '生成视频' : '生成图像') }}
      </button>
    </div>

    <!-- 3. 图片 / 手绘节点 -->
    <div v-else-if="kind === 'image' || kind === 'sketch'" class="cf-body cf-media-body">
      <div class="cf-media-wrap">
        <img v-if="mediaSrc" :src="mediaSrc" :alt="node.title" draggable="false" />
        <div v-else class="cf-media-empty"><ImageIcon :size="22" /><span>暂无图片</span></div>
        <div v-if="mediaSrc" class="cf-media-hover nodrag">
          <button class="cf-mbtn" title="大图预览" @click.stop="actions?.preview?.(node)"><Maximize2 :size="13" /></button>
          <button class="cf-mbtn" title="下载" @click.stop="actions?.download?.(node)"><Download :size="13" /></button>
          <button class="cf-mbtn" title="存到素材库" @click.stop="actions?.toGallery?.(node)"><FolderPlus :size="13" /></button>
          <button class="cf-mbtn" title="作为参考图接生图" @click.stop="actions?.spawnDownstream?.(node, 'image')"><Sparkles :size="13" /></button>
          <button class="cf-mbtn" title="作为首帧接生视频" @click.stop="actions?.spawnDownstream?.(node, 'video')"><Clapperboard :size="13" /></button>
        </div>
      </div>
      <div v-if="node.model || node.meta?.ratio" class="cf-foot-bar">
        <span class="cf-truncate">{{ node.model || headerMeta.label }}</span>
        <span v-if="node.meta?.ratio">{{ node.meta.ratio }}</span>
      </div>
    </div>

    <!-- 4. 视频节点 -->
    <div v-else-if="kind === 'video'" class="cf-body cf-media-body">
      <div class="cf-media-wrap dark">
        <video v-if="mediaSrc" :src="mediaSrc" controls playsinline preload="metadata" class="nodrag"></video>
        <div v-else class="cf-media-empty"><Video :size="22" /><span>暂无视频</span></div>
      </div>
      <div class="cf-foot-bar nodrag">
        <span class="cf-truncate">{{ node.meta?.duration ? `${Math.round(node.meta.duration)}s` : '视频' }}</span>
        <button class="cf-chip-btn" title="抽取尾帧并接续拍" @click.stop="actions?.grabLastFrame?.(node)"><Frame :size="11" /> 取尾帧续拍</button>
        <button class="cf-chip-btn" title="存素材库" @click.stop="actions?.toGallery?.(node)"><FolderPlus :size="11" /></button>
      </div>
    </div>

    <!-- 5. 其他特殊节点（分镜 / 导演台 / 文件） -->
    <div v-else class="cf-body cf-misc-body">
      <p class="cf-misc-text">{{ node.meta?.text?.slice(0, 140) || node.prompt || headerMeta.label }}</p>
      <button v-if="['storyboard', 'stage', 'sketch'].includes(kind)" class="cf-chip-btn nodrag" @click.stop="actions?.openDefault?.(node)">
        打开编辑器
      </button>
    </div>
  </div>
</template>

<style scoped>
.cf-node {
  width: 100%;
  height: 100%;
  min-width: 210px;
  min-height: 120px;
  background: var(--panel, #ffffff);
  border: 1.5px solid var(--line, #e5e2dc);
  border-radius: 14px;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  overflow: visible;
  transition: border-color 0.16s, box-shadow 0.16s;
  color: var(--ink, #18181b);
  position: relative;
}
.cf-node:hover {
  border-color: var(--line-strong, #cfc9be);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
}
.cf-node.selected {
  border-color: var(--accent, #ff6a3d);
  box-shadow: 0 0 0 3px rgba(255, 106, 61, 0.18), 0 10px 28px rgba(15, 23, 42, 0.12);
}
.cf-node.running {
  border-color: var(--accent, #ff6a3d);
  animation: cf-pulse 1.5s ease-in-out infinite;
}
@keyframes cf-pulse {
  0%, 100% { box-shadow: 0 0 0 2px rgba(255, 106, 61, 0.25); }
  50% { box-shadow: 0 0 0 6px rgba(255, 106, 61, 0.1); }
}

.cf-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 9px;
  border-bottom: 1px solid var(--line, #e5e2dc);
  cursor: grab;
  border-radius: 12px 12px 0 0;
  background: var(--panel-soft, #faf9f6);
  flex-shrink: 0;
}
.cf-head:active { cursor: grabbing; }
.cf-ico {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.cf-ico.tone-blue { background: rgba(59, 130, 246, 0.14); color: #2563eb; }
.cf-ico.tone-orange { background: rgba(255, 106, 61, 0.14); color: #ea580c; }
.cf-ico.tone-purple { background: rgba(139, 92, 246, 0.14); color: #7c3aed; }
.cf-ico.tone-green { background: rgba(34, 197, 94, 0.14); color: #16a34a; }
.cf-ico.tone-pink { background: rgba(236, 72, 153, 0.14); color: #db2777; }
.cf-ico.tone-neutral { background: rgba(113, 113, 122, 0.14); color: #52525b; }

.cf-title {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  outline: none;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
  padding: 1px 2px;
}
.cf-head-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.14s;
}
.cf-node:hover .cf-head-actions,
.cf-node.selected .cf-head-actions { opacity: 1; }
.cf-ibtn {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.cf-ibtn:hover { background: var(--line, #e5e2dc); color: var(--ink); }
.cf-ibtn.danger:hover { background: rgba(239, 68, 68, 0.14); color: #dc2626; }

.cf-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 0 0 12px 12px;
}

.cf-text-body { padding: 8px 10px 6px; gap: 6px; }
.cf-gen-body { padding: 9px 10px; gap: 7px; }
.cf-textarea {
  flex: 1;
  min-height: 60px;
  width: 100%;
  border: 1px solid var(--line, #e5e2dc);
  border-radius: 8px;
  padding: 7px 9px;
  font-size: 12.5px;
  line-height: 1.55;
  resize: none;
  outline: none;
  background: var(--bg, #f7f6f3);
  color: var(--ink);
  font-family: inherit;
}
.cf-textarea:focus { border-color: var(--accent-border, #ffb69e); background: var(--panel); }
.cf-textarea.compact { min-height: 54px; flex: 1; font-size: 12px; }

.cf-param-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.cf-sel {
  height: 26px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--ink);
  font-size: 11.5px;
  padding: 0 6px;
  outline: none;
}
.cf-link-badge {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.12);
  color: #2563eb;
  font-weight: 600;
}

.cf-err {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  font-size: 11px;
  color: #dc2626;
  background: rgba(239, 68, 68, 0.08);
  padding: 5px 7px;
  border-radius: 7px;
  line-height: 1.4;
}
.cf-err span { overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }

.cf-run-btn {
  height: 32px;
  border-radius: 9px;
  border: none;
  background: var(--ink, #18181b);
  color: var(--bg, #ffffff);
  font-size: 12.5px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: background 0.15s, transform 0.1s;
  flex-shrink: 0;
}
.cf-run-btn:hover:not(:disabled) { background: var(--accent, #ff6a3d); color: #fff; }
.cf-run-btn:disabled { opacity: 0.72; cursor: wait; }

.cf-media-body { padding: 0; }
.cf-media-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  background: var(--panel-soft);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.cf-media-wrap.dark { background: #0c0d11; }
.cf-media-wrap img { width: 100%; height: 100%; object-fit: contain; display: block; }
.cf-media-wrap video { width: 100%; height: 100%; object-fit: contain; display: block; }
.cf-media-empty { display: flex; flex-direction: column; align-items: center; gap: 5px; color: var(--muted); font-size: 11.5px; }

.cf-media-hover {
  position: absolute;
  bottom: 8px;
  left: 50%;
  transform: translateX(-50%) translateY(4px);
  display: flex;
  gap: 4px;
  padding: 4px 6px;
  border-radius: 999px;
  background: rgba(15, 15, 18, 0.78);
  backdrop-filter: blur(8px);
  opacity: 0;
  transition: opacity 0.15s, transform 0.15s;
}
.cf-media-wrap:hover .cf-media-hover { opacity: 1; transform: translateX(-50%) translateY(0); }
.cf-mbtn {
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: none;
  background: transparent;
  color: #fff;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.cf-mbtn:hover { background: var(--accent, #ff6a3d); }

.cf-foot-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 9px;
  border-top: 1px solid var(--line, #e5e2dc);
  font-size: 11px;
  color: var(--muted);
  background: var(--panel);
  flex-shrink: 0;
}
.cf-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px; }
.cf-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--ink-2, var(--ink));
  font-size: 10.5px;
  cursor: pointer;
  white-space: nowrap;
}
.cf-chip-btn:hover { border-color: var(--accent-border); color: var(--accent, #ff6a3d); }

.cf-misc-body { padding: 10px 12px; gap: 8px; justify-content: center; align-items: flex-start; }
.cf-misc-text { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.5; }

/* 连接锚点 */
:deep(.cf-handle) {
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: var(--panel, #fff);
  border: 2.5px solid var(--accent, #ff6a3d);
  transition: transform 0.14s, background 0.14s;
}
:deep(.cf-handle:hover) {
  transform: scale(1.35);
  background: var(--accent, #ff6a3d);
}
:deep(.cf-resize-handle) {
  width: 10px !important;
  height: 10px !important;
  border-radius: 3px !important;
  background: var(--panel, #fff) !important;
  border: 2px solid var(--accent, #ff6a3d) !important;
}
.spin { animation: cf-spin 1s linear infinite; }
@keyframes cf-spin { to { transform: rotate(360deg); } }
</style>
