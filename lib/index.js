import { homedir } from 'node:os'

import { join } from 'node:path'
import { normalizeConfig } from './config.js'
import { createRecorder } from './recorder.js'
import { createRestore } from './restore.js'
import { createStore } from './store.js'

const MAX_BODY_BYTES = 1024 * 1024

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function fail(code, message) {
  return { ok: false, code, message }
}

/** 会话 id 校验：只接受字符串。 */
function sessionIdOf(args) {
  const value = args && typeof args.sessionId === 'string' ? args.sessionId : ''
  return value === '' ? null : value
}

export function apply(ctx, rawConfig) {
  const cfg = normalizeConfig(rawConfig)
  if (!cfg.enabled) return

  const log = ctx.logger ?? console
  const root = join(homedir(), '.dsh', 'dsh-SimpleRewind')
  const store = createStore({ root, cfg, log })
  const recorder = createRecorder({ ctx, store, cfg, log })
  const restore = createRestore({ ctx, store, cfg, log, recorder })

  recorder.attached()
  void restore.recover().catch((error) => log.warn(`simplerewind: recovery failed: ${String(error)}`))

  function agentBusy(sessionId) {
    try {
      const agents = ctx.agents
      if (!agents || typeof agents.list !== 'function') return false
      for (const agent of agents.list()) {
        if (!agent || agent.status !== 'running') continue
        const id = String(agent.id ?? agent.session?.id ?? '')
        if (id === String(sessionId)) return true
      }
    } catch {
      return false
    }
    return false
  }

  async function requireSession(args) {
    const sessionId = sessionIdOf(args)
    if (sessionId !== null) {
      const session = restore.sessionOf(sessionId)
      if (session !== null) return { session, sessionId }
    }
    // 客户端拿不到 sessionId 时，用 messageId 在活跃会话里反查
    const messageId = typeof args?.messageId === 'string' ? args.messageId : ''
    if (messageId !== '') {
      const found = await findSessionByMessage(messageId)
      if (found !== null) return { session: found, sessionId: found.id }
    }
    return { error: fail('NO_SESSION', '会话不存在或已关闭') }
  }

  async function findSessionByMessage(messageId) {
    try {
      for (const session of ctx.sessions.list()) {
        let events = []
        try {
          events = (await restore.eventsOf(session)).events
        } catch {
          continue
        }
        for (const event of events) {
          if (event && event.type === 'user/message' && event.data && String(event.data.id) === String(messageId)) return session
        }
      }
    } catch {
      return null
    }
    return null
  }

  const endpoints = {
    async status(args) {
      const resolved = await requireSession(args)
      if (resolved.error) return resolved.error
      const info = await restore.status(resolved.sessionId)
      return { ...info, root, enabled: true }
    },
    async preview(args) {
      const resolved = await requireSession(args)
      if (resolved.error) return resolved.error
      const messageId = typeof args?.messageId === 'string' ? args.messageId : ''
      if (messageId === '') return fail('NO_MESSAGE', '缺少 messageId')
      const plan = await restore.buildPlan(resolved.session, messageId, args?.nodeKey, args?.messageText)
      return plan
    },
    async execute(args) {
      const resolved = await requireSession(args)
      if (resolved.error) return resolved.error
      const messageId = typeof args?.messageId === 'string' ? args.messageId : ''
      if (messageId === '') return fail('NO_MESSAGE', '缺少 messageId')
      if (agentBusy(resolved.sessionId)) return fail('AGENT_BUSY', 'Agent 正在运行，请先停止后再撤回')
      return restore.execute(resolved.session, messageId, {
        force: args?.force === true,
        nodeKey: args?.nodeKey,
        messageText: args?.messageText,
      })
    },
    async purge(args) {
      const resolved = await requireSession(args)
      if (resolved.error) return resolved.error
      return restore.purge(resolved.sessionId)
    },
  }

  ctx.inject(['connection'], (scope) => {
    for (const name of Object.keys(endpoints)) {
      const path = `/api/simplerewind/${name}`
      const handler = async (request) => {
        try {
          const text = await request.text()
          if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return json(fail('BODY_TOO_LARGE', '请求体过大'))
          const args = text.trim() === '' ? {} : JSON.parse(text)
          const result = await endpoints[name](args)
          return json(result)
        } catch (error) {
          log.warn?.(`simplerewind: ${name} failed: ${String(error)}`)
          return json(fail('ERROR', String(error && error.message ? error.message : error)))
        }
      }
      scope.effect(() =>
        scope.connection.fetch.register({
          path,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: handler,
        }),
      )
    }
  })
}
