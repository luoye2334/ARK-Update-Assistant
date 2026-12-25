'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const L=require('../src/local'), E=require('../src/engine'), net=require('../src/connection');
const {create}=require('../src/controller'), network=require('../src/network');
const base=2399831, dlc=3675020;
const installed='2361110110825778296', target='5515816407087574530';
function fixture(t) {
  const tmp=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(tmp,'ark-online-'));
  t.after(()=>{assert.equal(path.dirname(fs.realpathSync(dir)),tmp);fs.rmSync(dir,{recursive:true,force:true});});
  const root=path.join(dir,'game'), file=path.join(dir,'appmanifest_2399830.acf');
  const text='"AppState" {\n"appid" "2399830"\n"installdir" "ARK"\n"buildid" "26821536"\n"StateFlags" "4"\n"SizeOnDisk" "6"\n"InstalledDepots" {\n"2399831" { "manifest" "'+installed+'" "size" "3" }\n"3675020" { "manifest" "11" "size" "3" "dlcappid" "3675020" }\n}\n}';
  fs.mkdirSync(root);fs.writeFileSync(file,text);
  const g={...L.parse(text),file,text,root,apps:dir,steam:dir,free:12*2**30,work:path.join(dir,'.ark-update-assistant','2399830','26821536-26821536')};
  const data={[installed]:'AAA',[target]:'BBB',11:'CCC',12:'DDD'};
  const read=id=>fs.readFileSync(path.join(root,id+'.bin'),'utf8');
  for(const d of g.depots)fs.writeFileSync(path.join(root,d.id+'.bin'),data[d.old]);
  const apps={2399830:{appinfo:{depots:{branches:{public:{buildid:'27347080'}},
    [base]:{manifests:{public:{gid:target}}},999:{manifests:{public:{gid:'13'}}}}}},
    [dlc]:{appinfo:{depots:{[dlc]:{manifests:{public:{gid:'12'}}}}}}};
  const client={
    getContentServers:async()=>({servers:[{Host:'example.invalid',https_support:'mandatory'}]}),
    getRawManifest:async(owner,id,gid)=>{
      const sha=L.sha(data[gid]);
      return {manifest:Buffer.from(JSON.stringify({depot_id:id,gid_manifest:gid,
        files:[{filename:id+'.bin',size:3,sha_content:sha,chunks:[{offset:0,cb_original:3,cb_compressed:3,sha}]}]}))};
    }
  };
  const mock=(obj,k,fn)=>t.mock.method(obj,k,fn);
  mock(L,'locate',({report})=>{report.libraries=1;return {...g};});
  mock(L,'running',()=>({game:false,steam:false}));mock(L,'client',()=>({game:false,steam:false}));
  mock(require('steam-user/components/content_manifest.js'),'parse',buf=>JSON.parse(buf));
  mock(network,'resolveRoute',()=>({label:'test'}));mock(network,'activate',()=>({close(){}}));
  mock(net,'signIn',async()=>client);
  mock(net,'metadata',async()=>apps);
  mock(net,'downloader',()=>async(d,hash)=>Buffer.from(Object.values(data).find(v=>L.sha(v)===hash)));
  const c=create(require('../src/profile').profile(dir),'zh-CN');
  const s=c.state;
  s.mode='online'; // Exercise the independent transport explicitly.
  c.action('notice-once');
  async function run(key) {
    c.action(key);
    for(let i=0;i<1500;i++){
      if(!s.busy||s.phase==='review' && key==='start')return;
      await new Promise(r=>setTimeout(r,10));
    }
    assert.fail(s.message);
  }
  t.after(async()=>{if(s.phase==='review')await run('cancel');});
  return {dir,g,s,apps,run,read,client};
}
test('no queue, cache or markers: discover both changed depots, require confirmation, verify and commit',async t=>{
  const {dir,g,s,run,read}=fixture(t);
  await run('scan');assert.equal(s.phase,'online');
  await run('start');assert.equal(s.phase,'review',s.message);
  assert.equal(s.install.target,'27347080');
  assert.equal(s.totals.download,6);
  assert.equal(read(base),'AAA');assert.equal(read(dlc),'CCC');
  assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
  assert(!fs.existsSync(path.join(dir,'downloading')));
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(read(base),'BBB');assert.equal(read(dlc),'DDD');
  const saved=L.parse(fs.readFileSync(g.file,'utf8'));
  assert.equal(saved.build,'27347080');assert.equal(saved.pending,false);
  assert.deepEqual(saved.depots.map(d=>d.old),[target,'12']);
  assert(!fs.existsSync(path.join(dir,'downloading')));
});
for(const build of ['27347080','27347081'])test('3206 accepts changed public manifests after self-check when build is '+build,async t=>{
  const {g,s,run,read}=fixture(t);
  g.build=build;g.target=build;
  await run('scan');assert.equal(s.phase,'online',s.message);
  await run('start');assert.equal(s.phase,'review',s.message);
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(read(base),'BBB');
  assert.equal(L.parse(fs.readFileSync(g.file,'utf8')).build,'27347080');
});
test('partial old queue is ignored, unchanged DLC untouched and cancellation leaves the original record',async t=>{
  const {dir,g,s,apps,run,read}=fixture(t);
  fs.mkdirSync(path.join(dir,'downloading'));
  const stale=path.join(dir,'downloading','depot_3675020_11_12.delta');
  fs.writeFileSync(stale,'other');g.stage=777;g.pending=true;g.target='26900000';
  apps[dlc].appinfo.depots[dlc].manifests.public.gid='11';
  await run('scan');assert.equal(s.phase,'online');
  await run('start');assert.equal(s.phase,'review',s.message);
  assert.equal(s.totals.download,3);
  await run('cancel');assert.equal(s.phase,'online');
  assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
  await run('start');await run('confirm-skip');
  assert.equal(s.phase,'finished',s.message);assert.equal(read(dlc),'CCC');
  assert.equal(fs.readFileSync(stale,'utf8'),'other');
});
test('target changed during review cannot reach a write',async t=>{
  const {g,s,run,apps,read}=fixture(t);
  await run('scan');assert.equal(s.phase,'online');await run('start');
  apps[2399830].appinfo.depots.branches.public.buildid='27347081';
  await run('confirm-skip');assert.equal(s.diagnostic.code,'ARK-3204');
  assert.equal(read(base),'AAA');assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
});
test('no update, missing DLC metadata, wrong manifest and unsupported branch all stop before writes',async t=>{
  const {s,apps,run,client,g,read}=fixture(t);
  const info=apps[2399830].appinfo.depots;
  info.branches.public.buildid=g.build;info[base].manifests.public.gid=installed;
  apps[dlc].appinfo.depots[dlc].manifests.public.gid='11';
  await run('scan');assert.equal(s.phase,'online');await run('start');assert.equal(s.phase,'current');
  info.branches.public.buildid='27347080';info[base].manifests.public.gid=target;
  apps[dlc].appinfo.depots[dlc].manifests.public.gid=Number(target);
  await run('scan');await run('start');assert.equal(s.diagnostic.code,'ARK-3201');
  apps[dlc].appinfo.depots[dlc].manifests.public.gid='11';
  client.getRawManifest=async()=>({manifest:Buffer.from('{"depot_id":999,"gid_manifest":"1"}')});
  await run('scan');await run('start');assert.equal(s.diagnostic.code,'ARK-3205');
  g.branch='beta';await run('scan');assert.equal(s.diagnostic.code,'ARK-1105');
  assert.equal(read(base),'AAA');
});
test('unfinished write to a different build prevents replanning or switching around recovery',async t=>{
  const {s,run,g,read}=fixture(t);
  const other=path.join(path.dirname(g.work),'26821536-27000000');
  fs.mkdirSync(other,{recursive:true});fs.writeFileSync(path.join(other,'started.json'),'[]');
  await run('scan');assert.equal(s.phase,'online');await run('start');
  assert.equal(s.diagnostic.code,'ARK-2002');assert.equal(read(base),'AAA');
});
test('missing historical manifest gives actionable fallback without switching modes or committing',async t=>{
  const {s,client,g,run}=fixture(t);
  client.getRawManifest=async()=>{throw Object.assign(Error('HTTP 403'),{status:403});};
  await run('scan');await run('start');
  assert.equal(s.diagnostic.code,'ARK-3207');
  assert.equal(s.mode,'online');
  assert.match(s.message,/备用方案/);
  assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
});
test('reject an empty target and a source with the wrong installed size before confirmation',async t=>{
  const {s,g,run,client}=fixture(t);
  const original=client.getRawManifest;
  const wrong=async(owner,id,gid)=>gid===target?
    {manifest:Buffer.from(JSON.stringify({depot_id:id,gid_manifest:gid,files:[]}))}:
    original(owner,id,gid);
  client.getRawManifest=wrong;
  await run('scan');await run('start');
  assert.equal(s.diagnostic?.code,'ARK-3205');
  client.getRawManifest=original;
  g.depots[0].size=44;
  await run('scan');await run('start');assert.equal(s.diagnostic?.code,'ARK-3205');
  assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
});
test('online recovery after a write interruption reauthenticates and finishes the same plan',async t=>{
  const {g,s,run,read}=fixture(t);
  const write=E.writeJob;
  const stop=t.mock.method(E,'writeJob',async(...args)=>{
    await write(...args);throw Error('forced interruption');
  });
  await run('scan');await run('start');await run('confirm-skip');
  assert.equal(s.phase,'error');assert.equal(read(base),'BBB');assert.equal(read(dlc),'CCC');
  assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
  stop.mock.restore();
  await run('scan');await run('start');
  assert.equal(s.phase,'review',s.message);assert(s.recovery);
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);assert.equal(read(dlc),'DDD');
});
test('online structural changes check ownership with an unchanged DLC',async t=>{
  const {s,run,client,apps,read}=fixture(t);
  apps[dlc].appinfo.depots[dlc].manifests.public.gid='11';
  const original=client.getRawManifest;
  client.getRawManifest=async(owner,id,gid)=>{
    const m=JSON.parse((await original(owner,id,gid)).manifest);
    if(gid===target||id===dlc)m.files[0].filename='shared.bin';
    return {manifest:Buffer.from(JSON.stringify(m))};
  };
  await run('scan');await run('start');assert.equal(s.phase,'error');
  assert.match(s.message,/归属/);assert.equal(read(base),'AAA');
});
test('a newer public build affecting only uninstalled content is read-only, never a fake commit',async t=>{
  const {g,apps,s,run,client,read}=fixture(t);
  apps[2399830].appinfo.depots[base].manifests.public.gid=installed;
  apps[dlc].appinfo.depots[dlc].manifests.public.gid='11';
  client.getRawManifest=async()=>assert.fail('unexpected manifest download');
  await run('scan');await run('start');
  assert.equal(s.phase,'current',s.message);assert.match(s.message,/Steam 同步/);
  assert.equal(read(base),'AAA');assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
  const dir=path.join(path.dirname(g.work),'26821536-27347080');
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'started.json'),'[]');
  await run('scan');await run('start');
  assert.equal(s.diagnostic.code,'ARK-2002');
});
test('legitimate ACF field ordering is preserved and a matching unrelated section stays untouched',async t=>{
  const {g,run,s,read}=fixture(t);
  const block='"2399831" { "manifest" "'+installed+'" "size" "3" }';
  const extra='"Other" { '+block+' }';
  g.text=g.text.replace(block,'"2399831" { "Size" "3" "Manifest" "'+installed+'" }')
    .replace('"InstalledDepots"',extra+'\n"InstalledDepots"');
  fs.writeFileSync(g.file,g.text);
  await run('scan');await run('start');assert.equal(s.phase,'review',s.message);
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  const saved=fs.readFileSync(g.file,'utf8');
  assert(saved.includes(extra));assert.equal(L.parse(saved).depots[0].old,target);
  assert.equal(read(base),'BBB');
});
function paused1558(t, state='"StateFlags" "1558" "TargetBuildID" "25338022"') {
  const setup=fixture(t),{g}=setup;
  g.text=g.text.replace('"StateFlags" "4"',state);
  Object.assign(g,L.parse(g.text));
  fs.writeFileSync(g.file,g.text);
  return setup;
}
test('1556 with explicit empty transfer counters still requires Steam exit and confirmation',async t=>{
  const {g,s,run,read}=paused1558(t,'"StateFlags" "1556" "BytesDownloaded" "0" "BytesStaged" "0"');
  L.client.mock.mockImplementation(()=>({steam:true,game:false}));
  await run('scan');assert.equal(s.diagnostic.code,'ARK-1109');assert.match(s.message,/退出 Steam/);
  L.client.mock.mockImplementation(()=>({steam:false,game:false}));
  await run('scan');assert.equal(s.phase,'online',s.message);
  await run('start');assert.equal(s.phase,'review',s.message);
  assert.equal(read(base),'AAA');assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(read(base),'BBB');assert.equal(L.parse(fs.readFileSync(g.file,'utf8')).flags,4);
});
test('1556 with missing or nonzero counters cannot start an update',async t=>{
  const {g,s,run}=paused1558(t,'"StateFlags" "1556"');
  for(const fields of ['', '"BytesStaged" "0"', '"BytesDownloaded" "1" "BytesStaged" "0"',
                       '"BytesDownloaded" "0" "BytesStaged" "8"']){
    Object.assign(g,L.parse(g.text.replace('"StateFlags"',fields+' "StateFlags"')));
    await run('scan');assert.equal(s.diagnostic.code,'ARK-1109');
  }
});
test('1558 waits for Steam exit and checks official manifests before a confirmed patch',async t=>{
  const {g,s,run,read}=paused1558(t);
  L.client.mock.mockImplementation(()=>({steam:true,game:false}));
  await run('scan');assert.equal(s.diagnostic.code,'ARK-1109');
  assert.equal(s.install.flags,1558);assert.match(s.message,/退出 Steam/);
  L.client.mock.mockImplementation(()=>({steam:false,game:false}));
  await run('scan');assert.equal(s.phase,'online',s.message);
  await run('start');assert.equal(s.phase,'review',s.message);
  assert.equal(read(base),'AAA');assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(read(base),'BBB');assert.equal(L.parse(fs.readFileSync(g.file,'utf8')).flags,4);
});
test('1558 cannot bypass a failed old-file hash or commit an invalid patch',async t=>{
  const {g,s,run,read}=paused1558(t);
  fs.writeFileSync(path.join(g.root,base+'.bin'),'XYZ');
  await run('scan');await run('start');assert.equal(s.phase,'review',s.message);
  await run('confirm-skip');assert.equal(s.diagnostic.code,'ARK-4001');assert.equal(s.failedFile,base+'.bin');
  assert.equal(read(base),'XYZ');assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
});
function diskPlan(t) {
  const setup=fixture(t);
  const {g,client}=setup;
  const source={ [installed]:'ABC', 11:'DEF' };
  for(const item of g.depots) fs.writeFileSync(path.join(g.root,item.id+'.bin'),source[item.old]);
  client.getRawManifest=async(owner,id,gid)=>{
    const bytes=source[gid] || (id===base?'BAC':'EDF');
    const chunks=[...bytes].map((v,offset)=>({sha:L.sha(v),offset,cb_original:1,cb_compressed:1}));
    return {manifest:Buffer.from(JSON.stringify({depot_id:id,gid_manifest:gid,
      files:[{filename:id+'.bin',size:3,sha_content:L.sha(bytes),chunks}]}))};
  };
  t.mock.method(os,'freemem',()=>0);
  return setup;
}
test('two-depot online controller reserves one anonymous scratch file before writing',async t=>{
  const {s,g,run,read}=diskPlan(t);
  const open=fs.openSync;
  let scratchFiles=0;
  t.mock.method(fs,'openSync',function(name,...args){
    if(path.basename(String(name)).startsWith('cycle-')){
      scratchFiles++;
      assert(!fs.existsSync(path.join(path.dirname(name),'started.json')));
    }
    return open(name,...args);
  });
  await run('scan');await run('start');
  assert.equal(s.phase,'review',s.message);
  assert.equal(s.totals.journalBytes,2);
  assert.equal(s.totals.needed,256*2**20+4096+2);
  assert.equal(s.totals.spill,4096);
  assert.equal(scratchFiles,0);
  await run('confirm-skip');
  assert.equal(s.phase,'finished',s.message);
  assert.equal(scratchFiles,1);
  assert.equal(read(base),'BAC');assert.equal(read(dlc),'EDF');
  assert.equal(L.parse(fs.readFileSync(g.file,'utf8')).build,'27347080');
});
test('no scratch allocation means no started marker or writes, even on the second drive check',async t=>{
  const {s,g,run,read}=diskPlan(t);
  await run('scan');await run('start');assert.equal(s.phase,'review');
  t.mock.method(fs,'ftruncateSync',()=>{throw Object.assign(Error('ENOSPC'),{code:'ENOSPC'});});
  await run('confirm-skip');
  assert.equal(s.diagnostic.code,'ARK-2001');
  assert.equal(read(base),'ABC');assert.equal(read(dlc),'DEF');
  assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
  const dir=path.join(path.dirname(g.work),'26821536-27347080');
  assert(!fs.existsSync(path.join(dir,'started.json')));
  assert(!fs.readdirSync(dir).some(name=>name.startsWith('cycle-')));
});
test('manual fallback still requires Steam markers and can switch back',async t=>{
  const {g,s,run}=fixture(t);
  g.pending=true;g.target='27347080';
  await run('scan-legacy');assert.equal(s.diagnostic.code,'ARK-1102');
  await run('scan-online');assert.equal(s.phase,'online');
});

