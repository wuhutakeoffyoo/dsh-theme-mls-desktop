import test from 'node:test'
import assert from 'node:assert/strict'
import { createFold, RETAIN_TURNS } from '../billing/fold.mjs'
import {
  emptyLedger, normalizeLedger, recordUsage, saveTurns, touch, prune,
} from '../billing/ledger.mjs'
import { beijingParts, bucketKey, isPeakTime, summarizeBuckets } from '../billing/pricing.mjs'
import { settlementKey } from '../billing/settlement.mjs'
import {
  AT, SID, MODEL, billingHarness, deferred, drain, end, event, header, message, plain, tokens,
} from './billing-helpers.mjs'

const KEY = bucketKey(MODEL, true)
const DAY = beijingParts(AT).day
const session = (fold) => fold.snapshot().sessions.find((row) => row.sessionId === SID)
const total = (row) => summarizeBuckets(row?.buckets).totals.miss
function charge(ledger, settlement) {
  recordUsage(ledger, { ...settlement, day: beijingParts(settlement.at).day, key: bucketKey(settlement.model, settlement.peak) })
  touch(ledger, settlement.at, settlement.sessionId)
}
function feed(fold, ledger, value) {
  const settlements = fold.ingest(SID, value, isPeakTime)
  for (const settled of settlements) charge(ledger, settled)
  const slot = fold.peekSession(SID)
  if (slot) saveTurns(ledger, SID, slot.turns.values())
  return settlements
}
function legacyLedger({ turns = true } = {}) {
  return {
    version: 1, priceRevision: 'original-price-revision', updatedAt: AT + 1,
    days: { [DAY]: { day: DAY, requests: 1, lastAt: AT + 1, buckets: { [KEY]: tokens(10) } } },
    sessions: { [SID]: {
      sessionId: SID, requests: 1, firstAt: AT, lastAt: AT + 1, buckets: { [KEY]: tokens(10) },
      turns: turns ? { 1: { turn: 1, requests: 1, startedAt: AT - 5, endedAt: AT + 2, buckets: { [KEY]: tokens(10) } } } : {},
    } },
  }
}
function logEvents(miss = 10) {
  return [header(), event('turn/start', AT - 5, { turn: 1 }), message(miss), end(), event('turn/end', AT + 2, { turn: 1 })]
}

test('hydrate -> settle -> ledger keeps 10 + 5 = 15 in independent session/day/turn buckets', () => {
  const ledger = normalizeLedger(legacyLedger(), 'new-price-revision')
  const fold = createFold()
  fold.hydrateSessions(ledger.sessions)
  feed(fold, ledger, header())
  feed(fold, ledger, message(5, { step: 2, at: AT + 10 }))
  feed(fold, ledger, end({ step: 2, at: AT + 11 }))
  assert.equal(total(session(fold)), 15)
  assert.equal(total(ledger.sessions[SID]), 15)
  assert.equal(total(ledger.days[DAY]), 15)
  assert.equal(total(ledger.sessions[SID].turns[1]), 15)
  assert.notStrictEqual(fold.peekSession(SID).buckets[KEY], ledger.sessions[SID].buckets[KEY])
  assert.notStrictEqual(fold.peekSession(SID).turns.get(1).buckets[KEY], ledger.sessions[SID].turns[1].buckets[KEY])
})

test('all hydrate/install/snapshot/saveTurns/settlement token boundaries are owned deep copies', () => {
  const raw = legacyLedger()
  const ledger = normalizeLedger(raw, 'current')
  const fold = createFold()
  fold.hydrateSessions(ledger.sessions)
  raw.sessions[SID].buckets[KEY].miss = 99
  assert.equal(total(session(fold)), 10)
  const installed = { turn: 2, requests: 1, buckets: { [KEY]: tokens(3) } }
  fold.installTurns(SID, [installed])
  installed.buckets[KEY].miss = 99
  assert.equal(total(fold.peekSession(SID).turns.get(2)), 3)
  const snap = session(fold)
  snap.buckets[KEY].miss = 77
  snap.turns[0].buckets[KEY].miss = 88
  assert.equal(total(session(fold)), 10)
  assert.equal(total(fold.peekSession(SID).turns.get(2)), 3)
  saveTurns(ledger, SID, fold.peekSession(SID).turns.values())
  ledger.sessions[SID].turns[2].buckets[KEY].miss = 100
  assert.equal(total(fold.peekSession(SID).turns.get(2)), 3)
  feed(fold, ledger, header())
  feed(fold, ledger, message(5, { step: 2, at: AT + 10 }))
  const [settled] = feed(fold, ledger, end({ step: 2, at: AT + 11 }))
  settled.tokens.miss = 1000
  assert.equal(total(session(fold)), 15)
  assert.equal(ledger.sessions[SID].steps[settlementKey(1, 2)].tokens.miss, 5)
})

