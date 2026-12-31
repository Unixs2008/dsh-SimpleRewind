# SimpleRewind 使用手册

面向使用者：安装、操作、撤回语义、冲突处理与常见问题。
配置字段见 [CONFIG.md](CONFIG.md)，实现细节见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. 它做什么

对**一条用户消息**做撤回，同时完成两件事：

1. **文件回退**：该消息之后所有轮次产生的文件改动被撤销，工作区回到这条消息发出之前的状态；
2. **对话回退**：会话 `fork` 到这条消息之前（切点 = 该消息之前最后一个 `turn/end` 的 seq），并打开新的子会话。

它不是「撤销上一步」的通用按钮，而是**按消息定位的历史回退**：每条自己发过的消息下都有 ↶ 撤回入口，点哪条就回到哪条之前。

## 2. 安装

### 图形界面

DSH → 插件 → 添加插件 → 选择 `dsh-SimpleRewind` 目录。

### 命令行

```bash
dsh plugin --profile desktop add link:/abs/path/to/dsh-SimpleRewind
```

安装后 profile 会新增两处内容：

- `profiles/desktop/package.json` 的 `dsh.profile.bundles` 列表中加入 `dsh-simplerewind`；
- 启动时把包内 `cordis.patch.yml` 的 `insert` 条目（`id: simplerewind`）合并进运行时。

要覆盖默认配置，在**你自己 profile 的 `cordis.patch.yml`** 里按 `id: simplerewind`
重述整行并改写 `config`（patch 按行替换 config，不做深度合并）；也可以直接在
「设置 → 插件 → SimpleRewind」卡片里改。

### 卸载

```bash
dsh plugin --profile desktop remove dsh-simplerewind
```

记录数据不会被卸载流程清理，需要时手动删除 `~/.dsh/dsh-SimpleRewind/`（见 §7）。

## 3. 操作步骤

1. 把鼠标移到一条自己发过的消息上：0.3.x 在复制按钮旁出现 **↶ 撤回** 图标，0.2.x 消息下方出现「复制 / 撤回」两个图标按钮。
2. 点 ↶ → 进入预览：列出将「修改 / 恢复 / 删除」的文件和数量。
3. 点 **「确认撤回」**：
   - Host 端先把当前内容备份到 `safety/<id>/`，再写回目标内容，并逐文件校验 sha256；
   - 成功后移除已消费的轮次记录、写入一条审计记录；
   - 客户端调用 `ctx.sessions.fork({ sessionId, atSeq: cutSeq })`，再通过
     `uiWorkspace.openSession(childId)` 打开新会话。

清理接口（`POST /api/simplerewind/purge`）会删掉本会话的 journal 与全部内容库 blob（不可恢复）。

## 4. 撤回语义

- **「回到该消息之前」= 撤销该消息之后所有轮次的文件改动**，并把对话切到该消息之前。
  目标是该消息之前的状态，而不是「只撤销这一轮」。
- 每个路径取「范围内**最早一条记录的前置内容**」作为目标状态；用「该路径所有记录里
  **最新一条的 after 哈希**」校验当前磁盘。这样即使同一文件被多轮反复修改，也能一次到位。
- 只记录**从插件启用之后**开始的轮次；启用之前的消息没有记录，不提供撤回。
- 运行中插入的消息（steering）也能撤回：对话切到它之前，文件按它所在的轮次往后撤。
- 会话第一条消息撤回时没有更早的对话可回退：文件照常恢复，提示「这是会话的第一条消息」。

## 5. 冲突与安全

撤回**前**会比对记录里的 after 哈希与当前磁盘：

| 情况 | 行为 |
|---|---|
| 一致 | 正常执行 |
| 被带外改动（IDE 手改、`git checkout`、构建产物、后续轮次之外的修改） | **默认中止**，列出冲突文件与原因 |
| 确认后仍要撤 | 点「强制覆盖并撤回」，覆盖前把当前内容备份到 `safety/<id>/` |
| 文件超过 `maxFileBytes` | 不记录内容，撤回时列为 `too-large` |
| 反向补丁失败 / 无内容可用 | 列为 `reverse-failed` / `no-content` |

执行过程本身也是安全的：

- 执行前写 `intents/<id>.json`（状态 `executing`），Host 崩溃后重新加载会**幂等补完**；
- 每个操作要么写 blob、要么删文件；写回后逐文件复核 sha256；
- 任一环节失败即**逆序回滚**（用 `safety/` 备份还原，或删除新建的文件），并清掉意图文件。

