/* Owned copies at every fold/ledger/snapshot boundary; no mutable token bucket is shared. */
import { bucketKey } from './pricing.mjs'

export function cloneTokens(tokens) {
  const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0
  return {
    miss: number(tokens?.miss), hit: number(tokens?.hit),
    write: number(tokens?.write), out: number(tokens?.out),
  }
}

export function cloneBuckets(buckets) {
  return Object.fromEntries(Object.entries(buckets || {})
    .filter(([, tokens]) => tokens && typeof tokens === 'object')
    .map(([key, tokens]) => [key, cloneTokens(tokens)]))
}

export function settlementKey(turn, step) {
  return JSON.stringify([Number(turn), Number(step)])
}

export function cloneSettlement(record) {
  return {
    turn: Number(record.turn), step: Number(record.step), at: Number(record.at),
    model: String(record.model || ''), provider: record.provider ? String(record.provider) : null,
    peak: record.peak === true, tokens: cloneTokens(record.tokens),
    interrupted: record.interrupted === true, boundary: record.boundary === 'step' ? 'step' : 'fallback',
    // null is legacy/unknown provenance, not proof that shared day totals contain this step.
    dayAccounted: !Object.hasOwn(record, 'dayAccounted') ? true
      : record.dayAccounted === true || record.dayAccounted === false ? record.dayAccounted : null,
  }
}

export function cloneSteps(steps) {
  const result = {}
  for (const record of Object.values(steps || {})) {
    if (!record || typeof record !== 'object'
      || !Number.isFinite(Number(record.turn)) || !Number.isFinite(Number(record.step))
      || !Number.isFinite(Number(record.at)) || !record.tokens || typeof record.tokens !== 'object') continue
    const clean = cloneSettlement({
      ...record,
      dayAccounted: Object.hasOwn(record, 'dayAccounted') ? record.dayAccounted : null,
    })
    result[settlementKey(clean.turn, clean.step)] = clean
  }
  return result
}

export function sameSettlement(a, b) {
  return a && b && a.at === b.at && a.model === b.model && a.peak === b.peak
    && a.provider === b.provider && a.interrupted === b.interrupted && a.boundary === b.boundary
    && ['miss', 'hit', 'write', 'out'].every((key) => a.tokens[key] === b.tokens[key])
}

export function adjustBuckets(buckets, record, sign = 1) {
  const key = bucketKey(record.model, record.peak)
  const row = buckets[key] || (buckets[key] = cloneTokens())
  for (const name of ['miss', 'hit', 'write', 'out']) row[name] += sign * record.tokens[name]
  if (Object.values(row).every((value) => value === 0)) delete buckets[key]
}

// Version-1 ledgers did not store step identities. Keep their aggregate as an opaque
// baseline: an original historical event must seed an identity, not charge it again.
// Persisted logs can subsequently seed the remaining identities without replacing money.
export function legacyBaseline(row) {
  if (row?.legacy && Number.isFinite(Number(row.legacy.beforeAt))) {
    return { beforeAt: Number(row.legacy.beforeAt), indexed: row.legacy.indexed === true }
  }
  return row && !Object.hasOwn(row, 'steps') ? { beforeAt: Number(row.lastAt) || 0 } : null
}

export function isLegacySettlement(legacy, record) {
  return legacy && record.at <= legacy.beforeAt
}

// Only original legacy turn snapshots contain the opaque session baseline.
// A persisted zero explicitly identifies a live/rebuilt turn; never default it
// back to the session cutoff when loading after a partial migration/restart.
export function turnLegacyBeforeAt(turn, legacy) {
  const value = turn && Object.hasOwn(turn, 'legacyBeforeAt') ? turn.legacyBeforeAt : legacy?.beforeAt
  return Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0
}
