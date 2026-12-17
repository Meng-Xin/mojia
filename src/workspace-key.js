import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export function workspaceKey(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null
  // A root-relative path on Windows would otherwise pick the process drive.
  if (process.platform === 'win32' && path.parse(cwd).root.length === 1) return null
  try {
    const stat = fs.statSync(cwd)
    if (!stat.isDirectory()) return null
    const resolved = fs.realpathSync.native(cwd)
    return {
      id: createHash('sha256').update(resolved).digest('hex'),
      name: path.basename(resolved) || resolved,
      path: resolved,
    }
  } catch {
    return null
  }
}
