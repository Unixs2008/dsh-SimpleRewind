import { gzipSync, gunzipSync } from 'node:zlib'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite, ensureDir, readIfExists, safeSegment, sha1, sha256, statIfExists } from './util.js'

const JOURNAL = 'journal.jsonl'
/** 刚写入的 blob 在 GC 中的保护窗口。 */
const RECENT_PUT_MS = 30 * 60 * 1000

/**
 * 每会话一个目录：
 *   journal.jsonl        轮级记录（原子重写，最多 retentionTurns 条）
 *   blobs/<aa>/<sha>.gz  内容寻址的前置镜像
 *   safety/<id>/<n>      撤回执行前的安全副本
 *   intents/<id>.json    进行中的撤回意图（崩溃恢复用）
 */
export function createStore({ root, cfg, log }) {
  const states = new Map()

  function workspaceDir(cwd) {
    return join(root, `ws-${sha1(String(cwd).toLowerCase()).slice(0, 16)}`)
  }

  function sessionDir(cwd, sessionId) {
    return join(workspaceDir(cwd), safeSegment(sessionId))
  }

  function stateFor(dir) {
    let state = states.get(dir)
    if (state === undefined) {
      state = { dir, records: null, chain: Promise.resolve(), totalBytes: 0, recentPuts: new Map() }
      states.set(dir, state)
    }
    return state
  }

  async function ensureLoaded(state) {
    if (state.records !== null) return state
    const text = await readIfExists(join(state.dir, JOURNAL))
    const records = []
    if (text !== null) {
      for (const line of text.toString('utf8').split('\n')) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed && typeof parsed === 'object') records.push(parsed)
        } catch {
          // 坏行直接丢弃：其余记录仍然可用
        }
      }
    }
    state.records = records.filter((record) => {
      if (!record || record.k !== 'turn' || !Array.isArray(record.files)) return true
      // 整轮都没有可用内容（全部是冲突）的记录无法用于还原，直接丢弃，
      // 顺带清掉旧版本写下的无效记录。
      return record.files.some((file) => file && (typeof file.pre === 'string' || file.preAbsent === true))
    })
    return state
  }

  function enqueue(state, task) {
    state.chain = state.chain.then(task, task)
    return state.chain
  }

  async function commit(state) {
    const body = state.records.map((record) => JSON.stringify(record)).join('\n')
    await atomicWrite(join(state.dir, JOURNAL), body === '' ? '' : `${body}\n`)
  }

  function blobPath(state, sha) {
    return join(state.dir, 'blobs', sha.slice(0, 2), `${sha}.gz`)
  }

  async function putBlob(state, buffer) {
    const sha = sha256(buffer)
    // 记住刚写入/命中的 blob：并发轮次还没落成记录时，GC 不能把它删掉
    state.recentPuts.set(sha, Date.now())
    if (state.recentPuts.size > 4000) {
      const cutoff = Date.now() - RECENT_PUT_MS
      for (const [key, time] of state.recentPuts) if (time < cutoff) state.recentPuts.delete(key)
    }
    const target = blobPath(state, sha)
    const existing = await statIfExists(target)
    if (existing !== null) return sha
    await ensureDir(join(state.dir, 'blobs', sha.slice(0, 2)))
    await atomicWrite(target, gzipSync(buffer, { level: 6 }))
    return sha
  }

  async function getBlob(state, sha) {
    if (typeof sha !== 'string' || !/^[a-f0-9]{64}$/.test(sha)) return null
    const raw = await readIfExists(blobPath(state, sha))
    if (raw === null) return null
    try {
      return gunzipSync(raw)
    } catch {
      return null
    }
  }

  /** 保留策略：天数 + 轮数 + 字节预算，三者先到先淘汰最旧轮次。 */
  function prune(state, now = Date.now()) {
    const cutoff = now - cfg.retentionDays * 86_400_000
    const turns = []
    const others = []
    for (const record of state.records) {
      if (record.k === 'turn') turns.push(record)
      else others.push(record)
    }
    let kept = turns
      .filter((record) => typeof record.time === 'number' && record.time >= cutoff)
      .slice(-cfg.retentionTurns)
    if (kept.length === 0 && turns.length > 0) kept = [turns[turns.length - 1]]

    let bytes = 0
    for (const record of kept) {
      for (const file of Array.isArray(record.files) ? record.files : []) {
        bytes += Number(file.sz) || 0
      }
    }
    while (bytes > cfg.maxWorkspaceBytes && kept.length > 1) {
      const dropped = kept.shift()
      for (const file of Array.isArray(dropped.files) ? dropped.files : []) {
        bytes -= Number(file.sz) || 0
      }
    }

    const keepSet = new Set(kept)
    state.records = [
      ...others.filter((record) => record.k !== 'restore' || (typeof record.at === 'number' && record.at >= cutoff)),
      ...turns.filter((record) => keepSet.has(record)),
    ]
    return kept
  }

  async function listBlobFiles(dir) {
    const out = []
    let first
    try {
      first = await readdir(dir, { withFileTypes: true })
    } catch {
      return out
    }
    for (const entry of first) {
      if (!entry.isDirectory()) continue
      const inner = join(dir, entry.name)
      let second
      try {
        second = await readdir(inner, { withFileTypes: true })
      } catch {
        continue
      }
      for (const file of second) {
        if (!file.isFile()) continue
        const sha = file.name.replace(/\.gz$/, '')
        out.push({ path: join(inner, file.name), sha })
      }
    }
    return out
  }

  /** 删除不再被任何记录引用的 blob，并返回内容库总字节数。 */
  async function gcBlobs(state) {
    const refs = new Set()
    for (const record of state.records) {
      for (const file of Array.isArray(record.files) ? record.files : []) {
        if (typeof file.pre === 'string') refs.add(file.pre)
      }
    }
    for (const intent of await listIntents(state)) {
      for (const op of Array.isArray(intent.ops) ? intent.ops : []) {
        if (typeof op.blob === 'string') refs.add(op.blob)
      }
    }
    let bytes = 0
    const now = Date.now()
    for (const file of await listBlobFiles(join(state.dir, 'blobs'))) {
      if (!refs.has(file.sha)) {
        // 刚写入的 blob 可能还挂在未提交的轮次上，给一个保护窗口
        const recent = state.recentPuts.get(file.sha)
        if (typeof recent === 'number' && now - recent < RECENT_PUT_MS) continue
        await rm(file.path, { force: true }).catch(() => {})
        continue
      }
      const info = await statIfExists(file.path)
      if (info !== null) bytes += info.size
    }
    state.totalBytes = bytes
    return bytes
  }

  async function appendTurn(state, record) {
    return enqueue(state, async () => {
      const ready = await ensureLoaded(state)
      ready.records = ready.records.filter((item) => !(item.k === 'turn' && item.turn === record.turn))
      ready.records.push(record)
      prune(ready)
      await commit(ready)
      await gcBlobs(ready)
      return record
    })
  }

  function intentPath(state, id) {
    return join(state.dir, 'intents', `${safeSegment(id)}.json`)
  }

  async function listIntents(state) {
    const dir = join(state.dir, 'intents')
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const out = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const raw = await readIfExists(join(dir, entry.name))
      if (raw === null) continue
      try {
        out.push(JSON.parse(raw.toString('utf8')))
      } catch {
        await rm(join(dir, entry.name), { force: true }).catch(() => {})
      }
    }
    return out
  }

  async function writeIntent(state, intent) {
    await ensureDir(join(state.dir, 'intents'))
    await atomicWrite(intentPath(state, intent.id), `${JSON.stringify(intent, null, 2)}\n`)
  }

  async function clearIntent(state, id) {
    await rm(intentPath(state, id), { force: true }).catch(() => {})
  }

  async function appendRestore(state, record) {
    return enqueue(state, async () => {
      const ready = await ensureLoaded(state)
      ready.records.push(record)
      prune(ready)
      await commit(ready)
      return record
    })
  }

  /** 撤回成功后：丢掉已消费的轮次记录，并写入一条审计记录（同一个提交）。 */
  async function replaceTurns(state, fromTurn, extraRecord) {
    return enqueue(state, async () => {
      const ready = await ensureLoaded(state)
      ready.records = ready.records.filter((record) => !(record.k === 'turn' && Number(record.turn) >= fromTurn))
      if (extraRecord !== undefined && extraRecord !== null) ready.records.push(extraRecord)
      prune(ready)
      await commit(ready)
      await gcBlobs(ready)
      return ready.records.length
    })
  }

  async function snapshot(state) {
    return enqueue(state, async () => {
      const ready = await ensureLoaded(state)
      return ready.records.slice()
    })
  }

  async function purge(state) {
    return enqueue(state, async () => {
      const ready = await ensureLoaded(state)
      ready.records = []
      await commit(ready)
      const blobs = join(ready.dir, 'blobs')
      for (const file of await listBlobFiles(blobs)) {
        await rm(file.path, { force: true }).catch(() => {})
      }
      return true
    })
  }

  return {
    root,
    workspaceDir,
    sessionDir,
    stateFor,
    ensureLoaded,
    enqueue,
    appendTurn,
    appendRestore,
    replaceTurns,
    putBlob,
    getBlob,
    prune,
    gcBlobs,
    listIntents,
    writeIntent,
    clearIntent,
    snapshot,
    purge,
    log,
  }
}
