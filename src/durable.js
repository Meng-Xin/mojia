import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

const LIMIT = 24
const WAIT = new Int32Array(new SharedArrayBuffer(4))
const CORRUPT = '持久化数据已损坏或格式无效，已拒绝覆盖。'
const conflict = () => new Error('共享信息已更新，请刷新后重试。')

function normalizeTitle(title) {
  try {
    return title.normalize('NFKC').trim().toLowerCase()
  } catch {
    return null
  }
}

function validate(record) {
  try {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null
    const keys = Object.keys(record)
    if (
      keys.length !== 2 ||
      !Number.isSafeInteger(record.version) ||
      record.version < 0 ||
      !Array.isArray(record.items) ||
      record.items.length > LIMIT
    )
      return null
    const ids = new Set()
    const titles = new Set()
    const items = record.items.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const { id, key, text, kind, pinned, turn } = item
      if (
        typeof id !== 'string' ||
        !id.trim() ||
        typeof key !== 'string' ||
        key.length < 1 ||
        key.length > 32 ||
        /[\r\n]/.test(key) ||
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > 480 ||
        (kind !== 'fact' && kind !== 'result') ||
        typeof pinned !== 'boolean' ||
        !Number.isSafeInteger(turn) ||
        turn < 0
      )
        return null
      const title = normalizeTitle(key)
      if (!title || ids.has(id) || titles.has(title)) return null
      ids.add(id)
      titles.add(title)
      return { id, key, text, kind, pinned, turn }
    })
    return items.every(Boolean) ? { version: record.version, items } : null
  } catch {
    return null
  }
}

