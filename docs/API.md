# SimpleRewind 接口与数据格式

Host 端点、返回结构、错误码，以及客户端扩展点和开发测试说明。
设计背景见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. Host HTTP 接口

所有端点：`POST /api/simplerewind/<name>`，请求体为 JSON（可为空对象），
响应统一 `application/json; charset=utf-8`。请求体超过 **1 MiB** 返回
`BODY_TOO_LARGE`。异常统一捕获并返回 `{ ok:false, code:'ERROR', message }`。

| 端点 | 用途 |
|---|---|
| `status` | 本会话记录概览 |
| `preview` | 某条消息的撤回计划（不落盘） |
| `execute` | 执行撤回 |
| `purge` | 清空本会话的全部记录与内容库 |

公共参数：`{ "sessionId": "..." }`。缺失或会话不存在 → `NO_SESSION`。

### 1.1 `status`

```jsonc
// 响应
{ "ok": true, "root": "~/.dsh/dsh-SimpleRewind/ws-…/session-…",
  "enabled": true, "turns": 4, "files": 9,
  "oldest": 1795769041748, "newest": 1795770213424,
  "retentionDays": 7, "retentionTurns": 20 }
```

### 1.2 `list`

只列出 `user/message` 且 `source.kind === 'user'` 的消息，按时间**倒序**，最多 50 条。

```jsonc
{ "ok": true, "messages": [
  { "id": "m2", "seq": 11, "time": 1795770213424,
    "text": "改一下 a.txt", "turn": 2,
    "steering": false, "files": 2, "restorable": true }
] }
```

`restorable = !steering && turn !== null && 有受影响轮次`。

### 1.3 `preview`

入参额外需要 `messageId`（缺失 → `NO_MESSAGE`）。

```jsonc
{ "ok": true, "sessionId": "s1", "messageId": "m2", "turn": 2, "cutSeq": 9,
  "text": "改一下 a.txt", "cwd": "E:/…/workspace",
  "files": [
    { "path": "E:/…/a.txt", "display": "a.txt",
      "action": "modify",        // modify | restore | delete | noop | blocked
      "added": 1, "deleted": 1,
      "blob": "<sha256>",         // action=modify/restore 时给出目标 blob
      "conflict": null }
  ],
  "counts": { "modify": 1, "restore": 0, "delete": 0, "noop": 0, "blocked": 0 },
  "conflicts": [],               // [{ path, display, reason }]
  "runnable": true }
```

### 1.4 `execute`

入参：`{ sessionId, messageId, force? }`。`force: true` 才允许带冲突执行。

成功：

```jsonc
{ "ok": true, "sessionId": "s1", "messageId": "m2", "cutSeq": 9,
  "counts": { "modify": 1, "restore": 0, "delete": 0, "noop": 0, "blocked": 0 },
  "files": [ /* action !== 'noop' 的条目 */ ],
  "forced": false }
```

失败时返回 `{ ok:false, code, message, ... }`，`code` 见下表。

### 1.5 `purge`

```jsonc
{ "ok": true }
```

清空该会话的 journal 与 `blobs/` 下全部内容；`safety/` 与 `intents/` 不动。

## 2. 错误码

| code | 含义 |
|---|---|
| `NO_SESSION` | 缺少 `sessionId`，或会话不存在/已关闭 |
| `NO_MESSAGE` | 缺少 `messageId` |
| `STEERING` | 消息是运行中插入的，没有独立轮边界 |
| `NOT_RUN` | 这条消息还没有产生轮次记录 |
| `NO_RECORD` | 这条消息之后没有可撤回的文件改动记录 |
| `AGENT_BUSY` | 该会话仍有 agent 在运行 |
| `CONFLICT` | 有文件被带外改动，已中止；附 `conflicts` / `files` / `cutSeq` |
| `NOTHING` | 既没有需要恢复的文件，也没有可回退的对话 |
| `EXECUTE_FAILED` | 恢复失败并已回滚 |
| `BODY_TOO_LARGE` | 请求体超过 1 MiB |
| `ERROR` | 其他未分类异常 |

