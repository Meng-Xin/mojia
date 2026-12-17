import { join } from 'node:path'
import { openVersioned } from './durable.js'
import { summarize } from './report.js'
import { taskStatus } from './task-summary.js'

const capacity = 40
const pinLimit = 20
const fail = (message) => {
  throw Error(message)
}
const validId = (id) => typeof id === 'string' && /^[\da-f-]{36}$/i.test(id)
export function openTasks(directory, teamId, project) {
  if (!project) return null
  return openVersioned(join(directory, 'tasks-v1', project.id), teamId, (record) => {
    if (
      !Number.isSafeInteger(record?.version) ||
      record.version < 0 ||
      !Array.isArray(record.items) ||
      record.items.length > capacity ||
      record.items.filter((r) => r?.pinned).length > pinLimit
    )
      return null
    const seen = new Set()
    for (const row of record.items) {
      if (
        !validId(row?.runId) ||
        row.teamId !== teamId ||
        seen.has(row.runId) ||
        !Number.isSafeInteger(row.time) ||
        typeof row.title !== 'string' ||
        typeof row.saved !== 'boolean' ||
        (row.pinned !== undefined && typeof row.pinned !== 'boolean') ||
        (row.pinned && !row.saved) ||
        !Array.isArray(row.steps) ||
        row.steps.length > 8 ||
        !row.steps.every((s) => Number.isInteger(s?.id) && Array.isArray(s.from)) ||
        !['未通过', '已完成', '待确认'].includes(row.status)
      )
        return null
      seen.add(row.runId)
    }
    return record
  })
}

function capture(trace, saved = false, live = false) {
  const data = summarize(trace, saved)
  const title =
    data.steps[0]?.task || (data.direct ? '临时点名' : '负责人答复') + ' · 第 ' + data.turn + ' 轮'
  const verdict = taskStatus(data)
  const status = live ? '进行中' : trace.incomplete && verdict !== '未通过' ? '待确认' : verdict
  if (!live && trace.incomplete) data.incomplete = true
  if (!saved) {
    // Keep the same visible delegation summaries as the collaboration log,
    // not chat text, private answers, adjustments or manual review bodies.
    delete data.changes
    if (data.review?.checks) {
      const checks = data.review.checks
      data.checkCounts = {
        missing: checks.filter((c) => c.status === '缺失').length,
        pending: checks.filter((c) => c.status === '待确认').length,
        met: checks.filter((c) => c.status === '满足').length,
      }
    }
    delete data.review
    if (data.unanswered) data.unanswered = '尚未取得必要答复'
    delete data.directNote
  } else if (trace.answer && !trace.incomplete) {
    data.answerTruncated = trace.answer.length > 12000
    data.answer =
      trace.answer.length > 12000
        ? trace.answer.slice(0, 12000).replace(/[\uD800-\uDBFF]$/, '') + '…（最终答复已截断）'
        : trace.answer
  }
  return { ...data, title, time: trace.startedAt, status, saved }
}

// A turn is inserted just once. Subsequent check/save events can only
// upgrade an existing entry, never resurrect an evicted or removed one.
export function archiveTask(state, update = false) {
  const { tasks, trace } = state
  if (!tasks || !trace?.canSuggest || !trace.ended) return
  for (let attempt = 0; attempt < 2; attempt++) {
    const { version, items } = tasks.read()
    const index = items.findIndex((r) => r.runId === trace.runId)
    if (index < 0 && update) return
    const row = capture(trace, items[index]?.saved)
    if (items[index]?.pinned) row.pinned = true
    if (index >= 0) items[index] = row
    else items.unshift(row)
    if (items.length > capacity)
      items.splice(
        items.findLastIndex((r) => !r.pinned),
        1,
      )
    try {
      tasks.write(version, items)
      return
    } catch (e) {
      if (attempt || tasks.read().version === version) throw e
    }
  }
}

export function taskCommand(state, input, states) {
  const { tasks, team, trace, project } = state
  if (!tasks || !project) fail('请先在工作区对话中选择团队。')
  if (input?.teamId !== team.id) fail('当前团队已变化，请重新打开。')
  const { version, items } = tasks.read()
  const canSave = (r) => !r.saved && trace?.runId === r.runId && trace.ended === true
  if (input.action === 'list') {
    const live = []
    for (const other of states) {
      if (
        other.team?.id === team.id &&
        other.project?.id === project.id &&
        other.trace?.canSuggest &&
        !other.trace.ended
      )
        live.push(capture(other.trace, false, true))
    }
    return {
      version,
      project: project.name,
      team: team.name,
      warning: state.taskError,
      items: [...live, ...items.filter((r) => r.pinned), ...items.filter((r) => !r.pinned)].map((r) => ({
        runId: r.runId,
        title: r.title,
        status: r.status,
        time: r.time,
        members: r.members,
        steps: r.steps.length,
        saved: r.saved,
        pinned: !!r.pinned,
        canSave: canSave(r),
      })),
    }
  }
  if (!validId(input.runId)) fail('请指定任务。')
  const index = items.findIndex((r) => r.runId === input.runId)
  const row = items[index]
  if (input.action === 'detail') {
    if (row) return { ...row, canSave: canSave(row), version }
    for (const other of states) {
      if (
        other.team?.id === team.id &&
        other.project?.id === project.id &&
        other.trace?.canSuggest &&
        !other.trace.ended &&
        other.trace.runId === input.runId
      )
        return { ...capture(other.trace, false, true), canSave: false }
    }
  }
  if (!row) fail('任务已变化，请刷新列表。')
  if (input.action === 'save') {
    if (!canSave(row)) fail('仅原对话最近完成的任务可保存，请刷新。')
    items[index] = capture(trace, true)
    tasks.write(version, items)
    return { ...items[index], canSave: false, version: version + 1 }
  }
  if (input.action === 'pin') {
    if (input.version !== version) fail('任务列表已变化，请刷新后重新确认。')
    if (!row.saved || typeof input.pinned !== 'boolean') fail('请先保存任务成果，再固定记录。')
    if (input.pinned && !row.pinned && items.filter((r) => r.pinned).length >= pinLimit)
      fail('最多固定 20 条，请先取消其他固定。')
    row.pinned = input.pinned
    tasks.write(version, items)
    return { ...row, canSave: false, version: version + 1 }
  }
  if (input.action === 'remove') {
    if (row.pinned) fail('请先取消固定再移除。')
    if (input.version !== version) fail('任务列表已变化，请刷新后重新确认。')
    tasks.write(
      version,
      items.filter((r) => r !== row),
    )
    return { removed: true }
  }
  fail('未知的任务操作。')
}