test('repeated message + step/end + turn/end is idempotent, including ledger direct repeats', () => {
  const ledger = emptyLedger('test'), fold = createFold()
  let first
  for (let i = 0; i < 3; i++) {
    for (const value of logEvents()) {
      const result = feed(fold, ledger, value)
      if (result.length && !first) first = result[0]
    }
  }
  assert.equal(total(session(fold)), 10)
  assert.equal(session(fold).requests, 1)
  assert.equal(total(session(fold).turns[0]), 10)
  assert.equal(ledger.sessions[SID].requests, 1)
  assert.equal(ledger.days[DAY].requests, 1)
  assert.equal(recordUsage(ledger, { ...first, day: DAY, key: KEY }), false)
  assert.equal(total(ledger.days[DAY]), 10)
})

test('revised usage replaces all four buckets without adding a request', () => {
  const ledger = emptyLedger('test'), fold = createFold()
  feed(fold, ledger, header())
  feed(fold, ledger, message(10))
  feed(fold, ledger, end())
  const usage = { inputTokens: 4, cacheReadTokens: 6, cacheWriteTokens: 2, outputTokens: 8, reasoningTokens: 7 }
  feed(fold, ledger, event('assistant/message', AT + 10, { turn: 1, step: 1, usage }))
  feed(fold, ledger, end())
  const expected = { miss: 4, hit: 6, write: 2, out: 8 }
  for (const row of [session(fold), session(fold).turns[0], ledger.sessions[SID], ledger.sessions[SID].turns[1], ledger.days[DAY]]) {
    assert.deepEqual(row.buckets[KEY], expected)
    assert.equal(row.requests, 1)
  }
})

test('revision moves the old day/model/peak bucket, including after restart', () => {
  let ledger = emptyLedger('test'), fold = createFold()
  for (const value of logEvents()) feed(fold, ledger, value)
  ledger = normalizeLedger(plain(ledger), 'new-revision')
  fold = createFold(); fold.hydrateSessions(ledger.sessions)
  for (const value of logEvents()) feed(fold, ledger, value)
  assert.equal(total(session(fold)), 10)
  const nextAt = Date.parse('2026-10-29T01:00:00+08:00')
  const nextDay = beijingParts(nextAt).day, nextModel = 'deepseek-v4-pro'
  feed(fold, ledger, header(nextModel))
  feed(fold, ledger, message(7, { at: nextAt - 1, out: 2 }))
  feed(fold, ledger, end({ at: nextAt }))
  const nextKey = bucketKey(nextModel, false)
  assert.equal(ledger.days[DAY].requests, 0)
  assert.deepEqual(ledger.days[DAY].buckets, {})
  assert.equal(ledger.days[nextDay].requests, 1)
  assert.deepEqual(ledger.days[nextDay].buckets[nextKey], tokens(7, 2))
  assert.equal(ledger.sessions[SID].requests, 1)
  assert.deepEqual(ledger.sessions[SID].buckets, { [nextKey]: tokens(7, 2) })
  assert.deepEqual(session(fold).buckets, ledger.sessions[SID].buckets)
  assert.deepEqual(session(fold).turns[0].buckets, ledger.sessions[SID].turns[1].buckets)
})

