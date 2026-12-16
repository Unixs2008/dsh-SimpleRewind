# SimpleRewind 架构与实现

面向维护者。使用方式见 [GUIDE.md](GUIDE.md)，接口见 [API.md](API.md)。

## 1. 设计目标与取舍

| 目标 | 取舍 |
|---|---|
| 不扫描整个工作区 | 只读 DSH 已经算好的轮级改动，避免全库 I/O 与 git 依赖 |
| 不自建影子 git | 直接复用 `workspaceChanges` 的 diff，降低与 Host 状态不一致的风险 |
| 二进制也要能撤回 | 前置镜像走内容寻址 blob（sha256 + gzip），不依赖补丁能否反演 |
| 崩溃安全 | 执行前写 intent，重启后幂等补完；失败逆序回滚 |
| 不被带外改动误伤 | 执行前用 after 哈希校验当前磁盘，默认中止 |

核心抽象：**每一轮 = 一组文件条目**。条目同时携带
「这一轮之前的内容」（`pre`）和「这一轮之后的内容指纹」（`ha`）。
还原时取范围内最早的 `pre` 作目标、最新的 `ha` 作校验基准。

## 2. 模块职责

| 模块 | 职责 |
|---|---|
| [index.js](../index.js) | Host 入口：导出 `apply` / `inject`，注册 HTTP 端点 |
| [client.js](../client.js) | 浏览器模块：消息操作区的撤回图标（0.3.x user-actions 槽 / 0.2.x 影子节点）、预览与执行面板、fork 与会话打开 |
| [lib/config.js](../lib/config.js) | 默认值与规整（无 schemastery 依赖） |
| [lib/recorder.js](../lib/recorder.js) | 轮级记录器：合并事件流与前置镜像，落盘轮次记录 |
| [lib/store.js](../lib/store.js) | journal / blob / safety / intent 的读写、保留策略与 GC |
| [lib/restore.js](../lib/restore.js) | 消息定位、计划、校验、执行、崩溃恢复 |
| [lib/hunks.js](../lib/hunks.js) | structuredPatch hunk 的反向应用 |
| [lib/util.js](../lib/util.js) | sha256/sha1、原子写、路径与二进制探测 |

## 3. 数据来源

### 3.1 轮级事件

```
session/event { type: 'turn/start', data: { turn } }   → state.activeTurn = turn
session/event { type: 'turn/end',   data: { turn } }   → state.activeTurn = null
session/event { type: 'workspace/changes', seq, data: { turn } } → schedule(recordTurn)
```

`state.captures` 只保留最近两轮的内存镜像，`recordTurn` 通过 `state.chain`
串行化，保证同一会话的记录顺序。

### 3.2 前置镜像

```
ctx.on('fs/write-intent' | 'fs/edit-intent' | 'fs/delete-intent', handler)
handler = async (target, actor, next) => {
  const value = await next()        // 先放行
  if (cfg.preImage) await captureTarget(target, actor)
  return value
}
```

`captureTarget` 用 `ctx.fs.processPath(target)` 规范化路径，按平台做大小写归一
（Windows 小写）后写入当前轮的 map：

- 文件不存在 → `{ absent: true }`
- 大于 `maxFileBytes` → `{ skipped: 'too-large' }`
- 读取失败 → `{ skipped: 'read-failed' }`
- 正常 → `{ path, blob, size, binary, hash }`

> **实现注意**：抓取发生在 `await next()` 之后。如果该中间件的 `next()` 已经完成了
> 落盘，这里抓到的是「写入后」内容，前置镜像就失去意义。本机实测所有记录的 `pre`
> 都是 `null`（见 [GUIDE.md](GUIDE.md) 故障排查），需要连同事件是否真的发出一起排查。

### 3.3 子代理归属

`ownerSession()` 沿 `header.parentSession` / `header.parent` 向上最多走 8 层，
直到 `origin !== 'subagent'` 且 `delegationDepth === 0` 的会话，把子代理的改动
记到父会话名下——因为父会话才是用户看到与撤回的单位。

## 4. 存储布局

```
root = ~/.dsh/dsh-SimpleRewind
wsDir  = root/ws-<sha1(cwd.toLowerCase())[:16]>
sesDir = wsDir/<safeSegment(sessionId)>
```

`safeSegment` 只保留 `[A-Za-z0-9._-]`（截断 120），其余换成 `_`，顺带规避 Windows 保留名。

```
sesDir/
├── journal.jsonl          每行一条 JSON；原子重写
├── blobs/<aa>/<sha256>.gz gzip(level 6)，内容寻址去重
├── safety/<id>/<sha256(path)>   执行前的当前内容备份
└── intents/<id>.json           进行中的撤回意图
```

### 4.1 journal 记录

```jsonc
// 轮次记录
{ "v": 1, "k": "turn", "turn": 63, "seq": 4424, "time": 1795769041748,
  "cwd": "E:/…/workspace",
  "files": [
    { "p": "E:/…/a.txt",           // 绝对路径，斜杠形式
      "display": "a.txt",          // 相对 cwd 的展示路径
      "pre": "<sha256>",           // 前置内容 blob；null 表示没抓到
      "preAbsent": false,          // 该轮之前文件不存在
      "preBinary": false,
      "conflict": null,            // too-large | binary | no-content | reverse-failed | read-failed
      "added": 1, "deleted": 1,
      "afterAbsent": false,
      "ha": "<sha256>",            // 该轮之后内容的哈希
      "afterBinary": false }
  ] }

// 审计记录（撤回成功后写入）
{ "v": 1, "k": "restore", "id": "…", "at": 1795769041748, "turn": 63,
  "messageId": "m2", "files": [ { "path": "a.txt", "action": "write" } ] }
```