test('locked with missing files is actionable in all modes and never starts a repair write',async t=>{
  const {g,s,run,read}=paused1558(t);
  for(const flags of [54,566,1044,1046]){
    g.flags=flags;
    for(const key of ['scan-client','scan-online','scan-legacy']){
      await run(key);
      assert.equal(s.diagnostic?.code,'ARK-1109',s.message);
      assert.match(s.message,flags<1000?/文件缺失并锁定/:/暂停 ARK/);
      if(flags===566)assert.match(s.message,/已暂停/);
      assert.equal(s.install.flags,flags);
      assert.equal(read(base),'AAA');
    }
  }
});
async function oldCache(t,mutate=()=>{}){
  const ctx=fixture(t),{g,client}=ctx;
  const load=client.getRawManifest;
  const old=JSON.parse((await load(2399830,base,installed)).manifest);
  mutate(old);
  const cache=path.join(g.steam,'depotcache');
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache,base+'_'+installed+'.manifest'),JSON.stringify(old));
  client.getRawManifest=async(owner,id,gid)=>{
    if(gid===installed)throw Error('HTTP 404');
    return load(owner,id,gid);
  };
  return ctx;
}
test('3207 exact local history plus authenticated target still requires confirmation and verifies data',async t=>{
  const {s,run,read}=await oldCache(t);
  await run('scan');await run('start');assert.equal(s.phase,'review',s.message);
  assert.equal(s.localSource,true);assert.equal(read(base),'AAA');
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(read(base),'BBB');assert.equal(read(dlc),'DDD');
});
for(const [what,mutate,code] of [
  ['wrong id',m=>m.depot_id++,'ARK-3207'],
  ['wrong revision',m=>m.gid_manifest=target,'ARK-3207'],
  ['wrong size',m=>m.files[0].size++,'ARK-3205'],
  ['local-only deletion',m=>m.files[0].filename='extra.bin','ARK-3207'],
])test('history fallback rejects '+what,async t=>{
  const {s,run,read}=await oldCache(t,mutate);
  await run('scan');await run('start');
  assert.equal(s.diagnostic?.code,code,s.message);assert.equal(read(base),'AAA');
});
test('a missing target cannot be replaced by a cached manifest',async t=>{
  const {s,run,client,read}=await oldCache(t);
  client.getRawManifest=async()=>{throw Error('HTTP 403');};
  await run('scan');await run('start');
  assert.equal(s.diagnostic?.code,'ARK-3104',s.message);assert.equal(read(base),'AAA');
});

