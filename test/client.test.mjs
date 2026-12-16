/**
 * 客户端模块的离线冒烟测试：不打浏览器，不验证真实 DOM，
 * 只验证模块注册、0.2.x 影子槽注册、0.3.x user-actions 槽注册与按钮渲染。
 * 运行：node test/client.test.mjs
 */
import assert from 'node:assert/strict'

let definition = null
globalThis.window = {
  __ModuleLoader__: {
    load(def) {
      definition = def
    },
  },
}
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  baseURI: 'http://127.0.0.1:50522/',
}
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true, writable: true })
globalThis.fetch = async () => ({ json: async () => ({ ok: true }) })

const Fragment = Symbol('Fragment')
const React = {
  Fragment,
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
  useMemo: (factory) => factory(),
  useCallback: (fn) => fn,
}

await import('../client.js')
assert.ok(definition !== null, '应当通过 __ModuleLoader__ 注册模块')
assert.equal(definition.id, 'dsh-simplerewind')

const module = definition.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})
assert.deepEqual(module.inject, ['slots'])

/** 模拟宿主槽服务：declared 集合控制哪些槽已声明、inject 只对已声明槽触发。 */
function makeCtx(declared) {
  const slotsDeclared = new Set(declared)
  const registeredList = []
  const watchers = new Map()
  const hostEntries = [{ options: { name: 'conversation.chat.node', key: 'user' } }]
  const ctx = {
    slots: {
      spec(name) {
        return slotsDeclared.has(name) ? { kind: 'keyed' } : undefined
      },
      inject(name, callback) {
        watchers.set(name, callback)
        if (slotsDeclared.has(name)) callback()
      },
      entries: () => hostEntries,
      register(options, component) {
        const record = { options, component, disposed: false }
        registeredList.push(record)
        return () => {
          record.disposed = true
        }
      },
    },
    get: () => undefined,
  }
  return { ctx, registeredList, declare: (name) => { slotsDeclared.add(name); const cb = watchers.get(name); if (cb) cb() } }
}

const t = (key) => key

// ===== 场景一：0.2.x（只有 conversation.chat.node，没有 user-actions 槽）=====
{
  const { ctx, registeredList } = makeCtx(['conversation.chat.node'])
  module.apply(ctx)
  const nodeEntries = registeredList.filter((entry) => entry.options.name === 'conversation.chat.node')
  const nodeEntry = nodeEntries.find((entry) => entry.options.key === 'user')
  assert.ok(nodeEntry, '0.2.x 应当注册到消息节点槽的 user key')
  assert.ok(nodeEntries.some((entry) => entry.options.key === 'steering'), 'steering 也应有撤回入口')
  assert.equal(nodeEntry.options.priority, -1, '影子条目优先级要低于宿主默认条目')
  assert.ok(!registeredList.some((entry) => entry.options.name === 'conversation.chat.user-actions'), '0.2.x 不应注册 user-actions')

  const contentMarker = { marker: 'host-content' }
  const props = {
    node: {
      id: 'msg-1',
      kind: 'user',
      data: { messageId: 'msg-1', time: 1795767887012, source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] },
    },
    sessionId: 'session-1',
    t,
    loadImage: () => null,
    renderFactorySlot: (name, input) => {
      assert.equal(name, 'conversation.chat.user.content')
      assert.equal(input.content.text, '你好', '应当把文本块拼成 content.text')
      assert.equal(input.interactive, true)
      return contentMarker
    },
    renderSlotChain: () => null,
  }

  const wrapper = nodeEntry.component({ ...props, ctx })
  assert.equal(typeof wrapper.type, 'function', '注册的组件是 UserNodeView 包装')
  const outer = wrapper.type(wrapper.props)
  assert.equal(outer.type, Fragment, '外层是 Fragment：消息行 + 可能的面板')

  const row = outer.children[0]
  assert.equal(row.type, 'div')
  assert.equal(row.props.className, 'srw-userRow')
  assert.equal(row.children[0], null, 'user.before 为空')
  assert.equal(row.children[1], contentMarker, '内容由宿主 factory 渲染')

  const actions = row.children[2]
  assert.equal(typeof actions.type, 'function', '操作行是组件')
  const rendered = actions.type({ ...actions.props, ctx })
  assert.equal(rendered.props.className, 'srw-actions')
  const buttons = rendered.children.filter((child) => child !== null && child.type === 'button')
  assert.equal(buttons.length, 2, '复制 + 撤回两个图标按钮')
  assert.equal(buttons[0].props.title, '复制')
  assert.equal(buttons[1].props.title, '撤回')

  // 拿不到 messageId 时保留消息行，只是不显示撤回按钮（不能整行消失）
  const noIdWrapper = nodeEntry.component({ ...props, node: { ...props.node, id: '', data: { ...props.node.data, messageId: '' } }, ctx })
  const noId = noIdWrapper.type(noIdWrapper.props)
  const noIdRow = noId.children[0]
  const noIdActions = noIdRow.children[2].type({ ...noIdRow.children[2].props, ctx })
  const noIdButtons = noIdActions.children.filter((child) => child !== null && child.type === 'button')
  assert.equal(noIdButtons.length, 1, '没有 messageId 时只剩复制按钮')
  assert.equal(noIdButtons[0].props.title, '复制')

  // sessionId 缺失不影响撤回按钮：Host 会用 messageId 反查会话
  const noSessionWrapper = nodeEntry.component({ ...props, sessionId: '', ctx })
  const noSession = noSessionWrapper.type(noSessionWrapper.props)
  const noSessionActions = noSession.children[0].children[2].type({ ...noSession.children[0].children[2].props, ctx })
  const noSessionButtons = noSessionActions.children.filter((child) => child !== null && child.type === 'button')
  assert.equal(noSessionButtons.length, 2, 'sessionId 缺失时仍应显示撤回按钮')
}

