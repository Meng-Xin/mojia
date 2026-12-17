import { createHash } from 'node:crypto'
import { extractCandidates } from './candidates.js'
import { memoryCommand } from './team-memory.js'
const norm = (s) => s.normalize('NFKC').trim().toLowerCase()
const value = (s) => s.normalize('NFKC').trim().replace(/\s+/g, ' ')
const token = ({ key, text }) =>
  createHash('sha256')
    .update(JSON.stringify([norm(key), value(text)]))
    .digest('hex')
const stale = () => {
  throw Error('任务或记忆已变化，请刷新后重新核对。')
}

// Preferences contain a toggle and a bounded FIFO of hashes, never rejected text.
function inspect(state) {
  const { memory, trace } = state
  const prefs = state.preferences.read()
  const enabled = !prefs.items.some((x) => x.id === 'off')
  const saved = state.durable.read()
  const items = []
  if (enabled && trace?.canSuggest && !trace.stopped && !trace.unanswered && !trace.errors) {
    const candidates = extractCandidates({
      question: trace.plainQuestion ?? '',
      answers: trace.answers ?? [],
      steps: trace.steps,
    })
    for (const row of candidates) {
      const id = token(row)
      const old = saved.items.find((i) => norm(i.key) === norm(row.key))
      const effective = old ?? state.commonItems?.find((i) => norm(i.key) === norm(row.key))
      if (
        trace.adopted?.has(id) ||
        prefs.items.some((x) => x.id === id) ||
        (effective && value(effective.text) === value(row.text))
      )
        continue
      items.push({ ...row, id, ...(old ? { oldText: old.text } : {}) })
    }
  }
  return {
    saved,
    prefs,
    view: {
      enabled,
      runId: trace?.runId ?? 'idle',
      version: memory.version,
      longVersion: saved.version,
      preferencesVersion: prefs.version,
      items,
    },
  }
}
export function suggestions(state, input) {
  const { saved, prefs, view } = inspect(state)
  const { memory, trace } = state
  if (input.action === 'suggestions') return view
  for (const key of ['runId', 'version', 'longVersion', 'preferencesVersion'])
    if (input[key] !== view[key]) stale()
  const get = (id) => view.items.find((x) => x.id === id) ?? stale()
  if (input.action === 'ignore' || input.action === 'preference') {
    const toggle = input.action === 'preference'
    if (toggle && typeof input.enabled !== 'boolean') throw Error('无效的开关状态。')
    const id = toggle ? 'off' : get(input.id).id
    const list = prefs.items.filter((x) => x.id !== id)
    if (!toggle || !input.enabled) {
      if (list.length === 24)
        list.splice(
          list.findIndex((x) => x.id !== 'off'),
          1,
        )
      list.push({ id, key: id.slice(0, 32), text: '1', pinned: false, turn: 0, kind: 'fact' })
    }
    state.preferences.write(prefs.version, list)
  } else if (input.action === 'adopt') {
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > view.items.length)
      throw Error('请选择有效建议。')
    const seen = new Set(),
      titles = new Set(),
      remove = new Set()
    for (const row of input.rows) {
      if (typeof row?.key !== 'string' || typeof row.text !== 'string')
        throw Error('候选标题和内容必须为文本。')
      const source = get(row.id)
      const key = norm(row.key)
      if (seen.has(row.id) || titles.has(key)) throw Error('请合并重复的建议或同名标题。')
      seen.add(row.id)
      titles.add(key)
      const old = saved.items.find((i) => norm(i.key) === key)
      if (old && (row.replace !== true || key !== norm(source.key) || !source.oldText))
        throw Error('标题已有长期记忆，请确认替换或改用新标题。')
      memoryCommand(
        saved,
        {
          action: 'save',
          version: saved.version,
          id: old?.id,
          key: row.key,
          text: row.text,
          pinned: old?.pinned ?? false,
        },
        0,
      )
      const local = memory.items.find((i) => norm(i.key) === key)
      if (local && key === norm(source.key) && value(local.text) === value(source.text)) remove.add(local.id)
    }
    state.durable.write(view.longVersion, saved.items)
    if (remove.size) {
      memory.items = memory.items.filter((x) => !remove.has(x.id))
      memory.version++
    }
    trace.adopted = new Set([...(trace.adopted ?? []), ...seen])
  } else throw Error('无效的操作。')
  return inspect(state).view
}