test('one stale CDN 404 is retried on a different server before local fallback',async t=>{
  const {s,run,client}=fixture(t),load=client.getRawManifest,seen=[];
  client.getContentServers=async()=>({servers:['a.invalid','b.invalid'].map(Host=>({Host,https_support:'mandatory'}))});
  client.getRawManifest=async function(owner,id,gid){
    if(gid===installed){
      seen.push((await this.getContentServers()).servers[0].Host);
      if(seen.length===1)throw Error('HTTP 404');
    }
    return load(owner,id,gid);
  };
  await run('scan');await run('start');
  assert.deepEqual(seen,['a.invalid','b.invalid']);
  assert.equal(s.phase,'review',s.message);assert.equal(s.localSource,false);
});

test('1044 with a current build and staged bytes needs Steam completion, including after pause',async t=>{
  const {g,s,run}=paused1558(t,'"StateFlags" "1044" "BytesDownloaded" "55151648" "BytesStaged" "84952543"');
  assert.equal(g.target,g.build);
  for(const flags of [1044,1046,1558]){
    g.flags=flags;
    for(const key of ['scan-client','scan-online','scan-legacy']){
      await run(key);
      assert.equal(s.diagnostic.code,'ARK-1109');assert.match(s.message,/已暂存部分游戏数据/);
    }
  }
  assert.equal(fs.readFileSync(g.file,'utf8'),g.text);
});
