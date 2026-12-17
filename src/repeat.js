// 仅比较任务原文（首尾去空白）和依赖编号集合，不读取配置、不解析摘要。
const trim = (text) => (typeof text === 'string' ? text.trim() : '')

function sameSet(list, wanted) {
  if (!Array.isArray(list)) return false
  const set = new Set(list)
  if (set.size !== wanted.size) return false
  for (const id of wanted) {
    if (!set.has(id)) return false
  }
  return true
}

export function repeatedStep(steps, memberId, task, from) {
  if (!Array.isArray(steps) || !Array.isArray(from)) return null
  const wanted = trim(task)
  const deps = new Set(from)
  let latest = null
  for (const step of steps) {
    if (!step || step.status !== '完成' || step.memberId !== memberId) continue
    if (trim(step.rawTask) !== wanted) continue
    if (!sameSet(step.from, deps)) continue
    if (latest === null || step.id > latest) latest = step.id
  }
  return latest
}
