import { computed, reactive } from 'vue'
import { state, findChannel, persistDramas, recoverDramaJob, srcOf, toast, uid, runImageGeneration } from '../store.js'
import { parseComfyEndpoints } from './concurrency.js'
import { combineShots, reviewVideo, resolveDramaRoute, skillText, snapshotLook } from './dramaProduction.js'
import { currentLook } from './wardrobe.js'
import { prepareShotVideoPayload } from './dramaRunner.js'

const busy = reactive(new Set())
export function useDramaProduction(project, episode, textChoice, defaultImage) {
  const hosts = computed(() => parseComfyEndpoints(state.settings.comfyui))
  const jobs = computed(() => [...(project.value?.assets || []), ...(episode.value?.shots || [])].filter(a => a.pendingJob))
  const skill = id => state.localSkills.find(x => x.id === id)
  function llm(choice = textChoice.value) {
    const channel = findChannel(choice?.channelId)
    if (!channel || !choice?.model) throw new Error('请先选择文本或视觉模型')
    return [channel, choice.model]
  }
  async function action(owner, fn) {
    if (busy.has(owner.id)) return false
    busy.add(owner.id)
    try {
      await fn()
      persistDramas()
      return true
    } catch (e) {
      toast(e.message || String(e), 'error', 5000)
      return false
    } finally { busy.delete(owner.id) }
  }
  function route(owner, fallback, inputs) {
    return resolveDramaRoute(state.settings.comfyui, project.value, fallback, inputs)
  }
  function ownerProject(owner) { return state.dramas.find(d=>d.assets?.some(a=>a===owner||a.looks?.includes(owner))||d.episodes?.some(e=>e.shots?.includes(owner)))||project.value }
  function checkpoint(owner, field, choice, depth = 0) {
    if (owner.pendingJob) throw new Error('已有未完成任务，请恢复或解除关联')
    return job => {
      owner.pendingJob = { ...job, field, model: choice.model, depth }
      persistDramas(true,ownerProject(owner))
    }
  }
  function applyOutput(owner, field, result, depth = 0) {
    const image = { assetId: result.assetId || '', src: result.src || '' }
    if (field === 'asset') Object.assign(owner, image, { sheet: null, useSheet: false, expression: null })
    else if (field === 'keyframe') {
      owner.keyframeAssetId = image.assetId
      owner.keyframeSrc = image.src
      owner.wardrobeFrameStale=false
      if (owner.driveMode === 'reference') owner.driveMode = 'keyframe'
    } else if (field === 'video') {
      Object.assign(owner, { videoUrl: result.src, chainDepth: depth, lastFrameUrl: '', status: 'done', error: '', progressText: '', review: null, wardrobeVideoStale:false })
    } else if (['sheet', 'expression', 'targetFrame'].includes(field)) {
      owner[field] = image
      if (field === 'targetFrame' && owner.driveMode === 'reference') owner.driveMode = 'keyframe'
    } else throw new Error('未知任务类型')
    owner.pendingJob = null
    persistDramas(true,ownerProject(owner))
  }
  function resume(owner) {
    return action(owner, async () => {
      const job = owner.pendingJob
      if (!job) return
      const result = await recoverDramaJob(job)
      if (owner.pendingJob === job) {
        applyOutput(owner, job.field, result, job.depth)
        if (job.kind === 'video') {
          const ep = state.dramas.flatMap(d => d.episodes).find(e => e.shots.includes(owner))
          if (ep) ep.exportedUrl = ''
        }
      }
    })
  }
  function forget(owner) {
    if (confirm('解除旧任务关联不会取消 ComfyUI 上的任务；确认不再需要该任务结果后才能重新生成。确定解除？')) {
      owner.pendingJob = null
      if (owner.status === 'running') Object.assign(owner, { status: 'idle', progressText: '' })
      persistDramas(true)
    }
  }
  function saveLook(a) {
    const name = prompt('输入服装版本名称，例如「咖啡厅白衬衫」')
    if (name) return action(a, () => {
      if(a.looks?.some(v=>v.name===name.trim()))throw Error('版本名已存在')
      const look = snapshotLook({...currentLook(a),looks:a.looks},name)
      a.looks ||= []
      a.looks.push({...look,id:uid('look')})
      a.activeLookName=look.name
    })
  }
  function selectLook(a, name) {
    a.activeLookName = a.looks?.some(x=>x.name===name)?name:''
    persistDramas()
  }
  function group(s, i) {
    return action(s, () => {
      const arr = episode.value.shots
      if (s.parts) {
        if (s.videoUrl && !confirm('拆分将移除当前片段在时间线中的引用，保留原视频文件。继续？')) return
        arr.splice(i, 1, ...s.parts)
      } else {
        let end = i + 1
        while (end < arr.length && arr[end].clipId === s.clipId) end++
        const combined = combineShots(arr.slice(i, end), uid('clip'))
        arr.splice(i, end - i, combined)
      }
      episode.value.exportedUrl = ''
    })
  }
  function assetPrompt(a, kind = false) {
    return skillText(...llm(), skill(kind ? 'drama-character-sheet' : a.type === 'character' ? 'drama-character-prompt' : 'drama-scene-prompt'), {
      task: kind === 'sheet' ? '以参考图为身份依据，生成同一人物三视图设定表（背面全身+正面全身+面部特写）'
        : kind === 'expression' ? '以参考图为身份依据，生成同一人物表情九宫格（3x3 头肩特写）' :
        ({ character: '单人正面定妆锚点图', scene: '无人场景空镜', prop: '单件道具' })[a.type],
      name: a.name, appearance: a.appearance || a.summary || a.imagePrompt, outfit: a.outfit, style: project.value.stylePrompt,
    })
  }
  function compileAsset(a) {
    const target=currentLook(a)
    return action(target, async () => { target.imagePrompt = await assetPrompt({...a,...target,name:a.name}) })
  }
  function compileFrame(s, end = false) {
    return action(s, async () => {
      const { linkedAssets, missing } = prepareShotVideoPayload({ shot: s, assets: project.value.assets })
      if (missing.length) throw new Error('缺少参考图 ' + missing.join('、'))
      s[end ? 'endPrompt' : 'keyframePrompt'] = await skillText(...llm(), skill('drama-keyframe-prompt'), {
        task: end ? '目标尾帧' : '首帧', style: project.value.stylePrompt, aspect: project.value.aspect,
        description: s.description, action: s.videoPrompt, blocking: s.blocking, shotSize: s.shotSize,
        refs: linkedAssets.map(({ name, appearance, outfit }) => ({ name, appearance, outfit })),
      })
    })
  }
  function extraImage(owner, field) {
    const sheet = field === 'sheet' || field === 'expression'
    const target=sheet?currentLook(owner):owner
    return action(target, async () => {
      const drama = project.value
      const payload = sheet ? { references: [{ name: owner.name, assetId: target.assetId, src: target.src }], missing: [] }
        : prepareShotVideoPayload({ shot: owner, assets: drama.assets })
      if (payload.missing.length) throw new Error('缺少参考图 ' + payload.missing.join('、'))
      const refs = payload.references
      const choice = route(owner, defaultImage.value, { count: refs.length })
      const onSubmitted = checkpoint(target, field, choice)
      const prompt = sheet ? await assetPrompt({...owner,...target,name:owner.name}, field) : owner.endPrompt?.trim()
      if (!prompt) throw new Error('请先填写或编译目标尾帧提示词')
      const [item] = await runImageGeneration({ ...choice, onSubmitted, prompt, refs, count: 1,
        ratio: field === 'expression' ? '1:1' : sheet ? '16:9' : drama.aspect, mode: refs.length ? 'edit' : 'text', source: 'drama',
        label: field === 'expression' ? '角色表情九宫格' : sheet ? '角色三视图设定表' : '分镜目标尾帧' })
      applyOutput(target, field, item)
    })
  }
  function inspect(s, drama = project.value, ep = episode.value) {
    return action(s, async () => {
      const url = s.videoUrl
      const refs = prepareShotVideoPayload({ shot: s, assets: drama.assets }).linkedAssets
        .map(a => ({ name: a.name, src: srcOf(a) })).filter(a => a.src)
      const result = await reviewVideo(...llm(ep.reviewModel?.model ? ep.reviewModel : (ep.textModel?.model ? ep.textModel : textChoice.value)), skill('drama-qc-check'), s, refs)
      if (url === s.videoUrl) s.review = result
    })
  }
  return { hosts, jobs, busy, route, checkpoint, applyOutput, resume, forget, saveLook, selectLook, group,
    compileAsset, compileFrame, extraImage, inspect }
}
