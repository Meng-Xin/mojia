// Per-turn user intervention state. Keep it plain JSON-shaped data so it can
// be persisted in a turn snapshot without holding runtime-only information.
const NOTE_LIMIT = 1200
const NOTE_COUNT_LIMIT = 6

function isText(value) {
  return typeof value === 'string'
}

function teamMemberIds(members) {
  if (!Array.isArray(members)) return new Set()
  return new Set(members.filter((m) => m && isText(m.id)).map((m) => m.id))
}

export function createIntervention() {
  return { notes: [], skipped: [] }
}

export function addNote(state, text) {
  if (!isText(text)) throw new Error('补充要求必须是文本')
  if (!state || !Array.isArray(state.notes)) throw new Error('干预状态无效')
  const note = text.trim()
  if (!note) throw new Error('补充要求不能为空')
  if (note.length > NOTE_LIMIT) throw new Error(`补充要求不能超过 ${NOTE_LIMIT} 个字符`)
  if (state.notes.length >= NOTE_COUNT_LIMIT) throw new Error(`每轮最多添加 ${NOTE_COUNT_LIMIT} 条补充要求`)
  if (state.notes[state.notes.length - 1] === note) throw new Error('不能连续添加重复的补充要求')
  state.notes.push(note)
  return note
}

export function setSkipped(state, members, memberId, skip) {
  if (!state || !Array.isArray(state.skipped)) throw new Error('干预状态无效')
  if (typeof skip !== 'boolean') throw new Error('跳过开关必须是布尔值')
  if (!isText(memberId) || !teamMemberIds(members).has(memberId)) throw new Error('只能跳过当前团队成员')
  if (skip) {
    if (!state.skipped.includes(memberId)) state.skipped.push(memberId)
  } else {
    state.skipped = state.skipped.filter((id) => id !== memberId)
  }
  return state.skipped
}

export function guidance(state, members = []) {
  const notes = Array.isArray(state?.notes) ? state.notes : []
  const skippedIds = Array.isArray(state?.skipped) ? state.skipped : []
  const valid = teamMemberIds(members)
  const skipped = skippedIds.filter((id, index) => valid.has(id) && skippedIds.indexOf(id) === index)
  if (!notes.length && !skipped.length) return ''
  const names = skipped.map((id) => members.find((m) => m.id === id).name)
  const lines = []
  if (notes.length) {
    lines.push('用户补充要求（较新用户要求优先，与已有计划冲突时以较新要求为准）：')
    for (const note of notes) lines.push(`- ${JSON.stringify(note)}`)
  }
  if (skipped.length) {
    lines.push(
      `本轮跳过成员：${names.map((name) => JSON.stringify(String(name))).join('、')}。禁止再派工给被跳过的成员。`,
    )
  }
  lines.push('请基于已有步骤调整后续安排，不重放已执行步骤的副作用。')
  return lines.join('\n')
}

// Deliberately project a public subset. Raw prompts and other runtime fields
// must not become part of a persisted or displayed progress result.
export function publicProgress(state, members = []) {
  const notes = Array.isArray(state?.notes) ? state.notes.filter(isText).slice() : []
  const valid = teamMemberIds(members)
  const skipped = []
  if (Array.isArray(state?.skipped)) {
    for (const id of state.skipped) {
      if (valid.has(id) && !skipped.includes(id)) skipped.push(id)
    }
  }
  return { notes, skipped }
}
