# SimpleRewind

对一条用户消息做**撤回**：工作区文件回到该消息发出之前的状态，对话 fork 回该消息之前。

和 `dsh-recall-plugin` / `dsh-timefold` 的区别在记录方式：本插件不自建影子 git、不做整库扫描，
而是订阅 DSH 自带的轮级改动记录（`workspace/changes` 事件 + `ctx.workspaceChanges`），
在文件工具真正落盘前用 `fs/*-intent` 抓一份前置镜像。

## 怎么用

1. 把鼠标移到一条自己发过的消息上：DSH 0.3.x 在复制按钮旁出现 ↶ 撤回图标；0.2.x 消息下方出现「复制 / 撤回」两个图标按钮。
2. 点 ↶ 撤回 → 预览将「修改 / 恢复 / 删除」的文件。
3. 点「确认撤回」→ 文件恢复 → 对话自动 fork 到该消息之前并打开新会话。

## 记录什么

| 来源 | 覆盖 |
|---|---|
| `fs/write-intent`、`fs/edit-intent`、`fs/delete-intent` 前置镜像 | 文件工具（`write` / `edit` / `apply_patch` / 移动 / 删除）改到的文件，含二进制 |
| `workspace/changes` + `ctx.workspaceChanges.diff` | 轮级改动清单；git 仓库内还包括 shell 命令造成的改动 |

内容按 sha256 去重存放在 `~/.dsh/dsh-SimpleRewind/ws-<hash>/<session>/blobs/`，
每会话一份 `journal.jsonl`。默认保留 **7 天** 或 **20 轮**，先到先淘汰。

## 撤回语义

- 「回到该消息之前」= 撤销该消息之后所有轮次的文件改动，并把对话切到该消息之前。
- 只记录从插件启用之后开始的轮次；启用之前的消息没有记录，不提供撤回。
- 运行中插入的消息（steering）也能撤回：对话切到它之前，文件按它所在的轮次往后撤。

## 冲突与安全

- 撤回前用记录里的 after 哈希校验当前文件；**默认中止**并列出被带外改动（IDE 手改、`git checkout`、构建产物等）的文件。
- 确认后可以「强制覆盖并撤回」，覆盖前会把当前内容备份到 `safety/<id>/`。
- 执行前写 `intents/<id>.json`，Host 崩溃后重新加载会幂等补完。

## 已知边界

- 非 git 工作区里，只通过 shell（`bash` / `pwsh` / 脚本）改动的文件不在记录范围内 —— 这条与 DSH 自己的改动卡片一致。
- 子代理的改动通过父会话的 git 快照记账；非 git 工作区里子代理直接改的文件不记录。
- 单个文件超过 `maxFileBytes`（默认 8 MB）不记录内容，撤回时列为冲突。
- 记录只在 Host 进程内实时抓取；Host 重启后，重启前未落盘的轮次无法补录。

## 配置

在「设置 → 插件 → SimpleRewind」或 profile 的 `cordis.patch.yml`（`id: simplerewind`）里改：

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 关掉即不记录、不显示入口 |
| `retentionDays` | `7` | 日志保留天数 |
| `retentionTurns` | `20` | 日志保留的最大轮数 |
| `maxFileBytes` | `8388608` | 单文件纳入记录的上限 |
| `maxWorkspaceBytes` | `268435456` | 单工作区内容库上限 |
| `preImage` | `true` | 是否在文件工具落盘前抓前置镜像 |
| `archiveOriginal` | `false` | 撤回后是否归档原会话 |

## 接口

Host 端注册在 `/api/simplerewind/*`：`status`、`preview`、`execute`、`purge`。