> ⚠️ 撤回是**破坏性写操作**：它会覆盖磁盘上的当前内容。冲突检测是它的主要保护，
> 所以不要习惯性地点「强制覆盖」——先看清楚冲突列表里是哪些文件、是不是你自己刚改的。

## 6. 记录范围与已知边界

| 来源 | 覆盖 |
|---|---|
| `fs/write-intent` / `fs/edit-intent` / `fs/delete-intent` 前置镜像 | 文件工具（`write` / `edit` / `apply_patch` / 移动 / 删除）改到的文件，含二进制 |
| `workspace/changes` + `ctx.workspaceChanges.diff` | 轮级改动清单；git 仓库内还包括 shell 命令造成的改动 |

边界：

- **非 git 工作区**里只通过 shell（`bash` / `pwsh` / 脚本）改动的文件不在记录范围内 ——
  这条与 DSH 自己的改动卡片一致。
- 子代理的改动通过父会话记账；非 git 工作区里子代理直接改的文件不记录。
- 单个文件超过 `maxFileBytes`（默认 8 MB）不记录内容。
- 记录只在 Host 进程内实时抓取；Host 重启后，重启前未落盘的轮次无法补录。
- 保留策略（天数 / 轮数 / 字节）淘汰掉最早的记录后，那些轮次就再也不能撤回了。

## 7. 数据存放位置

```
~/.dsh/dsh-SimpleRewind/
└── ws-<sha1(cwd) 前 16 位>/
    └── <session-id 安全化>/
        ├── journal.jsonl          # 轮级记录 + 审计记录（每行一条 JSON）
        ├── blobs/<aa>/<sha256>.gz # 内容寻址、gzip 压缩的前置镜像
        ├── safety/<id>/<hash>     # 撤回执行前的安全副本（成功后删除）
        └── intents/<id>.json      # 进行中的撤回意图（崩溃恢复用）
```

想彻底清空：调用 `POST /api/simplerewind/purge`（`{ "sessionId": "..." }`），或直接删掉对应的 `ws-*` 目录。

## 8. 故障排查

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 消息下方没有「↶ 撤回」 | 插件未启用 / 客户端模块未注入 / 宿主动作区未触发 | 确认 `enabled: true`，重载页面（本机 HMR 断开时 Ctrl+R）、必要时重启 DSH；客户端仅在 web 平台注入 |
| 点 ↶ 提示「没有可撤回的文件改动」 | 该消息之后没有落盘的文件改动记录 | 正常；说明该轮没有改文件，或记录已被保留策略/上次撤回消费 |
| 点 ↶ 提示「在会话里找不到这条消息」 | 客户端传的 messageId 与宿主持久化事件对不上 | 检查客户端是否为当前版本（0.3.x 使用 `data.messageId` / user-actions 槽传入的 messageId） |
| 预览里大量文件标「冲突」 | 带外改动 | 见 §5；确认后再决定是否强制覆盖 |
| 全部文件都是冲突、且原因是 `reverse-failed` / `no-content` | 前置镜像没抓到，且 DSH 的 diff 反演失败 | 把 `~/.dsh/dsh-SimpleRewind` 下对应 `journal.jsonl` 和 DSH Host 日志一起提 issue |
| 面板报 `Agent 正在运行` | 该会话仍有 agent 在跑 | 先停止再撤回 |
| 撤回成功但没打开新会话 | fork 或 `uiWorkspace.openSession` 失败 | 文件已恢复，面板会提示 fork 失败原因，可手动在会话列表里打开新会话 |
| 升级 DSH 后插件无法启用 | `engines.dsh` 范围不满足 | 当前范围 `>=0.2.2-rc.5 <0.5.0-0`；超出范围需等插件适配 |

> 说明：早期开发版曾出现过「前置镜像全部为空」的问题（已修复并有多轮实机验证：
> 0.2.2-rc.5、0.3.0 与 0.4.0-rc.2 上文件与对话撤回均正常）。如仍遇到 `reverse-failed` / `no-content`，
> 请附上环境信息提交 issue。

## 9. 隐私

记录全部留在本机 `~/.dsh/dsh-SimpleRewind/`，不上传、不与账号绑定、无遥测、无网络出站；
换机器或换用户目录都不会带着走。内容库按内容哈希去重，同一个文件版本只存一份。
