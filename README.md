# dsh-simplerewind（SimpleRewind 撤回）

[English](README.en.md) | 中文

为 DeepSeek Harness（DSH）提供「把一条用户消息撤回」：**工作区文件回到那条消息发出之前 + 对话 fork 回那条消息之前**。

它不自建影子 git、不扫描整个工作区，而是直接复用 DSH 自带的轮级改动记录（`workspace/changes` 事件 + `ctx.workspaceChanges`），
再在文件工具落盘前用 `fs/*-intent` 抓一份前置镜像。内容按 sha256 去重、gzip 压缩保存，默认只保留 **7 天 / 20 轮**。

## 兼容性

| DSH 版本 | 状态 | 撤回入口 |
|---|---|---|
| `0.2.2-rc.5` | ✅ 实机验证（文件与对话撤回均正常） | 影子接管消息行（`conversation.chat.node` / `key=user`），自绘「复制 + ↶」 |
| `0.3.0`（`0.3.0-rc.x` 线） | ✅ 实机验证（文件与对话撤回均正常） | 注册 `conversation.chat.user-actions` 列表槽，宿主把它排在复制按钮旁 |
| `0.4.0-rc.2` | ✅ 实机验证（文件与对话撤回均正常） | 同 0.3.x（`conversation.chat.user-actions` + `key=steering` 影子） |
| 其它 | 未验证 | `engines.dsh` 范围为 `>=0.2.2-rc.5 <0.5.0-0` |

升级 DSH 时不需要改配置：客户端用 `ctx.slots.spec('conversation.chat.user-actions')` 探测槽是否存在，自动选择对应注册方式；
会话事件读取顺序为 `readEvents()`（0.3.x）→ `session.events`（0.2.x）→ `snapshotEvents()` → `sessionQuery.readSession()`。

## 安装

需要 Node.js 24+ 和 DSH `>=0.2.2-rc.5 <0.5.0-0`（`engines.dsh` 约束）。

```bash
# 从 npm（发布后）
dsh plugin --profile desktop add dsh-simplerewind

# 或者从本仓库源码链接
git clone <本仓库地址> dsh-SimpleRewind
dsh plugin --profile desktop add link:$PWD/dsh-SimpleRewind
```

也可以在 DSH 的「设置 → 插件 → 添加插件」里选择本目录。

> 安装或升级后如果界面没有出现 ↶，请整页重载一次页面（Ctrl+R / ⌘R）；在客户端 HMR 事件流不可用的环境里，客户端模块只在整页重载后更新。

## 使用

1. 把鼠标移到一条**自己发过的消息**上：
   - DSH 0.3.x：复制按钮旁出现 **↶ 撤回** 图标；
   - DSH 0.2.x：消息下方出现「复制 / 撤回」两个图标按钮。
2. 点 ↶ → 弹出预览面板：列出将「修改 / 恢复 / 删除」的文件及数量；有文件被带外改动时会显示冲突并默认中止。
3. 点「确认撤回」：
   - 文件恢复到该消息之前的状态（覆盖前把当前内容备份到 `safety/<id>/`，逐文件 sha256 校验，失败自动回滚）；
   - 对话 `fork` 回该消息之前（切点 = 该消息之前最后一个 `turn/end` 的 seq），并自动打开新的子会话；
   - 该轮次及之后的已消费记录被移除，写一条 `restore` 审计记录，同一条消息不能重复撤回。

原会话默认保留（`archiveOriginal: false`）。撤回只做「回退」，没有重跑、复制或删除消息。

## 记录范围与边界

| 来源 | 覆盖 |
|---|---|
| `fs/write-intent` / `fs/edit-intent` / `fs/delete-intent` 前置镜像 | 文件工具（`write` / `edit` / `apply_patch` / 移动 / 删除）改到的文件，含二进制 |
| `workspace/changes` + `ctx.workspaceChanges.diff` | 轮级改动清单；git 仓库内还包括 shell 命令造成的改动 |

