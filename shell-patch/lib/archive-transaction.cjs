/* Safe archive replacement. Never truncate the live archive, even when Windows
 * keeps it locked. All rename participants are on the installation's volume.
 */
'use strict';

const fs = require('./real-fs.cjs');
const path = require('path');
const crypto = require('crypto');
const asar = require('./asar.cjs');

function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function createStage(live, prefix = '.dsh-patch-') {
  return fs.mkdtempSync(path.join(path.dirname(live), prefix));
}

/** Read a packed entry without extracting or writing anything. */
function readEntry(archive, relative, info = asar.readHeader(archive)) {
  let entry = info.header;
  for (const segment of relative.split('/')) entry = entry?.files?.[segment];
  if (!entry || entry.files || entry.link !== undefined || entry.unpacked) {
    throw new Error(`missing or non-packed entry: ${relative}`);
  }
  const size = Number(entry.size);
  const offset = info.contentOffset + Number(entry.offset);
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(offset) ||
      offset < info.contentOffset || offset + size > info.size) {
    throw new Error(`invalid archive entry: ${relative}`);
  }
  const bytes = Buffer.alloc(size);
  const fd = fs.openSync(archive, 'r');
  try {
    let read = 0;
    while (read < size) {
      const count = fs.readSync(fd, bytes, read, size - read, offset + read);
      if (count === 0) throw new Error(`short archive read: ${relative}`);
      read += count;
    }
  } finally {
    fs.closeSync(fd);
  }
  return bytes;
}

function entryMap(info) {
  const entries = new Map();
  const walk = (node, relative) => {
    for (const [name, entry] of Object.entries(node.files || {})) {
      const rel = relative ? `${relative}/${name}` : name;
      if (entry.files) walk(entry, rel);
      else entries.set(rel, entry);
    }
  };
  walk(info.header, '');
  return entries;
}

/** Old backups must be from this exact shell tree, not a previous app update.
 * Compare all unmodified packed bytes (including package.json), link targets and
 * unpacked declarations. Only marked patch targets may differ from pristine.
 * No backup naming/format migration, and never silently replace an old backup.
 */
function assertBackupCompatible(live, backup, targets, marker) {
  const current = asar.readHeader(live);
  const original = asar.readHeader(backup);
  const currentEntries = entryMap(current);
  const originalEntries = entryMap(original);
  const patched = new Set(targets);
  const isPatched = typeof marker === 'function' ? marker : (_file, text) => text.includes(marker);
  const reject = (relative) => {
    throw new Error(`backup does not match this installation (${relative}): ${backup}; keep it safe and obtain a pristine backup for this shell build`);
  };
  if (currentEntries.size !== originalEntries.size) reject('entry count');
  for (const target of targets) {
    const pristine = readEntry(backup, target, original);
    if (isPatched(target, pristine.toString('utf8'))) reject(`backup is patched: ${target}`);
  }
  for (const [relative, entry] of currentEntries) {
    const prior = originalEntries.get(relative);
    if (!prior || !!entry.unpacked !== !!prior.unpacked || entry.link !== prior.link) reject(relative);
    if (entry.link !== undefined) continue;
    if (entry.unpacked) {
      if (entry.size !== prior.size) reject(relative);
      continue; // Both archives use the same untouched live .unpacked sibling.
    }
    const before = readEntry(backup, relative, original);
    const now = readEntry(live, relative, current);
    if (patched.has(relative) && isPatched(relative, now.toString('utf8'))) continue;
    if (!now.equals(before)) reject(relative);
  }
}

/** Commit with rollback and byte verification. A failed rollback is explicit and
 * leaves the retired archive in its unique recovery directory for manual repair.
 * This is an exception-safe transaction, not a power-loss journal or a lock.
 */
function commitArchive(live, staged) {
  asar.readHeader(staged);
  const expected = digest(staged);
  const previous = digest(live);
  if (fs.statSync(staged).dev !== fs.statSync(live).dev) {
    throw new Error('staged archive is on a different volume; refusing a cross-device commit');
  }
  const recovery = createStage(live, '.dsh-patch-recovery-');
  const retired = path.join(recovery, 'app.asar');
  let moved = false;
  let installed = false;
  let recovered = false;
  let committed = false;
  try {
    fs.renameSync(live, retired);
    moved = true;
    fs.renameSync(staged, live);
    installed = true;
    asar.readHeader(live);
    if (digest(live) !== expected) throw new Error('installed archive failed byte verification');
    committed = true;
  } catch (error) {
    try {
      if (moved) {
        if (installed) fs.renameSync(live, staged);
        fs.renameSync(retired, live);
        if (digest(live) !== previous) throw new Error('restored archive failed byte verification');
      }
      recovered = true;
    } catch (rollbackError) {
      throw new Error(`archive commit failed (${error.message}); ROLLBACK FAILED (${rollbackError.message}). Recovery archive: ${retired}. Do not launch the app; restore it manually.`, { cause: error });
    }
    throw new Error(`could not replace live archive (${error.code || error.message}); installation ${moved ? 'restored' : 'unchanged'}. Quit DSH completely (including the tray), then retry.`, { cause: error });
  } finally {
    // Keep recovery data on an unsuccessful rollback. Cleanup cannot mask a
    // successful commit or a successfully restored installation.
    if (committed || recovered || !moved) {
      try { fs.rmSync(recovery, { recursive: true, force: true }); }
      catch (error) { console.warn(`archive recovery directory kept: ${recovery} (${error.message})`); }
    }
  }
}

module.exports = { createStage, readEntry, assertBackupCompatible, commitArchive };
