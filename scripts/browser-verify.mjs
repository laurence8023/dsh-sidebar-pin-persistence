// Contract verification in a real Chromium/Chrome browser engine, using a local
// test double of the installed sidebar state and real browser localStorage.
// It does not launch or modify the installed DSH app or touch any profile.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const KEY = 'dsh-sidebar-pin-persistence:unpinned'
const artifact = fs.readFileSync(path.join(root, 'client.js'), 'utf8')

const candidates = [
  process.env.DSH_TEST_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter(Boolean)
const browser = candidates.find(file => fs.existsSync(file))
if (browser === undefined) {
  console.log('SKIP: no Chromium-based browser found; set DSH_TEST_BROWSER to an executable path.')
  process.exit(0)
}

const pageHtml = `<!doctype html>
<meta charset="utf-8"><title>Sidebar pin persistence browser contract</title>
<main id="sidebar"><nav id="panels"></nav><section id="more"></section></main>
<script>
(() => {
  // The native state shape and semantics of @deepseek-ai/dsh-client-ui-sidebar 0.3.0-rc.5.
  const PANELS = [{ id: 'plugins', label: 'Plugins' }, { id: 'schedules', label: 'Automation tasks' },
    { id: 'dsh-market', label: 'Plugin market' }, { id: 'dsh-free-search', label: 'Free search' }];
  let ids = [];
  const listeners = new Set();
  const entryPins = Object.freeze({
    getSnapshot: () => [...ids],
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn) } },
  });
  function render() {
    for (const el of document.querySelectorAll('[data-id]')) el.remove();
    for (const p of PANELS) if (p.id === 'plugins' || !ids.includes(p.id)) {
      const row = document.createElement('p'); row.dataset.id = p.id; row.textContent = p.label;
      const b = document.createElement('button'); b.dataset.id = p.id; b.dataset.action = 'unpin';
      b.textContent = 'Unpin from left sidebar'; b.onclick = () => setPinned(p.id, false);
      row.append(' ', b); document.getElementById('panels').append(row);
    }
    for (const p of PANELS) if (p.id !== 'plugins' && ids.includes(p.id)) {
      const row = document.createElement('p'); row.dataset.id = p.id; row.textContent = p.label;
      const b = document.createElement('button'); b.dataset.id = p.id; b.dataset.action = 'pin';
      b.textContent = 'Pin to left sidebar'; b.onclick = () => setPinned(p.id, true);
      row.append(' ', b); document.getElementById('more').append(row);
    }
    document.body.dataset.ready = 'true';
  }
  function setPinned(id, pinned) {
    if (id === 'plugins' || pinned !== ids.includes(id)) return;
    ids = pinned ? ids.filter(entry => entry !== id) : [...ids, id];
    for (const fn of [...listeners]) fn();
    render();
  }
  let captured;
  window.__ModuleLoader__ = { load(def) { captured = def } };
  window.__startPlugin = () => {
    const plugin = captured.factory(() => { throw new Error('the artifact requested an undeclared module') });
    const nativeFace = (() => ({ setPinned, hooks: { entryPins } }))();
    // Root sidebar children, as registered by installed ui-sidebar 0.3.0-rc.5.
    const children = {
      'sidebar.brand.mark': { kind: 'single', scope: 'root' },
      'sidebar.brand.name': { kind: 'single', scope: 'root' },
      'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
      'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
      'sidebar.workspaces': { kind: 'single', scope: 'root' },
      'sidebar.settings': { kind: 'single', scope: 'root' },
      'sidebar.footer.action': { kind: 'list', scope: 'root' },
      'sidebar.session.action': { kind: 'hoc', scope: 'root' },
    };
    const entry = { module: '@deepseek-ai/dsh-client-ui-sidebar', registrant: 'ui-sidebar', options: {}, children, inject: () => nativeFace };
    const slots = {
      entriesOfSlot: key => key === 'sidebar' ? [entry] : [], entries: key => key === 'sidebar' ? [entry] : [],
      declarationEpoch: () => 1, subscribe: () => () => {}, onEntryError: () => () => {},
      inject(key, callback) { const cleanup = callback(); if (key !== 'sidebar' || typeof cleanup !== 'function') throw new Error('bad plugin registration'); return cleanup; },
    };
    plugin.apply({ slots });
    // A fresh tab / app start starts with the native in-memory model.
    for (const fn of [...listeners]) fn();
    render();
  };
  render();
})();
</script>
<script src="/client.js"></script>
<script>window.__startPlugin()</script>`

const server = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') { res.writeHead(204).end(); return }
  if (req.url === '/client.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); res.end(artifact); return }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(pageHtml)
})
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
const url = `http://127.0.0.1:${server.address().port}/`
const tempBase = process.env.DSH_PLUGIN_TEST_TMP ?? os.tmpdir()
const profileDir = fs.mkdtempSync(path.join(tempBase, 'dsh-sidebar-pin-persistence-chrome-'))
const portFile = path.join(profileDir, 'DevToolsActivePort')
let lastPortFile = ''

