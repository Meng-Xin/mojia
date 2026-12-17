import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readdirSync, existsSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { openDurable } from './durable.js'
import { openTasks } from './task-store.js'
import { library } from './domain.js'

const types = ['team', 'project', 'tasks', 'preferences']
const projectId = /^[a-f0-9]{64}$/
const sizeLimit = 32 * 1024 * 1024
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fail = (message) => {
  throw new Error(message)
}
function groups(input) {
  if (!Array.isArray(input) || input.some((x) => !types.includes(x))) fail('备份范围无效。')
  return new Set(input)
}
function config(data) {
  if (
    data?.members?.length > 1000 ||
    data?.teams?.length > 1000 ||
    Buffer.byteLength(JSON.stringify(data ?? null)) > 4194304
  )
    fail('配置过大，请分团队备份。')
  return library(data)
}
function index(dir, scope, teamId, project) {
  if (!types.includes(scope)) fail('不支持的备份类型。')
  if (scope === 'tasks' || scope === 'project') {
    if (typeof project !== 'string' || !projectId.test(project)) fail('无效项目标识。')
    return scope === 'tasks'
      ? openTasks(dir, teamId, { id: project })
      : openDurable(join(dir, 'projects', project), teamId)
  }
  if (project !== null) fail('通用条目不应包含项目。')
  return openDurable(scope === 'team' ? dir : join(dir, 'suggestions'), teamId)
}
function projects(dir, scope) {
  if (scope === 'team' || scope === 'preferences') return [null]
  const root = join(dir, scope === 'project' ? 'projects' : 'tasks-v1')
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && projectId.test(d.name))
    .map((d) => d.name)
    .sort()
}
function snapshot(dir, input) {
  const data = config(input.library)
  const records = []
  const versions = []
  let bytes = 0
  for (const scope of groups(input.scopes)) {
    for (const project of projects(dir, scope)) {
      for (const { id } of data.teams) {
        const store = index(dir, scope, id, project)
        const { version, items } = store.read()
        if (!items.length) continue
        const entry = { scope, teamId: id, project, items }
        bytes += Buffer.byteLength(JSON.stringify(entry))
        if (bytes > sizeLimit || records.length >= 4096) fail('备份过大，请减少包含的数据范围。')
        records.push(entry)
        versions.push([store, version])
      }
    }
  }
  if (versions.some(([store, v]) => store.read().version !== v)) fail('数据正在变化，请稍后重新备份。')
  const body = { format: 'dsh-team-backup', version: 2, createdAt: Date.now(), library: data, records }
  const checksum = digest(body)
  const raw = JSON.stringify({ ...body, checksum })
  if (Buffer.byteLength(raw) > sizeLimit) fail('备份超过 32 MB，请减少数据范围。')
  const folder = join(dir, 'backups')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const path = join(
    folder,
    'team-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() + '.json',
  )
  const temp = path + '.tmp'
  try {
    writeFileSync(temp, raw, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, path)
  } catch (e) {
    try {
      unlinkSync(temp)
    } catch {}
    throw e
  }
  // Command output is recorded by DSH; never send archive contents back as command text.
  return {
    path,
    checksum,
    records: records.length,
    items: records.reduce((sum, r) => sum + r.items.length, 0),
  }
}
function validateTasks(items) {
  const list = (v, max) =>
    Array.isArray(v) && v.length <= max && v.every((x) => x && typeof x === 'object' && !Array.isArray(x))
  for (const r of items) {
    if (
      !list(r?.steps, 8) ||
      typeof r.name !== 'string' ||
      typeof r.lead !== 'string' ||
      (r.answer !== undefined && typeof r.answer !== 'string') ||
      (r.acceptances &&
        (!list(r.acceptances, 8) ||
          r.acceptances.some((a) => !Array.isArray(a.sources) || (a.issues && !list(a.issues, 6))))) ||
      (r.review && !list(r.review.checks, 10)) ||
      (r.changes && (!Array.isArray(r.changes.notes) || !Array.isArray(r.changes.skipped))) ||
      r.steps.some(
        (s) =>
          typeof s.name !== 'string' ||
          typeof s.task !== 'string' ||
          (s.result !== undefined && typeof s.result !== 'string'),
      )
    )
      fail('备份中有无效任务，已停止恢复。')
  }
}
function plan(dir, raw, scopes) {
  const { checksum, ...body } = JSON.parse(raw)
  if (
    body.format !== 'dsh-team-backup' ||
    body.version !== 2 ||
    !Array.isArray(body.records) ||
    body.records.length > 4096
  )
    fail('不支持此备份版本。')
  if (digest(body) !== checksum) fail('备份校验失败，文件内容已变化。')
  const ids = new Set(config(body.library).teams.map((t) => t.id))
  const selected = groups(scopes)
  const seen = new Set(),
    writes = []
  let kept = 0,
    added = 0
  const totals = { team: 0, project: 0, tasks: 0, preferences: 0 }
  for (const { scope, teamId, project, items } of body.records) {
    const key = JSON.stringify([scope, teamId, project])
    if (seen.has(key) || !ids.has(teamId)) fail('备份含重复分组或未关联的团队。')
    seen.add(key)
    const store = index(dir, scope, teamId, project)
    if (!selected.has(scope)) continue
    const incoming = store.check(items)
    if (scope === 'tasks') validateTasks(incoming)
    const current = store.read()
    const id = (x) => (scope === 'tasks' ? x.runId : x.id)
    const title = (x) => x.key.normalize('NFKC').trim().toLowerCase()
    const fresh = incoming.filter(
      (x) => !current.items.some((y) => id(x) === id(y) || (scope !== 'tasks' && title(x) === title(y))),
    )
    kept += items.length - fresh.length
    added += fresh.length
    totals[scope] += fresh.length
    if (!fresh.length) continue
    const merged = [...current.items, ...fresh]
    if (scope === 'tasks') merged.sort((a, b) => b.time - a.time)
    writes.push({ store, current, items: store.check(merged) })
  }
  return { writes, info: { added, kept, totals, checksum } }
}

