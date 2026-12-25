'use strict';
const os = require('node:os');
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { check, plain, installPath, folder, confined, sha, atomic, parse, APP } = require('./local');
const { fingerprint, loadManifest, buildPlan } = require('./plan');
const scratch = require('./stash');
const { guardFiles } = require('./guard');
const GiB = 2 ** 30;
const add = (items, map) => items.reduce((t, v) => t + map(v), 0);
const files = (m) => m.files.filter((f) => !(f.flags & 64));
const layoutOps = require('./layout');
const fail = '清单包含路径冲突或不支持的文件类型，请使用 Steam 更新。';
function makeJob(d, oldM, newM, rebuild=null, rebuildGood=null) {
  const old = files(oldM),
    next = files(newM),
    map = new Map(old.map((f) => [f.filename.toLowerCase(), f]));
  check(!oldM.filenames_encrypted && !newM.filenames_encrypted, '本机清单已加密，请使用 Steam 更新');
  check(
    map.size === old.length &&
      new Set(next.map((f) => f.filename.toLowerCase())).size === next.length,
    fail,
  );
  for (const f of [...old, ...next]) {
    check(
      !f.linktarget && typeof f.filename === 'string' && Number.isSafeInteger(f.size) && f.size >= 0,
      fail,
    );
    let offset = 0;
    for (const c of f.chunks) {
      check(
        c.offset === offset &&
          /^[a-f0-9]{40}$/.test(c.sha) &&
          Number.isSafeInteger(c.cb_original) && Number.isSafeInteger(c.cb_compressed) &&
          c.cb_original > 0 &&
          c.cb_original <= 16 * 1024 ** 2 &&
          c.cb_compressed > 0,
        '清单数据块不连续',
      );
      offset += c.cb_original;
    }
    check(offset === f.size, '文件长度与清单不一致');
  }
  const targets = new Map(next.map(f => [f.filename, f.sha_content]));
  const { layout, retained, existing } = layoutOps.classify(old, next);
  // No in-place instruction may depend on a source that could already be moved on restart.
  const plan = buildPlan({files: retained}, {files: existing}, rebuild, rebuildGood);
  check(!plan.deleted.length, fail);
  const downloads = new Map();
  for (const row of layout) if (row.kind === 'added')
    for (const op of row.ops) downloads.set(op.sha, { ...op, file: row.to });
  for (const f of plan.files) {
    f.previous = map.get(f.filename.toLowerCase()).sha_content;
    f.expected = targets.get(f.filename);
    check(
      [f.previous, f.expected].every((h) => /^[a-f0-9]{40}$/.test(h)),
      '缺少可用的文件哈希',
    );
    for (const op of f.ops) if (op.type === 'download') downloads.set(op.sha, { ...op, file: f.filename });
  }
  const added = layout.filter(row => row.kind === 'added');
  const extra = add(added, row => row.size);
  const counts = {
    added: added.length,
    removed: layout.filter(row => row.kind === 'removed').length,
    renamed: layout.filter(row => row.kind === 'renamed').length,
    download: add([...downloads.values()], (o) => o.compressed),
    cache: add([...downloads.values()], (o) => o.len),
    patch: plan.totals.move + plan.totals.download + extra,
    verify: add(plan.files, (f) => f.size) + add(layout, row => row.to ? row.size : 0),
    grow: extra + add(plan.files, (f) => Math.max(0, f.size - f.oldSize)),
  };
  // Check the complete graph before any modification, including later depots.
  const estimate = scratch.estimate(plan);
  return { d, plan, layout, ownership: [...new Set([...old, ...next].map(f => f.filename.toLowerCase()))], ...estimate, sourceHash: fingerprint(oldM), targetHash: fingerprint(newM), downloads, counts, size: add(next, (f) => f.size) };
}
function diskMargin({patch,cache,grow}) {
  const MiB = 2 ** 20;
  const volume = Math.max(patch,cache+grow);
  return Math.min(2*GiB, Math.max(256*MiB, Math.ceil(volume/(64*MiB))*MiB));
}
function summarize(jobs) {
  const totals = {};
  for (const key of ['download', 'cache', 'patch', 'verify', 'grow', 'added', 'removed', 'renamed'])
    totals[key] = add(jobs, (j) => j.counts[key]);
  Object.assign(totals, scratch.summary(jobs));
  totals.margin = diskMargin(totals);
  totals.reserve = totals.cache + totals.grow + totals.spill + totals.margin;
  return totals;
}
function localPlan(g, report = {}, onMarkers) {
  check(g.target !== g.build,'Steam 尚未生成目标版本。请在下载页开始更新，准备完成后暂停并重新检测。','ARK-1101');
  report.target = true;
  check(
    g.pending && g.target !== g.build && BigInt(g.target) > BigInt(g.build) && g.branch === 'public',
    '仅支持 Steam 已排队的公开分支更新','ARK-1105',
  );
  installPath(g.root, true);
  const dir = path.join(g.apps, 'downloading');
  if (fs.existsSync(dir)) plain(dir, true);
  const markers = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  onMarkers?.(markers);
  const jobs = [];
  for (const d of g.depots) {
    const matches = markers
      .map((s) => s.match(new RegExp('^depot_' + d.id + '_' + d.old + '_(\\d+)\\.delta$')))
      .filter(Boolean);
    if (!matches.length) continue;
    check(matches.length === 1, '存在多个更新目标，请先在 Steam 中刷新下载','ARK-1104');
    report.delta = true;
    const target = matches[0][1];
    const get = (id) => {
      const file = path.join(g.steam, 'depotcache', d.id + '_' + id + '.manifest');
      check(fs.existsSync(file), '缺少本地清单，请先在 Steam 下载页检查更新','ARK-1103');
      plain(file);
      let m;
      try { m = loadManifest(file); }
      catch (e) {
        if (e.code==='ARK-1106') throw e;
        check(false,'清单解析失败，请通过 Steam 刷新更新。','ARK-1106'); }
      check(+m.depot_id === d.id && String(m.gid_manifest) === id, '清单编号不匹配','ARK-1106');
      return m;
    };
    jobs.push(makeJob({ ...d, target, marker: matches[0][0] }, get(d.old), get(target)));
  }
  check(jobs.length,'未找到差分文件。请在 Steam 下载页开始更新，准备完成后暂停并重新检测。','ARK-1102');
  const totals = summarize(jobs);
  for (const {d} of jobs) {
    const src = path.join(dir, d.marker);
    const saved = path.join(g.work, 'steam-backup', d.marker);
    if (!fs.existsSync(saved)) totals.reserve += plain(src).size;
  }
  const renamedBytes = add(jobs, j => add(j.layout, r => r.kind === 'renamed' ? r.size : 0));
  const structural = jobs.some(j => j.layout.length);
  check(
    jobs.length && (totals.verify > 0 || structural) &&
      (!g.stage || g.stage === totals.verify || (structural && g.stage === totals.verify - renamedBytes)),
    'Steam 差分清单尚不完整。请先让 Steam 尝试更新，暂停后重新检测。','ARK-1107',
  );
  const witnesses = [];
  if (structural) {
    for (const d of g.depots) {
      if (jobs.some(j => j.d.id === d.id)) continue;
      const file = path.join(g.steam, 'depotcache', d.id + '_' + d.old + '.manifest');
      check(fs.existsSync(file), '无法核实全部已安装内容库的文件归属，请使用 Steam 更新。','ARK-1108');
      plain(file);
      const m = loadManifest(file);
      check(+m.depot_id === d.id && String(m.gid_manifest) === d.old, '清单编号不匹配','ARK-1106');
      witnesses.push({ d: {...d, target:d.old}, targetHash:fingerprint(m),
        ownership: files(m).map(f => f.filename.toLowerCase()) });
    }
  }
  validatePlan(g,jobs,witnesses);
  report.manifests = true;
  return { jobs, totals, witnesses };
}
function validatePlan(g,jobs,witnesses) {
  const used = new Set();
  for (const j of jobs)
    for (const f of j.plan.files) {
      const name = confined(g.root, f.filename).toLowerCase();
      check(!used.has(name), '内容库文件相互重叠');
      used.add(name);
    }
  if (jobs.some(j=>j.layout.length)) {
    layoutOps.ownership(jobs, witnesses);
    layoutOps.preflight(g, jobs, fs.existsSync(path.join(g.work, 'started.json')));
  }
}
// The lock covers the whole installation, including queries without a queued target.
// Never start a different transaction on top of a partly written installation.
function checkRecovery(g) {
  const parent = path.dirname(g.work);
  if (!fs.existsSync(parent)) return;
  plain(parent,true);
  for (const name of fs.readdirSync(parent)) {
    if (!/^\d+-\d+$/.test(name) || name.split('-')[0]!==g.build || name===path.basename(g.work)) continue;
    const other = path.join(parent,name);
    plain(other,true);
    check(!fs.existsSync(path.join(other,'started.json')),
      '存在其他目标版本的未完成写入，请使用 Steam 验证游戏完整性。','ARK-2002');
  }
}
function identityOf({jobs,witnesses}) {
  return JSON.stringify(layoutOps.manifestChecks(jobs,witnesses)
    .map(j=>{
      const row=[j.d.id,j.d.old,j.d.target,j.sourceHash,j.targetHash];
      if(j.restored?.length||j.rebuild?.length){
        row.push(j.restored||[]);
        if(j.rebuild?.length)row.push(j.rebuild);
      }
      return row;
    }));
}
// Accounting never authorizes a write. Recovery still validates the plan,
// authenticates manifests and checks all final hashes before commit.
async function space(g,plan,recover,writing=false) {
  const {jobs,totals} = plan;
  scratch.refresh(plan);
  let allocated = 0;
  if (recover) {
    try {
      const id = identityOf(plan), marker = path.join(g.work,'started.json');
      check(plain(marker).size === Buffer.byteLength(id) && fs.readFileSync(marker,'utf8') === id,'Invalid plan');
      allocated = await layoutOps.allocated(g,jobs,id);
      for (const j of jobs) for (const f of j.plan.files) {
        if (j.missing?.includes(f)) {
          if (writing && installPath(confined(g.root,f.filename)).size===f.size) allocated+=f.size;
          continue;
        }
        if (f.size <= f.oldSize) continue;
        const st = installPath(confined(g.root,f.filename));
        if (st.size === f.size) allocated += Math.max(0,Math.min(st.size,(st.blocks || 0)*512)-f.oldSize);
      }
    } catch(e) {
      if (e.code === 'INSTALL_REDIRECT') throw e;
      check(false,'恢复记录或文件与补丁不一致，请使用 Steam 验证游戏完整性。','ARK-2002');
    }
  }
  const cached = writing ? totals.cache : module.exports.cacheSize(g,jobs);
  // Each live cycle block has a second durable copy. Completed writes hold
  // their copies until the next 64 MiB flush (plus one maximum-sized block).
  const journalBytes=g.durable ? jobs.reduce((max,j)=>Math.max(max,
    Math.min(j.counts.patch||0,(j.peak||0)+80*1024**2)),0) : 0;
  const needed = journalBytes+(writing ? totals.grow + (totals.spill || 0) + (totals.margin ?? 2*GiB) - allocated : totals.reserve - cached - allocated);
  return {allocated,cached,needed,journalBytes};
}
const {checkRemote}=require('./manifest-check');
function validateSource(g, jobs, recover, rebuilding = false) {
  const names = new Set();
  for (const j of jobs)
    for (const f of j.plan.files) {
      const name = confined(g.root, f.filename);
      check(!names.has(name.toLowerCase()), '内容库文件冲突');
      names.add(name.toLowerCase());
      if(rebuilding && recover && j.missing?.includes(f) && !fs.existsSync(name))continue;
      const st = installPath(name);
      check(
        st.size === f.oldSize || (recover && st.size === f.size),
        '安装文件长度异常，请使用 Steam 验证',
      );
    }
  for (const j of jobs)
    for (const f of j.plan.files)
      for (const o of f.ops)
        if (o.src) {
          const p = confined(g.root, o.src.file);
          if (!names.has(p.toLowerCase())) {
            installPath(p);
            names.add(p.toLowerCase());
          }
        }
}
async function digest(file, step) {
  const hash = crypto.createHash('sha1');
  for await (const part of fs.createReadStream(file, { highWaterMark: 4 * 1024 ** 2 })) {
    hash.update(part);
    if (step) await step(part.length);
  }
  return hash.digest('hex');
}
async function verifyOld(g, jobs, step) {
  for (const j of jobs)
    for (const f of j.plan.files) {
      const p = confined(g.root, f.filename);
      // Rebuild files are overwritten completely from downloaded target
      // chunks; their untrusted old bytes are never read or hashed as source.
      if (f.rebuild) { f.complete = false; continue; }
      const actual=await digest(p, (n) => step?.(n, j.d, f.filename));
      f.complete=false;
      if(actual===f.previous)continue;
      // A partial Steam update may have installed a whole target file already.
      // Only skip an exact target when no other operation needs its old bytes.
      if(actual===f.expected && f.size===f.oldSize && !j.plan.files.some(other=>
        other!==f && other.ops.some(o=>o.src?.file.toLowerCase()===f.filename.toLowerCase()))){
        f.complete=true;
        continue;
      }
      throw Object.assign(Error('原文件校验失败，请使用 Steam 验证游戏完整性'),
          {code:'ARK-4001',failedFile:path.win32.basename(f.filename)});
    }
}
function cacheFile(g, j, op) {
  const known=j.cachePaths?.get(op.sha);
  if (known) return known;
  const work=path.join(g.work, String(j.d.id), op.sha + '.chunk');
  if (fs.existsSync(work)) return work;
  // A Steam-delivered chunk (steamapps/content) can be the cache directly:
  // cached() still verifies its size and SHA-1 before anything uses it.
  const steam=g.apps && path.join(g.apps,'content',APP+'_'+j.d.id+'_'+op.sha+'.chunk');
  return steam && fs.existsSync(steam) ? steam : work;
}
function cached(g, j, op) {
  const p = cacheFile(g, j, op);
  if (!fs.existsSync(p) || plain(p).size !== op.len) return null;
  const b = fs.readFileSync(p);
  return sha(b) === op.sha ? b : null;
}
// Write and rename outside the main event loop. A cached block is used only
// after cached() verifies its size and SHA-1, so a block lost in a crash is
// simply fetched again: do not fsync every downloaded block here.
async function storeChunk(file,bytes) {
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  const handle=await fs.promises.open(temp,'wx');
  try {
    try {
      await handle.writeFile(bytes);
    } finally { await handle.close(); }
    await fs.promises.rename(temp,file);
  } catch(err) {
    await fs.promises.unlink(temp).catch(()=>{});
    throw err;
  }
}