坏行会被静默丢弃，其余记录仍可用。同一轮重复落盘时先按 `turn` 去重再追加。

### 4.2 保留策略与 GC

`prune()` 三重约束，先到先淘汰最旧轮次：

1. 天数：`time >= now - retentionDays`；
2. 轮数：`.slice(-retentionTurns)`；
3. 字节：累计 `file.sz` 超过 `maxWorkspaceBytes` 时从最旧开始丢。

若过滤后为空但原本有记录，会强制保留最新一轮，避免「一淘汰就全没」。

`gcBlobs()` 删除不再被任何记录 `pre` 或未完成 intent 的 `blob` 引用的文件；
刚写入的 blob 有 30 分钟保护窗口，防止并发轮次还没落成记录就被回收。

## 5. 记录流程

`recordTurn(session, seq, turn)`：

1. **等 summary**：`workspaceChanges.summary(sessionId, seq)` 按
   `[0, 5, 15, 40, 100] ms` 重试 —— DSH 先 append 事件、后登记 summary；
2. 合并 `captures`（前置镜像）与 `summary.files`，按平台归一后放入 `entries`；
3. 对每个条目读当前磁盘算 `ha` / `afterAbsent`；
4. 没有 `pre` 时用 `service.diff(session.id, seq, index, signal)` 拿补丁并
   **反向应用**到当前内容，还原出前置内容再存成 blob；
   - `diff.after === false`：该轮删除了文件，把取反后的补丁作用在空文本上；
   - `diff.kind !== 'text'`：标 `binary` / `oversized` / `no-content`；
   - 反演失败：标 `reverse-failed`（不写坏任何东西）；
5. 对只在 `captures` 里出现、不在 summary 里的路径补算 `ha`，否则计划阶段
   会因为没有校验基准而被判成冲突；
6. 落盘轮次记录，随后 prune + GC。

`hunks.js` 只处理 `diff` 包 `structuredPatch` 的 hunk 形状，
`splitLines` 按「保留换行符」切分，因此能正确处理无末尾换行与
`\ No newline at end of file`。上下文或删除行不匹配时返回 `{ ok:false }`。

## 6. 计划流程

`locate(events, messageId)`：

- `cut` = 该消息之前最后一个 `turn/end` 的 seq（fork 切点）；
- `turn` = 该消息之后第一个 `turn/start` 的轮号；
- `steering` = 该消息发出时已有未关闭的 `turn/start`；
- `text` = 用户消息纯文本，压缩空白后截断 120 字符。

`buildPlan(session, messageId)`：

1. 取 `turn >= located.turn` 的所有轮次记录，按路径聚合成列表并按轮号排序；
2. 目标 `target` = 最早条目的 `pre`（blob）或 `preAbsent`（应删除）；
3. 基准 `expected` = 最新条目的 `ha`（blob）或 `afterAbsent`；
4. 读当前磁盘，判定动作：

   | 条件 | action |
   |---|---|
   | 有 `conflict` | `blocked` |
   | `target=absent` 且当前存在 | `delete` |
   | 当前不存在且 target 是 blob | `restore` |
   | 当前存在且哈希 ≠ target | `modify` |
   | 哈希相同 | `noop` |
   | 基准未知 / 与当前不符 | `blocked`（原因 `drift` 或 `no-content`） |

## 7. 执行与恢复

```
backup(safety) → writeIntent(executing) → applyOp×N → 逐文件复核 sha256
   → clearIntent → 删 safety → replaceTurns(>= turn) + 写审计记录
```

任一环节抛错：逆序 `rollback()`（有 backup 就还原，否则删掉新建文件）、
清 intent、返回 `EXECUTE_FAILED`。

`recover()` 在 Host 启动时扫描所有 `ws-*` 目录，把仍处于 `executing` 的 intent
重新执行一遍（`applyOp` 对已完成的文件是幂等的），然后清理 safety 与 intent。

## 8. 客户端

- 通过 `__ModuleLoader__.load({ id: 'dsh-simplerewind', factory })` 注册，
  声明 `inject: ['slots']`（其余服务一律 `ctx.get`，避免受保护上下文缺注入）；
- 0.3.x：注册 `conversation.chat.user-actions` 列表项（`id: simplerewind`，`order: 30`），
  宿主把它渲染在复制按钮旁；0.2.x：没有该槽，退回影子 `conversation.chat.node` / `key=user` 接管整行；
  影子在 `user-actions` 槽出现时自动释放；
- 文案优先 `ctx.locale.register(NS, { zh, en })` + `ctx.locale.bind(NS)`，
  缺失时退回内置词典（按 `navigator.language` 选）；
- 样式走 `ctx.get('styles').insert(CSS)`，缺失时注入 `<style data-plugin="dsh-simplerewind">`；
- 面板阶段：`loading → preview → executing → done`，错误统一进 `error`/`preview`；
- 撤回成功后 `sessions.fork({ sessionId, atSeq: cutSeq })`（客户端 sessions 服务），再用
  `ctx.get('uiWorkspace').openSession(childId)` 打开新会话（失败不影响撤回结果）。

## 9. 并发与性能

- 每会话一条 promise 链（`recorder.state.chain` / `store.state.chain`），
  同会话内串行，跨会话并行；
- 内存里只保留最近两轮的前置镜像；
- blob 写入前先看是否已存在，天然去重；
- 所有磁盘写入都走 `atomicWrite`（临时文件 + rename），避免半截文件。
