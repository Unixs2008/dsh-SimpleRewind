# SimpleRewind 配置参考

所有字段都有默认值，可以不配。配置来源优先级：运行时的 bundle `config`
（通常来自包内 [cordis.patch.yml](../cordis.patch.yml) 的 `insert`）→
用户在自己 profile 的 `cordis.patch.yml` 里按 `id: simplerewind` 重述整行覆盖。

> 本插件**没有导出 schemastery 的 `Config` schema**（本地目录安装的 bundle 按真实路径
> 解析模块，拿不到 Harness 安装目录里的 peer 包）。因此「设置 → 插件」卡片不会为这些
> 字段生成表单，需要直接编辑 config；[lib/config.js](../lib/config.js) 会在运行时
> 把任意来源的值规整成完整、可用的配置。

## 字段

| 字段 | 类型 | 默认 | 下限 | 说明 |
|---|---|---|---|---|
| `enabled` | boolean | `true` | — | 关掉即完全不记录、不显示撤回入口（`apply` 直接返回） |
| `retentionDays` | number | `7` | `1` | 改动日志保留天数 |
| `retentionTurns` | number | `20` | `1` | 改动日志保留的最大轮数（先到先触发） |
| `maxFileBytes` | number | `8388608`（8 MiB） | `65536`（64 KiB） | 单文件纳入记录的上限字节数，更大的文件不可撤回 |
| `maxWorkspaceBytes` | number | `268435456`（256 MiB） | `1048576`（1 MiB） | 单工作区内容库上限，超过按最旧轮次淘汰 |
| `preImage` | boolean | `true` | — | 是否在文件工具写入/编辑/删除前抓前置镜像（二进制也能撤回） |
| `archiveOriginal` | boolean | `false` | — | 撤回后是否归档会话历史里的原会话 |

## 规整规则

`normalizeConfig()` 对每个字段独立处理：

- 非有限数值（`NaN`、字符串、`null` 等）一律回落到默认值；
- 数值取 `floor` 后再与下限取 `max`；
- 布尔字段用「未显式给出则取默认，给出则按 `!== false` / `=== true` 判断」，
  所以写 `"false"`（字符串）会被当成 `true`；
- `retentionDays` / `retentionTurns` 是**先到先触发**：任何一条先满足就淘汰最旧轮次。

## 示例

```yaml
# ~/.dsh/profiles/desktop/cordis.patch.yml（用户层，覆盖 bundle 默认）
- id: simplerewind
  name: 'dsh-simplerewind'
  config:
    enabled: true
    retentionDays: 14
    retentionTurns: 50
    maxFileBytes: 16777216      # 16 MiB，允许撤回稍大的资源文件
    maxWorkspaceBytes: 536870912
    preImage: true
    archiveOriginal: false
```

## 修改后生效

配置在 `apply(ctx, rawConfig)` 时读取一次。改完 `cordis.patch.yml` 或插件卡片后
**重启 DSH**（或重新加载插件）才会应用；已经落盘的记录不受影响。

## 相关环境

- 存储根目录固定为 `~/.dsh/dsh-SimpleRewind/`，与配置无关；
- 需要 DSH 提供 `workspaceChanges` 服务与 `fs/*-intent` 事件，缺失时降级，
  见 [GUIDE.md](GUIDE.md) 的故障排查。