test('turn fallback settles once; late step boundary corrects time and peak, repeated end is inert', () => {
  const ledger = emptyLedger('test'), fold = createFold()
  const before = Date.parse('2026-10-28T08:59:59+08:00')
  const after = Date.parse('2026-10-28T09:00:01+08:00')
  feed(fold, ledger, header())
  feed(fold, ledger, message(10, { at: before }))
  feed(fold, ledger, event('turn/end', before + 1, { turn: 1 }))
  assert.equal(total(ledger.days[DAY]), 10)
  assert.ok(ledger.days[DAY].buckets[bucketKey(MODEL, false)])
  feed(fold, ledger, end({ at: after }))
  assert.deepEqual(ledger.days[DAY].buckets, { [KEY]: tokens(10) })
  assert.deepEqual(feed(fold, ledger, end({ at: after + 1000 })), [])
  // A duplicate message + turn/end must not replace a definitive step time
  // with the assistant message's earlier fallback timestamp.
  feed(fold, ledger, message(10, { at: before }))
  feed(fold, ledger, event('turn/end', after + 2, { turn: 1 }))
  assert.deepEqual(ledger.days[DAY].buckets, { [KEY]: tokens(10) })
  assert.equal(ledger.days[DAY].requests, 1)
})

test('pending stream is replace-only and no-usage/chunks/empty turns do not charge', () => {
  const ledger = emptyLedger('test'), fold = createFold()
  feed(fold, ledger, event('turn/start', AT, { turn: 1 }))
  feed(fold, ledger, event('assistant/chunk', AT, { usage: { inputTokens: 100 } }))
  feed(fold, ledger, event('assistant/message', AT, { turn: 1, step: 1 }))
  feed(fold, ledger, event('turn/end', AT + 1, { turn: 1 }))
  assert.equal(fold.snapshot().sessions.length, 0)
  feed(fold, ledger, header())
  feed(fold, ledger, message(10))
  feed(fold, ledger, message(5))
  feed(fold, ledger, end())
  assert.equal(total(session(fold)), 5)
  assert.equal(session(fold).requests, 1)
})

test('legacy normalization preserves old totals; original replay seeds identity and new usage still bills', () => {
  const raw = legacyLedger(), ledger = normalizeLedger(raw, 'new-price'), fold = createFold()
  assert.equal(ledger.version, 1)
  assert.equal(ledger.priceRevision, 'original-price-revision')
  assert.deepEqual(ledger.days, raw.days)
  assert.deepEqual(ledger.sessions[SID].buckets, raw.sessions[SID].buckets)
  assert.equal(ledger.sessions[SID].legacy.beforeAt, AT + 1)
  fold.hydrateSessions(ledger.sessions)
  for (const value of logEvents()) feed(fold, ledger, value)
  assert.equal(total(session(fold)), 10)
  assert.equal(total(ledger.days[DAY]), 10)
  assert.equal(Object.keys(ledger.sessions[SID].steps).length, 1)
  feed(fold, ledger, message(5, { step: 2, at: AT + 100 }))
  feed(fold, ledger, end({ step: 2, at: AT + 101 }))
  assert.equal(total(session(fold)), 15)
  assert.equal(total(ledger.days[DAY]), 15)
  // The session can use precise deltas; unknown old daily provenance stays frozen.
  feed(fold, ledger, message(7))
  feed(fold, ledger, end())
  assert.equal(total(session(fold)), 12)
  assert.equal(total(ledger.days[DAY]), 15)
  assert.equal(ledger.sessions[SID].steps[settlementKey(1, 1)].dayAccounted, null)
})

test('unknown legacy day provenance never subtracts another session or charges a revision after restart', async () => {
  const initial = legacyLedger({ turns: false })
  initial.days[DAY].buckets[KEY] = tokens(20)
  initial.sessions.other = { ...plain(initial.sessions[SID]), sessionId: 'other', buckets: { [KEY]: tokens(20) } }
  let host = billingHarness({ ledger: initial, persistence: { readFrom: async () => ({ events: logEvents() }) } })
  await host.request('/state?session=' + SID)
  host.saveNow()
  assert.equal(host.ledger.sessions[SID].steps[settlementKey(1, 1)].dayAccounted, null)
  assert.equal(total(host.ledger.days[DAY]), 20)
  host.emit(header()); host.emit(message(7)); host.emit(end()); host.saveNow()
  assert.equal(total(host.ledger.days[DAY]), 20)
  assert.equal(total(host.ledger.sessions.other), 20)
  assert.equal(total(host.ledger.sessions[SID]), 7)
  const saved = host.ledger
  host.disposeEffect()
  host = billingHarness({ ledger: saved })
  host.emit(header()); host.emit(message(8)); host.emit(end()); host.saveNow()
  assert.equal(total(host.ledger.days[DAY]), 20)
  assert.equal(total(host.ledger.sessions[SID]), 8)
  const nextAt = Date.parse('2026-10-29T01:00:00+08:00')
  const nextDay = beijingParts(nextAt).day
  host.emit(header('deepseek-v4-pro')); host.emit(message(6, { at: nextAt - 1 })); host.emit(end({ at: nextAt })); host.saveNow()
  assert.equal(total(host.ledger.days[DAY]), 20)
  assert.equal(host.ledger.days[nextDay], undefined)
  assert.equal(total(host.ledger.sessions[SID]), 6)
  assert.equal(total(host.ledger.sessions[SID].turns[1]), 6)
  assert.equal(host.ledger.sessions[SID].steps[settlementKey(1, 1)].dayAccounted, null)
  host.disposeEffect()
})

