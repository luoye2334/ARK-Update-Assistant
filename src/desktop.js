'use strict';
// No login material passes through this transport. Steam resolves its own
// session and CDN. All commands are fixed, with numeric IDs and manifest SHA-1s.
const fs=require('node:fs'), path=require('node:path');
const run=require('node:util').promisify(require('node:child_process').execFile);
const {setTimeout:delay}=require('node:timers/promises');
const L=require('./local'), E=require('./engine'), P=require('./plan');
const {publicPlan}=require('./manifest-check');
const {openProducts}=require('./steam-catalog');
const {check}=L;
function problem(code) {
  const messages={
    3301:'Steam 版本缓存或内容清单不完整。请让 Steam 同步后重新检测，或切换独立下载。',
    3302:'请登录 Steam 桌面客户端并退出游戏，再重新检测。也可切换独立下载。',
    3303:'Steam 已开始暂存或安装记录已变化。请检查下载页并重新检测。',
    3304:'Steam 未返回可验证的数据块。缓存已保留，请检查下载页或切换独立下载。',
    3305:'请先保存其他游戏并从托盘退出 Steam，然后重新检测。已下载的数据会保留。',
    3306:'未能确认本机 Steam 客户端，请使用独立下载。',
    3307:'写入已暂停。请保持 Steam 关闭并切换独立下载，重新检测以补齐修复块。',
    3308:'恢复记录与当前清单不匹配。已保留缓存，请使用 Steam 验证安装。',
  };
  return Object.assign(Error(messages[code]),{code:'ARK-'+code});
}
function targets(g) {
  let db;
  try {
    db=openProducts(g.steam);
    const apps=Object.create(null);
    for(const id of new Set([L.APP,...g.depots.map(d=>d.owner)]))
      apps[id]={appinfo:db.get(id)};
    // InstalledDepots is the entire scope, regardless of map name or account.
    return publicPlan(g,apps);
  } catch { throw problem(3301); }
  finally { db?.close(); }
}
function load(g,id,gid){
  try {
    const file=path.join(g.steam,'depotcache',id+'_'+gid+'.manifest');
    L.plain(file);
    const m=P.loadManifest(file);
    if(+m.depot_id!==id || String(m.gid_manifest)!==gid || m.filenames_encrypted)throw problem(3301);
    return m;
  } catch {throw problem(3301);}
}
function stable(g){
  L.plain(g.file);
  if(fs.readFileSync(g.file,'utf8')!==g.text)throw problem(3303);
  const stage=path.join(g.apps,'downloading',String(L.APP));
  if(fs.existsSync(stage)){
    L.plain(stage,true);
    if(fs.readdirSync(stage).length)throw problem(3303);
  }
}
function snapshot(g,plan){
  stable(g);
  const {build,changed}=module.exports.targets(g);
  if(build!==g.target || changed.length!==plan.jobs.length ||
    !plan.jobs.every(j=>changed.some(d=>d.id===j.d.id&&d.target===j.d.target)))throw problem(3303);
}
// A locked+missing flag alone does not identify a damaged file. For an
// untouched transfer, reconcile against all installed Steam manifests. Missing
// files that still belong to a changed depot become ordinary verified additions.
// Resume replays only the selected manifest names, never paths from the journal.
function repairSelection(g){
  const marker=path.join(g.work,'started.json');
  if(!fs.existsSync(marker))return null;
  try{
    if(L.plain(marker).size>16*1024**2)throw problem(3308);
    const rows=JSON.parse(fs.readFileSync(marker,'utf8'));
    const restored=new Map(),rebuild=new Map();
    for(const r of rows){
      if(Array.isArray(r[5])&&r[5].length)restored.set(r[0],new Set(r[5]));
      if(Array.isArray(r[6])&&r[6].length){
        const files=new Map();
        for(const item of r[6])if(Array.isArray(item))files.set(String(item[0]).toLowerCase(),item[1]);
        rebuild.set(r[0],files);
      }
    }
    return {restored,rebuild};
  }catch{throw problem(3308);}
}
function repairJob(g,d,prev,dest,selection,audit){
  const old=prev.files.filter(f=>!(f.flags&64));
  const current=new Map(dest.files.filter(f=>!(f.flags&64)).map(f=>[f.filename,f]));
  const rebuild=g.rebuild?.get(d.id)||selection?.rebuild?.get(d.id)||null;
  const rebuildGood=g.rebuildGood?.get(d.id)||null;
  const restored=[];
  for(const f of old){
    const next=current.get(f.filename);
    if(!next)continue;
    // Keep this file in place. E.makeJob receives the rebuild map and forces
    // every target chunk to be downloaded, never reusing its damaged bytes.
    if(rebuild?.has(f.filename.toLowerCase()))continue;
    const file=L.confined(g.root,f.filename);
    const selected=selection?.restored?.get(d.id);
    if(selection ? !!selected?.has(f.filename) : !fs.lstatSync(file,{throwIfNoEntry:false})){
      restored.push(f.filename);
    }else if(f.size===next.size && f.sha_content===next.sha_content){
      audit.push({name:f.filename,hash:f.sha_content,size:f.size,d});
    }
  }
  const added=new Set(restored);
  const job=E.makeJob(d,{...prev,files:prev.files.filter(f=>!added.has(f.filename))},dest,rebuild,rebuildGood);
  // Never turn a missing file into a rename or a deletion.
  const additions=new Set(job.layout.filter(r=>r.kind==='added').map(r=>r.to));
  if(restored.some(n=>!additions.has(n)))throw problem(3308);
  job.restored=restored;
  const rebuilt=job.plan.files.filter(f=>f.rebuild)
    .map(f=>[f.filename,f.oldSize]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  if(rebuilt.length)job.rebuild=rebuilt;
  job.sourceHash=P.fingerprint(prev);
  return job;
}
function inspectFile(g,f){
  const file=L.confined(g.root,f.name);
  if(!fs.lstatSync(file,{throwIfNoEntry:false}) || L.installPath(file).size!==f.size || !/^[a-f0-9]{40}$/.test(f.hash))
    throw Object.assign(Error('原文件校验失败，请使用 Steam 验证游戏完整性'),{code:'ARK-4001',failedFile:path.win32.basename(f.name)});
  return file;
}
async function verifyUnchanged(g,plan,step,gate){
  for(const f of plan.audit){
    await gate();
    const actual=await E.digest(inspectFile(g,f),async n=>{step(n,f.d,f.name);await gate();});
    if(actual!==f.hash)throw Object.assign(Error('原文件校验失败，请使用 Steam 验证游戏完整性'),
      {code:'ARK-4001',failedFile:path.win32.basename(f.name)});
  }
}
async function goodChunks(file,spec,actualSize,gate=async()=>{}){
  const good=new Set();
  let handle;
  try{ handle=await fs.promises.open(file,'r'); }catch{ return good; }
  try{
    let buf=null;
    for(const c of spec.chunks){
      if(c.offset+c.cb_original>actualSize)continue;
      if(!buf||buf.length<c.cb_original)buf=Buffer.allocUnsafe(c.cb_original);
      const view=buf.subarray(0,c.cb_original);
      const {bytesRead}=await handle.read(view,0,view.length,c.offset);
      if(bytesRead===view.length && L.sha(view)===c.sha)good.add(c.sha);
      await gate();
    }
  }finally{ await handle.close(); }
  return good;
}
// The assistant's own read-only verification of the installed build. It is
// only used for blocked Steam states that have no transfer progress. For a
// mismatched file, goodChunks() identifies the chunks that still match the
// installed manifest; only the remaining chunks have to be downloaded.
async function auditInstalled(g, gate=async()=>{}, progress=()=>{}){
  const {changed}=module.exports.targets(g);
  const lists=[];
  let total=0;
  for(const d of changed){
    const prev=load(g,d.id,d.old);
    const files=prev.files.filter(f=>!(f.flags&64));
    for(const f of files)total+=f.size;
    lists.push({d,files});
  }
  const mismatch=[],missing=[];
  let done=0;
  progress(0,total);
  for(const {d,files} of lists){
    for(const f of files){
      await gate();
      const p=L.confined(g.root,f.filename);
      let st;
      try{ st=L.installPath(p); }
      catch(e){ if(e.code==='ENOENT'){missing.push({d,f});continue;} throw e; }
      if(st.size!==f.size){
        mismatch.push({d,f,actualSize:st.size,good:await goodChunks(p,f,st.size,gate)});
        done+=f.size;progress(done,total);continue;
      }
      const actual=await E.digest(p,async n=>{
        done+=n;progress(done,total);await gate();
      });
      if(actual!==f.sha_content)
        mismatch.push({d,f,good:await goodChunks(p,f,st.size,gate)});
    }
  }
  return {changed,mismatch,missing,total};
}
function discover(g){
  const {build,changed}=module.exports.targets(g);
  // allowMismatch is set by the controller only after its own SHA-1 audit of
  // the installed files (and, when needed, the explicit damaged-file rebuild).
  // A changed manifest is then actionable even if buildid did not increase.
  if(!g.allowMismatch && (BigInt(build)<BigInt(g.build) || (g.pending && g.target!==g.build && g.target!==build)))throw problem(3301);
  const next={...g,target:build,work:path.join(path.dirname(g.work),g.build+'-'+build)};
  E.checkRecovery(next);
  if(build===g.build && !changed.length && !g.pending && g.flags===4 && !g.interrupted)return {current:true};
  if(!changed.length || (build===g.build && !g.allowMismatch))throw problem(3301);
  if(!g.emptyTransfer)throw problem(3303);
  stable(g);
  const audit=[],selection=g.reconcile?repairSelection(next):null;
  const jobs=changed.map(d=>{
    const prev=load(g,d.id,d.old), dest=load(g,d.id,d.target);
    if(prev.files.reduce((n,f)=>n+((f.flags&64)?0:f.size),0)!==d.size ||
       !dest.files.some(f=>!(f.flags&64)&&f.size>0))throw problem(3301);
    const marker='depot_'+d.id+'_'+d.old+'_'+d.target+'.delta';
    if(fs.existsSync(path.join(g.apps,'downloading',marker)))d.marker=marker;
    return g.reconcile ? repairJob(g,d,prev,dest,selection,audit) : E.makeJob(d,prev,dest);
  });
  const witnesses=[];
  if(g.reconcile || jobs.some(j=>j.layout.length)){
    for(const d of g.depots)if(!jobs.some(j=>j.d.id===d.id)){
      const m=load(g,d.id,d.old);
      if(g.reconcile){
        const files=m.files.filter(f=>!(f.flags&64));
        if(files.reduce((n,f)=>n+f.size,0)!==d.size)throw problem(3301);
        // In self-check takeover mode only the changed depots were verified.
        // Leave untouched depots to Steam instead of hashing them twice.
        if(!g.takeover)for(const f of files)audit.push({name:f.filename,hash:f.sha_content,size:f.size,d});
      }
      witnesses.push({d:{...d,target:d.old},targetHash:P.fingerprint(m),
        ownership:m.files.filter(f=>!(f.flags&64)).map(f=>f.filename.toLowerCase())});
    }
  }
  E.validatePlan(next,jobs,witnesses);
  for(const f of audit)inspectFile(next,f);
  if(g.missingExe && !g.interrupted && !jobs.some(j=>j.restored?.some(n=>/^ShooterGame[\\/]Binaries[\\/]Win64[\\/]ArkAscended\.exe$/i.test(n))))
    throw problem(3308);
  const totals=E.summarize(jobs);
  if(!totals.verify&&!jobs.some(j=>j.layout.length))throw problem(3301);
  for(const {d} of jobs)if(d.marker&&!fs.existsSync(path.join(next.work,'steam-backup',d.marker)))
    totals.reserve+=L.plain(path.join(g.apps,'downloading',d.marker)).size;
  return {g:next,plan:{jobs,witnesses,totals,audit}};
}
const clientExe=g=>path.join(g.steam,'steam.exe');
async function authenticateBinary(g){
  const exe=clientExe(g);
  L.plain(exe);
  try{
    await run(L.system('WindowsPowerShell\\v1.0\\powershell'),['-NoProfile','-NonInteractive','-Command',[
      "$ErrorActionPreference='Stop'",
      '$env:PSModulePath=$PSHOME+"\\Modules"',
      '$s=Get-AuthenticodeSignature -LiteralPath $env:ARK_CLIENT',
      'if($s.Status -ne "Valid" -or $s.SignerCertificate.GetNameInfo("SimpleName",$false) -notmatch "^Valve (Corp\\.?|Corporation)$"){exit 1}',
      '$p=@(Get-Process -Name steam)',
      'if($p.Count -ne 1 -or $p[0].Path -ne $env:ARK_CLIENT){exit 1}',
    ].join('\n')],{windowsHide:true,timeout:20000,env:{...process.env,ARK_CLIENT:exe}});
  }catch{throw problem(3306);}
}
async function invoke(g,args){
  try{ await run(clientExe(g),args,{cwd:g.steam,windowsHide:true,timeout:25000,maxBuffer:65536}); }
  catch {throw problem(3304);}
}
function command(g,d,batch){
  check(Number.isSafeInteger(d.id)&&d.id>0&&g.depots.some(x=>x.id===d.id)&&
    batch.length>0&&batch.length<=36,'Invalid depot');
  const args=['-ifrunning','-silent','-url','steam://'];
  for(const op of batch){
    check(/^[0-9a-f]{40}$/.test(op.sha),'Invalid chunk');
    args.push('+download_chunk',String(L.APP),String(d.id),op.sha);
  }
  return args;
}
async function shutdown(g, gate){
  if(!L.running().steam)return;
  if(L.running().game||!L.canShutdown())throw problem(3305);
  await authenticateBinary(g);
  await gate();
  stable(g);
  if(!L.canShutdown())throw problem(3305);
  await invoke(g,['-shutdown']);
  for(let i=0;i<55;i++){
    await delay(1000);await gate();
    if(!L.running().steam){await delay(1250);return;}
  }
  throw problem(3305);
}
// Keep a bounded set of in-flight files. A verified Steam-delivered chunk is
// used in place as the cache file (no second copy). A freed slot is refilled
// immediately so Steam's queue stays full (one out, one in) instead of
// waiting for a whole batch to retire. Never clear content/.
async function download(g,jobs,step,gate,show,options={}){
  const {send=invoke,authenticate=authenticateBinary,now=Date.now,sleep=delay}=options;
  const dir=path.join(g.steam,'steamapps','content');
  L.plain(path.dirname(dir),true);
  if(fs.existsSync(dir))L.plain(dir,true);
  let started=false,checked=0;
  for(const j of jobs){
    L.folder(path.join(g.work,String(j.d.id)));
    j.cachePaths ??= new Map();
    // Stream the cache scan so the first missing block starts the network
    // immediately. Never allocate one outstanding request per manifest chunk.
    const pending=j.downloads.values(),active=new Map();
    let exhausted=false;
    function collect(row){
      const {file,op}=row;
      if(!fs.existsSync(file))return false;
      L.plain(dir,true);
      let data,st;
      try{
        st=L.plain(file);
        if(st.size!==op.len)return false;
        data=fs.readFileSync(file);
      }catch(e){if(['EBUSY','EACCES','EPERM','ENOENT'].includes(e.code))return false;throw e;}
      if(data.length!==op.len || L.sha(data)!==op.sha)return false;
      // The verified Steam-delivered file is the cache now: no second copy.
      j.cachePaths.set(op.sha,file);
      step(op.compressed,j.d,op.file,row.attempts?op.compressed:0);
      return true;
    }
    // A client can accept the command and still return no file. Probe each
    // depot first and retry stalled rows before dispatching more work.
    // Steam controls the transport. Keep its queue fed without spawning
    // parallel Steam processes or issuing a large backlog on a slow route.
    let probed=false,window=18,delivered=0,poll=40;
    const retry=[];
    while(!exhausted||active.size||retry.length){
      await gate();
      const rows=[...active.values()];
      let completed=0,stalled=false,slow=false;
      for(const row of rows){
        if(collect(row)){
          if(now()-row.sent>10000)slow=true;
          active.delete(row.file);probed=true;completed++;
        }else if(now()-row.sent>45000){
          if(row.attempts>=3)throw problem(3304);
          active.delete(row.file);retry.push(row);stalled=true;
        }
        await gate();
      }
      delivered+=completed;
      if(stalled || slow){
        window=9;delivered=0;
      }else if(delivered>=window && window<36){
        window+=9;delivered=0;
      }
      if(completed||stalled){poll=40;show(active.size);}
      // Keep the window full: refill every freed slot immediately instead
      // of waiting until window-9 slots are left.
      const target=probed?window:1;
      if((retry.length||!exhausted)&&active.size<target){
        const batch=[],capacity=probed?window-active.size:1;
        while((retry.length||!exhausted)&&batch.length<capacity){
          let row=retry.pop();
          if(!row){
            const item=pending.next();
            if(item.done){exhausted=true;break;}
            const op=item.value;
            if(++checked%32===0){await delay(0);await gate();}
            if(E.cached(g,j,op)){step(op.compressed,j.d,op.file,0);continue;}
            check(/^[0-9a-f]{40}$/.test(op.sha)&&Number.isSafeInteger(j.d.id),'Invalid chunk');
            const file=path.join(dir,L.APP+'_'+j.d.id+'_'+op.sha+'.chunk');
            row={op,file,existing:fs.existsSync(file),attempts:0};
          }
          if(fs.existsSync(row.file)){
            if(collect(row))continue;
            if(row.existing)throw problem(3304);
          }
          batch.push(row);
        }
        if(!batch.length)continue;
        if(!started){
          const client=L.client();
          if(!client.active||client.game)throw problem(3302);
          await authenticate(g);started=true;
        }
        await gate();
        stable(g);
        const disk=fs.statfsSync(path.dirname(dir));
        check(disk.bavail*disk.bsize>512*1024**2,'Steam 缓存盘空间不足。','ARK-2001');
        for(const row of batch){row.sent=now();row.attempts++;active.set(row.file,row);}
        show(active.size);
        await send(g,command(g,j.d,batch.map(row=>row.op)));
      }else if(active.size && !completed){
        await sleep(poll);
        poll=Math.min(180,poll+20);
      }
    }
    await gate();
    for(const op of j.downloads.values()){
      if(++checked%64===0){await delay(0);await gate();}
      if(!E.cached(g,j,op))throw problem(3304);
    }
  }
}
module.exports={problem,verifyUnchanged,targets,discover,stable,snapshot,download,shutdown,command,authenticateBinary,auditInstalled,goodChunks};
