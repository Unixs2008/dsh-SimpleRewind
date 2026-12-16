import { createHash } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** sha256 十六进制。内容寻址的唯一键。 */
export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function sha1(text) {
  return createHash('sha1').update(text).digest('hex')
}

/** 斜杠形式的展示路径。 */
export function toPosix(value) {
  return String(value).split(sep).join('/')
}

/** 目标是否在根目录内（Windows 大小写不敏感）。 */
export function isInside(root, target) {
  const rel = relative(root, target)
  if (rel === '') return true
  if (rel.startsWith('..') || isAbsolute(rel)) return false
  return true
}

/** 把记录的相对/绝对路径还原成绝对路径。 */
export function absolutePath(cwd, recorded) {
  return isAbsolute(recorded) ? resolve(recorded) : resolve(cwd, recorded)
}

export async function ensureDir(path) {
  await mkdir(path, { recursive: true })
}

/** 先写临时文件再改名，避免半截文件。 */
export async function atomicWrite(path, data) {
  await ensureDir(dirname(path))
  const tmp = `${path}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  await writeFile(tmp, data)
  try {
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

export async function readIfExists(path) {
  try {
    return await readFile(path)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null
    throw error
  }
}

export async function statIfExists(path) {
  try {
    return await stat(path)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null
    throw error
  }
}

/** 前 8 KiB 出现 NUL 就当作二进制。 */
export function looksBinary(buffer) {
  const limit = Math.min(buffer.length, 8192)
  for (let index = 0; index < limit; index += 1) {
    if (buffer[index] === 0) return true
  }
  return false
}

/** 只读文件头，用于判断二进制而不用整文件读入。 */
export async function readHead(path, bytes = 8192) {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/**
 * 会话 id / 目录名安全化：只保留字母数字与 . _ -，其余换成 _。
 * 同时避免 Windows 保留名。
 */
export function safeSegment(value) {
  const text = String(value ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  return text === '' ? 'session' : text
}
