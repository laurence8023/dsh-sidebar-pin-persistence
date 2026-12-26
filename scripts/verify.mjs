// Offline contract tests for the browser artifact. No DSH installation is modified.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')
const manifest = JSON.parse(read('package.json'))
const NAME = manifest.name
const OWNER = '@deepseek-ai/dsh-client-ui-sidebar'
const KEY = 'dsh-sidebar-pin-persistence:unpinned'
// Exact child-slot declaration captured from installed
// @deepseek-ai/dsh-client-ui-sidebar@0.3.0-rc.5: src/client/index.ts and lib/client.js.
// The nested panel icon/row factories declare sidebar.panellist separately.
const sidebarChildren = {
  'sidebar.brand.mark': { kind: 'single', scope: 'root' },
  'sidebar.brand.name': { kind: 'single', scope: 'root' },
  'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
  'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
  'sidebar.workspaces': { kind: 'single', scope: 'root' },
  'sidebar.settings': { kind: 'single', scope: 'root' },
  'sidebar.footer.action': { kind: 'list', scope: 'root' },
  'sidebar.session.action': { kind: 'hoc', scope: 'root' },
}

function Storage(initial) {
  const data = new Map(initial === undefined ? [] : Object.entries({ [KEY]: initial }))
  return {
    data,
    failGet: false,
    failSet: false,
    getItem(key) {
      if (this.failGet) throw new Error('storage read denied')
      return data.has(key) ? data.get(key) : null
    },
    setItem(key, value) {
      if (this.failSet) throw new Error('storage write denied')
      data.set(key, String(value))
    },
    saved() { return data.has(KEY) ? data.get(KEY) : null },
  }
}

// The shape and effects of ui-sidebar's panel-pins.ts. unsubscribed delivery
// covers a batched notifier; sync delivery is the harder replay timing case.
function PinRoom(notify = 'sync') {
  const model = {
    ids: [],
    listeners: new Set(),
    face: undefined,
    notify,
    setPinned(id, pinned) {
      if (id === 'plugins' || pinned !== model.ids.includes(id)) return
      model.ids = pinned ? model.ids.filter(entry => entry !== id) : [...model.ids, id]
      if (model.notify === 'sync') for (const listener of [...model.listeners]) listener()
      else queueMicrotask(() => { for (const listener of [...model.listeners]) listener() })
    },
  }
  model.face = () => ({
    setPinned: model.setPinned,
    hooks: {
      entryPins: {
        getSnapshot: () => [...model.ids],
        subscribe(fn) { model.listeners.add(fn); return () => { model.listeners.delete(fn) } },
      },
    },
  })
  return model
}

function Harness(options = {}) {
  const room = options.room ?? PinRoom()
  const storage = Object.hasOwn(options, 'storage') ? options.storage : Storage()
  const host = {
    room,
    storage,
    warnings: [],
    entries: new Map(),
    declared: new Set(),
    epoch: new Map(),
    stops: [],
    abdicated: new WeakSet(),
    entryListeners: new Map(),
    injectors: [],
    declaredListeners: [],
    errorListeners: new Set(),
    notices: [],
  }
  const changed = (key) => {
    for (const fn of [...(host.entryListeners.get(key) ?? [])]) fn()
    for (const fn of [...host.errorListeners]) fn(key)
  }
  const slots = {
    entries: key => [...(host.entries.get(key) ?? [])],
    entriesOfSlot: key => [...(host.entries.get(key) ?? [])].filter(entry => !host.abdicated.has(entry)),
    declarationEpoch: key => host.epoch.get(key) ?? 0,
    subscribe(key, fn) {
      const listeners = host.entryListeners.get(key) ?? new Set()
      listeners.add(fn); host.entryListeners.set(key, listeners)
      return () => { listeners.delete(fn) }
    },
    onEntryError(fn) { host.errorListeners.add(fn); return () => { host.errorListeners.delete(fn) } },
    inject(key, callback) {
      const record = { key, callback, cleanup: undefined, active: true }
      const reconcile = () => {
        if (!record.active) return
        if (record.cleanup !== undefined) {
          const release = record.cleanup
          record.cleanup = undefined
          try { release() } catch (error) { host.cleanupErrors.push(error) }
        }
        if (!host.declared.has(key)) return
        const result = callback()
        if (typeof result === 'function') record.cleanup = result
        else if (result !== undefined) { const list = [...result]; record.cleanup = () => { for (const fn of list.reverse()) fn() } }
      }
      record.reconcile = reconcile
      host.injectors.push(record)
      host.stops.push(() => {
        record.active = false
        const release = record.cleanup
        record.cleanup = undefined
        if (release === undefined) return
        try { release() } catch (error) { host.cleanupErrors.push(error) }
      })
      reconcile()
      return () => { record.active = false; reconcile() }
    },
  }
  host.slots = slots
  host.declare = (key, present) => {
    if (present) { if (host.declared.has(key)) return; host.declared.add(key) }
    else { if (!host.declared.has(key)) return; host.declared.delete(key) }
    host.epoch.set(key, (host.epoch.get(key) ?? 0) + 1)
    for (const record of [...host.injectors]) if (record.key === key) record.reconcile()
  }
  host.sidebarEntry = (face = host.room.face) => ({
    module: OWNER, registrant: 'ui-sidebar', options: {}, children: sidebarChildren, inject: face,
  })
  host.setSidebar = (entry = host.sidebarEntry()) => {
    host.entries.set('sidebar', entry === undefined ? [] : [entry])
    changed('sidebar')
    return entry
  }
  host.abdicate = (entry) => {
    host.abdicated.add(entry)
    for (const fn of [...host.errorListeners]) fn('sidebar', entry, new Error('mock crash'), { abdicated: true })
  }
  host.start = () => {
    if (host.started) throw new Error('already started')
    host.started = true
    if (!host.entries.has('sidebar')) host.entries.set('sidebar', [host.sidebarEntry()])
    if (!host.declared.has('sidebar')) host.declare('sidebar', true)
    const warnings = []
    host.cleanupErrors = []
    host.started = true
    if (!host.entries.has('sidebar')) host.entries.set('sidebar', [host.sidebarEntry()])
    if (!host.declared.has('sidebar')) host.declare('sidebar', true)
    let captured
    vm.runInNewContext(read('client.js'), {
      window: { __ModuleLoader__: { load(def) { captured = def } } },
      console: { warn(...args) { warnings.push(args) } },
      localStorage: host.storage,
      queueMicrotask,
    }, { filename: 'client.js' })
    assert.equal(captured.id, NAME)
    const plugin = captured.factory(() => { throw new Error('the artifact must not import undeclared modules') })
    assert.deepEqual(Array.from(plugin.inject), ['slots'])
    assert.equal(typeof plugin.apply, 'function')
    plugin.apply({ slots })
    host.warnings = warnings
  }
  host.stop = () => {
    host.started = false
    // Closing the plugin fiber releases the registrations, like Cordis dispose.
    for (const fn of [...host.stops]) fn()
    assert.deepEqual(host.cleanupErrors, [], 'mock cleanup must not throw')
    host.cleanupErrors = []
    host.stops = []
    host.injectors = []
  }
  host.savedIds = () => { const raw = storage.saved(); return raw === null ? null : JSON.parse(raw) }
  return host
}