// Undo only our own versions. Never overwrite a later edit from another session.
export function rollbackWrites(undo) {
  let changed = false
  for (const { store, version, items } of [...undo].reverse()) {
    try {
      store.write(version, items)
    } catch {
      changed = true
    }
  }
  if (changed) fail('恢复时发生并发修改或写入失败，部分数据未回退，请核对后再操作。')
}
export function applyWrites(writes) {
  const undo = []
  try {
    for (const { store, current, items } of writes) {
      const next = store.write(current.version, items)
      undo.push({ store, version: next.version, items: current.items })
    }
    return undo
  } catch (e) {
    rollbackWrites(undo)
    throw e
  }
}
export function createBackupService(dir) {
  const sessions = new WeakMap()
  return (agent, input) => {
    if (input.action === 'begin') {
      const token = randomUUID()
      sessions.set(agent, { token, phase: 'upload', parts: [], bytes: 0, until: Date.now() + 300000 })
      return { token }
    }
    const s = sessions.get(agent)
    if (!s || s.token !== input.token || s.until < Date.now()) fail('恢复预览已失效，请重新选择文件。')
    if (input.action === 'part' && s.phase === 'upload') {
      if (
        typeof input.text !== 'string' ||
        input.text.length > 120000 ||
        input.index !== s.parts.length ||
        s.parts.length >= 600
      )
        fail('备份分段无效。')
      s.bytes += Buffer.byteLength(input.text)
      if (s.bytes > sizeLimit) fail('备份超过 32 MB。')
      s.parts.push(input.text)
      return { received: s.parts.length }
    }
    if (input.action === 'backup' && s.phase === 'upload') {
      sessions.delete(agent)
      return snapshot(dir, { library: JSON.parse(s.parts.join('')), scopes: input.scopes })
    }
    if (input.action === 'preview' && s.phase === 'upload') {
      const { writes, info } = plan(dir, s.parts.join(''), input.scopes)
      s.parts = null
      s.writes = writes
      s.phase = 'ready'
      return info
    }
    if (input.action === 'restore' && s.phase === 'ready') {
      s.undo = applyWrites(s.writes)
      s.phase = 'written'
      s.until = Date.now() + 60000
      return { restored: true }
    }
    if (input.action === 'rollback' && s.phase === 'written') {
      sessions.delete(agent)
      rollbackWrites(s.undo)
      return { rolledBack: true }
    }
    if (input.action === 'finish') {
      sessions.delete(agent)
      return { done: true }
    }
    fail('恢复操作顺序不正确。')
  }
}
