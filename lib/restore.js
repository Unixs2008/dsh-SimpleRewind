import { readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicWrite, ensureDir, readIfExists, sha256, statIfExists, toPosix } from './util.js'

function textOf(event) {
  const blocks = Array.isArray(event?.data?.content) ? event.data.content : []
  const text = blocks
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

/** 在会话事件里定位一条用户消息：它引发的轮、可 fork 的切点、是否插在运行中的轮里。 */
export function locate(events, messageId) {
  if (!Array.isArray(events)) return null
  let index = -1
  for (let cursor = 0; cursor < events.length; cursor += 1) {
    const event = events[cursor]
    if (event && event.type === 'user/message' && String(event.data?.id) === String(messageId)) {
      index = cursor
      break
    }
  }
  if (index < 0) return null

  // 这条消息之前：最后一次 turn/end 是对话切点，未闭合的 turn/start 是它所在的运行中轮次
  let openTurn = null
  let cut = null
  for (let cursor = 0; cursor < index; cursor += 1) {
    const event = events[cursor]
    if (!event) continue
    if (event.type === 'turn/start') openTurn = Number(event.data?.turn)
    else if (event.type === 'turn/end') {
      openTurn = null
      if (typeof event.seq === 'number') cut = event.seq
    }
  }

  // 这条消息之后：先遇到 turn/start 说明它开启了一轮；先遇到 turn/end 说明它是运行中插入的
  let startAfter = null
  let endAfter = null
  for (let cursor = index + 1; cursor < events.length; cursor += 1) {
    const event = events[cursor]
    if (!event) continue
    if (event.type === 'turn/start') {
      startAfter = Number(event.data?.turn)
      break
    }
    if (event.type === 'turn/end') {
      endAfter = true
      break
    }
  }

  const steering = startAfter === null && endAfter === true && openTurn !== null
  const turn = startAfter !== null ? startAfter : openTurn

  return {
    index,
    seq: events[index].seq,
    cut,
    turn: Number.isFinite(turn) ? turn : null,
    steering,
    text: textOf(events[index]),
    time: Number(events[index].data?.time) || null,
  }
}

/**
 * 宽松定位：客户端有时只能拿到节点 key（形如 `chat:user:xxx`），
 * 这里按「包含真实消息 id」再找一遍，取最长的匹配避免误伤。
 */
export function locateLoose(events, needle) {
  if (!Array.isArray(events) || typeof needle !== 'string' || needle === '') return null
  let best = null
  for (const event of events) {
    if (!event || event.type !== 'user/message' || !event.data) continue
    const id = String(event.data.id ?? '')
    if (id === '' || !needle.includes(id)) continue
    if (best === null || id.length > best.length) best = id
  }
  return best === null ? null : locate(events, best)
}

/**
 * 文本兜底：客户端拿到的节点标识和会话事件 id 对不上时，
 * 用消息正文匹配最后一条相同内容的用户消息。
 */
export function locateByText(events, text) {
  const needle = String(text ?? '').trim().slice(0, 200)
  if (!Array.isArray(events) || needle === '') return null
  let hit = null
  for (const event of events) {
    if (!event || event.type !== 'user/message' || !event.data) continue
    const blocks = Array.isArray(event.data.content) ? event.data.content : []
    const body = blocks
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('')
      .trim()
      .slice(0, 200)
    if (body === needle) hit = event
  }
  return hit === null ? null : locate(events, String(hit.data.id))
}

/**
 * 撤回计划与执行。
 *
 * 还原语义：把「该消息之后所有轮」的改动撤销，回到该消息发出之前的状态。
 * 每个路径取「范围内最早一条记录」的前置内容作为目标状态；
 * 用「该路径所有记录里最新一条的 after hash」校验当前磁盘，防止带外改动被覆盖。
 */
export function createRestore({ ctx, store, cfg, log, recorder }) {
  function sessionOf(sessionId) {
    try {
      return ctx.sessions.get(String(sessionId)) ?? null
    } catch {
      return null
    }
  }

  /**
   * 取会话事件，兼容 0.2.x 与 0.3.x：
   * - 0.3.x：`session.readEvents()` 是唯一未弃用的异步读取入口（`session.events` 已移除，
   *   `snapshotEvents()` 仍在但已标弃用）；
   * - 0.2.x：只有同步的 `session.events`（懒加载的恢复会话可能为空数组）与 `snapshotEvents()`；
   * - 最后退回 `sessionQuery.readSession()`（冷会话/磁盘日志）。
   */
  async function eventsOf(session) {
    if (!session) return { events: [], source: 'none' }
    if (typeof session.readEvents === 'function') {
      try {
        const events = await session.readEvents()
        if (Array.isArray(events)) return { events, source: 'readEvents' }
      } catch {
        // 继续走旧版本路径
      }
    }
    const direct = session.events
    if (Array.isArray(direct) && direct.length > 0) return { events: direct, source: 'events' }
    if (typeof session.snapshotEvents === 'function') {
      try {
        const snapshot = session.snapshotEvents()
        if (Array.isArray(snapshot) && snapshot.length > 0) return { events: snapshot, source: 'snapshot' }
      } catch {
        // 继续尝试查询服务
      }
    }
    try {
      const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
      if (query && typeof query.readSession === 'function') {
        const record = await query.readSession(session.id)
        if (record && Array.isArray(record.events) && record.events.length > 0) {
          return { events: record.events, source: 'query' }
        }
      }
    } catch {
      // 忽略
    }
    if (typeof session.readEvents === 'function') return { events: [], source: 'readEvents' }
    return { events: Array.isArray(direct) ? direct : [], source: 'none' }
  }

  async function snapshotFor(session) {
    const state = recorder.stateOf(session)
    await recorder.settled(session)
    const ready = await store.ensureLoaded(store.stateFor(state.dir))
    return { state: ready, records: await store.snapshot(ready) }
  }

  function turnsSince(records, turn) {
    return records.filter((record) => record.k === 'turn' && Number(record.turn) >= turn)
  }

  async function currentState(path) {
    const info = await statIfExists(path)
    if (info === null || !info.isFile()) return { exists: false, hash: null, tooLarge: false }
    if (info.size > cfg.maxFileBytes) return { exists: true, hash: null, tooLarge: true }
    const bytes = await readIfExists(path)
    if (bytes === null) return { exists: false, hash: null, tooLarge: false }
    return { exists: true, hash: sha256(bytes), tooLarge: false, bytes }
  }

  async function buildPlan(session, messageId, nodeKey, messageText) {
    const loaded = await eventsOf(session)
    const events = loaded.events
    let located = locate(events, messageId)
    if (located === null && typeof nodeKey === 'string' && nodeKey !== '') located = locateLoose(events, nodeKey)
    if (located === null && typeof messageText === 'string' && messageText !== '') {
      located = locateByText(events, messageText)
    }
    if (located === null) {
      return {
        ok: false,
        code: 'NO_MESSAGE',
        message: loaded.source === 'none' ? '会话事件尚未加载，请稍后重试' : '在会话里找不到这条消息',
        requested: String(messageId),
        nodeKey: String(nodeKey ?? ''),
        eventsSource: loaded.source,
        eventsLength: events.length,
        sessionSeq: Number(session.seq) || 0,
      }
    }
    const resolvedId = String(events[located.index]?.data?.id ?? messageId)
    if (located.turn === null) {
      return { ok: false, code: 'NOT_RUN', message: '这条消息还没有产生轮次记录，无法确定撤回范围' }
    }

    const { state, records } = await snapshotFor(session)
    const affected = turnsSince(records, located.turn)
    if (affected.length === 0 && located.cut === null) {
      return { ok: false, code: 'NO_RECORD', message: '这条消息之后没有可撤回的文件改动记录' }
    }

    const byPath = new Map()
    for (const record of affected) {
      for (const file of Array.isArray(record.files) ? record.files : []) {
        const key = process.platform === 'win32' ? String(file.p).toLowerCase() : String(file.p)
        let list = byPath.get(key)
        if (list === undefined) {
          list = []
          byPath.set(key, list)
        }
        list.push({ turn: record.turn, file })
      }
    }

    const files = []
    const conflicts = []
    for (const list of byPath.values()) {
      list.sort((left, right) => Number(left.turn) - Number(right.turn))
      const earliest = list[0].file
      const latest = list[list.length - 1].file
      const path = String(earliest.p)
      const display = String(earliest.display || path)

      const actual = await currentState(path)

      if (earliest.conflict) {
        conflicts.push({ path, display, reason: earliest.conflict })
        files.push({ path, display, action: 'blocked', added: 0, deleted: 0, conflict: earliest.conflict })
        continue
      }

      const target = typeof earliest.pre === 'string'
        ? { kind: 'blob', blob: earliest.pre }
        : earliest.preAbsent === true
          ? { kind: 'absent' }
          : { kind: 'none' }

      const expected = latest.afterAbsent === true
        ? { kind: 'absent' }
        : typeof latest.ha === 'string'
          ? { kind: 'blob', hash: latest.ha }
          : { kind: 'unknown' }

      let conflict = null
      if (target.kind === 'none') conflict = 'no-content'
      else if (expected.kind === 'unknown') conflict = actual.exists ? 'drift' : 'no-content'
      else if (expected.kind === 'absent' && actual.exists) conflict = 'drift'
      else if (expected.kind === 'blob' && (!actual.exists || actual.hash !== expected.hash)) conflict = 'drift'

      const action = conflict !== null
        ? 'blocked'
        : target.kind === 'absent'
          ? (actual.exists ? 'delete' : 'noop')
          : (actual.exists && actual.hash === target.blob ? 'noop' : actual.exists ? 'modify' : 'restore')

      if (conflict !== null) conflicts.push({ path, display, reason: conflict })
      files.push({
        path,
        display,
        action,
        added: Number(earliest.added) || 0,
        deleted: Number(earliest.deleted) || 0,
        blob: target.kind === 'blob' ? target.blob : null,
        conflict,
      })
    }

    files.sort((left, right) => String(left.display).localeCompare(String(right.display)))
    const pending = files.filter((file) => file.action === 'modify' || file.action === 'restore' || file.action === 'delete')

    return {
      ok: true,
      sessionId: session.id,
      messageId: resolvedId,
      turn: located.turn,
      cutSeq: located.cut,
      text: located.text,
      files,
      counts: {
        modify: files.filter((file) => file.action === 'modify').length,
        restore: files.filter((file) => file.action === 'restore').length,
        delete: files.filter((file) => file.action === 'delete').length,
        noop: files.filter((file) => file.action === 'noop').length,
        blocked: files.filter((file) => file.action === 'blocked').length,
      },
      conflicts,
      runnable: pending.length > 0,
      cwd: affected[0]?.cwd ?? session.header?.cwd ?? null,
    }
  }

  async function backup(state, id, path) {
    const bytes = await readIfExists(path)
    if (bytes === null) return null
    const dir = join(state.dir, 'safety', id)
    const target = join(dir, sha256(Buffer.from(path)))
    await atomicWrite(target, bytes)
    return target
  }

  async function applyOp(state, op) {
    if (op.action === 'delete') {
      await rm(op.path, { force: true })
      return
    }
    const bytes = await store.getBlob(state, op.blob)
    if (bytes === null) throw new Error(`missing blob for ${op.path}`)
    await ensureDir(dirname(op.path))
    await atomicWrite(op.path, bytes)
  }

  async function rollback(state, intent) {
    for (const op of [...intent.ops].reverse()) {
      try {
        if (typeof op.backup === 'string') {
          const bytes = await readIfExists(op.backup)
          if (bytes !== null) await atomicWrite(op.path, bytes)
        } else if (op.action === 'write') {
          await rm(op.path, { force: true })
        }
      } catch (error) {
        log?.warn?.(`simplerewind: rollback failed for ${op.path}: ${String(error)}`)
      }
    }
  }

  async function execute(session, messageId, options = {}) {
    const plan = await buildPlan(session, messageId, options.nodeKey, options.messageText)
    if (!plan.ok) return plan
    const pending = plan.files.filter((file) => file.action === 'modify' || file.action === 'restore' || file.action === 'delete')
    if (plan.conflicts.length > 0 && options.force !== true) {
      return { ok: false, code: 'CONFLICT', message: '有文件被带外改动，已中止；确认后可以强制覆盖', conflicts: plan.conflicts, files: plan.files, cutSeq: plan.cutSeq }
    }
    if (pending.length === 0 && plan.cutSeq === null) {
      return { ok: false, code: 'NOTHING', message: '没有需要恢复的文件，也没有可回退的对话' }
    }

    const { state } = await snapshotFor(session)
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const intent = { v: 1, k: 'restore', id, at: Date.now(), sessionId: session.id, turn: plan.turn, messageId, state: 'executing', ops: [] }

    for (const file of pending) {
      const saved = await backup(state, id, file.path)
      intent.ops.push({
        path: file.path,
        display: file.display,
        action: file.action === 'delete' ? 'delete' : 'write',
        blob: file.action === 'delete' ? null : file.blob,
        backup: saved,
      })
    }
    await store.writeIntent(state, intent)

    try {
      for (const op of intent.ops) await applyOp(state, op)
      // 复核：所有写回的文件都应等于目标 blob 的哈希
      for (const op of intent.ops) {
        if (op.action !== 'write') continue
        const info = await readIfExists(op.path)
        if (info === null || sha256(info) !== op.blob) throw new Error(`verify failed for ${op.path}`)
      }
    } catch (error) {
      await rollback(state, intent)
      await store.clearIntent(state, id)
      return { ok: false, code: 'EXECUTE_FAILED', message: `恢复失败，已回滚：${String(error && error.message ? error.message : error)}` }
    }

    await store.clearIntent(state, id)
    await rm(join(state.dir, 'safety', id), { recursive: true, force: true }).catch(() => {})

    // 已消费的轮次记录移除，避免重复撤回时哈希对不上
    await store.replaceTurns(state, plan.turn, {
      v: 1,
      k: 'restore',
      id,
      at: Date.now(),
      turn: plan.turn,
      messageId,
      files: intent.ops.map((op) => ({ path: toPosix(op.path), action: op.action })),
    })

    return {
      ok: true,
      sessionId: session.id,
      messageId,
      cutSeq: plan.cutSeq,
      counts: plan.counts,
      files: plan.files.filter((file) => file.action !== 'noop'),
      forced: options.force === true,
    }
  }

  /** Host 启动时把上次没跑完的撤回补完（幂等）。 */
  async function recover() {
    let workspaces
    try {
      workspaces = await readdir(store.root, { withFileTypes: true })
    } catch {
      return
    }
    for (const workspace of workspaces) {
      if (!workspace.isDirectory() || !workspace.name.startsWith('ws-')) continue
      const workspacePath = join(store.root, workspace.name)
      let sessions
      try {
        sessions = await readdir(workspacePath, { withFileTypes: true })
      } catch {
        continue
      }
      for (const session of sessions) {
        if (!session.isDirectory()) continue
        const dir = join(workspacePath, session.name)
        const state = store.stateFor(dir)
        const intents = await store.listIntents(state)
        for (const intent of intents) {
          if (intent?.state !== 'executing' || !Array.isArray(intent.ops)) continue
          try {
            const ready = await store.ensureLoaded(state)
            for (const op of intent.ops) await applyOp(ready, op)
            await store.clearIntent(state, intent.id)
            await rm(join(ready.dir, 'safety', intent.id), { recursive: true, force: true }).catch(() => {})
            log?.warn?.(`simplerewind: recovered interrupted restore ${intent.id}`)
          } catch (error) {
            log?.warn?.(`simplerewind: interrupted restore ${intent.id} could not be completed: ${String(error)}`)
          }
        }
      }
    }
  }

  async function status(sessionId) {
    const session = sessionOf(sessionId)
    if (session === null) return { ok: false, code: 'NO_SESSION' }
    const { state, records } = await snapshotFor(session)
    const turns = records.filter((record) => record.k === 'turn')
    const files = new Set()
    for (const record of turns) for (const file of record.files ?? []) files.add(String(file.p))
    return {
      ok: true,
      root: state.dir,
      turns: turns.length,
      files: files.size,
      oldest: turns.length > 0 ? Math.min(...turns.map((record) => Number(record.time) || 0)) : null,
      newest: turns.length > 0 ? Math.max(...turns.map((record) => Number(record.time) || 0)) : null,
      retentionDays: cfg.retentionDays,
      retentionTurns: cfg.retentionTurns,
    }
  }

  async function purge(sessionId) {
    const session = sessionOf(sessionId)
    if (session === null) return { ok: false, code: 'NO_SESSION' }
    const state = recorder.stateOf(session)
    const ready = await store.ensureLoaded(store.stateFor(state.dir))
    await store.purge(ready)
    return { ok: true }
  }

  return { buildPlan, execute, recover, status, purge, sessionOf, eventsOf }
}
