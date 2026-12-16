/**
 * 带桩件的集成测试：用假的 ctx / workspaceChanges 走一遍
 * 「进入轮次 → 抓前置镜像 → 收到 workspace/changes → 落盘 → 生成计划 → 执行撤回」。
 * 运行：node test/integration.test.mjs
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

import { createRecorder } from '../lib/recorder.js'
import { createRestore } from '../lib/restore.js'
import { createStore } from '../lib/store.js'

const root = await mkdtemp(join(tmpdir(), 'simplerewind-it-'))
const workspace = join(root, 'workspace')
await (await import('node:fs/promises')).mkdir(workspace, { recursive: true })
const fileA = join(workspace, 'a.txt')
await writeFile(fileA, 'alpha\nbeta\n')

const cfg = {
  retentionDays: 7,
  retentionTurns: 20,
  maxFileBytes: 8 * 1024 * 1024,
  maxWorkspaceBytes: 256 * 1024 * 1024,
  preImage: true,
  archiveOriginal: false,
}

const events = [
  { type: 'user/message', seq: 1, data: { id: 'm1', time: 1, source: { kind: 'user' }, content: [{ type: 'text', text: '改一下 a.txt' }] } },
  { type: 'turn/start', seq: 2, data: { turn: 1 } },
  { type: 'turn/end', seq: 9, data: { turn: 1 } },
]
const session = { id: 's-it', header: { cwd: workspace }, events }

// workspace/changes 的 summary 第一次读取会拿不到（DSH 先 append 事件、后登记 summary），
// 这里刻意让前两次返回 undefined，验证重试。
let summaryCalls = 0
const summary = {
  turn: 1,
  cwd: workspace,
  files: [{ path: 'a.txt', display: 'a.txt', added: 1, deleted: 1 }],
  total: 1,
  added: 1,
  deleted: 1,
}
const service = {
  summary(id, seq) {
    summaryCalls += 1
    if (seq !== 100 || summaryCalls <= 2) return undefined
    return summary
  },
  async diff(id, seq, index, signal) {
    assert.ok(signal instanceof AbortSignal, 'diff 必须收到真实 AbortSignal（DSH 内部会 AbortSignal.any）')
    return {
      kind: 'text',
      path: 'a.txt',
      display: 'a.txt',
      before: true,
      after: true,
      coarse: false,
      hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' alpha\n', '-beta\n', '+BETA\n'] }],
    }
  },
}

const listeners = new Map()
function on(name, handler) {
  const list = listeners.get(name) ?? []
  list.push(handler)
  listeners.set(name, list)
}
async function emit(name, ...args) {
  for (const handler of listeners.get(name) ?? []) await handler(...args)
}

const ctx = {
  logger: { debug() {}, info() {}, warn() {} },
  sessions: { get: (id) => (String(id) === 's-it' ? session : null) },
  fs: { processPath: (target) => target.path },
  on,
  effect(fn) {
    return fn()
  },
  get(name) {
    return name === 'workspaceChanges' ? service : undefined
  },
}

const store = createStore({ root: join(root, 'store'), cfg, log: ctx.logger })
const recorder = createRecorder({ ctx, store, cfg, log: ctx.logger })
recorder.attached()

// 1. 进入轮次
await emit('session/event', session, { type: 'turn/start', seq: 2, data: { turn: 1 } })

// 2. 文件工具写之前：拿前置镜像（此刻磁盘还是旧内容）
await emit('fs/write-intent', { path: fileA }, { agent: { session } }, async () => ({ kind: 'allow' }))

// 3. 真正落盘
await writeFile(fileA, 'alpha\nBETA\n')

// 4. 轮结束：DSH 追加 workspace/changes
await emit('session/event', session, { type: 'workspace/changes', seq: 100, data: { turn: 1 } })
await emit('session/event', session, { type: 'turn/end', seq: 101, data: { turn: 1 } })
await recorder.settled(session)

const state = store.stateFor(recorder.stateOf(session).dir)
const ready = await store.ensureLoaded(state)
const records = await store.snapshot(ready)
const turn = records.find((record) => record.k === 'turn')

assert.ok(turn, '应当落下一条轮级记录')
assert.equal(turn.files.length, 1)
assert.equal(turn.files[0].display, 'a.txt')
assert.match(turn.files[0].ha, /^[a-f0-9]{64}$/, '应当记录 after 哈希')
const before = await store.getBlob(ready, turn.files[0].pre)
assert.equal(before.toString(), 'alpha\nbeta\n', '前置镜像应是写之前的内容')

const journalFiles = await readdir(recorder.stateOf(session).dir)
assert.ok(journalFiles.includes('journal.jsonl'), 'journal.jsonl 应当存在')

// 5. 计划 + 撤回
const restore = createRestore({ ctx, store, cfg, log: ctx.logger, recorder })
const plan = await restore.buildPlan(session, 'm1')
assert.equal(plan.ok, true)
assert.equal(plan.conflicts.length, 0)
assert.equal(plan.files[0].action, 'modify')

const done = await restore.execute(session, 'm1', { force: false })
assert.equal(done.ok, true)
assert.equal(await readFile(fileA, 'utf8'), 'alpha\nbeta\n', '文件应回到写之前的内容')

await rm(root, { recursive: true, force: true })
console.log('集成测试通过：记录链路与撤回链路都接通')
