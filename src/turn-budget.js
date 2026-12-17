// The DSH root conversation belongs to the host. This clock limits only
// plugin dispatch, including time between tools within the same turn.
export function turnBudget(trace, { turnMs = 300000, childMs = 180000 } = {}) {
  const controller = new AbortController()
  const end = trace.startedAt + turnMs
  function expire(kind) {
    if (controller.signal.aborted || trace.ended || trace.stopped) return
    trace.timeout = kind
    trace.errors = (trace.errors || 0) + 1
    trace.lastFailure = trace.phase ?? 'handoff'
    const label = kind === 'turn' ? '本轮协作' : kind === 'lead' ? '负责人决策' : '成员执行'
    controller.abort(
      new DOMException(label + '超时。已停止派工，请核对已完成的操作，不要自动重试。', 'TimeoutError'),
    )
  }
  return {
    close() {
      controller.abort()
    },
    child(leader) {
      const timer = setTimeout(() => expire(leader ? 'lead' : 'member'), childMs)
      return () => clearTimeout(timer)
    },
    async run(parent, action) {
      const signal = AbortSignal.any([parent, controller.signal])
      signal.throwIfAborted()
      const remaining = end - Date.now()
      if (remaining <= 0) expire('turn')
      signal.throwIfAborted()
      const timer = setTimeout(() => expire('turn'), remaining)
      try {
        const result = await action(signal)
        signal.throwIfAborted()
        return result
      } catch (error) {
        if (trace.timeout) throw controller.signal.reason
        throw error
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

// Some providers do not settle their promise when DSH cancels the turn.
// Observe late failures and release a late activation without reviving it.
export function untilAbort(promise, signal, late) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener('abort', abort)
        if (signal.aborted) {
          if (late)
            void Promise.resolve()
              .then(() => late(value))
              .catch(() => {})
        } else resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}
