import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

export const AT = Date.parse('2026-10-28T17:00:00+08:00')
export const SID = 'test-session'
export const MODEL = 'deepseek-flash'
export const tokens = (miss = 0, out = 0) => ({ miss, hit: 0, write: 0, out })
export const event = (type, time = AT, data = {}) => ({ type, time, data })
export const message = (miss, { turn = 1, step = 1, at = AT, out = 0 } = {}) =>
  event('assistant/message', at, { turn, step, usage: { inputTokens: miss, outputTokens: out } })
export const end = ({ turn = 1, step = 1, at = AT + 1 } = {}) => event('step/end', at, { turn, step })
export const header = (model = MODEL) => event('request/context', AT - 10, { model, provider: 'test' })
export const plain = (value) => JSON.parse(JSON.stringify(value))
export function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
export async function drain() {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

// The production sources execute unchanged apart from their static ESM syntax.
// All host IO dependencies are capability stubs: no disk ledger, actual timer,
// credential, persistence backend, or network can be reached from this VM.
export function billingHarness({ ledger = null, persistence = null, account = null, credentials = null } = {}) {
  const ledgerFile = '/memory/billing-ledger.json'
  const memory = new Map(ledger ? [[ledgerFile, JSON.stringify(ledger)]] : [])
  const writes = []
  const timers = new Map()
  const logs = []
  let timerId = 0, networkCalls = 0
  const assertLedgerPath = (file) => {
    if (file !== ledgerFile && file !== ledgerFile + '.tmp') throw new Error('Unexpected ledger IO: ' + file)
  }
  const fsStub = {
    readFileSync(file) {
      assertLedgerPath(file)
      if (!memory.has(file)) throw Object.assign(new Error('missing memory file'), { code: 'ENOENT' })
      return memory.get(file)
    },
    mkdirSync(dir) {
      if (dir !== path.dirname(ledgerFile)) throw new Error('Unexpected mkdir: ' + dir)
    },
    writeFileSync(file, text) { assertLedgerPath(file); memory.set(file, text); writes.push(JSON.parse(text)) },
    renameSync(from, to) {
      assertLedgerPath(from); assertLedgerPath(to)
      memory.set(to, memory.get(from)); memory.delete(from)
    },
  }
  const context = vm.createContext({
    process: { env: { DSH_MLS_BILLING_LEDGER: ledgerFile } },
    Buffer, URL, AbortController,
    Date: class extends Date { static now() { return AT + 5000 } },
    setTimeout(callback, ms) {
      const timer = { id: ++timerId, unref() {} }
      timers.set(timer, { callback, ms })
      return timer
    },
    clearTimeout(timer) { timers.delete(timer) },
    fetch() { networkCalls++; throw new Error('Real network is forbidden in billing tests') },
    console: { log() {}, warn() {}, error() {} },
  })
  const cache = new Map()
  const directory = fileURLToPath(new URL('../billing/', import.meta.url))
  const load = (specifier, parent = directory) => {
    if (specifier === 'node:fs') return fsStub
    if (specifier === 'node:os') return { homedir: () => '/memory/home' }
    if (specifier === 'node:path') return path
    if (specifier.startsWith('node:')) throw new Error('Unexpected builtin: ' + specifier)
    const file = path.resolve(parent, specifier)
    if (!file.startsWith(directory)) throw new Error('Unexpected module: ' + file)
    if (cache.has(file)) return cache.get(file)
    // This is the only real fs read, constrained to the repository billing code.
    let source = fs.readFileSync(file, 'utf8')
    const exports = []
    source = source.replace(/^import\s+([\s\S]*?)\s+from\s+(['"])(.*?)\2\s*\r?\n/gmu,
      (_, binding, quote, dependency) => `const ${binding.trim()} = __load(${JSON.stringify(dependency)})\n`)
    source = source.replace(/export\s+(const|function|async\s+function)\s+(\w+)/gu, (_, kind, name) => {
      exports.push(name)
      return `${kind} ${name}`
    })
    const factory = new vm.Script(`(function(__load) {\n${source}\nreturn { ${exports.join(',')} };\n})`, { filename: file }).runInContext(context)
    const result = factory((dependency) => load(dependency, path.dirname(file)))
    cache.set(file, result)
    return result
  }
  const listeners = new Map(), effects = [], roots = new Map()
  let route = null
  const ctx = {
    get(name) {
      if (name === 'sessionPersistence') return persistence
      if (name === 'deepseekAccount') return account
      if (name === 'credentials') return credentials
      return null
    },
    on(name, fn) {
      const list = listeners.get(name) || new Set()
      listeners.set(name, list); list.add(fn)
      return () => list.delete(fn)
    },
    webServer: { register(value) { route = value.handler; return () => {} } },
  }
  const root = {
    effect(fn) { effects.push(fn()) },
    inject(names, fn) { fn(ctx) },
    on(name, fn) { roots.set(name, fn); return () => roots.delete(name) },
  }
  const host = load('./host.mjs').applyBilling(root, { log: (level, text) => logs.push({ level, text }) })
  const request = async (sub = '/state', headers = { host: '127.0.0.1' }) => {
    const result = { status: null, body: null }
    await route({ url: '/dsh-mls-billing' + sub, method: 'GET', headers }, {
      writeHead(status) { result.status = status },
      end(text) { result.body = JSON.parse(text) },
    })
    return result
  }
  return {
    ...host, request, writes, timers, logs,
    get networkCalls() { return networkCalls },
    get ledger() { return memory.has(ledgerFile) ? JSON.parse(memory.get(ledgerFile)) : null },
    emit(value, id = SID) { for (const fn of listeners.get('session/event') || []) fn({ id }, value) },
    disposeSession(id = SID) { for (const fn of listeners.get('session/disposed') || []) fn({ id }) },
    disposeEffect() { for (const dispose of effects.splice(0)) dispose() },
    disposeRoot() { roots.get('dispose')?.() },
    runTimers(ms = Infinity) {
      for (const [timer, item] of [...timers]) {
        if (item.ms > ms || !timers.has(timer)) continue
        timers.delete(timer); item.callback()
      }
    },
  }
}
