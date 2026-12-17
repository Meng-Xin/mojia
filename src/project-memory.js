import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { workspaceKey } from './workspace-key.js'
import { openDurable } from './durable.js'
import { sharedCommand } from './team-memory.js'
import { suggestions as review } from './suggestion-store.js'

const norm = (s) => s.normalize('NFKC').trim().toLowerCase()
export function stores(directory, teamId, cwd) {
  const project = workspaceKey(cwd)
  return {
    project,
    projectStore: project ? openDurable(join(directory, 'projects', project.id), teamId) : null,
    durable: openDurable(directory, teamId),
    preferences: openDurable(join(directory, 'suggestions'), teamId),
  }
}

// Resolve title precedence before relevance ranking, including unpinned overrides.
export function inherited(state) {
  const local = state.projectStore?.read().items ?? []
  const keys = new Set(local.map((x) => norm(x.key)))
  return [...local, ...state.durable.read().items.filter((x) => !keys.has(norm(x.key)))]
}

function requireProject(state, input) {
  if (!state.projectStore || state.project.id !== input.projectId)
    throw Error('当前项目不可用或已变化，请重新打开面板。')
}

function transfer(state, input, team, project) {
  requireProject(state, input)
  if (!['project', 'long'].includes(input.scope) || input.confirm !== true) throw Error('请确认移动范围。')
  if (
    input.version !== state.memory.version ||
    team.version !== input.longVersion ||
    project.version !== input.projectVersion
  )
    throw Error('记忆已更新，请刷新后再移动。')
  const toTeam = input.scope === 'project'
  const [from, to, source, dest] = toTeam
    ? [project, team, state.projectStore, state.durable]
    : [team, project, state.durable, state.projectStore]
  const item = from.items.find((x) => x.id === input.id)
  if (!item) throw Error('条目已不存在，请刷新。')
  const old = to.items.find((x) => norm(x.key) === norm(item.key))
  if (old && input.replace !== true) throw Error('目标已有同名条目，请确认替换。')
  if (!old && to.items.length >= 24) throw Error('目标已有 24 条，请先清理。')
  // Publish the target first. Never roll back another writer on source conflict.
  dest.write(to.version, [...to.items.filter((x) => x !== old), { ...item, id: old?.id ?? randomUUID() }])
  try {
    source.write(
      from.version,
      from.items.filter((x) => x !== item),
    )
  } catch {
    throw Error('目标已保存，来源未能移除。请刷新后核对两处记忆。')
  }
}

export function scopedCommand(state, input) {
  const { project, projectStore, durable, memory } = state
  const projectRead = () => projectStore?.read() ?? { version: 0, items: [] }
  let team = durable.read(),
    local = projectRead()
  if (input.action === 'move') {
    transfer(state, input, team, local)
    team = durable.read()
    local = projectRead()
  } else if (input.action !== 'list') {
    const projectTarget = input.scope === 'project'
    if (projectTarget) requireProject(state, input)
    if (input.action === 'promote' && input.scope != null && !['long', 'project'].includes(input.scope))
      throw Error('无效范围。')
    const result = sharedCommand(
      memory,
      projectTarget ? projectStore : durable,
      projectTarget ? { ...input, scope: 'long', longVersion: input.projectVersion } : input,
      state.turn ?? 0,
    )
    const changed = { items: result.longItems, version: result.longVersion }
    if (projectTarget) local = changed
    else team = changed
  }
  return {
    project,
    projectItems: local.items,
    projectVersion: local.version,
    longItems: team.items,
    longVersion: team.version,
    items: memory.items,
    version: memory.version,
  }
}

export function scopedSuggestions(state, input) {
  const target = input.target ?? (state.project ? 'project' : 'long')
  if (!['project', 'long'].includes(target)) throw Error('无效范围。')
  if (target === 'project') {
    if (!state.projectStore) throw Error('无当前项目。')
    if (input.action !== 'suggestions') requireProject(state, input)
  }
  if (input.action !== 'suggestions' && state.project && !input.target) throw Error('请重新确认保存范围。')
  const selected =
    target === 'project'
      ? { ...state, durable: state.projectStore, commonItems: state.durable.read().items }
      : state
  const result = review(selected, input)
  return { ...result, project: state.project, projectId: state.project?.id ?? null, target }
}