// Rolling compressed bytes/s. A timer can expire samples even if a CDN stalls.
function downloadMeter(now=()=>performance.now()) {
  let start=now(), total=0;
  const samples=[];
  return (received=0,paused=false)=>{
    const at=now();
    if (paused) {
      samples.length=0;
      total=0;
      start=at;
      return 0;
    }
    if (received) {
      samples.push({at,received});
      total+=received;
    }
    while (samples.length && samples[0].at<=at-10000) total-=samples.shift().received;
    return total*1000/Math.min(10000,Math.max(1000,at-start));
  };
}

// Use verified network completions, not individual latency or local cache hits.
// Multiple workers may have waited for the very same initial server probe.
async function prefetch(g, jobs, fetch, step, gate, windowChanged = () => {}, options={}) {
  // Keep room for the OS and per-transfer encrypted, decoded and pending
  // write buffers. No fixed connection ceiling, including on a proxy.
  const capacity = () => Math.max(1, Math.floor((os.freemem()-1.125*GiB)/(64*2**20)));
  const manual=options.parallel || 0, now=options.now || (()=>performance.now());
  for (const j of jobs) {
    folder(path.join(g.work, String(j.d.id)));
    const iter = j.downloads.values();
    let target=manual || 8, limit=Math.min(target,capacity()), error;
    let lastLimit=0, plateau=0;
    let start=now(), count=0, retries=0, bytes=0, previous=0, declines=0;
    function sample(size,retried) {
      const time=now(), elapsed=time-start;
      count++; bytes+=size;
      if (retried) retries++;
      if (!manual && (retries>=Math.max(2,Math.ceil(limit/2)) || count>=Math.max(4,2*limit) || (count>=2 && elapsed>=8000))) {
        const rate=bytes/Math.max(1,elapsed);
        const measured=elapsed>=250 && previous>0;
        declines=measured && rate<previous*0.8 ? declines+1 : 0;
        // Stop climbing once extra connections stop buying throughput. Probe
        // again periodically so a temporary bottleneck doesn't pin the window.
        if(measured && limit>lastLimit && rate<previous*1.06) plateau=3;
        lastLimit=limit;
        if (retries>=2 && retries*4>=count) {
          target=Math.max(1,Math.floor(limit/2));
          declines=0;
        } else if (declines>=2) {
          target=Math.max(1,Math.floor(limit*0.8));
          plateau=2;
          declines=0;
        } else if (plateau>0) {
          plateau--;
        } else if (!retries && !declines) {
          // Probe upward even when successful chunks take several seconds.
          target=limit+Math.max(1,Math.ceil(limit/2));
        }
        previous=elapsed>=250 ? rate : 0;
        start=time;count=0;bytes=0;retries=0;
      }
      limit=Math.min(target,capacity());
    }
    let writing=0;
    async function transfer(op,pump) {
      await gate();
      if (error) return;
      step(0,j.d,op.file);
      let received=0;
      if (!cached(g,j,op)) {
        let retried=false;
        const buf=await fetch(j.d,op.sha,op.len,()=>{retried=true;},op.compressed);
        check(buf.length === op.len && sha(buf) === op.sha, '下载块校验失败');
        received=op.compressed;
        sample(received,retried);
        // Network slots are independent of queued flushes. Apply disk backpressure
        // at one window of pending writes and await every write on cancellation.
        writing++;
        try {
          pump();
          await (options.storeChunk || storeChunk)(cacheFile(g,j,op),buf);
        } finally { writing--; }
      }
      step(op.compressed,j.d,op.file,received);
    }
    await new Promise(resolve => {
      let active=0, exhausted=false, last=0;
      function pump() {
        while (!error && !exhausted && active-writing<limit && writing<=limit) {
          const item=iter.next();
          if (item.done) { exhausted=true; break; }
          if (last!==limit) { last=limit; windowChanged(limit); }
          active++;
          transfer(item.value,pump).catch(e=>{ error ??= e; }).finally(()=>{
            active--;
            pump();
          });
        }
        if (!active) resolve();
      }
      pump();
    });
    if (error) throw error;
    // Do not start a destructive write until every required chunk is on disk.
    let inspected=0;
    for (const op of j.downloads.values()) {
      if (++inspected % 64 === 0) {
        await new Promise(resolve=>setImmediate(resolve));
        await gate();
      }
      check(cached(g, j, op), '下载缓存损坏');
    }
  }
}
function cacheSize(g, jobs) {
  let bytes = 0;
  for (const j of jobs)
    for (const o of j.downloads.values()) {
      const p = cacheFile(g, j, o);
      if (fs.existsSync(p) && plain(p).size === o.len) bytes += o.len;
    }
  return bytes;
}
async function readAt(handle, offset, len) {
  const buf = Buffer.allocUnsafe(len);
  let n = 0;
  while (n < len) {
    const { bytesRead } = await handle.read(buf, n, len - n, offset + n);
    if (!bytesRead) break;
    n += bytesRead;
  }
  return buf.subarray(0, n);
}
// A resumed pass checks destinations first. A missing source can only be
// replaced by a verified matching block from an authorized Steam session.
async function writeJob(g, j, fetch, step, recover, guard, shared, remaining = diskMargin(j.counts)) {
  let owned, stash;
  const writer = guard || await guardFiles(g, [j]);
  const handles = new Map();
  const get = async (name) => {
    const file = confined(g.root, name),
      key = file.toLowerCase();
    if (!handles.has(key)) {
      installPath(file);
      handles.set(key, await fs.promises.open(file, 'r'));
    }
    return handles.get(key);
  };
  try {
    const { steps, spill } = scratch.arrange(j.plan, j.ramLimit);
    const disk = shared || (owned = scratch.open(g, spill,remaining));
    stash = scratch.liveStore(g,disk,remaining,Date.now,j.ramPeak);
    check(!spill || disk.capacity >= spill, '临时缓存预留空间不足，请重新检测。', 'ARK-2003');
    for (const f of j.plan.files) {
      const h = await get(f.filename);
      if ((await h.stat()).size < f.size) await writer.truncate(f.filename, f.size);
    }
    const journal=g.durable ? require('./recovery').journal(g,j) : null;
    let dirty = 0, last = Date.now();
    async function checkpoint(bytes) {
      dirty += bytes;
      if (dirty >= 64 * 1024 ** 2) {
        await writer.sync();
        journal?.synced();
        dirty = 0;
      }
      if (Date.now() - last > 5000) {
        if (g.file) checkIdle(g);
        writer.check();
        last = Date.now();
      }
    }
    const complete = new Set(j.plan.files.filter(f=>f.complete).map(f=>f.filename.toLowerCase()));
    // Up to four blocks of look-ahead: while the guard is writing a block,
    // read and SHA-1 check the next ones. A read is only started when it
    // cannot observe the write in flight: a source range that overlaps the
    // block just sent to the guard stops the look-ahead there. A stash step
    // is a barrier too: its fromStash users need the stash.put performed
    // when that step itself runs. Step order never changes; recovery stays
    // sequential.
    const overlaps=(a,b)=>a.file.toLowerCase()===b.file.toLowerCase() &&
      a.offset<b.offset+b.len && b.offset<a.offset+a.len;
    const ahead=new Map();
    const LOOKAHEAD=4;
    for (let index=0; index<steps.length; index++) {
      const s = steps[index];
      const o = s.op;
      const pre = ahead.get(index) || null;
      ahead.delete(index);
      if(complete.has(o.file)){
        if(!s.stash)step(o.len,j.d,o.file);
        continue;
      }
      if (s.stash) {
        const b = pre && pre.data ? pre.data : await readAt(await get(o.src.file), o.src.offset, o.len);
        if (b.length === o.len && sha(b) === o.sha) {
          journal?.protect(o,b);
          stash.put(s,b);
          await checkpoint(0);
        }
        continue;
      }
      const h = await get(o.file);
      const overlap=o.src && o.src.file.toLowerCase()===o.file.toLowerCase() &&
        Math.abs(o.src.offset-o.offset)<o.len;
      if (recover && sha(await readAt(h, o.offset, o.len)) === o.sha) {
        stash.drop(o);
        journal?.retire(o,s.fromStash||overlap);
        await checkpoint(0);
        step(o.len, j.d, o.file);
        continue;
      }
      if (pre && pre.error) throw pre.error;
      let b;
      if (pre && pre.data) b = pre.data;
      else if (o.type === 'download') b = cached(g, j, o);
      else if (s.fromStash) b = stash.take(o);
      else {
        b = await readAt(await get(o.src.file), o.src.offset, o.len);
        if (b.length !== o.len || sha(b) !== o.sha) b = null;
      }
      // cached() and disk.take() already verified their data. In-memory
      // cycle buffers are private and were verified when stashed.
      if (!b) {
        b = ((s.fromStash||overlap) && journal?.read(o)) || cached(g,j,o) || await fetch(j.d,o.sha);
        check(b.length === o.len && sha(b) === o.sha, '修复数据校验失败');
      }
      await checkpoint(0);
      if(overlap&&!s.fromStash)journal?.protect(o,b);
      const flight = writer.write(o.file, o.offset, b);
      if (!recover) {
        let j = index + 1;
        while (j < steps.length && j <= index + LOOKAHEAD) {
          if (ahead.has(j)) { j++; continue; }
          const ns = steps[j], no = ns.op;
          if (complete.has(no.file)) { j++; continue; }
          if (ns.fromStash) {
            try {
              const data = stash.take(no);
              if (data) ahead.set(j, { data });
            } catch (e) { ahead.set(j, { error: e }); break; }
            j++; continue;
          }
          if (no.type === 'download') {
            try { ahead.set(j, { data: cached(g, j, no) }); } catch {}
            j++; continue;
          }
          if (!no.src) break;
          if (overlaps({ file: o.file, offset: o.offset, len: o.len }, no.src)) break;
          const entry = { data: null };
          try {
            const buf = await readAt(await get(no.src.file), no.src.offset, no.len);
            if (buf.length === no.len && sha(buf) === no.sha) entry.data = buf;
          } catch {}
          ahead.set(j, entry);
          j++;
          if (ns.stash) break;
        }
      }
      await flight;
      journal?.retire(o,s.fromStash||overlap);
      await checkpoint(b.length);
      step(o.len, j.d, o.file);
    }
    // A crash can damage even a region that was originally marked "keep".
    if (recover) for (const f of j.plan.files) {
      const h = await get(f.filename);
      for (const o of f.ops) if (o.type === 'keep') {
        await checkpoint(0);
        if (sha(await readAt(h, o.offset, o.len)) === o.sha) continue;
        const b = cached(g,j,o) || await fetch(j.d, o.sha);
        check(b.length === o.len && sha(b) === o.sha, '修复数据校验失败');
        await writer.write(f.filename, o.offset, b);
        await checkpoint(b.length);
      }
    }
    for (const f of j.plan.files) {
      if ((await (await get(f.filename)).stat()).size !== f.size) await writer.truncate(f.filename, f.size);
    }
    await writer.sync();
    journal?.synced();
    writer.check();
  } finally {
    try { await Promise.all([...handles.values()].map(h => h.close())); }
    finally {
      try { try { stash?.close(); } finally { owned?.close(); } }
      finally { if (!guard) await writer.close(); }
    }
  }
}
async function verifyNew(g, jobs, step) {
  for (const j of jobs)
    for (const f of j.plan.files) {
      const p = confined(g.root, f.filename);
      check(
        installPath(p).size === f.size && (await digest(p, (n) => step(n, j.d, f.filename))) === f.expected,
        '新版本校验失败，未提交安装记录','ARK-4001',
      );
    }
}
function buildRecord(g, jobs) {
  let t = g.text;
  let total = g.size;
  const changes = new Map(jobs.map(j => [j.d.id,j]));
  for (const { d, size } of jobs) total += size - d.size;
  // Scope edits to the same section as parse(). Steam can reorder the fields.
  t = t.replace(/"InstalledDepots"\s*\{(?:[^{}]|\{[^{}]*\})*\}/i, section =>
    section.replace(/"(\d+)"\s*\{[^{}]*\}/g, (block,id) => {
      const job = changes.get(Number(id));
      if (!job) return block;
      const fields = [...block.matchAll(/("(manifest|size)"\s*")(\d+)"/gi)];
      check(fields.length === 2 && new Set(fields.map(f=>f[2].toLowerCase())).size === 2 &&
        fields.every(f=>f[2].toLowerCase()==='manifest' ? f[3]===job.d.old : Number(f[3])===job.d.size),
        '无法更新内容库记录');
      return block.replace(/("(manifest|size)"\s*")\d+"/gi, (_,head,key) =>
        head + (key.toLowerCase()==='manifest' ? job.d.target : job.size) + '"');
    }));
  for (const [key, value] of Object.entries({
    buildid: g.target,
    TargetBuildID: g.target,
    StateFlags: 4,
    SizeOnDisk: total,
    LastUpdated: Math.floor(Date.now() / 1000),
    ScheduledAutoUpdate: 0,
    BytesToDownload: 0,
    BytesDownloaded: 0,
    BytesToStage: 0,
    BytesStaged: 0,
    SingleFileUpdateMode: 0,
    UpdateResult: 0,
  })) {
    t = t.replace(new RegExp('("' + key + '"\\s+")[^"]*"', 'i'), (_, head) => head + value + '"');
  }
  const parsed = parse(t);
  check(
    parsed.build === g.target &&
      parsed.flags === 4 &&
      !parsed.stage &&
      !parsed.network &&
      parsed.size === total &&
      parsed.depots.length === g.depots.length,
    '无法生成 Steam 安装记录',
  );
  for (const j of jobs)
    check(
      parsed.depots.some((d) => d.id === j.d.id && d.old === j.d.target && d.size === j.size),
      '无法更新内容库记录',
    );
  return t;
}
function checkIdle(g) {
  const proc = require('./local').running();
  check(!proc.steam && !proc.game, '请完全退出 Steam 和 ARK 后继续');
  plain(g.file);
  check(fs.readFileSync(g.file, 'utf8') === g.text, 'Steam 安装记录已变更，请重新检测');
}
function fileHash(p) {
  plain(p);
  const fd = fs.openSync(p, 'r');
  try {
    const hash = crypto.createHash('sha256'), block = Buffer.alloc(1024 ** 2);
    let n;
    while ((n = fs.readSync(fd, block))) hash.update(block.subarray(0, n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}
function preserveMarkers(g, jobs) {
  jobs=jobs.filter(j=>j.d.marker);
  if (!jobs.length) return;
  const saved = path.join(g.work, 'steam-backup');
  folder(saved);
  for (const j of jobs) {
    const p = path.join(g.apps, 'downloading', j.d.marker),
      to = path.join(saved, j.d.marker);
    plain(p);
    if (!fs.existsSync(to)) {
      const tmp = to + '.' + crypto.randomUUID() + '.tmp';
      fs.copyFileSync(p, tmp, fs.constants.COPYFILE_EXCL);
      try {
        const fd = fs.openSync(tmp, 'r+');
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        check(fileHash(p) === fileHash(tmp), '差分清单备份校验失败');
        fs.renameSync(tmp, to);
      } catch (e) { fs.unlinkSync(tmp); throw e; }
    }
    check(fileHash(p) === fileHash(to), '差分清单备份校验失败');
  }
}
function commit(g, jobs, text, guard) {
  checkIdle(g);
  preserveMarkers(g, jobs);
  checkIdle(g);
  guard.check();
  // This atomic replacement is the only commit point. Until it succeeds
  // Steam's original markers remain in place and the same plan can resume.
  atomic(g.file, Buffer.from(text));
}
async function finishCleanup(steps) {
  let complete = true;
  for (const step of steps) {
    try { await step(); } catch { complete = false; }
  }
  return complete;
}
function cleanup(g, jobs) {
  let failed = false;
  for (const {d} of jobs) try {
    if (!d.marker) continue;
    const p = path.join(g.apps, 'downloading', d.marker);
    const backup = path.join(g.work, 'steam-backup', d.marker);
    if (fs.existsSync(backup) && fs.existsSync(p) && fileHash(p) === fileHash(backup)) fs.unlinkSync(p);
  } catch { failed = true; }
  for (const j of jobs)
    for (const o of j.downloads.values()) try {
      const p = cacheFile(g, j, o);
      if (fs.existsSync(p)) {
        plain(p);
        fs.unlinkSync(p);
      }
    } catch { failed = true; }
  check(!failed,'安装已完成，部分临时缓存保留在游戏库。','ARK-5001');
}
module.exports = {
  storeChunk, cacheFile, space, identityOf, finishCleanup, validatePlan, checkRecovery,
  preserveMarkers,
  digest,
  cached,
  guardFiles,
  makeJob,
  localPlan,
  checkRemote,
  summarize,
  validateSource,
  verifyOld,
  prefetch,
  downloadMeter,
  cacheSize,
  writeJob,
  verifyNew,
  buildRecord,
  commit,
  checkIdle,
  cleanup,
};
