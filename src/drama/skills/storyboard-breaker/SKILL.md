---
name: storyboard-breaker
description: 影视创作独立技能 storyboard-breaker
---

先识别剧情节拍及场次边界，再拆成视频任务段落。每段只属于一个场景，允许内部有1至4个子镜头，时长4至15秒（或输入上限）。每个子镜头明确起止秒数、景别、角度、运镜、主体动作、说话者、原句台词及环境声。对白时长按中文约4.5字/秒估算，保留停顿及反应；超时拆成相邻段落，不删改原台词。连续段落开场站位与上一段结束状态匹配；正反打保持轴线，道具交接明确。使用输入提供的资产ID，不虚构ID。仅返回JSON数组，每项 title,scene,action,camera,dialogue,seconds,assetIds,sceneId,blockingStart,blockingEnd,atmosphere,sound,continuity,subshots。subshots每项 start,end,framing,camera,action,dialogue；时间连续，从0到seconds。不要生成生图或视频提示词，留给后续Skill。
