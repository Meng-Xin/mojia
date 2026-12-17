export function limitResult(text) {
  if (text.length <= 6000) return { text, truncated: false }
  // Drop a dangling high surrogate at the UTF-16 boundary.
  return { text: text.slice(0, 6000).replace(/[\uD800-\uDBFF]$/, ''), truncated: true }
}

// Deliberately project a public subset. Raw errors, prompts and model inputs
// must not become part of a persisted command result.
export function summarize(trace, includeResults = false) {
  const { runId, turn, name, lead, errors = 0, stopped = false } = trace
  const steps = trace.steps.map(
    ({
      id,
      memberId,
      batch,
      activeAt,
      endedAt,
      name,
      from,
      status,
      task,
      model,
      startedAt,
      durationMs,
      note,
      truncated,
      text,
      reused,
      stage,
      outcome,
      superseded,
      finding,
    }) => ({
      ...(stage ? { stage, ...(outcome ? { outcome } : {}) } : {}),
      ...(superseded ? { superseded } : {}),
      ...(includeResults && finding ? { finding } : {}),
      reused,
      memberId,
      ...(batch ? { batch, activeAt, endedAt } : {}),
      id,
      name,
      from,
      status,
      task,
      model,
      startedAt,
      durationMs,
      note,
      truncated,
      ...(includeResults && status === '完成' && text ? { result: text } : {}),
    }),
  )
  const has = (s) => steps.some((x) => x.status === s)
  const failureStage = new Map([
    ['lead', '负责人执行'],
    ['repeat', '连续重复派工'],
    ['decision', '校验负责人决策'],
    ['question', '向用户提问'],
    ['handoff', '交接或成员执行'],
    ['limit', '负责人达到决策上限'],
  ]).get(trace.lastFailure)
  let verdict = '无委派'
  if (trace.timeout) verdict = '协作超时'
  else if (!stopped && has('完成') && steps.some((s) => s.batch && s.status === '已停止'))
    verdict = '部分停止'
  else if (stopped || has('已停止')) verdict = '已停止'
  else if (trace.unanswered) verdict = '待用户确认'
  else if (has('执行中')) verdict = '执行中'
  else if (errors || has('失败')) verdict = has('完成') ? '部分失败' : '执行失败'
  else if (steps.some((s) => s.truncated)) verdict = '交接已截断'
  else if (steps.length) verdict = steps.every((s) => s.status === '完成') ? '委派完成' : '状态未知'
  const members = new Set(trace.steps.map((s) => s.memberId)).size
  const elapsed =
    steps.length && steps.every((s) => Number.isFinite(s.durationMs))
      ? Math.max(...steps.map((s) => s.startedAt + s.durationMs)) - Math.min(...steps.map((s) => s.startedAt))
      : null
  return {
    runId,
    teamId: trace.teamId,
    direct: !!trace.direct,
    ...(trace.unanswered && !stopped ? { unanswered: trace.unanswered } : {}),
    ...(trace.control?.notes.length || trace.skipNames?.length
      ? { changes: { notes: [...trace.control.notes], skipped: [...(trace.skipNames || [])] } }
      : {}),
    ...(trace.directNote ? { directNote: trace.directNote } : {}),
    turn,
    name,
    lead,
    errors,
    ...(errors && failureStage ? { failureStage } : {}),
    verdict,
    members,
    elapsed,
    ...(Number.isFinite(trace.totalMs) ? { totalMs: trace.totalMs } : {}),
    ...(trace.finishOnly ? { finishOnly: true } : {}),
    ...(['turn', 'lead', 'member'].includes(trace.timeout) ? { timeout: trace.timeout } : {}),
    steps,
    review: trace.review,
    ...(trace.acceptances?.length
      ? {
          acceptances: trace.acceptances.map(
            ({ criteria, reviewer, verdict, evidence, issues, retries, sources }) => ({
              reviewer,
              verdict,
              retries,
              sources,
              ...(includeResults ? { criteria, evidence, issues } : {}),
            }),
          ),
        }
      : {}),
    canReview: !!(
      trace.question &&
      !trace.timeout &&
      trace.answer &&
      !trace.unanswered &&
      steps.length &&
      !stopped &&
      !has('已停止') &&
      !has('执行中')
    ),
  }
}
