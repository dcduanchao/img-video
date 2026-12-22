/** 本地 SKILL.md 技能库客户端：与 server.mjs 的 /api/skills 双向同步。 */

export const SKILL_STAGES = [
  { id: 'rewrite', label: '02 剧本改写', tone: 'orange' },
  { id: 'extract', label: '03 资产提取', tone: 'green' },
  { id: 'asset_prompt', label: '03 资产出图', tone: 'blue' },
  { id: 'storyboard', label: '04 分镜拆解', tone: 'purple' },
  { id: 'video_prompt', label: '04 视频提示词', tone: 'pink' },
  { id: 'keyframe', label: '04 首尾帧', tone: 'blue' },
  { id: 'qc', label: '04 画面质检', tone: 'green' },
  { id: 'custom', label: '自定义技能', tone: 'dark' },
]

export function stageLabelOf(stage) {
  return SKILL_STAGES.find((s) => s.id === stage)?.label || '自定义技能'
}

export function stageToneOf(stage) {
  return SKILL_STAGES.find((s) => s.id === stage)?.tone || 'dark'
}

export async function fetchLocalSkills() {
  const r = await fetch('/api/skills')
  if (!r.ok) throw new Error(`读取技能库失败 (${r.status})`)
  const j = await r.json()
  return Array.isArray(j.skills) ? j.skills : []
}

export async function saveLocalSkill(id, payload) {
  const r = await fetch(`/api/skills/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `保存技能失败 (${r.status})`)
  return j.skill
}

export async function deleteLocalSkill(id) {
  const r = await fetch(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `删除技能失败 (${r.status})`)
  return true
}

export async function importRemoteSkill(url, id = '') {
  const r = await fetch('/api/skills/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, id }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `导入技能失败 (${r.status})`)
  return j.skill
}

export function findSkill(list, id, fallbackStage = '') {
  const arr = Array.isArray(list) ? list : []
  if (id) {
    const exact = arr.find((s) => s.id === id)
    if (exact && (!fallbackStage || exact.stage === fallbackStage)) return exact
  }
  if (fallbackStage) {
    return arr.find((s) => s.stage === fallbackStage) || null
  }
  return null
}
