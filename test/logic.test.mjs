/**
 * 离线逻辑自测：hunk 反演、内容库、撤回计划。
 * 运行：node test/logic.test.mjs
 */
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

import { invertHunks, revertText, applyHunks } from '../lib/hunks.js'
import { createStore } from '../lib/store.js'
import { createRestore, locate } from '../lib/restore.js'

const results = []
function test(name, fn) {
  try {
    fn()
    results.push(`  ok   ${name}`)
  } catch (error) {
    results.push(`  FAIL ${name}\n       ${error.message}`)
    process.exitCode = 1
  }
}

// ---------------------------------------------------------------- hunks
test('替换：after → before', () => {
  const hunks = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' a\n', '-b\n', '+B\n', ' c\n'] }]
  const out = revertText('a\nB\nc\n', hunks)
  assert.equal(out.ok, true)
  assert.equal(out.text, 'a\nb\nc\n')
})

test('删除：空文本恢复出原文', () => {
  const hunks = [{ oldStart: 1, oldLines: 2, newStart: 0, newLines: 0, lines: ['-x\n', '-y\n'] }]
  const out = revertText('', hunks)
  assert.equal(out.ok, true)
  assert.equal(out.text, 'x\ny\n')
})

test('新增：撤销后为空', () => {
  const hunks = [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+new\n'] }]
  const out = revertText('new\n', hunks)
  assert.equal(out.ok, true)
  assert.equal(out.text, '')
})

test('上下文不匹配时报失败而不是写坏文件', () => {
  const hunks = [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a\n', '-b\n', '+c\n'] }]
  const out = revertText('a\nXXXX\n', hunks)
  assert.equal(out.ok, false)
})

test('无末尾换行也能处理（带 \\ No newline 标记）', () => {
  const hunks = [{
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    lines: ['-abc', '\\ No newline at end of file', '+abd', '\\ No newline at end of file'],
  }]
  const out = revertText('abd', hunks)
  assert.equal(out.ok, true)
  assert.equal(out.text, 'abc')
})

test('jsdiff 风格：hunk 行不带换行符', () => {
  // diff@9 structuredPatch 会把每行末尾的 \n 去掉
  const hunks = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' a', '-b', '+B', ' c'] }]
  const out = revertText('a\nB\nc\n', hunks)
  assert.equal(out.ok, true)
  assert.equal(out.text, 'a\nb\nc\n')
})

test('jsdiff 风格：文件末尾没有换行（\\ No newline 标记）', () => {
  const hunks = [{
    oldStart: 1,
    oldLines: 2,
    newStart: 1,
    newLines: 2,
    lines: [' a', '-b', '\\ No newline at end of file', '+B', '\\ No newline at end of file'],
  }]
  const out = revertText('a\nB', hunks)
  assert.equal(out.ok, true)
  assert.equal(out.text, 'a\nb')
})

// ---------------------------------------------------------------- 异步
const root = await mkdtemp(join(tmpdir(), 'simplerewind-'))
const workspace = join(root, 'ws')
await mkdir(workspace, { recursive: true })
const fileA = join(workspace, 'a.txt')
const fileB = join(workspace, 'b.txt')
await writeFile(fileA, 'alpha\nbeta\n')
await writeFile(fileB, 'one\n')

const cfg = {
  retentionDays: 7,
  retentionTurns: 20,
  maxFileBytes: 8 * 1024 * 1024,
  maxWorkspaceBytes: 256 * 1024 * 1024,
  preImage: true,
  archiveOriginal: false,
}
const store = createStore({ root: join(root, 'store'), cfg, log: { debug() {}, warn() {}, info() {} } })

const state = store.stateFor(store.sessionDir(workspace, 's1'))
const ready = await store.ensureLoaded(state)

const blobA = await store.putBlob(ready, Buffer.from('alpha\nbeta\n'))
const blobB = await store.putBlob(ready, Buffer.from('one\n'))
const blobA2 = await store.putBlob(ready, Buffer.from('alpha\nBETA\n'))

// 第 1 轮：改 a.txt
await store.appendTurn(ready, {
  v: 1, k: 'turn', turn: 1, seq: 10, time: Date.now(), cwd: workspace,
  files: [{ p: fileA, display: 'a.txt', pre: blobA, ha: blobA2, afterAbsent: false, added: 1, deleted: 1 }],
})
// 第 2 轮：改 a.txt 与 b.txt
await store.appendTurn(ready, {
  v: 1, k: 'turn', turn: 2, seq: 20, time: Date.now(), cwd: workspace,
  files: [
    { p: fileA, display: 'a.txt', pre: blobA2, ha: blobA2, afterAbsent: false },
    { p: fileB, display: 'b.txt', pre: blobB, ha: blobB, afterAbsent: false },
  ],
})

