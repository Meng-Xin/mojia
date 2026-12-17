const KEYWORDS = [
  ['验收', 3],
  ['测试', 5],
  ['复核', 2],
  ['review', 4],
  ['qa', 6],
  ['审校', 4],
  ['质量', 3],
]

export function pickReviewer(team, excludedIds = []) {
  const members = team?.members
  if (!Array.isArray(members)) return null
  const excluded = new Set([team.lead, ...(Array.isArray(excludedIds) ? excludedIds : [])])
  const candidates = members.filter(
    (m) =>
      m !== null && typeof m === 'object' && typeof m.id === 'string' && m.id !== '' && !excluded.has(m.id),
  )
  const picked = team.acceptance?.reviewer
  if (picked != null) {
    if (typeof picked !== 'string' || picked.trim() === '') return null
    const id = picked.trim()
    const matches = candidates.filter((m) => m.id === id)
    return matches.length === 1 ? matches[0] : null
  }
  let best = null
  let top = -1
  for (const m of candidates) {
    const text = [m.name, m.description]
      .filter((v) => typeof v === 'string')
      .join(' ')
      .toLowerCase()
    const score = KEYWORDS.reduce((sum, [word, weight]) => sum + (text.includes(word) ? weight : 0), 0)
    if (score > top) {
      top = score
      best = m
    }
  }
  return best ?? null
}

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = (v, max) => typeof v === 'string' && v.trim() !== '' && [...v].length <= max

export function parseVerdict(text, stepIds) {
  if (
    !Array.isArray(stepIds) ||
    stepIds.length === 0 ||
    stepIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
  )
    throw new Error('步骤编号必须为正整数数组')
  if (typeof text !== 'string') throw new Error('验收结果必须为文本')
  let body = text.trim()
  if (body.startsWith('```')) {
    const m = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(body)
    if (!m) throw new Error('验收结果只能包含一个 json 代码围栏')
    body = m[1].trim()
  }
  let data
  try {
    data = JSON.parse(body)
  } catch {
    throw new Error('验收结果不是完整的 JSON')
  }
  if (!isRecord(data)) throw new Error('验收结果必须为 JSON 对象')
  const keys = Object.keys(data)
  const allowed = ['verdict', 'evidence', 'issues']
  if (keys.some((k) => !allowed.includes(k)) || allowed.some((k) => !own(data, k)))
    throw new Error('验收结果字段必须且只能包含 verdict、evidence、issues')
  const { verdict, evidence, issues } = data
  if (!['通过', '未通过', '待确认'].includes(verdict))
    throw new Error('verdict 必须为 通过、未通过 或 待确认')
  if (!nonEmpty(evidence, 600)) throw new Error('evidence 必须为不超过 600 字的非空字符串')
  if (!Array.isArray(issues) || issues.length > 6) throw new Error('issues 必须为不超过 6 项的数组')
  if (verdict === '通过' && issues.length) throw new Error('通过时 issues 必须为空')
  if (verdict === '未通过' && !issues.length) throw new Error('未通过时 issues 至少需要一项')
  const clean = issues.map((issue) => {
    if (
      !isRecord(issue) ||
      Object.keys(issue).some((k) => k !== 'step' && k !== 'problem') ||
      !own(issue, 'step') ||
      !own(issue, 'problem')
    )
      throw new Error('issue 必须且只能包含 step、problem')
    if (!Number.isSafeInteger(issue.step) || issue.step <= 0 || !stepIds.includes(issue.step))
      throw new Error('issue.step 必须为给定的正整数步骤')
    if (!nonEmpty(issue.problem, 300)) throw new Error('issue.problem 必须为不超过 300 字的非空字符串')
    return { step: issue.step, problem: issue.problem }
  })
  return { verdict, evidence, issues: clean }
}
