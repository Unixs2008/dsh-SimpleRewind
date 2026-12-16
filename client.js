/**
 * SimpleRewind 的浏览器半边。兼容 DSH 0.2.x 与 0.3.x：
 * - 0.3.x：注册 conversation.chat.user-actions 列表项，宿主把它渲染在复制按钮旁，
 *   悬停整行时随操作区显现（按钮 28×28）。
 * - 0.2.x：没有该槽，退回影子 conversation.chat.node / key=user 接管整行，
 *   气泡内容仍由宿主 factory 渲染，我们只替换外层容器和操作行。
 */
window.__ModuleLoader__.load({
  id: 'dsh-simplerewind',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-simplerewind'

    /** 0.2.x / 0.3.x 的模块表都提供 react-dom；缺失时退回内联渲染。 */
    let ReactDOM = null
    try {
      ReactDOM = require('react-dom')
    } catch {
      ReactDOM = null
    }

    function Portal(props) {
      const children = props.children
      if (ReactDOM && typeof ReactDOM.createPortal === 'function' && typeof document !== 'undefined' && document.body) {
        try {
          return ReactDOM.createPortal(children, document.body)
        } catch {
          // 退回内联
        }
      }
      return children
    }

    const zh = {
      copy: '复制',
      copied: '已复制',
      rewind: '撤回',
      title: '撤回这条消息',
      target: '回到这条消息之前',
      hint: '它之后所有轮次的文件改动会被撤销，对话 fork 回这条消息之前。',
      loading: '读取中…',
      close: '关闭',
      cancel: '取消',
      confirm: '确认撤回',
      force: '强制覆盖并撤回',
      willModify: '修改',
      willRestore: '恢复',
      willDelete: '删除',
      blocked: '冲突',
      nothing: '这条消息没有可撤回的文件改动',
      conflictTitle: '以下文件被带外改动，默认中止',
      executing: '正在恢复文件…',
      done: '已撤回',
      doneFiles: '恢复文件',
      doneNoFork: '这是会话的第一条消息，对话无需回退。',
      forkFailed: '文件已恢复，但对话 fork 失败：',
      noSession: '拿不到会话 id，无法撤回',
      noMessage: '拿不到消息 id，无法撤回',
      error: '出错了',
    }
    const en = {
      copy: 'Copy',
      copied: 'Copied',
      rewind: 'Rewind',
      title: 'Rewind this message',
      target: 'Back to before this message',
      hint: 'File changes from every later turn are undone and the conversation forks back to before it.',
      loading: 'Loading…',
      close: 'Close',
      cancel: 'Cancel',
      confirm: 'Rewind',
      force: 'Overwrite and rewind',
      willModify: 'modify',
      willRestore: 'restore',
      willDelete: 'delete',
      blocked: 'conflict',
      nothing: 'This message has no file changes to rewind',
      conflictTitle: 'These files changed outside the Harness; aborted by default',
      executing: 'Restoring files…',
      done: 'Rewound',
      doneFiles: 'restored files',
      doneNoFork: 'This is the first message, so there is nothing to rewind in the conversation.',
      forkFailed: 'Files restored, but forking the conversation failed: ',
      noSession: 'No session id; cannot rewind',
      noMessage: 'No message id; cannot rewind',
      error: 'Failed',
    }

    const CSS = `
.srw-userRow{display:flex;flex-direction:column;align-items:flex-end;gap:6px}
.srw-actions{display:flex;align-items:center;gap:8px;height:calc(28px + var(--dsh-content-font-delta,0px));opacity:0;transition:opacity 80ms}
.srw-userRow:hover .srw-actions,.srw-actions:focus-within{opacity:1}
@media (hover:none){.srw-actions{opacity:1}}
.srw-clock{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(24px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-tertiary,#999);white-space:nowrap;padding-right:12px}
.srw-icon{width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));border-radius:var(--dsw-radius-sm,6px);color:var(--dsw-alias-label-tertiary,#999);cursor:pointer;background:0 0;border:none;display:inline-flex;align-items:center;justify-content:center;padding:6px}
.srw-icon:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#111)}
.srw-icon[disabled]{cursor:default;opacity:.4}
.srw-panel{position:fixed;top:64px;right:24px;z-index:60;width:440px;max-width:calc(100vw - 32px);max-height:72vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--dsw-alias-border-l2,#e6e6e6);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.16);font-size:13px;color:var(--dsw-alias-label-primary,#111);overflow:hidden}
.srw-head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid var(--dsw-alias-border-l2,#e6e6e6)}
.srw-title{font-size:14px;font-weight:500}
.srw-x{border:none;background:transparent;cursor:pointer;color:var(--dsw-alias-label-tertiary,#999);font-size:16px;line-height:1}
.srw-body{padding:10px 14px;overflow:auto}
.srw-hint{color:var(--dsw-alias-label-tertiary,#999);font-size:12px;line-height:1.6;margin:4px 0}
.srw-target{font-size:12px;line-height:1.6;margin:2px 0 8px;color:var(--dsw-alias-label-secondary,#555);word-break:break-all}
.srw-foot{display:flex;gap:8px;justify-content:flex-end;align-items:center;padding:10px 14px;border-top:1px solid var(--dsw-alias-border-l2,#e6e6e6)}
.srw-primary{height:30px;padding:0 14px;border-radius:8px;border:none;background:var(--dsw-alias-brand-primary,#4D6BFE);color:#fff;font:inherit;cursor:pointer}
.srw-primary[disabled]{opacity:.5;cursor:default}
.srw-ghost{height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#e6e6e6);background:transparent;color:inherit;font:inherit;cursor:pointer}
.srw-file{display:flex;gap:8px;align-items:center;padding:4px 0;font-size:12px}
.srw-file-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.srw-tag{padding:0 6px;border-radius:6px;font-size:11px;line-height:18px;background:var(--dsw-alias-bg-module-platform,#f2f3f5);color:var(--dsw-alias-label-secondary,#555);white-space:nowrap}
.srw-warn{color:#b26a00}
.srw-err{color:#d33;white-space:pre-wrap}
.srw-counts{color:var(--dsw-alias-label-tertiary,#999);font-size:12px;margin:4px 0 8px}

`

    function api(name, args) {
      const base = typeof document === 'undefined' ? '' : document.baseURI
      let url = `/api/simplerewind/${name}`
      try {
        if (base) {
          const resolved = new URL(`api/simplerewind/${name}`, base)
          // 只接受 http/https/dsh-app 这类宿主能路由的协议
          if (/^(https?|dsh-app):$/.test(resolved.protocol)) url = resolved.href
        }
      } catch {
        // 保留相对路径
      }
      return fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(args || {}),
      }).then((response) => response.json())
    }

    /** 受保护上下文只允许访问已注入的服务，可选服务一律走 ctx.get()。 */
    function serviceOf(ctx, name) {
      try {
        return typeof ctx.get === 'function' ? ctx.get(name) : undefined
      } catch {
        return undefined
      }
    }

    function makeT(ctx) {
      const preferZh = typeof navigator === 'undefined' || !navigator.language || navigator.language.toLowerCase().startsWith('zh')
      const dict = preferZh ? zh : en
      const fallback = (key) => dict[key] ?? zh[key] ?? key
      try {
        const locale = serviceOf(ctx, 'locale')
        if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
          locale.register(NS, { zh, en })
          const bound = locale.bind(NS)
          return (key) => {
            const value = bound(key)
            return typeof value === 'string' && value !== '' && value !== key ? value : fallback(key)
          }
        }
      } catch {
        // 退回内置词典
      }
      return fallback
    }

    /** 与宿主一致的内容分块：文本 / 附件 / 其余块。 */
    function contentParts(content) {
      const texts = []
      const attachments = []
      const rest = []
      for (const block of Array.isArray(content) ? content : []) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text)
        else if (block.type === 'image' && block.attachment !== undefined) attachments.push({ type: 'image', image: { attachment: block.attachment } })
        else if (block.type === 'file' && block.attachment !== undefined) attachments.push({ type: 'file', file: block.attachment })
        else rest.push(block)
      }
      return { text: texts.join(''), attachments, rest }
    }

    function clockText(time) {
      if (typeof time !== 'number' || time <= 0) return ''
      const date = new Date(time)
      const pad = (value) => String(value).padStart(2, '0')
      const today = new Date()
      if (date.toDateString() === today.toDateString()) return `${pad(date.getHours())}:${pad(date.getMinutes())}`
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    const strokeProps = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }

    function IconCopy() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true },
        h('rect', { x: 5.4, y: 5.4, width: 7.4, height: 7.4, rx: 1.6, ...strokeProps }),
        h('path', { d: 'M10.6 3.4H4.8A1.4 1.4 0 0 0 3.4 4.8v5.8', ...strokeProps }),
      )
    }

    function IconCheck() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true },
        h('path', { d: 'M3.4 8.4l3 3 6.2-6.6', ...strokeProps }),
      )
    }

    function IconUndo() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true },
        h('path', { d: 'M6.2 3.6L2.8 7l3.4 3.4', ...strokeProps }),
        h('path', { d: 'M2.9 7h6.2a4 4 0 0 1 0 8H6.4', ...strokeProps }),
      )
    }

    function ActionsRow({ text, time, t, onRewind, disabled }) {
      const [copied, setCopied] = React.useState(false)
      const timer = React.useRef(null)
      React.useEffect(() => () => {
        if (timer.current !== null) clearTimeout(timer.current)
      }, [])
      const copy = () => {
        try {
          const clipboard = navigator.clipboard
          if (clipboard && typeof clipboard.writeText === 'function') clipboard.writeText(text || '').catch(() => {})
        } catch {
          // 剪贴板不可用时静默失败
        }
        setCopied(true)
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1500)
      }
      const clock = clockText(time)
      return h('div', { className: 'srw-actions' },
        clock === '' ? null : h('span', { className: 'srw-clock' }, clock),
        h('button', {
          className: 'srw-icon',
          type: 'button',
          title: copied ? t('copied') : t('copy'),
          'aria-label': copied ? t('copied') : t('copy'),
          onClick: copy,
        }, copied ? h(IconCheck) : h(IconCopy)),
        disabled
          ? null
          : h('button', {
            className: 'srw-icon',
            type: 'button',
            title: t('rewind'),
            'aria-label': t('rewind'),
            onClick: onRewind,
          }, h(IconUndo)),
      )
    }

    function FileRow({ file, t }) {
      const label = file.action === 'delete' ? t('willDelete') : file.action === 'restore' ? t('willRestore') : file.action === 'modify' ? t('willModify') : t('blocked')
      return h('div', { className: 'srw-file' },
        h('span', { className: 'srw-file-name', title: file.path }, file.display || file.path),
        h('span', { className: `srw-tag${file.action === 'blocked' ? ' srw-warn' : ''}` }, label),
      )
    }

    function Panel({ sessionId, messageId, nodeKey, messageText, ctx, t, onClose }) {
      const [stage, setStage] = React.useState('loading')
      const [plan, setPlan] = React.useState(null)
      const [result, setResult] = React.useState(null)
      const [error, setError] = React.useState('')
      const [note, setNote] = React.useState('')

      React.useEffect(() => {
        let alive = true
        if (!messageId) {
          setError(t('noMessage'))
          setStage('error')
          return () => { alive = false }
        }
        api('preview', { sessionId, messageId, nodeKey, messageText }).then((response) => {
          if (!alive) return
          if (!response || !response.ok) {
            setError((response && response.message) || t('error'))
            setStage('error')
            return
          }
          setPlan(response)
          setStage('preview')
        }).catch((cause) => {
          if (!alive) return
          setError(String(cause))
          setStage('error')
        })
        return () => { alive = false }
      }, [sessionId, messageId, nodeKey, messageText])

      const run = (force) => {
        const target = plan && plan.messageId ? plan.messageId : messageId
        setError('')
        setStage('executing')
        api('execute', { sessionId, messageId: target, nodeKey, messageText, force: force === true }).then(async (response) => {
          if (!response || !response.ok) {
            setError((response && response.message) || t('error'))
            if (response && response.code === 'CONFLICT' && Array.isArray(response.conflicts)) {
              setPlan((previous) => ({ ...previous, conflicts: response.conflicts }))
            }
            setStage('preview')
            return
          }
          let childId = null
          if (typeof response.cutSeq === 'number') {
            try {
              const sessions = serviceOf(ctx, 'sessions')
              if (sessions && typeof sessions.fork === 'function') {
                childId = await sessions.fork({ sessionId, atSeq: response.cutSeq })
              }
            } catch (cause) {
              setNote(`${t('forkFailed')}${String(cause)}`)
            }
          }
          if (childId) {
            try {
              const workspace = ctx.get('uiWorkspace')
              if (workspace && typeof workspace.openSession === 'function') workspace.openSession(childId)
            } catch {
              // 打开失败不影响撤回结果
            }
          }
          setResult({ ...response, childId })
          setStage('done')
        }).catch((cause) => {
          setError(String(cause))
          setStage('preview')
        })
      }

      const conflicts = plan && Array.isArray(plan.conflicts) ? plan.conflicts : []
      const pending = plan ? (plan.files || []).filter((file) => file.action === 'modify' || file.action === 'restore' || file.action === 'delete') : []

      let body = null
      if (stage === 'loading' || stage === 'executing') {
        body = h('div', { className: 'srw-hint' }, stage === 'loading' ? t('loading') : t('executing'))
      } else if (stage === 'preview') {
        body = h('div', null,
          h('div', { className: 'srw-target' }, `${t('target')}${plan.text ? `：${plan.text}` : ''}`),
          h('div', { className: 'srw-hint' }, t('hint')),
          h('div', { className: 'srw-counts' },
            `${t('willModify')} ${plan.counts.modify} · ${t('willRestore')} ${plan.counts.restore} · ${t('willDelete')} ${plan.counts.delete}`),
          conflicts.length > 0 ? h('div', { className: 'srw-counts srw-warn' }, t('conflictTitle')) : null,
          (plan.files || []).filter((file) => file.action !== 'noop').map((file) => h(FileRow, { key: file.path, file, t })),
          plan.files && plan.files.length === 0 ? h('div', { className: 'srw-hint' }, t('nothing')) : null,
          error ? h('div', { className: 'srw-err' }, error) : null,
        )
      } else if (stage === 'done') {
        body = h('div', null,
          h('div', { className: 'srw-hint' }, `${t('done')} · ${t('doneFiles')} ${(result.files || []).length}`),
          result.cutSeq === null ? h('div', { className: 'srw-hint' }, t('doneNoFork')) : null,
          note ? h('div', { className: 'srw-err' }, note) : null,
        )
      } else {
        body = h('div', null, h('div', { className: 'srw-err' }, error || t('error')))
      }

      let footer = null
      if (stage === 'preview') {
        footer = h(React.Fragment, null,
          h('button', { className: 'srw-ghost', onClick: onClose }, t('cancel')),
          h('button', {
            className: 'srw-primary',
            disabled: plan === null || (pending.length === 0 && plan.cutSeq === null),
            onClick: () => run(conflicts.length > 0),
          }, conflicts.length > 0 ? t('force') : t('confirm')),
        )
      } else if (stage === 'done' || stage === 'error') {
        footer = h('button', { className: 'srw-primary', onClick: onClose }, t('close'))
      }

      return h('div', { className: 'srw-panel', role: 'dialog', 'aria-label': t('title') },
        h('div', { className: 'srw-head' },
          h('span', { className: 'srw-title' }, t('title')),
          h('button', { className: 'srw-x', onClick: onClose, 'aria-label': t('close') }, '×'),
        ),
        h('div', { className: 'srw-body' }, body),
        footer === null ? null : h('div', { className: 'srw-foot' }, footer),
      )
    }

    /**
     * 0.3.x 的 conversation.chat.user-actions 列表项：
     * 宿主把它渲染在复制按钮旁边（MessageIconActions 的 extraActions），
     * 按钮只在整行悬停时随操作区显现。
     */
    function RewindAction(props) {
      const t = props.t
      const ctx = props.ctx
      const messageId = typeof props.messageId === 'string' ? props.messageId : ''
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const [open, setOpen] = React.useState(false)
      return h(React.Fragment, null,
        h('button', {
          className: 'srw-icon',
          type: 'button',
          title: t('rewind'),
          'aria-label': t('rewind'),
          disabled: messageId === '',
          onClick: () => setOpen(true),
        }, h(IconUndo)),
        open ? h(Portal, null, h(Panel, {
          sessionId,
          messageId,
          nodeKey: '',
          messageText: '',
          ctx,
          t,
          onClose: () => setOpen(false),
        })) : null,
      )
    }

    /** 用户消息行的影子渲染：内容交给宿主，操作行是我们自己的。 */
    function UserNodeView(props) {
      const node = props.node
      const data = node && node.data ? node.data : {}
      const messageId = String((data && data.messageId) || (node ? (node.id || node.key || '') : ''))
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const [open, setOpen] = React.useState(false)

      const parts = React.useMemo(() => contentParts(data.content), [data.content])
      const prepared = React.useMemo(() => ({
        text: parts.text,
        attachments: parts.attachments,
        extraBlocks: parts.rest,
        ...(data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels }),
      }), [parts, data.referenceLabels])
      const facts = React.useMemo(() => ({}), [])

      const content = typeof props.renderFactorySlot === 'function'
        ? props.renderFactorySlot('conversation.chat.user.content', {
          content: prepared,
          loadImage: props.loadImage,
          facts,
          interactive: true,
        })
        : null
      const before = typeof props.renderSlotChain === 'function'
        ? props.renderSlotChain('conversation.chat.user.before', { source: data.source, kind: node ? node.kind : 'user' }, { fallback: null })
        : null

      return h(React.Fragment, null,
        h('div', { className: 'srw-userRow' },
          before,
          content,
          h(ActionsRow, {
            text: parts.text,
            time: data.time,
            t: props.t,
            disabled: messageId === '',
            onRewind: () => setOpen(true),
          }),
        ),
        open ? h(Panel, {
          sessionId,
          messageId,
          nodeKey: node ? String(node.key || '') : '',
          messageText: parts.text,
          ctx: props.ctx,
          t: props.t,
          onClose: () => setOpen(false),
        }) : null,
      )
    }

    function nextShadowPriority(entries, key) {
      let priority = -1
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || !entry.options || entry.options.key !== key) continue
        const value = entry.options.priority
        const occupied = typeof value === 'number' && Number.isFinite(value) ? value : 0
        if (occupied <= priority) priority = occupied - 1
      }
      return priority
    }

    function injectStyleTag() {
      try {
        if (typeof document === 'undefined') return
        if (document.querySelector(`style[data-plugin="${NS}"]`) !== null) return
        const tag = document.createElement('style')
        tag.dataset.plugin = NS
        tag.textContent = CSS
        document.head.appendChild(tag)
      } catch {
        // 样式注入失败不影响功能
      }
    }

    function apply(ctx) {
      let t = (key) => key
      try {
        t = makeT(ctx)
      } catch {
        // 退回 key 本身
      }

      try {
        const styles = typeof ctx.get === 'function' ? ctx.get('styles') : undefined
        if (styles && typeof styles.insert === 'function') styles.insert(CSS)
        else injectStyleTag()
      } catch {
        injectStyleTag()
      }

      // 0.3.x 才有 conversation.chat.user-actions（0.2.x 该槽未声明，inject 不会触发）
      const hasActionsSlot = () => {
        try {
          return typeof ctx.slots.spec === 'function' && ctx.slots.spec('conversation.chat.user-actions') !== undefined
        } catch {
          return false
        }
      }

      let releaseUserShadow = null
      const locale = serviceOf(ctx, 'locale')
      const useLocale = locale && typeof locale.register === 'function'

      // 0.2.x：影子接管 conversation.chat.node / key=user 整行；
      // 0.3.x：user 改由 user-actions 槽挂按钮，不再影子接管；但 steering 节点没有
      // 对应的 action 槽，0.3.x 继续用影子保住撤回入口。
      // 不声明 inject：避免和槽的 kit 属性重名（renderer 会对重名直接抛 AssemblyError）。
      // 会话 id 缺失也没关系——Host 会用 messageId 反查会话。
      try {
        const options = { name: 'conversation.chat.node' }
        if (useLocale) options.locale = NS
        ctx.slots.inject('conversation.chat.node', () => {
          const disposers = []
          const makeShadow = (key) => {
            const priority = nextShadowPriority(ctx.slots.entries('conversation.chat.node'), key)
            // 自带翻译函数：影子节点里换成我们自己的词典，避免命中宿主 ui-chat 的 key
            const dispose = ctx.slots.register({ ...options, key, priority }, (props) => h(UserNodeView, { ...props, ctx, t }))
            let disposed = false
            const release = () => {
              if (disposed) return
              disposed = true
              dispose()
            }
            disposers.push(release)
            return release
          }
          // steering 始终走影子（两个版本都没有为它提供 action 槽）
          makeShadow('steering')
          if (!hasActionsSlot()) {
            const release = makeShadow('user')
            releaseUserShadow = release
          }
          return () => {
            releaseUserShadow = null
            for (const release of disposers) {
              try {
                release()
              } catch {
                // 忽略
              }
            }
          }
        })
      } catch (error) {
        console.warn('[simplerewind] message row registration failed:', error)
      }

      // 0.3.x 路径：注册到专门的用户消息动作槽（list）。入口只在它真的被声明时生效。
      try {
        const actionOptions = { name: 'conversation.chat.user-actions', id: 'simplerewind', order: 30 }
        if (useLocale) actionOptions.locale = NS
        ctx.slots.inject('conversation.chat.user-actions', () => {
          // 槽出现说明是 0.3.x：卸掉 user 的影子（保留 steering 影子），避免重复按钮
          if (releaseUserShadow) {
            const release = releaseUserShadow
            releaseUserShadow = null
            try {
              release()
            } catch {
              // 忽略
            }
          }
          return ctx.slots.register(actionOptions, (props) => h(RewindAction, { ...props, ctx, t }))
        })
      } catch (error) {
        console.warn('[simplerewind] user-actions registration failed:', error)
      }
    }

    return { inject: ['slots'], apply }
  },
})
