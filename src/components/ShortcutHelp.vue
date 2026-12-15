<script setup>
import { X, Keyboard, Image as ImageIcon, Workflow, Sparkles } from 'lucide-vue-next'
import { state } from '../store.js'

const groups = [
  {
    title: '全局导航', icon: Sparkles, items: [
      ['Ctrl / ⌘ + K', '打开快速命令面板（搜索功能 / 页面 / 画布）'],
      ['Ctrl / ⌘ + B', '折叠或展开左侧边栏'],
      ['? / F1', '打开快捷键面板'],
      ['Esc', '关闭弹窗 / 取消选择'],
    ],
  },
  {
    title: '画布 · 编辑', icon: Workflow, items: [
      ['V', '选择 / 移动工具'],
      ['H / 空格 + 拖动', '平移画布'],
      ['F / M', '适应全部内容 / 开关缩略图'],
      ['Ctrl / ⌘ + Z / Shift + Z', '撤销 / 重做'],
      ['Ctrl / ⌘ + D', '创建所选节点副本'],
      ['Delete / Backspace', '删除所选节点与连线'],
      ['Ctrl / ⌘ + A', '选择全部节点'],
      ['Ctrl / ⌘ + 滚轮', '缩放画布'],
      ['双击空白', '添加一个文本节点'],
    ],
  },
  {
    title: '生图工作台', icon: Sparkles, items: [
      ['Ctrl / ⌘ + Enter', '在提示词框中立即开始生成'],
      ['Ctrl / ⌘ + V（粘贴图片）', '直接粘贴剪贴板图片作为参考图'],
      ['点击模板库', '打开 3774 条社区提示词'],
      ['点击历史记录缩略图', '全屏预览作品'],
    ],
  },
  {
    title: '全屏预览（Lightbox）', icon: ImageIcon, items: [
      ['← / →', '切换上一张 / 下一张作品'],
      ['滚轮 / + / -', '放大 / 缩小查看细节'],
      ['双击图片 / 0', '快速缩放或重置视图'],
      ['拖动（放大时）', '平移查看高清局部'],
    ],
  },
]
</script>

<template>
  <div class="sh-layer" @click.self="state.ui.shortcutHelp = false">
    <div class="sh-modal">
      <div class="sh-head">
        <div class="sh-title"><span class="sh-icon"><Keyboard :size="19" /></span><div><h2>快捷键与操作</h2><p>把常用动作留在指尖，创作不打断。</p></div></div>
        <button class="icon-btn" @click="state.ui.shortcutHelp = false"><X :size="18" /></button>
      </div>
      <div class="sh-body">
        <section v-for="g in groups" :key="g.title" class="sh-group">
          <h3><component :is="g.icon" :size="14" /> {{ g.title }}</h3>
          <div class="sh-rows">
            <div v-for="[key, desc] in g.items" :key="key + desc" class="sh-row">
              <span class="sh-desc">{{ desc }}</span>
              <kbd>{{ key }}</kbd>
            </div>
          </div>
        </section>
      </div>
      <div class="sh-foot">提示：Mac 上使用 ⌘，Windows 上使用 Ctrl；输入框聚焦时单键快捷键自动让位。</div>
    </div>
  </div>
</template>

<style scoped>
.sh-layer { position: fixed; inset: 0; z-index: 550; background: var(--scrim); backdrop-filter: blur(6px); display: grid; place-items: center; padding: 20px; }
.sh-modal { width: min(920px, 100%); max-height: 86vh; background: var(--panel); border: 1px solid var(--line); border-radius: 20px; box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden; animation: rise .2s cubic-bezier(.2,.8,.2,1); }
@keyframes rise { from { opacity: 0; transform: translateY(10px) scale(.985); } }
.sh-head { display: flex; align-items: flex-start; justify-content: space-between; padding: 20px 22px 16px; border-bottom: 1px solid var(--line); }
.sh-title { display: flex; gap: 11px; align-items: center; }
.sh-icon { width: 40px; height: 40px; border-radius: 12px; background: var(--accent-soft); color: var(--accent-deep); display: grid; place-items: center; }
.sh-title h2 { margin: 0; font-size: 18px; font-weight: 800; letter-spacing: -.02em; }
.sh-title p { margin: 2px 0 0; font-size: 11.5px; color: var(--muted); }
.sh-body { flex: 1; overflow-y: auto; padding: 16px 22px 20px; display: grid; grid-template-columns: 1fr 1fr; gap: 18px 26px; align-content: start; }
.sh-group h3 { display: flex; align-items: center; gap: 6px; margin: 0 0 8px; font-size: 11.5px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.sh-rows { display: flex; flex-direction: column; gap: 1px; }
.sh-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 7px 0; border-bottom: 1px solid var(--line-soft); font-size: 12px; }
.sh-desc { color: var(--ink-2); }
.sh-row kbd { flex-shrink: 0; font-family: var(--sans); font-size: 10.5px; font-weight: 600; color: var(--ink-2); background: var(--panel-soft); border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 6px; padding: 2px 7px; white-space: nowrap; }
.sh-foot { padding: 10px 22px; border-top: 1px solid var(--line); font-size: 11px; color: var(--muted); background: var(--panel-soft); }
@media (max-width: 680px) { .sh-body { grid-template-columns: 1fr; } }
</style>