test('内容库可读回', async () => {
  const back = await store.getBlob(ready, blobA)
  assert.equal(back.toString(), 'alpha\nbeta\n')
})

test('保留策略按轮数淘汰', async () => {
  const kept = await store.snapshot(ready)
  assert.equal(kept.filter((r) => r.k === 'turn').length, 2)
})

// ---------------------------------------------------------------- 计划
const events = [
  { type: 'user/message', seq: 1, data: { id: 'm1', time: 1, source: { kind: 'user' }, content: [{ type: 'text', text: '第一次' }] } },
  { type: 'turn/start', seq: 2, data: { turn: 1 } },
  { type: 'turn/end', seq: 9, data: { turn: 1 } },
  { type: 'user/message', seq: 11, data: { id: 'm2', time: 2, source: { kind: 'user' }, content: [{ type: 'text', text: '第二次' }] } },
  { type: 'turn/start', seq: 12, data: { turn: 2 } },
  { type: 'turn/end', seq: 19, data: { turn: 2 } },
]

const session = { id: 's1', header: { cwd: workspace }, events }
const ctx = { sessions: { get: (id) => (String(id) === 's1' ? session : null) } }
const restore = createRestore({ ctx, store, cfg, log: { debug() {}, warn() {}, info() {} }, recorder: { stateOf: () => ({ dir: state.dir }), settled: async () => {} } })

test('locate 找到轮与切点', () => {
  const located = locate(events, 'm2')
  assert.equal(located.turn, 2)
  assert.equal(located.cut, 9)
  assert.equal(located.steering, false)
})

// 当前磁盘 = 第 2 轮结束后的状态
await writeFile(fileA, 'alpha\nBETA\n')
await writeFile(fileB, 'one\n')

// 制造带外差异：b.txt 被外部改过
await writeFile(fileB, 'one\nchanged-outside\n')

const plan = await restore.buildPlan(session, 'm2')
test('计划识别出带外改动并中止', () => {
  assert.equal(plan.ok, true)
  const conflict = plan.conflicts.find((item) => item.path === fileB)
  assert.ok(conflict, '应当检测到 b.txt 的带外改动')
  assert.equal(conflict.reason, 'drift')
})

await writeFile(fileB, 'one\n')

// 再造一次真正需要修改的场景：撤回目标第 2 轮之前 a.txt 是 alpha\nBETA\n，当前改成 alpha\nbeta\n
await writeFile(fileA, 'alpha\nbeta\n')
const plan3 = await restore.buildPlan(session, 'm2')
test('目标状态与当前不同 → 报告 drift', () => {
  const a = plan3.files.find((file) => file.path === fileA)
  assert.equal(a.conflict, 'drift')
})

// 0.3.x 会话形态：没有 session.events，只有异步 readEvents()
const modernSession = { id: 's1', header: { cwd: workspace }, seq: events.length, readEvents: async () => events }
const modernPlan = await restore.buildPlan(modernSession, 'm2')
test('0.3.x 的 readEvents() 也能定位消息', () => {
  assert.equal(modernPlan.ok, true)
  assert.ok(modernPlan.files.some((file) => file.path === fileA), '应当列出目标轮次涉及的文件')
})

await writeFile(fileA, 'alpha\nBETA\n')
await writeFile(fileB, 'one\n')

// 撤回第 1 轮（m1）：a.txt 回到 alpha\nbeta\n
const executed = await restore.execute(session, 'm1', { force: false })
test('执行撤回后文件回到目标状态', async () => {
  assert.equal(executed.ok, true)
  assert.equal(await readFile(fileA, 'utf8'), 'alpha\nbeta\n')
  assert.equal(await readFile(fileB, 'utf8'), 'one\n')
})

test('撤回后已消费的轮次记录被清掉，并留下审计记录', async () => {
  const left = await store.snapshot(ready)
  assert.equal(left.filter((r) => r.k === 'turn').length, 0)
  assert.equal(left.filter((r) => r.k === 'restore').length, 1)
})

await rm(root, { recursive: true, force: true })

console.log(results.join('\n'))
console.log(process.exitCode === 1 ? '\n有失败用例' : '\n全部通过')