## 3. 冲突原因

`conflicts[].reason` / `files[].conflict` 取值：

| 值 | 含义 |
|---|---|
| `drift` | 当前磁盘与该路径最新记录的 after 哈希不一致（含基准未知但文件存在） |
| `too-large` | 文件超过 `maxFileBytes`，未记录内容 |
| `binary` | DSH 的 diff 判定为二进制，无法反演 |
| `no-content` | 拿不到可用的前置内容（diff 缺失或非文本） |
| `reverse-failed` | 反向应用补丁时上下文不匹配 |
| `read-failed` | 读当前文件或后置校验失败 |

## 4. 存储格式

目录结构与 journal 字段详见 [ARCHITECTURE.md §4](ARCHITECTURE.md)。要点：

- `journal.jsonl` 每行一条记录，原子重写；坏行丢弃；
- 轮次记录 `k: "turn"`，审计记录 `k: "restore"`；
- `files[].p` 为斜杠形式的绝对路径，`pre`/`ha` 为 sha256（`pre` 指向 `blobs/`）；
- `prune` 按天数 + 轮数 + 字节三重淘汰，GC 回收无引用 blob（30 分钟保护窗口）。

## 5. 客户端扩展点

| 项 | 值 |
|---|---|
| 模块 id | `dsh-simplerewind` |
| slot | DSH 0.3.x：`conversation.chat.user-actions`（list，`id: simplerewind`，`order: 30`）；DSH 0.2.x：影子 `conversation.chat.node` / `key: user` |
| 槽检测 | `ctx.slots.spec('conversation.chat.user-actions')` 存在时走新槽并释放影子，否则用影子 |
| locale key | `dsh-simplerewind`（`ctx.locale.register/bind`） |
| 服务注入 | `['slots']`；另用 `ctx.get('uiWorkspace')`、`ctx.get('sessions')`、`ctx.get('styles')`、`ctx.get('locale')` |
| 平台 | web（`package.json` 的 `dsh.client.platform`），立即注入 |

按钮是 28×28 图标（`↶ 撤回` / `↶ Rewind`），0.3.x 随宿主操作区悬停显现，0.2.x 随自绘操作行悬停显现；面板宽 440px、最高 72vh（0.3.x 通过 react-dom portal 挂到 body）。

## 6. 开发与测试

```bash
node test/logic.test.mjs        # hunk 反演、内容库、保留策略、计划与执行
node test/integration.test.mjs   # 假 ctx + 假 workspaceChanges 的全链路
node test/client.test.mjs        # 客户端模块注册、slot 注册、首屏渲染冒烟
```

三套测试都不需要 DSH 运行时，用临时目录并在结束时清理。新增逻辑时请同步补充用例，
尤其是「上下文不匹配必须报错而不是写坏文件」这类安全属性。

### 本地安装联调

```bash
dsh plugin --profile desktop add link:/abs/path/to/dsh-SimpleRewind
# 改完代码后重启 DSH 或重新加载插件
```

### 发布前检查

- `locale/*.json` 的 `meta.detail` 指向 `docs/DETAIL.md`，详情页内容与实际行为一致；
- `package.json` 的 `files` 覆盖 `index.js`、`client.js`、`lib`、`cordis.patch.yml`、
  `locale/*.json`、`docs`、`icon.svg`；
- 默认配置在 `cordis.patch.yml` 与 [lib/config.js](../lib/config.js) 两处保持一致。

## 7. 相关文件索引

| 文件 | 作用 |
|---|---|
| [GUIDE.md](GUIDE.md) | 使用手册与故障排查 |
| [CONFIG.md](CONFIG.md) | 配置字段参考 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 架构、存储布局、算法 |
| [DETAIL.md](DETAIL.md) | 插件市场详情页 |
| [../README.md](../README.md) | 总览与快速开始 |