test('same-turn legacy history merges missing steps once and retains live boundaries across restart', async () => {
  for (const turns of [false, true]) {
    for (const restartBeforeMerge of [false, true]) {
      const read = deferred()
      let reads = 0
      let host = billingHarness({ ledger: legacyLedger({ turns }), persistence: {
        readFrom: () => ++reads === 1 ? read.promise : { events: logEvents() },
      } })
      const request = host.request('/backfill?session=' + SID)
      host.emit(header('deepseek-v4-pro'))
      host.emit(message(5, { step: 2, at: AT + 101 }))
      host.emit(end({ step: 2, at: AT + 102 }))
      host.emit(event('turn/end', AT + 105, { turn: 1 }))
      read.resolve({ events: logEvents() })
      assert.equal((await request).body.backfilled, false)
      if (restartBeforeMerge) {
        host.saveNow()
        const saved = host.ledger
        assert.equal(saved.sessions[SID].turns[1].legacyBeforeAt, turns ? AT + 1 : 0)
        host.disposeEffect()
        host = billingHarness({ ledger: saved, persistence: { readFrom: async () => ({ events: logEvents() }) } })
      }
      assert.equal((await host.request('/backfill?session=' + SID)).body.backfilled, true)
      const current = host.buildState().current
      const turn = current.turns.find((row) => row.turn === 1)
      assert.equal(current.totals.miss, 15)
      assert.equal(turn.totals.miss, 15)
      assert.equal(turn.requests, 2)
      assert.equal(turn.startedAt, AT - 5)
      assert.equal(turn.endedAt, AT + 105)
      assert.equal(turn.model, 'deepseek-v4-pro')
      host.saveNow()
      assert.equal(total(host.ledger.days[DAY]), 15)
      assert.equal(total(host.ledger.sessions[SID].turns[1]), 15)
      assert.equal((await host.request('/backfill?session=' + SID)).body.backfilled, false)
      const saved = host.ledger
      host.disposeEffect()
      const resumed = billingHarness({ ledger: saved })
      resumed.emit(header()); resumed.emit(message(10)); resumed.emit(end()); resumed.saveNow()
      assert.equal(resumed.buildState().current.turns[0].totals.miss, 15)
      assert.equal(resumed.buildState().current.turns[0].requests, 2)
      assert.equal(total(resumed.ledger.days[DAY]), 15)
      resumed.disposeEffect()
    }
  }
})

test('persisted identities without day provenance remain unknown during normalization and revision', () => {
  const raw = legacyLedger()
  raw.sessions[SID].steps = { [settlementKey(1, 1)]: {
    turn: 1, step: 1, at: AT + 1, model: MODEL, provider: 'test', peak: true,
    boundary: 'step', tokens: tokens(10),
  } }
  const ledger = normalizeLedger(raw, 'test')
  assert.equal(ledger.sessions[SID].steps[settlementKey(1, 1)].dayAccounted, null)
  const fold = createFold()
  fold.hydrateSessions(ledger.sessions)
  feed(fold, ledger, header()); feed(fold, ledger, message(7)); feed(fold, ledger, end())
  assert.equal(total(ledger.days[DAY]), 10)
  assert.equal(total(ledger.sessions[SID]), 7)
  assert.equal(total(ledger.sessions[SID].turns[1]), 7)
  assert.equal(ledger.sessions[SID].steps[settlementKey(1, 1)].dayAccounted, null)
})

