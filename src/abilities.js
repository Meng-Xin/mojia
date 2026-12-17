// Only retain service names and display-safe status. Do not copy the host's
// configuration, diagnostic text, endpoints or authorization data to the editor.
const statuses = {
  connected: '已连接',
  connecting: '连接中',
  reconnecting: '重新连接中',
  disabled: '已停用',
  failed: '连接失败',
  closed: '已断开',
  'waiting-credentials': '等待配置',
  'waiting-authorization': '等待授权',
}
export function serverRows(entries) {
  return entries
    .filter((entry) => entry.configured)
    .map(({ name, status }) => {
      const online = status.state === 'connected'
      const valid = /^(?!.*__)[a-zA-Z0-9_-]{1,32}$/.test(name)
      return {
        name,
        enabled: online && valid && status.toolCount > 0,
        hint: !valid
          ? '暂不支持该名称'
          : online
            ? '已连接 · ' + status.toolCount + ' 个工具'
            : (statuses[status.state] ?? '不可用'),
      }
    })
}
export function choices(rows, selected, unknown = false) {
  const missing = selected.filter((name) => !rows.some((row) => row.name === name))
  return [
    ...rows,
    ...missing.map((name) => ({ name, enabled: false, hint: unknown ? '暂无法核实' : '未在当前目录中找到' })),
  ]
}
export function watchServers(scope, notify) {
  let stopped = false
  const report = (rows, message = '', verified = false) => {
    if (!stopped) notify({ rows, message, verified })
  }
  const stream = scope.remote.$stream({
    name: '智能体团队 MCP 目录',
    open: (signal) => scope.remote.mcpManager.watch(signal),
    ended: () => new Error('MCP 目录连接已关闭'),
    carrierFailed: () => report([], '正在重新连接 MCP 目录…'),
  })
  const observing = (async () => {
    try {
      for await (const item of stream) {
        if (stopped) return
        const rows = serverRows(item.value)
        report(rows, rows.length ? '' : '暂无服务，可先在宿主中配置 MCP。', true)
        item.accept()
      }
    } catch {
      report([], '当前无法读取 MCP 目录，已有选择已保留。')
    }
  })()
  return async () => {
    stopped = true
    await stream.dispose()
    await observing
  }
}

// Some integrations contribute namespaced tools directly, outside mcpManager.
// Match the same unambiguous namespace accepted by the member tool guard.
export function runtimeServers(tools, entries = []) {
  const known = new Set(entries.map((e) => e.name))
  const counts = new Map()
  for (const { name } of tools) {
    if (!name?.startsWith('mcp__')) continue
    const key = name.slice(5)
    const split = key.indexOf('__')
    if (split < 1 || split !== key.lastIndexOf('__') || !key.slice(split + 2)) continue
    const server = key.slice(0, split)
    if (known.has(server) || !/^[a-zA-Z0-9_-]{1,32}$/.test(server)) continue
    counts.set(server, (counts.get(server) ?? 0) + 1)
  }
  return [...counts].map(([name, n]) => ({ name, enabled: true, hint: '会话可用 · ' + n + ' 个工具' }))
}

export function mergeServers(live, snapshot) {
  const primary = live?.verified ? live.rows : (snapshot?.managed ?? live?.rows ?? [])
  const seen = new Set(primary.map((r) => r.name))
  const rows = [...primary, ...(snapshot?.runtime ?? []).filter((r) => !seen.has(r.name))]
  const verified = !!live?.verified || Array.isArray(snapshot?.managed)
  return {
    rows,
    verified,
    message: rows.length
      ? ''
      : verified
        ? '当前宿主未列出 MCP 服务。'
        : live?.message || '正在读取 MCP 目录…',
  }
}

// Large tool catalogs dominate first-token latency. Never mask native tools,
// or a service a worker needs: child scopes can inherit the root's restrictions.
export function dispatchMask(tools, members) {
  const mcp = tools.filter((t) => t.name.startsWith('mcp__'))
  if (mcp.length <= 32) return []
  const keep = new Set(members.flatMap((m) => m.mcp ?? []))
  return mcp.map((t) => t.name).filter((name) => !keep.has(name.slice(5).split('__')[0]))
}