// ===== 场景二：0.3.x（两个槽都已声明）=====
{
  const { ctx, registeredList } = makeCtx(['conversation.chat.node', 'conversation.chat.user-actions'])
  module.apply(ctx)
  const nodeEntries = registeredList.filter((entry) => entry.options.name === 'conversation.chat.node')
  assert.ok(!nodeEntries.some((entry) => entry.options.key === 'user'), '0.3.x 不应再影子接管 user key')
  assert.ok(nodeEntries.some((entry) => entry.options.key === 'steering'), '0.3.x 的 steering 仍由影子提供入口')
  const actionEntry = registeredList.find((entry) => entry.options.name === 'conversation.chat.user-actions')
  assert.ok(actionEntry, '0.3.x 应当注册到 user-actions 列表槽')
  assert.equal(actionEntry.options.id, 'simplerewind')
  assert.equal(actionEntry.options.order, 30)

  const wrapper = actionEntry.component({ messageId: 'msg-1', sessionId: 'session-1', ctx, t })
  assert.equal(typeof wrapper.type, 'function', '注册的组件是 RewindAction 包装')
  const rendered = wrapper.type(wrapper.props)
  assert.equal(rendered.type, Fragment)
  const button = rendered.children[0]
  assert.equal(button.type, 'button')
  assert.equal(button.props.className, 'srw-icon')
  assert.equal(button.props.title, '撤回')
  assert.equal(button.props.disabled, false)
  assert.equal(typeof button.props.onClick, 'function')

  const emptyWrapper = actionEntry.component({ messageId: '', sessionId: 'session-1', ctx, t })
  const emptyRendered = emptyWrapper.type(emptyWrapper.props)
  assert.equal(emptyRendered.children[0].props.disabled, true, '没有 messageId 时按钮禁用')
}

// ===== 场景三：过渡（先只有 node 槽，之后 user-actions 槽出现，影子要被卸掉）=====
{
  const { ctx, registeredList, declare } = makeCtx(['conversation.chat.node'])
  module.apply(ctx)
  const nodeEntries = registeredList.filter((entry) => entry.options.name === 'conversation.chat.node')
  const userShadow = nodeEntries.find((entry) => entry.options.key === 'user')
  const steeringShadow = nodeEntries.find((entry) => entry.options.key === 'steering')
  assert.ok(userShadow && steeringShadow, '先按 0.2.x 路径注册 user 与 steering 影子')
  assert.equal(userShadow.disposed, false)
  declare('conversation.chat.user-actions')
  assert.equal(userShadow.disposed, true, 'user-actions 槽出现后 user 影子应被释放')
  assert.equal(steeringShadow.disposed, false, 'steering 影子保留')
  assert.ok(registeredList.some((entry) => entry.options.name === 'conversation.chat.user-actions'), '随后注册 user-actions')
}

console.log('客户端冒烟测试通过：0.2.x 影子路径、0.3.x user-actions 路径、过渡释放都正常')