test('malformed optional identity metadata is ignored without discarding a valid old account', () => {
  const raw = legacyLedger()
  raw.sessions[SID].steps = { broken: null, invalid: { turn: 'bad', step: 1, at: AT, tokens: tokens(100) } }
  raw.sessions[SID].legacy = { beforeAt: AT + 1 }
  const ledger = normalizeLedger(raw, 'test')
  assert.deepEqual(ledger.sessions[SID].steps, {})
  assert.equal(total(ledger.sessions[SID]), 10)
  assert.equal(total(ledger.days[DAY]), 10)
})

test('step identities outlive bounded turn snapshots and remain revision-safe after pruning/restart', () => {
  let ledger = emptyLedger('test'), fold = createFold()
  feed(fold, ledger, header())
  for (let turn = 1; turn <= RETAIN_TURNS + 5; turn++) {
    feed(fold, ledger, message(1, { turn, at: AT + turn * 10 }))
    feed(fold, ledger, end({ turn, at: AT + turn * 10 + 1 }))
  }
  prune(ledger)
  assert.equal(Object.keys(ledger.sessions[SID].steps).length, RETAIN_TURNS + 5)
  assert.equal(session(fold).turns.length, RETAIN_TURNS)
  ledger = normalizeLedger(plain(ledger), 'test')
  fold = createFold(); fold.hydrateSessions(ledger.sessions)
  feed(fold, ledger, header())
  feed(fold, ledger, message(3, { turn: 1, at: AT + 10 }))
  feed(fold, ledger, end({ turn: 1, at: AT + 11 }))
  assert.equal(total(session(fold)), RETAIN_TURNS + 7)
  assert.equal(total(ledger.days[DAY]), RETAIN_TURNS + 7)
  assert.equal(ledger.sessions[SID].requests, RETAIN_TURNS + 5)
  assert.equal(session(fold).turns.find((row) => row.turn === 1)?.requests, 1)
})

test('host live duplicate/revision/restart uses real fold+ledger with only memory IO', async () => {
  const host = billingHarness()
  for (const value of logEvents()) host.emit(value)
  for (const value of logEvents()) host.emit(value)
  host.saveNow()
  assert.equal(host.ledger.sessions[SID].requests, 1)
  assert.equal(total(host.ledger.days[DAY]), 10)
  const snap = host.buildState()
  snap.lastTurn.tokens.miss = 999
  assert.equal(host.buildState().lastTurn.tokens.miss, 10)
  const restarted = billingHarness({ ledger: host.ledger })
  for (const value of logEvents()) restarted.emit(value)
  restarted.emit(message(7)); restarted.emit(end())
  restarted.saveNow()
  assert.equal(total(restarted.ledger.days[DAY]), 7)
  assert.equal(restarted.buildState().current.totals.miss, 7)
  assert.equal(restarted.ledger.sessions[SID].requests, 1)
  await drain()
  assert.equal(host.networkCalls + restarted.networkCalls, 0)
  host.disposeEffect(); restarted.disposeEffect()
})

test('new-history host backfill has independent session/turn buckets and retains identity on restart', async () => {
  const host = billingHarness({ persistence: { readFrom: async () => ({ events: logEvents() }) } })
  const response = await host.request('/state?session=' + SID)
  assert.equal(response.status, 200)
  assert.equal(response.body.current.totals.miss, 10)
  host.emit(header())
  host.emit(message(5, { step: 2, at: AT + 10 }))
  host.emit(end({ step: 2, at: AT + 11 }))
  host.saveNow()
  assert.equal(host.buildState().current.totals.miss, 15)
  assert.equal(total(host.ledger.sessions[SID]), 15)
  assert.equal(total(host.ledger.sessions[SID].turns[1]), 15)
  // Backfill retains the original contract of not charging old day history.
  assert.equal(total(host.ledger.days[DAY]), 5)
  const restarted = billingHarness({ ledger: host.ledger })
  for (const value of logEvents()) restarted.emit(value)
  restarted.saveNow()
  assert.equal(total(restarted.ledger.days[DAY]), 5)
  assert.equal(restarted.buildState().current.totals.miss, 15)
  host.disposeEffect(); restarted.disposeEffect()
})