const tests = []
const test = (name, fn) => tests.push([name, fn])

test('manifest metadata and artifact format match the installed client contract', () => {
  assert.equal(manifest.name, NAME)
  assert.equal(manifest.version, '0.1.1')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.dsh.client.immediately, true)
  assert.deepEqual(manifest.dsh.client.inject, [])
  assert.equal(manifest.engines, undefined, 'must not declare a host version requirement')
  assert.equal(manifest.exports['./client'], './client.js')
  assert.ok(read('cordis.patch.yml').includes(`name: ${NAME}`))
  assert.ok(fs.statSync(path.join(root, manifest.exports['./icon'])).size > 0)
  for (const locale of ['en', 'zh']) {
    const messages = JSON.parse(read(`locale/${locale}.json`)).meta
    assert.ok(messages.title.length > 0 && messages.description.length > 0)
  }
})

test('no saved choice follows the native default and does not claim Plugins', () => {
  const h = Harness()
  h.start()
  assert.deepEqual(h.room.ids, [])
  assert.equal(h.storage.saved(), null)
  h.room.setPinned('plugins', false)
  assert.deepEqual(h.room.ids, [])
  assert.equal(h.storage.saved(), null)
})

test('unpin persists; restart replays it; More re-pin persists and survives another restart', async () => {
  const storage = Storage()
  const first = Harness({ storage }); first.start()
  first.room.setPinned('dsh-market', false) // another plugin's panel uses the same state
  first.room.setPinned('schedules', false)
  assert.deepEqual(first.savedIds(), ['dsh-market', 'schedules'])
  first.stop()

  const second = Harness({ storage, room: PinRoom('async') }); second.start()
  assert.deepEqual(second.room.ids, ['dsh-market', 'schedules'])
  assert.deepEqual(second.savedIds(), ['dsh-market', 'schedules'])
  second.room.setPinned('schedules', true) // The More menu passes through this same native setter.
  await Promise.resolve()
  assert.deepEqual(second.savedIds(), ['dsh-market'])
  second.stop()

  const third = Harness({ storage }); third.start()
  assert.deepEqual(third.room.ids, ['dsh-market'])
  third.stop()
})

test('replayed values on a native room that already contains them do not rewrite storage', () => {
  const writes = []
  const storage = Storage('["schedules"]')
  const original = storage.setItem
  storage.setItem = (key, value) => { writes.push([key, value]); original.call(storage, key, value) }
  const h = Harness({ storage, room: PinRoom('async') })
  h.room.ids = ['schedules']
  h.start()
  assert.deepEqual(h.room.ids, ['schedules'])
  return Promise.resolve().then(() => assert.deepEqual(writes, []))
})

