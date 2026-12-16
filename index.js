export { apply } from './lib/index.js'

/** 需要会话服务；workspaceChanges / fs / agents / connection 都是可选能力，运行时探测。 */
export const inject = ['sessions']