test('backfill-only identity correction cannot subtract another session day usage', async () => {
  const initial = emptyLedger('test')
  initial.days[DAY] = { day: DAY, requests: 1, lastAt: AT, buckets: { [KEY]: tokens(20) } }
  const host = billingHarness({ ledger: initial, persistence: { readFrom: async () => ({ events: logEvents() }) } })
  await host.request('/state?session=' + SID)
  host.emit(header()); host.emit(message(7)); host.emit(end()); host.saveNow()
  assert.equal(total(host.ledger.days[DAY]), 27)
  assert.equal(host.ledger.days[DAY].requests, 2)
  assert.equal(total(host.ledger.sessions[SID]), 7)
  host.disposeEffect()
})

test('legacy host migration seeds historical identities without recharging aggregates or overwriting existing turns', async () => {
  const host = billingHarness({ ledger: legacyLedger(), persistence: { readFrom: async () => ({ events: logEvents() }) } })
  await host.request('/state?session=' + SID)
  host.saveNow()
  assert.equal(host.ledger.sessions[SID].legacy.indexed, true)
  assert.equal(total(host.ledger.sessions[SID]), 10)
  assert.equal(total(host.ledger.days[DAY]), 10)
  assert.equal(Object.keys(host.ledger.sessions[SID].steps).length, 1)
  host.emit(header()); host.emit(message(7)); host.emit(end()); host.saveNow()
  assert.equal(total(host.ledger.days[DAY]), 10, 'old day provenance is unknown even if totals happen to match')
  assert.equal(host.ledger.sessions[SID].steps[settlementKey(1, 1)].dayAccounted, null)
  assert.equal(host.buildState().current.totals.miss, 7)
  host.disposeEffect()
})

test('backfill awaits cannot overwrite a live completed new step/turn (fresh and legacy sessions)', async () => {
  for (const initial of [null, legacyLedger({ turns: false })]) {
    const read = deferred()
    const host = billingHarness({ ledger: initial, persistence: { readFrom: () => read.promise } })
    const request = host.request('/backfill?session=' + SID)
    host.emit(header())
    host.emit(event('turn/start', AT + 100, { turn: 2 }))
    host.emit(message(5, { turn: 2, at: AT + 101 }))
    host.emit(end({ turn: 2, at: AT + 102 }))
    host.emit(event('turn/end', AT + 103, { turn: 2 }))
    read.resolve({ events: logEvents() })
    const response = await request
    assert.equal(response.body.backfilled, false)
    assert.equal(host.buildState().current.totals.miss, initial ? 15 : 5)
    assert.equal(host.buildState().current.turns[0].turn, 2)
    assert.equal(host.buildState().current.turns[0].closed, true)
    assert.equal(host.buildState().current.turns[0].totals.miss, 5)
    host.saveNow()
    assert.equal(total(host.ledger.sessions[SID]), initial ? 15 : 5)
    host.disposeEffect()
  }
})

test('raced backfill retries stably with missing-only history and keeps live steps/turn boundaries', async () => {
  for (const initial of [null, legacyLedger({ turns: false })]) {
    const read = deferred()
    let reads = 0
    const host = billingHarness({ ledger: initial, persistence: {
      readFrom() {
        reads++
        if (reads === 1) return read.promise
        // A stale log even contains an obsolete value for the live identity.
        return { events: [...logEvents(), message(99, { turn: 2, at: AT + 101 }),
          end({ turn: 2, at: AT + 102 }), event('turn/end', AT + 103, { turn: 2 })] }
      },
    } })
    const request = host.request('/backfill?session=' + SID)
    for (const value of [header(), event('turn/start', AT + 100, { turn: 2 }),
      message(5, { turn: 2, at: AT + 101 }), end({ turn: 2, at: AT + 102 }),
      event('turn/end', AT + 105, { turn: 2 })]) host.emit(value)
    read.resolve({ events: logEvents() })
    assert.equal((await request).body.backfilled, false)
    assert.equal((await host.request('/backfill?session=' + SID)).body.backfilled, true)
    const current = host.buildState().current
    assert.equal(current.totals.miss, 15)
    assert.equal(current.requests, 2)
    const liveTurn = current.turns.find((row) => row.turn === 2)
    assert.equal(liveTurn.totals.miss, 5)
    assert.equal(liveTurn.endedAt, AT + 105)
    assert.equal(current.turns.find((row) => row.turn === 1).totals.miss, 10)
    host.saveNow()
    assert.equal(total(host.ledger.days[DAY]), initial ? 15 : 5)
    assert.equal((await host.request('/backfill?session=' + SID)).body.backfilled, false)
    assert.equal(reads, 2)
    host.disposeEffect()
  }
})