// Node has no directory fsync on Windows. Other platforms must finish the directory sync.
function syncDirectory(path) {
  let fd
  try {
    fd = openSync(path, 'r')
    fsyncSync(fd)
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      !['EISDIR', 'EPERM', 'EACCES', 'EINVAL', 'ENOTSUP'].includes(error.code)
    )
      throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function sleepSync(ms) {
  Atomics.wait(WAIT, 0, 0, ms)
}

// Windows may transiently deny replacement of an open destination. Keep the
// replacement atomic and bound the retry window.
export function renameWithRetry(
  source,
  destination,
  { platform = process.platform, rename = renameSync, wait = sleepSync } = {},
) {
  let retries = 0
  for (;;) {
    try {
      return rename(source, destination)
    } catch (error) {
      if (platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || retries >= 8)
        throw error
      retries += 1
      wait(Math.min(80, retries * 10))
    }
  }
}

// On Windows an exclusive-create collision can surface as EPERM. Treat it as
// contention only when the lock path actually exists; otherwise preserve the
// original permission error.
export function isLockCollision(error, lockPath, platform = process.platform) {
  if (error?.code === 'EEXIST') return true
  if (platform !== 'win32' || error?.code !== 'EPERM') return false
  try {
    statSync(lockPath)
    return true
  } catch (statError) {
    if (statError.code === 'ENOENT') return false
    throw statError
  }
}

function readOwner(path) {
  let raw
  let stats
  try {
    raw = readFileSync(path, 'utf8')
    stats = statSync(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  try {
    const data = JSON.parse(raw)
    if (
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Number.isSafeInteger(data.pid) &&
      data.pid > 0 &&
      typeof data.token === 'string' &&
      /^[a-f0-9]{24}$/.test(data.token) &&
      typeof data.host === 'string' &&
      data.host &&
      JSON.stringify(data) === raw
    )
      return { raw, stats, data }
  } catch {}
  return { raw, stats, data: null }
}

function alive(pid, host) {
  if (host !== hostname()) return null
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    if (error.code === 'EPERM') return true
    throw error
  }
}

export function openDurable(directory, teamId) {
  return openVersioned(directory, teamId, validate)
}

export function openVersioned(directory, teamId, validate) {
  if (typeof directory !== 'string' || !directory.trim()) throw new TypeError('directory 必须是非空字符串。')
  if (typeof teamId !== 'string' || !teamId) throw new TypeError('teamId 必须是非空字符串。')
  const prefix = join(directory, createHash('sha256').update(teamId).digest('hex'))
  const file = prefix + '.json'
  const lock = prefix + '.lock'
  const token = randomBytes(12).toString('hex')
  const owner = JSON.stringify({ pid: process.pid, token, host: hostname() })

  function read() {
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 0, items: [] }
      throw error
    }
    let parsed
    try {
      parsed = validate(JSON.parse(raw))
    } catch {
      throw new Error(CORRUPT)
    }
    const canonical = parsed && JSON.stringify(parsed)
    if (!parsed || (raw !== canonical && raw !== canonical + '\n')) {
      throw new Error(CORRUPT)
    }
    return parsed
  }

  function acquire() {
    const deadline = Date.now() + 750
    let suspect = 0
    let delay = 2
    for (;;) {
      let fd
      try {
        fd = openSync(lock, 'wx', 0o600)
      } catch (error) {
        if (!isLockCollision(error, lock)) throw error
      }
      if (fd !== undefined) {
        let written = false
        try {
          writeFileSync(fd, owner)
          fsyncSync(fd)
          written = true

          return
        } finally {
          closeSync(fd)
          if (!written) {
            try {
              if (readOwner(lock)?.data?.token === token) unlinkSync(lock)
            } catch (cleanup) {
              if (cleanup.code !== 'ENOENT') throw cleanup
            }
          }
        }
      }
      let observed
      try {
        observed = readOwner(lock)
      } catch (error) {
        if (
          process.platform === 'win32' &&
          ['EPERM', 'EACCES', 'EBUSY'].includes(error.code) &&
          Date.now() < deadline
        ) {
          sleepSync(delay)
          delay = Math.min(25, delay + 2)
          continue
        }
        throw error
      }
      if (!observed) {
        if (Date.now() >= deadline) throw conflict()
        continue
      }
      if (observed.data) {
        const running = alive(observed.data.pid, observed.data.host)
        if (running === false) suspect++
        else suspect = 0
        if (running === false && suspect >= 4) {
          const again = readOwner(lock)
          if (
            again &&
            again.raw === observed.raw &&
            again.stats.mtimeMs === observed.stats.mtimeMs &&
            again.stats.ino === observed.stats.ino
          ) {
            try {
              unlinkSync(lock)
            } catch (error) {
              if (error.code !== 'ENOENT') throw error
            }
            suspect = 0
            continue
          }
        }
      } else {
        // Legacy or incomplete locks have no trustworthy owner; never remove one automatically.
        suspect = 0
      }
      if (Date.now() >= deadline) throw new Error('持久化写入锁等待超时，请稍后重试。')
      sleepSync(delay)
      delay = Math.min(25, delay + 2)
    }
  }

  function release() {
    try {
      if (readOwner(lock)?.data?.token !== token) throw new Error('持久化写入锁状态异常，请检查锁文件。')
      unlinkSync(lock)
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new Error('持久化写入锁状态异常，请检查锁文件。')
      }
      throw error
    }
  }

  function locked(operation) {
    acquire()
    try {
      return operation()
    } finally {
      release()
    }
  }

  return {
    // Validate imported data with exactly the same rules as an on-disk write, without writing.
    check(items) {
      const next = validate({ version: 1, items })
      if (!next) throw new Error('备份条目无效或超出容量，请核对数据。')
      return next.items
    },
    read,
    write(expectedVersion, items) {
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)
        throw new TypeError('预期版本必须是非负整数。')
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      return locked(() => {
        const current = read()
        if (current.version !== expectedVersion) throw conflict()
        const next = validate({ version: current.version + 1, items })
        if (!next) throw new TypeError('条目列表无效：请检查字段、数量上限、重复 id 或规范化同标题。')
        const temporary = file + '.' + token + '.' + randomBytes(8).toString('hex') + '.tmp'
        let fd
        let renamed = false
        try {
          fd = openSync(temporary, 'wx', 0o600)
          writeFileSync(fd, JSON.stringify(next))
          fsyncSync(fd)
          closeSync(fd)
          fd = undefined
          if (read().version !== expectedVersion) throw conflict()
          renameWithRetry(temporary, file)
          renamed = true
          syncDirectory(directory)
          return next
        } finally {
          if (fd !== undefined) closeSync(fd)
          if (!renamed) {
            try {
              unlinkSync(temporary)
            } catch (error) {
              if (error.code !== 'ENOENT') throw error
            }
          }
        }
      })
    },
  }
}
