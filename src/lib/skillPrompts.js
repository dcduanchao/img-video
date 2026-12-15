/** 技能工坊的本地提示词模板（不调用任何模型即可得到完整结果）。 */
export const templatePrompts = {
  polish(input, style = 'balanced') {
    const clean = String(input || '').trim()
    const flavor = {
      balanced: '构图干净克制，光线柔和而有层次，材质细节真实，色彩统一，高级视觉质感，高分辨率。',
      cinematic: '电影感宽银幕构图，低机位视角，体积光穿过空气，冷暖对比明确，浅景深，35mm 胶片颗粒，叙事氛围强烈，高细节。',
      product: '商业产品摄影，主体居中突出，柔和棚拍主光与轮廓光，干净的浅色渐变背景，真实材质与微距细节，极简高级的广告质感。',
    }[style] || ''
    return `【画面主体】${clean}。\n【构图与镜头】主体清晰突出，视觉重心稳定，画面保留呼吸感的留白，镜头语言服务于内容本身。\n【光线与色彩】柔和而富有层次的光线，明暗过渡自然，色彩克制统一，重点区域有清晰的视觉引导。\n【材质与细节】真实细腻的材质表现，纹理与边缘干净，细节经得起放大。\n【整体风格】${flavor}`
  },
  storyboard(input) {
    const clean = String(input || '未命名故事').trim()
    const parts = clean.split(/[，。,.；;\n]/).map((s) => s.trim()).filter(Boolean)
    const cue = (i, fallback) => parts[Math.min(i, Math.max(0, parts.length - 1))] || fallback
    const shots = [
      { n: 1, name: '建立场景', size: '远景 / 全景', move: '缓慢推近', duration: 4, prompt: `${cue(0, clean)}。远景建立环境与时间，交代主体所在的空间，镜头从静止开始非常缓慢地推近，自然光，电影感氛围。` },
      { n: 2, name: '主体登场', size: '中景', move: '横向跟随', duration: 4, prompt: `${cue(1, clean)}。中景跟随主体动作，镜头平稳横移，背景有适度虚化，主体始终保持画面视觉中心，细节清晰。` },
      { n: 3, name: '情绪放大', size: '近景 / 特写', move: '手持轻微呼吸感', duration: 3, prompt: `${cue(2, clean)}。切到近景或特写，放大动作与情绪细节，手持镜头带轻微呼吸感，浅景深突出主体，光影层次丰富。` },
      { n: 4, name: '收束留白', size: '全景 / 空镜', move: '缓慢拉远', duration: 4, prompt: `${cue(3, clean)}。镜头缓慢拉远，主体回到环境之中，画面逐渐留白，情绪安静收束，余韵悠长，电影感结尾。` },
    ]
    return `分镜脚本：${clean}\n总时长：约 15 秒 · 4 个镜头 · 16:9\n\n` + shots.map((s) => `镜头 ${String(s.n).padStart(2, '0')}｜${s.name}\n景别：${s.size}　运镜：${s.move}　时长：${s.duration}s\n提示词：${s.prompt}`).join('\n\n')
  },
}