- **非 git 工作区**里只通过 shell（`bash` / `pwsh` / 脚本）改动的文件不在记录范围内（与 DSH 自己的改动卡片一致）。
- 子代理的改动通过父会话记账；非 git 工作区里子代理直接改的文件不记录。
- 只记录从插件启用之后开始的轮次；Host 重启前未落盘的轮次无法补录。
- 保留策略（天数 / 轮数 / 字节）淘汰或撤回消费掉记录后，那些轮次不能再次撤回。
- 单个文件超过 `maxFileBytes`（默认 8 MB）不记录内容；DSH 的 diff 判为二进制或粗粒度比较时按冲突处理。
- 运行中插入的消息（steering）也能撤回：对话切到它之前，文件按它所在的轮次往后撤。

## 冲突与安全

- 撤回前用记录里每个路径最新一条的 after 哈希校验当前磁盘；不一致即带外改动，**默认中止**并列出冲突文件与原因。
- 确认后可「强制覆盖并撤回」，覆盖前把当前内容备份到 `safety/<id>/`。
- 执行前写 `intents/<id>.json`；Host 崩溃后重新加载会幂等补完；任一步失败逆序回滚。
- 全部数据留在本机 `~/.dsh/dsh-SimpleRewind/`，**无遥测、无网络出站**，不与账号绑定。删除对应目录即可彻底清除。

## 配置

配置文件是 DSH profile 的 `cordis.patch.yml`，按 `id: simplerewind` 重述整行并改写 `config`（patch 按行替换 config，不做深度合并）；也可以在「设置 → 插件 → SimpleRewind」卡片里改。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 关掉即完全不记录、不显示撤回入口 |
| `retentionDays` | `7` | 改动日志保留天数 |
| `retentionTurns` | `20` | 改动日志保留的最大轮数（先到先触发） |
| `maxFileBytes` | `8388608` | 单文件纳入记录的上限字节数 |
| `maxWorkspaceBytes` | `268435456` | 单工作区内容库上限，超过按最旧轮次淘汰 |
| `preImage` | `true` | 文件工具写入/编辑/删除前抓前置镜像 |
| `archiveOriginal` | `false` | 撤回后是否归档原会话 |

完整说明见 [docs/CONFIG.md](docs/CONFIG.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/GUIDE.md](docs/GUIDE.md) | 安装、界面操作、撤回语义、冲突与安全、故障排查 |
| [docs/CONFIG.md](docs/CONFIG.md) | 配置字段参考（默认值、取值范围、生效方式） |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构与实现：数据来源、存储布局、记录/计划/执行/恢复 |
| [docs/API.md](docs/API.md) | HTTP 接口与错误码、客户端扩展点、开发与测试 |
| [docs/DETAIL.md](docs/DETAIL.md) | 插件市场详情页文档 |

## 开发与测试

三套测试都不需要 DSH 运行时，用临时目录并在结束时清理：

```bash
node test/logic.test.mjs        # hunk 反演、内容库、保留策略、撤回计划与执行
node test/integration.test.mjs  # 假 ctx + 假 workspaceChanges 的全链路
node test/client.test.mjs       # 客户端模块注册：0.2.x 影子路径 / 0.3.x user-actions 路径
```

结构：

```
index.js            Host 入口（导出 apply / inject）
client.js           浏览器模块（消息操作区的「撤回」图标 + 面板）
lib/config.js       配置默认值与规整
lib/recorder.js     轮级记录：改动索引 + 前置镜像
lib/store.js        journal.jsonl、内容寻址 blob、保留策略、意图文件
lib/restore.js      计划、校验、执行、崩溃恢复
lib/hunks.js        structuredPatch hunk 的反向应用
lib/util.js         哈希、原子写、路径工具
test/*.test.mjs     三套离线测试（无需 DSH 运行时）
```

## 贡献与许可

欢迎提 Issue 和 PR，见 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

[MIT](LICENSE) © SimpleRewind contributors
