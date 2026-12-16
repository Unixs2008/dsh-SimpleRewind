import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { looksBinary, sha256, statIfExists, toPosix } from './util.js'
import { revertText } from './hunks.js'

const SUMMARY_RETRY_MS = [0, 5, 15, 40, 100]

function delay(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/**
 * 轮级记录器。
 *
 * 两个数据来源合并成一份「本轮改动」：
 *  1. workspace/changes 事件 + ctx.workspaceChanges —— DSH 自己算好的改动清单与逐文件补丁；
 *  2. fs/*-intent 前置镜像 —— 文件工具真正写之前抓到的精确内容（二进制也覆盖）。
 *
 * 还原只需要「范围里最早一条改动的前置内容」，因此这里把前置内容落成 blob，
 * 还原时不依赖补丁能不能反向应用。
 */
export function createRecorder({ ctx, store, cfg, log }) {
  const sessions = new Map()
  // workspaceChanges.diff() 内部用 AbortSignal.any([signal, lifetime])，
  // 传 undefined 会直接抛 TypeError，所以必须给一个真实信号。
  const lifetime = new AbortController()

  function ownerSession(session) {
    let current = session
    for (let depth = 0; depth < 8 && current; depth += 1) {
      const header = current.header ?? {}
      if (header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0) return current
      const parent = header.parentSession ?? header.parent ?? null
      if (!parent) return current
      const next = typeof parent === 'object' ? parent : ctx.sessions.get(String(parent))
      if (!next || next === current) return current
      current = next
    }
    return current
  }

  function stateOf(session) {
    let state = sessions.get(session)
    if (state === undefined) {
      const cwd = typeof session.header?.cwd === 'string' ? session.header.cwd : process.cwd()
      state = {
        session,
        id: session.id,
        cwd,
        dir: store.sessionDir(cwd, session.id),
        activeTurn: null,
        captures: new Map(),
        chain: Promise.resolve(),
      }
      sessions.set(session, state)
    }
    return state
  }

  function capturesFor(state, turn) {
    let map = state.captures.get(turn)
    if (map === undefined) {
      map = new Map()
      state.captures.set(turn, map)
    }
    return map
  }

  async function captureTarget(target, actor) {
    const session = actor?.agent?.session
    if (!session) return
    const owner = ownerSession(session)
    const state = stateOf(owner)
    const turn = state.activeTurn
    if (turn === null || turn === undefined) return

    let absolute
    try {
      absolute = ctx.fs.processPath(target)
    } catch {
      return
    }
    if (typeof absolute !== 'string' || absolute === '') return

    const map = capturesFor(state, turn)
    const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute
    if (map.has(key)) return

    try {
      const info = await statIfExists(absolute)
      if (info === null || !info.isFile()) {
        map.set(key, { path: absolute, absent: true })
        return
      }
      if (info.size > cfg.maxFileBytes) {
        map.set(key, { path: absolute, skipped: 'too-large', size: info.size })
        return
      }
      const buffer = await readFile(absolute)
      const ready = await store.ensureLoaded(store.stateFor(state.dir))
      const blob = await store.putBlob(ready, buffer)
      map.set(key, {
        path: absolute,
        blob,
        size: buffer.length,
        binary: looksBinary(buffer),
        hash: sha256(buffer),
      })
    } catch (error) {
      map.set(key, { path: absolute, skipped: 'read-failed' })
      log?.debug?.(`simplerewind: pre-image failed for ${absolute}: ${String(error)}`)
    }
  }

  async function waitSummary(service, sessionId, seq) {
    if (!service || typeof service.summary !== 'function') return null
    for (const wait of SUMMARY_RETRY_MS) {
      if (wait > 0) await delay(wait)
      const summary = service.summary(sessionId, seq)
      if (summary !== undefined && summary !== null) return summary
    }
    return null
  }

  function relativeDisplay(cwd, absolute) {
    try {
      const rel = relative(resolve(cwd), resolve(absolute))
      if (rel === '') return toPosix(absolute)
      if (rel.startsWith('..') || isAbsolute(rel)) return toPosix(absolute)
      return toPosix(rel)
    } catch {
      return toPosix(absolute)
    }
  }

  function fileEntry(absolute, cwd) {
    return {
      p: toPosix(absolute),
      display: relativeDisplay(cwd, absolute),
    }
  }

  async function readCurrent(absolute) {
    const info = await statIfExists(absolute)
    if (info === null || !info.isFile()) return { exists: false, bytes: null, tooLarge: false }
    if (info.size > cfg.maxFileBytes) return { exists: true, bytes: null, tooLarge: true, size: info.size }
    const bytes = await readFile(absolute)
    return { exists: true, bytes, tooLarge: false, size: bytes.length }
  }

  async function recordTurn(session, seq, turn) {
    const state = stateOf(session)
    const service = ctx.get('workspaceChanges')
    const summary = await waitSummary(service, session.id, seq)
    const cwd = typeof summary?.cwd === 'string' && summary.cwd !== '' ? summary.cwd : state.cwd
    const captured = state.captures.get(turn) ?? new Map()
    const entries = new Map() // 小写绝对路径 → entry

    const ensureEntry = (absolute) => {
      const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute
      let entry = entries.get(key)
      if (entry === undefined) {
        entry = { ...fileEntry(absolute, cwd), pre: null, preAbsent: false, preBinary: false, hunks: null, conflict: null, added: 0, deleted: 0 }
        entries.set(key, entry)
      }
      return entry
    }

    for (const capture of captured.values()) {
      if (!capture || typeof capture.path !== 'string') continue
      const entry = ensureEntry(capture.path)
      if (capture.absent) entry.preAbsent = true
      else if (typeof capture.blob === 'string') {
        entry.pre = capture.blob
        entry.preBinary = capture.binary === true
        entry.sz = (Number(entry.sz) || 0) + (Number(capture.size) || 0)
      } else if (capture.skipped === 'too-large') {
        entry.conflict = 'too-large'
      }
    }

    if (summary && Array.isArray(summary.files)) {
      for (let index = 0; index < summary.files.length; index += 1) {
        const file = summary.files[index]
        if (!file || typeof file.path !== 'string') continue
        const absolute = isAbsolute(file.path) ? resolve(file.path) : resolve(cwd, file.path)
        const entry = ensureEntry(absolute)
        entry.display = typeof file.display === 'string' && file.display !== '' ? file.display : entry.display
        entry.added = Number(file.added) || 0
        entry.deleted = Number(file.deleted) || 0

        const current = await readCurrent(absolute)
        entry.afterAbsent = current.exists === false
        if (current.tooLarge) {
          entry.conflict = entry.conflict ?? 'too-large'
          entry.ha = null
          continue
        }
        if (current.exists) {
          entry.ha = sha256(current.bytes)
          entry.afterBinary = looksBinary(current.bytes)
        }

        if (entry.pre !== null || entry.preAbsent || entry.conflict !== null) continue

        let diff = null
        try {
          diff = await service.diff(session.id, seq, index, lifetime.signal)
        } catch (error) {
          log?.debug?.(`simplerewind: diff failed for ${file.path}: ${String(error)}`)
        }
        if (!diff || diff.kind !== 'text' || !Array.isArray(diff.hunks)) {
          entry.conflict = diff && diff.kind === 'oversized' ? 'too-large' : diff && diff.kind === 'binary' ? 'binary' : 'no-content'
          continue
        }
        if (diff.after === false && diff.before === false) continue
        if (diff.before === false) {
          // 本轮新建的文件：撤回时的目标状态就是「不存在」，不需要内容
          entry.preAbsent = true
          continue
        }
        if (diff.after === false) {
          // 文件在本轮被删除：取反后的补丁作用在空文本上得到原内容
          const reverted = revertText('', diff.hunks)
          if (reverted.ok) {
            const ready = await store.ensureLoaded(store.stateFor(state.dir))
            const buffer = Buffer.from(reverted.text, 'utf8')
            entry.pre = await store.putBlob(ready, buffer)
            entry.sz = (Number(entry.sz) || 0) + buffer.length
            entry.preBinary = false
          } else {
            entry.conflict = 'reverse-failed'
            entry.detail = reverted.reason
          }
          continue
        }
        if (current.bytes === null) {
          entry.conflict = entry.conflict ?? 'no-content'
          continue
        }
        const reverted = revertText(current.bytes.toString('utf8'), diff.hunks)
        if (!reverted.ok) {
          entry.conflict = 'reverse-failed'
          entry.detail = reverted.reason
          continue
        }
        const buffer = Buffer.from(reverted.text, 'utf8')
        const ready = await store.ensureLoaded(store.stateFor(state.dir))
        entry.pre = await store.putBlob(ready, buffer)
        entry.sz = (Number(entry.sz) || 0) + buffer.length
        entry.preBinary = false
      }
    }

    const files = [...entries.values()]
      .filter((entry) => entry.pre !== null || entry.preAbsent || entry.conflict !== null)
      .sort((left, right) => String(left.display).localeCompare(String(right.display)))

    // 前置镜像的来源（文件工具）不一定出现在 summary 里，这里补算 after 状态，
    // 否则计划阶段会因为没有校验基准而被判成冲突。
    for (const entry of files) {
      if (typeof entry.ha === 'string' || entry.afterAbsent === true) continue
      try {
        const current = await readCurrent(entry.p)
        if (current.exists === false) {
          entry.afterAbsent = true
          continue
        }
        if (current.tooLarge) {
          entry.conflict = entry.conflict ?? 'too-large'
          continue
        }
        entry.ha = sha256(current.bytes)
        entry.afterBinary = looksBinary(current.bytes)
      } catch {
        entry.conflict = entry.conflict ?? 'read-failed'
      }
    }

    if (files.length === 0) return

    const record = {
      v: 1,
      k: 'turn',
      turn,
      seq,
      time: Date.now(),
      cwd,
      files,
    }
    await store.appendTurn(await store.ensureLoaded(store.stateFor(state.dir)), record)
  }

  function schedule(session, seq, turn) {
    const state = stateOf(session)
    state.chain = state.chain
      .then(() => recordTurn(session, seq, turn))
      .catch((error) => {
        log?.warn?.(`simplerewind: record turn ${turn} failed: ${String(error)}`)
      })
    return state.chain
  }

  function onSessionEvent(session, event) {
    if (!event || typeof event.type !== 'string') return
    if (event.type === 'turn/start') {
      const state = stateOf(session)
      const turn = Number(event.data?.turn)
      if (!Number.isFinite(turn)) return
      state.activeTurn = turn
      // 只保留最近两轮的镜像，避免长期占用内存
      for (const key of [...state.captures.keys()]) {
        if (typeof key === 'number' && key < turn - 1) state.captures.delete(key)
      }
      return
    }
    if (event.type === 'turn/end') {
      const state = stateOf(session)
      state.activeTurn = null
      return
    }
    if (event.type === 'workspace/changes') {
      const turn = Number(event.data?.turn)
      if (!Number.isFinite(turn)) return
      void schedule(session, event.seq, turn)
    }
  }

  function attached() {
    ctx.effect(() => () => lifetime.abort())

    ctx.on('session/event', (session, event) => {
      try {
        onSessionEvent(session, event)
      } catch (error) {
        log?.warn?.(`simplerewind: session event failed: ${String(error)}`)
      }
    })

    const handler = async (target, actor, next) => {
      const value = await next()
      if (cfg.preImage) {
        try {
          await captureTarget(target, actor)
        } catch (error) {
          log?.debug?.(`simplerewind: capture failed: ${String(error)}`)
        }
      }
      return value
    }

    ctx.on('fs/write-intent', handler)
    ctx.on('fs/edit-intent', handler)
    ctx.on('fs/delete-intent', handler)
  }

  function settled(session) {
    const state = sessions.get(session)
    return state === undefined ? Promise.resolve() : state.chain
  }

  return { attached, settled, stateOf, ownerSession }
}