test('malformed or legacy-shaped values are ignored and later user actions heal the slot', () => {
  for (const raw of ['not-json', '{}', '"schedules"', '["plugins"]', '["schedules",3]', '[""]']) {
    const storage = Storage(raw)
    const h = Harness({ storage }); h.start()
    assert.deepEqual(h.room.ids, [], raw)
    assert.equal(h.storage.saved(), raw)
    assert.ok(h.warnings.length > 0, `a rejected saved value should be reported: ${raw}`)
    h.room.setPinned('schedules', false)
    assert.deepEqual(h.savedIds(), ['schedules'])
    h.stop()
  }
})

test('unavailable storage or failed writes never break native controls', () => {
  let h = Harness({ storage: undefined }); h.start()
  h.room.setPinned('schedules', false)
  assert.deepEqual(h.room.ids, ['schedules'])
  assert.ok(h.warnings.length > 0); h.stop()

  const storage = Storage()
  storage.failGet = true; storage.failSet = true
  h = Harness({ storage }); h.start()
  h.room.setPinned('schedules', false)
  assert.deepEqual(h.room.ids, ['schedules'])
  h.stop()
})

test('missing or changed native interface fails closed, leaving memory untouched', () => {
  for (const face of [() => undefined, () => ({ setPinned() {} }), () => ({ hooks: {}, setPinned() {} })]) {
    const storage = Storage('["schedules"]')
    const h = Harness({ storage })
    h.setSidebar(h.sidebarEntry(face))
    h.declare('sidebar', true)
    h.start()
    assert.deepEqual(h.room.ids, [])
    assert.equal(h.storage.saved(), '["schedules"]')
    assert.ok(h.warnings.length > 0)
    h.room.setPinned('schedules', false) // native still works, just without persistence
    assert.equal(h.storage.saved(), '["schedules"]')
    h.stop()
  }
})

test('does not mistake the nested icon-factory children for the real sidebar entry', () => {
  const storage = Storage('["schedules"]')
  const h = Harness({ storage })
  const entry = h.sidebarEntry()
  entry.children = { 'sidebar.panellist': { kind: 'list', scope: 'root' } }
  h.setSidebar(entry)
  h.start()
  assert.equal(h.room.ids.length, 0)
  assert.equal(h.storage.saved(), '["schedules"]')
  h.room.setPinned('schedules', false)
  assert.equal(h.storage.saved(), '["schedules"]')
  h.stop()
})

test('dispose unsubscribes without erasing saved choices', () => {
  const storage = Storage()
  const h = Harness({ storage }); h.start()
  h.room.setPinned('schedules', false)
  h.stop()
  assert.equal(h.room.listeners.size, 0)
  h.room.setPinned('dsh-market', false)
  assert.deepEqual(h.savedIds(), ['schedules'])
})

test('sidebar replacement, declaration collapse and abdication rebind to the new instance', () => {
  const storage = Storage()
  const h = Harness({ storage }); h.start()
  h.room.setPinned('schedules', false)
  const firstRoom = h.room
  assert.equal(firstRoom.listeners.size, 1)

  // A new room gets a fresh in-memory store, like a plugin reload / app start.
  const secondRoom = PinRoom()
  const replacement = h.setSidebar(h.sidebarEntry(secondRoom.face))
  assert.deepEqual(secondRoom.ids, ['schedules'])
  assert.equal(firstRoom.listeners.size, 0)
  assert.equal(secondRoom.listeners.size, 1)
  secondRoom.setPinned('dsh-market', false)
  assert.deepEqual(h.savedIds(), ['schedules', 'dsh-market'])
  firstRoom.setPinned('dsh-free-search', false)
  assert.deepEqual(h.savedIds(), ['schedules', 'dsh-market'])

  // An in-place suspension hides the winner without unregistering its entry.
  h.abdicate(replacement)
  assert.equal(secondRoom.listeners.size, 0)
  const thirdRoom = PinRoom()
  h.setSidebar(h.sidebarEntry(thirdRoom.face))
  assert.deepEqual(thirdRoom.ids, ['schedules', 'dsh-market'])

  // Collapse/redeclare runs the declaration-aware callback again.
  h.declare('sidebar', false)
  assert.equal(thirdRoom.listeners.size, 0)
  h.declare('sidebar', true)
  assert.equal(thirdRoom.listeners.size, 1)
  h.stop()
  assert.equal(thirdRoom.listeners.size, 0)
})

test('synchronous and batched notifications yield one persisted value', async () => {
  for (const notify of ['sync', 'microtask']) {
    const storage = Storage()
    const h = Harness({ storage, room: PinRoom(notify) }); h.start()
    h.room.setPinned('schedules', false)
    h.room.setPinned('dsh-market', false)
    h.room.setPinned('schedules', true)
    await Promise.resolve(); await Promise.resolve()
    assert.deepEqual(h.savedIds(), ['dsh-market'])
    h.stop()
  }
})

let failed = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok - ${name}`) }
  catch (error) { failed++; console.error(`not ok - ${name}\n`, error) }
}
if (failed > 0) { console.error(`${failed} of ${tests.length} failed`); process.exitCode = 1 }
else console.log(`${tests.length} offline checks passed; this does not replace a live DSH restart test.`)