async function openWs(target) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target)
    const pending = new Map()
    const events = new Map()
    let seq = 0
    ws.addEventListener('error', () => reject(new Error('browser websocket failed')))
    ws.addEventListener('open', () => resolve({
      send(method, params = {}) {
        return new Promise((resolveSend, rejectSend) => {
          const id = ++seq
          pending.set(id, { resolveSend, rejectSend })
          ws.send(JSON.stringify({ id, method, params }))
        })
      },
      once(name) { return new Promise(resolveEvent => events.set(name, resolveEvent)) },
      close() { ws.close() },
    }))
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id !== undefined) {
        const waiter = pending.get(message.id); pending.delete(message.id)
        if (message.error) waiter.rejectSend(new Error(JSON.stringify(message.error)))
        else waiter.resolveSend(message.result)
      } else if (events.has(message.method)) {
        const resolveEvent = events.get(message.method); events.delete(message.method); resolveEvent(message.params)
      }
    })
    ws.addEventListener('close', () => { for (const waiter of pending.values()) waiter.rejectSend(new Error('websocket closed before response')) })
  })
}

async function launch() {
  const child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let stderr = ''
  let exited = false
  child.stderr.on('data', data => { if (stderr.length < 4000) stderr += data.toString() })
  const exit = new Promise(resolve => child.once('exit', () => { exited = true; resolve() }))
  let text
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (exited) throw new Error(`browser exited before debugging was ready: ${stderr}`)
    try { text = fs.readFileSync(portFile, 'utf8') } catch { text = '' }
    if (text !== lastPortFile && /^\d+\n\/devtools\/browser\//.test(text)) break
    await sleep(50)
  }
  if (!text || text === lastPortFile) { child.kill(); throw new Error(`no DevTools endpoint: ${stderr}`) }
  lastPortFile = text
  const [port, browserPath] = text.trim().split('\n')
  const browserWs = await openWs(`ws://127.0.0.1:${port}${browserPath}`)
  let page
  for (let attempt = 0; attempt < 80 && page === undefined; attempt++) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const target = list.find(item => item.type === 'page')
    if (target) page = target
    else await sleep(50)
  }
  if (page === undefined) { child.kill(); throw new Error('no page target') }
  const cdp = await openWs(page.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  return { child, exit, browserWs, cdp }
}

async function evaluate(cdp, expression) {
  const response = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails))
  return response.result.value
}

async function openApp(run) {
  const loaded = run.cdp.once('Page.loadEventFired')
  await run.cdp.send('Page.navigate', { url })
  await loaded
  await assert.doesNotReject(async () => {
    assert.equal(await evaluate(run.cdp, `document.readyState + ':' + document.body?.dataset.ready`), 'complete:true')
  })
}
async function shutdown(run) {
  run.cdp.close(); run.browserWs.close()
  await Promise.race([run.browserWs.send('Browser.close').catch(() => {}), sleep(1500)])
  await Promise.race([run.exit, sleep(5000)])
  if (run.child.exitCode === null) { run.child.kill(); await run.exit }
}

const state = `JSON.stringify({left:[...document.querySelectorAll('#panels [data-id]')].map(el=>el.dataset.id), more:[...document.querySelectorAll('#more [data-id]')].map(el=>el.dataset.id), stored:localStorage.getItem(${JSON.stringify(KEY)})})`
const snap = async run => JSON.parse(await evaluate(run.cdp, `JSON.stringify((()=>{const v=JSON.parse(${state});v.left=v.left.filter((x,i,a)=>a.indexOf(x)===i);v.more=v.more.filter((x,i,a)=>a.indexOf(x)===i);return v})())`))
const click = (run, action, id) => evaluate(run.cdp, `document.querySelector('[data-action="${action}"][data-id="${id}"]').click()`)

let current
let checks = 0
try {
  current = await launch(); await openApp(current)
  assert.deepEqual(await snap(current), { left: ['plugins', 'schedules', 'dsh-market', 'dsh-free-search'], more: [], stored: null })
  checks++
  await click(current, 'unpin', 'schedules')
  assert.deepEqual(await snap(current), { left: ['plugins', 'dsh-market', 'dsh-free-search'], more: ['schedules'], stored: '["schedules"]' })
  checks++
  await click(current, 'unpin', 'dsh-market')
  assert.deepEqual(await snap(current), { left: ['plugins', 'dsh-free-search'], more: ['schedules', 'dsh-market'], stored: '["schedules","dsh-market"]' })
  checks++
  // Force the target state as fresh as a new process before a real browser restart.
  await evaluate(current.cdp, `document.body.dataset.beforeRestart = JSON.stringify([...document.querySelectorAll('#panels [data-id]')].map(el=>el.dataset.id))`)
  await shutdown(current); current = undefined

  current = await launch(); await openApp(current)
  assert.deepEqual(await snap(current), { left: ['plugins', 'dsh-free-search'], more: ['schedules', 'dsh-market'], stored: '["schedules","dsh-market"]' })
  checks++
  await click(current, 'pin', 'schedules') // More menu re-pin, using the same native setter.
  assert.deepEqual(await snap(current), { left: ['plugins', 'schedules', 'dsh-free-search'], more: ['dsh-market'], stored: '["dsh-market"]' })
  checks++
  await shutdown(current); current = undefined

  current = await launch(); await openApp(current)
  assert.deepEqual(await snap(current), { left: ['plugins', 'schedules', 'dsh-free-search'], more: ['dsh-market'], stored: '["dsh-market"]' })
  checks++
  console.log(`ok - ${checks} browser checks passed in ${path.basename(browser)} (headless) against a sidebar test double, across real browser restarts.`)
} catch (error) {
  console.error('browser contract failed:', error)
  if (current) console.error('last snapshot:', await snap(current).catch(() => 'unavailable'))
  process.exitCode = 1
} finally {
  if (current) await shutdown(current)
  server.close()
  console.log(`Browser test profile: ${profileDir} (temporary; safe to remove when done).`)
}
