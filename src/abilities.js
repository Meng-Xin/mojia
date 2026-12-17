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
