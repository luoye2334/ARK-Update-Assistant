// Based on Swintec/steam-inplace-patcher (ISC). See LICENSE and README.md.
const fs = require('fs');
require('./quiet');
const ContentManifest = require('steam-user/components/content_manifest.js');

const DIR_FLAG = 64;
const failLimit = (code,message) => { throw Object.assign(Error(message),{code}); };
const budgetError = '更新计划超过调度内存预算，请使用 Steam 更新。';
function fingerprint(m) {
  const h = require('node:crypto').createHash('sha256');
  const line = (...args) => h.update(JSON.stringify(args) + '\n');
  line(Number(m.depot_id), String(m.gid_manifest));
  const sorted = [...m.files].sort((a,b) => a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0);
  for (const f of sorted) {
    line(f.filename, f.size, f.flags || 0, f.linktarget || '', f.sha_content || '', f.chunks.length);
    for (const c of f.chunks) line(c.offset, c.cb_original, c.cb_compressed, c.sha);
  }
  return h.digest('hex');
}

function loadManifest(file) {
  if (fs.statSync(file).size > 128 * 1024 ** 2)
    failLimit('ARK-1106','本地清单大于 128 MiB，超过解析上限。请使用 Steam 更新。');
  return normalize(ContentManifest.parse(fs.readFileSync(file)));
}
function normalize(m) {
  if (m.filenames_encrypted) throw new Error('本机清单已加密，请使用 Steam 更新');
  for (const f of m.files) {
    f.filename = f.filename.replace(/\//g, '\\');
    f.size = Number(f.size);
    for (const c of f.chunks) c.offset = Number(c.offset);
    f.chunks.sort((a, b) => a.offset - b.offset);
  }
  return m;
}

// ops per changed file: keep (already in place), move (copy from old data), download (new data)
// rebuild maps a lower-case filename to the damaged file's actual size on
// disk. Such a file stays in place. rebuildGood optionally maps the same name
// to the SHA set of its individually verified old chunks: only those chunks
// may be kept/moved, everything else is downloaded. Without a good set the
// whole file is untrusted and every target chunk is downloaded.
function buildPlan(oldM, newM, rebuild=null, rebuildGood=null) {
  const key = (n) => n.toLowerCase();
  const oldFiles = new Map(
    oldM.files.filter((f) => !(f.flags & DIR_FLAG)).map((f) => [key(f.filename), f]),
  );

  // sha -> first known location in the old build
  const oldChunks = new Map();
  for (const f of oldFiles.values()) {
    const name=key(f.filename), forced=!!rebuild?.has(name);
    const good=forced?rebuildGood?.get(name):null;
    if(forced && !good)continue;
    for (const c of f.chunks) {
      if(forced && !good.has(c.sha))continue;
      if (!oldChunks.has(c.sha))
        oldChunks.set(c.sha, { file: f.filename, offset: c.offset, len: c.cb_original });
    }
  }

  const files = [];
  const totals = {
    keep: 0,
    move: 0,
    download: 0,
    downloadCompressed: 0,
    unchangedFiles: 0,
    changedFiles: 0,
  };
  const newNames = new Set();
  for (const f of newM.files) {
    if (f.flags & DIR_FLAG) continue;
    newNames.add(key(f.filename));
    const old = oldFiles.get(key(f.filename));
    const force = !!(rebuild && rebuild.has(key(f.filename)));
    const good = force ? rebuildGood?.get(key(f.filename)) : null;
    if (!force && old && old.sha_content === f.sha_content && old.size === f.size) {
      totals.unchangedFiles++;
      continue;
    }
    totals.changedFiles++;
    const oldAt = new Map(old ? old.chunks.map((c) => [c.offset, c.sha]) : []);
    const ops = f.chunks.map((c) => {
      const op = { offset: c.offset, len: c.cb_original, sha: c.sha, compressed: c.cb_compressed };
      if (force && !good) op.type = 'download';
      else if (oldAt.get(c.offset) === c.sha && (!force || good.has(c.sha))) op.type = 'keep';
      else if (oldChunks.has(c.sha)) {
        op.type = 'move';
        op.src = oldChunks.get(c.sha);
      } else op.type = 'download';
      totals[op.type] += op.len;
      if (op.type === 'download') totals.downloadCompressed += op.compressed;
      return op;
    });
    files.push({
      filename: f.filename, size: f.size,
      oldSize: force ? (rebuild.get(key(f.filename)) ?? (old ? old.size : 0)) : (old ? old.size : 0),
      ops, ...(force ? { rebuild: true } : {}),
    });
  }
  const deleted = [...oldFiles.values()]
    .filter((f) => !newNames.has(key(f.filename)))
    .map((f) => f.filename);
  return { files, deleted, totals };
}

// Orders the writes so no region is overwritten before every move that reads it has read it.
// Where moves form a cycle, one of them is read into the stash first, which breaks the cycle.
// Returns steps: {op, stash: true} = read the move's source into the stash now;
//                {op} = write op (move: from its source or, if stashed, from the stash; download: from the stash).
// An explicit numeric limit is a strict RAM-only simulation. The updater
// assigns RAM or temporary slots to the resulting steps before execution.
function schedule(plan, limit = Infinity) {
  let live = 0, peak = 0;
  const ops = [], files = new Map();
  let moves = 0;
  for (const f of plan.files) {
    const file = f.filename.toLowerCase(), start = ops.length;
    for (const op of f.ops) {
      if (op.type === 'keep') continue;
      op.file = file;
      op.id = ops.length;
      if (op.type === 'move') moves++;
      ops.push(op);
    }
    if (start !== ops.length) files.set(file, {start, end:ops.length});
  }
  if (!moves) return {steps:ops.map(op=>({op})),stashBytes:0,peak:0,ops};

  // Target writes within a validated file are ordered and disjoint. Every
  // source therefore blocks one contiguous interval of writes (excluding
  // itself). Store the two endpoints instead of an array per dependency.
  const n = ops.length;
  const first = new Uint32Array(n), end = new Uint32Array(n);
  const group = new Uint32Array(n), pending = new Uint32Array(n);
  const shared = new Uint8Array(n), bySource = new Map();
  const blockedBy = new Uint32Array(n), lastReader = new Uint32Array(n);
  for (const op of ops) {
    if (op.type !== 'move') continue;
    // buildPlan interns each old chunk location, even for duplicate copies.
    const id = op.id, src = op.src, prior = bySource.get(src);
    if (prior !== undefined) {
      group[id] = prior;
      pending[prior]++;
      shared[prior] = 1;
      continue;
    }
    bySource.set(src,id);
    group[id] = id;
    pending[id] = 1;
    const file = files.get(src.file.toLowerCase());
    if (!file) continue;
    let a = file.start, b = file.end;
    while (a < b) {
      const mid = a + Math.floor((b-a)/2);
      if (ops[mid].offset + ops[mid].len <= src.offset) a = mid+1;
      else b = mid;
    }
    first[id] = a;
    while (a < file.end && ops[a].offset < src.offset + src.len) a++;
    end[id] = a;
  }
  bySource.clear();
  for (let id=0; id<n; id++) {
    // A shared source stays protected until its last copy is read. If that
    // copy overlaps its own target the usual cycle breaker can stash it.
    for (let w=first[id]; w<end[id]; w++) {
      if (w===id && !shared[id]) continue;
      lastReader[w] ^= id;
      blockedBy[w]++;
    }
  }

  const read = new Uint8Array(n), stashed = new Uint8Array(n);
  const steps = [], ready = [], almost = [];
  const markRead = (id) => {
    if (read[id]) return;
    read[id] = 1;
    if (ops[id].type !== 'move') return;
    const g = group[id];
    if (--pending[g]) return;
    for (let w=first[g]; w<end[g]; w++) {
      if (w===g && !shared[g]) continue;
      lastReader[w] ^= g;
      if (--blockedBy[w] === 0) ready.push(w);
      else if (blockedBy[w] === 1) almost.push(lastReader[w]);
    }
  };
  // process writes from the end of each file backwards: that matches data shifting towards the end
  const order = ops
    .slice()
    .sort((a, b) => b.offset - a.offset)
    .map((o) => o.id);
  for (const id of order) {
    if (blockedBy[id] === 0) ready.push(id);
    else if (blockedBy[id] === 1) almost.push(lastReader[id]);
  }
  let cursor = 0,
    stashBytes = 0,
    finished = 0;
  while (finished < ops.length) {
    if (ready.length) {
      const id = ready.pop();
      finished++;
      if (stashed[id]) live -= ops[id].len;
      steps.push({ op: ops[id] });
      markRead(id);
      continue;
    }
    while (almost.length && read[almost.at(-1)]) almost.pop();
    let id = almost.pop();
    if (id === undefined) {
      while (cursor < order.length && (read[order[cursor]] || ops[order[cursor]].type !== 'move'))
        cursor++;
      if (cursor >= order.length) throw new Error('scheduler stuck without a move to stash');
      id = order[cursor];
    }
    stashed[id] = 1;
    stashBytes += ops[id].len;
    live += ops[id].len;
    peak = Math.max(peak, live);
    if (peak > limit) throw Error(budgetError);
    steps.push({ op: ops[id], stash: true });
    markRead(id);
  }
  for (const s of steps) if (!s.stash && stashed[s.op.id]) s.fromStash = true;
  return { steps, stashBytes, peak, ops };
}

module.exports = { fingerprint, normalize, loadManifest, buildPlan, schedule };