test('new-turn creation uses its turn index, never scans the complete step identity table', () => {
  const fold = createFold(), ledger = emptyLedger('test')
  feed(fold, ledger, header()); feed(fold, ledger, message(1)); feed(fold, ledger, end())
  const slot = fold.peekSession(SID)
  slot.steps = new Proxy(slot.steps, { ownKeys() { throw new Error('full step scan') } })
  feed(fold, ledger, message(5, { turn: 2, at: AT + 100 }))
  feed(fold, ledger, end({ turn: 2, at: AT + 101 }))
  assert.equal(total(session(fold)), 6)
  assert.equal(slot.stepsForTurn.get(1).size, 1)
  assert.equal(slot.stepsForTurn.get(2).size, 1)
})

test('live pending/new-step events also invalidate a backfill before it can install stale history', async () => {
  const read = deferred()
  const host = billingHarness({ persistence: { readFrom: () => read.promise } })
  const request = host.request('/backfill?session=' + SID)
  host.emit(header()); host.emit(event('step/start', AT + 100, { turn: 2, step: 1 }))
  host.emit(message(5, { turn: 2, at: AT + 101 }))
  read.resolve({ events: logEvents() })
  assert.equal((await request).body.backfilled, false)
  assert.equal(host.buildState().pendingSteps, 1)
  host.emit(end({ turn: 2, at: AT + 102 }))
  assert.equal(host.buildState().current.totals.miss, 5)
  host.disposeEffect()
})

test('root/effect disposal aborts old backfill and clears all timers; old instance never writes again', async () => {
  for (const dispose of ['disposeRoot', 'disposeEffect']) {
    const read = deferred()
    const host = billingHarness({ persistence: { readFrom: () => read.promise } })
    const request = host.request('/state?session=' + SID)
    for (const value of logEvents(5)) host.emit(value)
    assert.ok(host.timers.size >= 2)
    host[dispose]()
    assert.equal(host.timers.size, 0)
    const writes = host.writes.length
    assert.equal(writes, 1, 'one final dirty flush')
    host.disposeRoot(); host.disposeEffect(); host.saveNow()
    read.resolve({ events: logEvents(100) })
    assert.equal((await request).status, 503)
    await drain()
    host.runTimers()
    host.emit(message(999)); host.emit(end())
    assert.equal(host.writes.length, writes)
    assert.equal(host.timers.size, 0)
    assert.equal(total(host.ledger.sessions[SID]), 5)
    assert.equal(host.networkCalls, 0)
  }
})

test('clean disposal with an outstanding backfill never creates a ledger or a save timer', async () => {
  const read = deferred()
  const host = billingHarness({ persistence: { readFrom: () => read.promise } })
  const request = host.request('/state?session=' + SID)
  host.disposeEffect()
  read.resolve({ events: logEvents() })
  await request; await drain(); host.runTimers()
  assert.equal(host.ledger, null)
  assert.equal(host.writes.length, 0)
  assert.equal(host.timers.size, 0)
})

test('balance continuation after disposal neither falls back to credentials/network nor publishes stale state', async () => {
  const balance = deferred()
  let credentialCalls = 0
  const host = billingHarness({
    account: { getBalance: () => balance.promise },
    credentials: { resolve: async () => { credentialCalls++; return 'not-a-real-key' } },
  })
  host.disposeRoot()
  balance.resolve(null)
  await drain()
  assert.equal(credentialCalls, 0)
  assert.equal(host.networkCalls, 0)
  assert.equal(host.buildState().balance, null)
  assert.equal(host.timers.size, 0)
})

test('request fence rejects cross-site before invoking persistence', async () => {
  let reads = 0
  const host = billingHarness({ persistence: { readFrom: () => { reads++; return { events: [] } } } })
  const response = await host.request('/state?session=' + SID, { host: '127.0.0.1', 'sec-fetch-site': 'cross-site' })
  assert.equal(response.status, 403)
  assert.equal(reads, 0)
  assert.equal(host.networkCalls, 0)
  host.disposeEffect()
})
