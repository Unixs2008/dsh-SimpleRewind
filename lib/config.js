/**
 * 配置默认值与规整。
 *
 * 这里刻意不依赖 @deepseek-ai/schemastery：本地目录安装的 bundle 是按真实路径解析模块的，
 * 拿不到 Harness 安装目录里的 peer 包。插件因此导出 Config schema 为空，改由 apply 里手动规整，
 * 行内 config（cordis.patch.yml）原样传入仍然可用。
 */

export const DEFAULTS = {
  enabled: true,
  retentionDays: 7,
  retentionTurns: 20,
  maxFileBytes: 8 * 1024 * 1024,
  maxWorkspaceBytes: 256 * 1024 * 1024,
  preImage: true,
  archiveOriginal: false,
}

function positive(value, fallback, min) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.floor(n))
}

/** 把任意来源的配置规整成一份完整、可用的值。 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: source.enabled === undefined ? DEFAULTS.enabled : source.enabled !== false,
    retentionDays: positive(source.retentionDays, DEFAULTS.retentionDays, 1),
    retentionTurns: positive(source.retentionTurns, DEFAULTS.retentionTurns, 1),
    maxFileBytes: positive(source.maxFileBytes, DEFAULTS.maxFileBytes, 64 * 1024),
    maxWorkspaceBytes: positive(source.maxWorkspaceBytes, DEFAULTS.maxWorkspaceBytes, 1024 * 1024),
    preImage: source.preImage === undefined ? DEFAULTS.preImage : source.preImage !== false,
    archiveOriginal: source.archiveOriginal === true,
  }
}
