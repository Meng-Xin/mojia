import { repeatedStep } from './repeat.js'
function fail(message) {
  throw new Error(message)
}

export function validateBatch(requests, { team, steps, skipped, limit = 8 }) {
  if (!Array.isArray(requests) || requests.length < 2 || requests.length > 3) fail('一次只能委派 2 至 3 项。')
  if (!Number.isInteger(limit) || limit < 0) fail('执行上限无效。')
  if (!team || !Array.isArray(team.members) || !Array.isArray(steps)) fail('团队或步骤列表无效。')
  if (steps.length + requests.length > limit) fail('委派总数超过执行上限。')
  const skippedIds = new Set(skipped ?? [])
  const seen = new Set()
  return requests.map((input) => {
    if (!input || typeof input !== 'object') fail('委派内容无效。')
    const { memberId, task, from } = input
    if (!team.members.some((m) => m.id === memberId) || memberId === team.lead)
      fail('只能委派给本队非指定负责人。')
    if (skippedIds.has(memberId)) fail('不能委派给已跳过的成员。')
    if (seen.has(memberId)) fail('同一批不能重复委派成员。')
    seen.add(memberId)
    if (typeof task !== 'string' || !task.trim() || task.length > 12000)
      fail('任务必须是 1 至 12000 字的非空字符串。')
    const completed = (n) =>
      Number.isInteger(n) && n > 0 && steps[n - 1]?.status === '完成' && steps[n - 1]?.id === n
    if (!Array.isArray(from) || from.length > limit || from.some((n) => !completed(n)))
      fail('from 必须只包含已完成的步骤编号。')
    const trimmed = task.trim()
    const refs = [...new Set(from)]
    if (repeatedStep(steps, memberId, trimmed, refs) != null) fail('不能重复委派已完成的任务。')
    return { memberId, task: trimmed, from: refs }
  })
}

export async function runBatch(requests, concurrency, worker, signal) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3)
    throw new Error('concurrency 必须是 1 至 3 的整数。')
  const results = new Array(requests.length)
  const run = async (index) => {
    try {
      results[index] = { status: 'fulfilled', value: await worker(requests[index], index) }
    } catch (reason) {
      results[index] = { status: 'rejected', reason }
    }
  }
  let next = 0
  const lane = async () => {
    while (!signal?.aborted && next < requests.length) {
      const index = next++
      await run(index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, requests.length) }, lane))
  signal?.throwIfAborted()
  return results
}
