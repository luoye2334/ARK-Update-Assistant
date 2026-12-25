'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const L=require('../src/local'),E=require('../src/engine'),D=require('../src/desktop');
const {create}=require('../src/controller'),{profile}=require('../src/profile');
const native=L.locate,downloader=D.download;
const main='ShooterGame\\Binaries\\Win64\\ArkAscended.exe';
function fixture(t,all=false){
  const parent=fs.realpathSync(os.tmpdir()),steam=fs.mkdtempSync(path.join(parent,'ark-desktop-'));
  t.after(()=>{assert.equal(path.dirname(fs.realpathSync(steam)),parent);fs.rmSync(steam,{recursive:true,force:true});});
  const apps=path.join(steam,'steamapps'),root=path.join(apps,'common','ARK'),file=path.join(apps,'appmanifest_2399830.acf');
  const content=path.join(apps,'content'),store=path.join(steam,'depotcache'),work=path.join(apps,'.ark-update-assistant','2399830','10-11');
  for(const dir of [content,store,path.dirname(path.join(root,main))])fs.mkdirSync(dir,{recursive:true});
  const data=new Map(),old=['AAA','BBB','CCC'],fresh=['XYZ','JKL',all?'RST':'CCC'];
  const ids=[2399831,2849450,9999999],names=[main,'dlc.bin','unknown.bin'];
  let records='';
  for(const [i,id] of ids.entries()){
    records+='"'+id+'" { "manifest" "'+(100+i)+'" "size" "3" "dlcappid" "'+(i?id:2399830)+'" }\n';
    fs.writeFileSync(path.join(root,names[i]),old[i]);
    for(const [n,value] of [[100+i,old[i]],[200+i,fresh[i]]]){
      const sha=L.sha(value);data.set(sha,value);
      const manifest={depot_id:id,gid_manifest:String(n),files:[{filename:names[i],size:3,sha_content:sha,
        chunks:[{offset:0,sha,cb_original:3,cb_compressed:3}]}]};
      fs.writeFileSync(path.join(store,id+'_'+n+'.manifest'),JSON.stringify(manifest));
    }
  }
  const text='"AppState" { "appid" "2399830" "installdir" "ARK" "buildid" "10" "TargetBuildID" "11" "StateFlags" "518" "SizeOnDisk" "9" "BytesDownloaded" "0" "BytesStaged" "0" "InstalledDepots" {\n'+records+'} }';
  fs.writeFileSync(file,text);
  t.mock.method(require('steam-user/components/content_manifest.js'),'parse',b=>JSON.parse(b));
  const runtime={steam:true,game:false,active:true};
  const get=()=>native({steam,report:{}});
  t.mock.method(L,'locate',get);
  t.mock.method(L,'client',()=>({...runtime}));
  t.mock.method(L,'running',()=>({...runtime}));
  t.mock.method(D,'targets',g=>({build:'11',changed:g.depots.slice(0,all?3:2).map((d,i)=>({...d,target:String(200+i)}))}));
  t.mock.method(require('../src/connection'),'signIn',()=>assert.fail('Unexpected independent login'));
  const sent=[];
  const send=async(g,args)=>{
    assert(runtime.steam);
    assert.deepEqual(args.slice(0,4),['-ifrunning','-silent','-url','steam://']);
    for(let k=4;k<args.length;k+=4){
      const [cmd,app,id,hash]=args.slice(k,k+4);
      assert.equal(app,'2399830');assert.equal(cmd,'+download_chunk');
      sent.push(+id);
      fs.writeFileSync(path.join(content,app+'_'+id+'_'+hash+'.chunk'),data.get(hash));
    }
  };
  t.mock.method(D,'download',(...args)=>downloader(...args,{send,authenticate:async()=>{},sleep:async()=>{}}));
  t.mock.method(D,'shutdown',async()=>{runtime.steam=runtime.active=false;});
  const c=create(profile(steam),'zh-CN'),s=c.state;
  c.action('notice-once');
  async function run(key){
    c.action(key);
    for(let i=0;i<1000;i++){
      if(!s.busy||key==='start'&&s.phase==='review')return;
      await new Promise(r=>setTimeout(r,10));
    }
    assert.fail('stalled '+s.message);
  }
  t.after(async()=>{if(s.phase==='review')await run('cancel');});
  return {runtime,root,content,store,work,file,text,s,get,run,sent,action:c.action};
}
test('desktop default: consent, no auxiliary sign-in, updated and unchanged DLC, shutdown and commit',async t=>{
  const {s,run,sent,root,file,content,text,work}=fixture(t);
  await run('scan');assert.equal(s.mode,'client');assert.equal(s.phase,'ready',s.message);
  assert.equal(s.install.depots.length,3);
  await run('start');assert.equal(s.phase,'review',s.message);
  assert.equal(sent.length,0);assert.equal(s.authorized,false);
  await run('cancel');assert.equal(fs.readFileSync(file,'utf8'),text);assert.equal(sent.length,0);
  await run('start');await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.deepEqual(sent,[2399831,2849450]);assert.deepEqual(fs.readdirSync(content),[]);
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'XYZ');
  assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'JKL');
  assert.equal(fs.readFileSync(path.join(root,'unknown.bin'),'utf8'),'CCC');
  assert.deepEqual(L.parse(fs.readFileSync(file,'utf8')).depots.map(d=>d.old),['200','201','102']);
  assert(!fs.existsSync(path.join(work,'started.json')));
});
test('desktop failure cannot skip an installed DLC, and fallback is explicit',async t=>{
  const {s,run,store,file,text,sent}=fixture(t);
  fs.unlinkSync(path.join(store,'2849450_201.manifest'));
  await run('scan');assert.equal(s.diagnostic.code,'ARK-3301');
  await run('scan-online');assert.equal(s.mode,'online');assert.equal(s.phase,'online');
  await run('scan-client');assert.equal(s.mode,'client');
  assert.equal(fs.readFileSync(file,'utf8'),text);assert.equal(sent.length,0);
});
test('Steam change after consent preparation stops before dispatch',async t=>{
  const {s,run,file,text,sent}=fixture(t);
  await run('scan');await run('start');
  fs.writeFileSync(file,text.replace('"BytesStaged" "0"','"BytesStaged" "1"'));
  await run('confirm-skip');assert.equal(s.diagnostic.code,'ARK-3303');assert.deepEqual(sent,[]);
});
test('refusing normal shutdown leaves original files intact and verified chunks reusable',async t=>{
  const {s,run,root,file,text,sent,runtime}=fixture(t);
  D.shutdown.mock.mockImplementationOnce(async()=>{throw D.problem(3305);});
  await run('scan');await run('start');await run('confirm-skip');
  assert.equal(s.diagnostic.code,'ARK-3305');assert.equal(fs.readFileSync(file,'utf8'),text);
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'AAA');
  runtime.steam=runtime.active=false;
  await run('scan');await run('start');
  if(s.phase==='review')await run('confirm-skip');
  assert.equal(s.phase,'finished',s.message);assert.equal(sent.length,2);
});
test('interrupted write with missing executable: rebuild verified cache without Steam',async t=>{
  const {s,run,root,file,sent,runtime}=fixture(t);
  t.mock.method(E,'writeJob',E.writeJob);
  E.writeJob.mock.mockImplementationOnce(async()=>{throw Error('power loss');});
  await run('scan');await run('start');await run('confirm-skip');assert.equal(s.phase,'error');
  fs.unlinkSync(path.join(root,main));assert(!runtime.steam);
  await run('scan');assert.equal(s.phase,'ready',s.message);assert(s.recovery);
  await run('start');await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'XYZ');
  assert.equal(L.parse(fs.readFileSync(file,'utf8')).build,'11');assert.equal(sent.length,2);
});
test('stale recovery cannot restore a missing executable from unrelated data',async t=>{
  const {s,run,root,work}=fixture(t);
  fs.mkdirSync(work,{recursive:true});fs.writeFileSync(path.join(work,'started.json'),'[]');
  fs.unlinkSync(path.join(root,main));await run('scan');assert.equal(s.diagnostic.code,'ARK-3308');
  assert(!fs.existsSync(path.join(root,main)));
});
test('invalid result retries are bounded, and pre-existing corrupt data is left alone',async t=>{
  const {get,content}=fixture(t);const {g,plan}=D.discover(get());let now=0,sends=0;
  const options={authenticate:async()=>{},sleep:async()=>{now+=50000;},now:()=>now,send:async()=>{sends++;}};
  const run=()=>downloader(g,plan.jobs,()=>{},async()=>{},()=>{},options);
  await assert.rejects(run,{code:'ARK-3304'});assert.equal(sends,3);
  const old=path.join(content,'2399830_2399831_'+L.sha('XYZ')+'.chunk');
  fs.writeFileSync(old,'BAD');await assert.rejects(run,{code:'ARK-3304'});
  assert.equal(fs.readFileSync(old,'utf8'),'BAD');assert.equal(sends,3);
});


test('the client updates an unknown installed DLC with no extra account query',async t=>{
  const {s,run,root,sent}=fixture(t,true);
  await run('scan');await run('start');await run('confirm-skip');
  assert.equal(s.phase,'finished',s.message);
  assert.deepEqual(sent,[2399831,2849450,9999999]);
  assert.equal(fs.readFileSync(path.join(root,'unknown.bin'),'utf8'),'RST');
});
test('Steam restarts mid-patch: no commit and retry uses durable chunks',async t=>{
  const {s,run,runtime,file,text,work,sent}=fixture(t);
  const write=E.writeJob;
  t.mock.method(E,'writeJob',write);
  E.writeJob.mock.mockImplementationOnce(async(...args)=>{await write(...args);runtime.steam=true;});
  await run('scan');await run('start');await run('confirm-skip');
  assert.equal(s.phase,'error');assert.equal(fs.readFileSync(file,'utf8'),text);
  assert(fs.existsSync(path.join(work,'started.json')));
  runtime.steam=false;
  await run('scan');assert(s.recovery);await run('start');await run('confirm-skip');
  assert.equal(s.phase,'finished',s.message);assert.equal(sent.length,2);
});
test('166 after a bad Steam verification rebuilds only the mismatched file after explicit confirmation',async t=>{
  const {s,run,root,file,text,sent}=fixture(t);
  fs.writeFileSync(file,text.replace('"StateFlags" "518"','"StateFlags" "166"'));
  fs.writeFileSync(path.join(root,'dlc.bin'),'ZZZ'); // same size, as a localization patch would do
  await run('scan');
  assert.equal(s.phase,'blocked',s.message);
  assert.equal(s.diagnostic.code,'ARK-1109');
  assert.deepEqual(s.rebuild,{count:1,bytes:3,missing:0,missingBytes:0});
  assert.match(s.stateInfo.text,/FilesMissing \| FilesCorrupt/);
  assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'ZZZ');
  await run('rebuild-damaged');
  assert.equal(s.phase,'ready',s.message);
  assert.equal(s.rebuilt.count,1);
  // Rebuild keeps the damaged file in place and overwrites it from downloaded chunks.
  assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'ZZZ');
  await run('start');assert.equal(s.phase,'review',s.message);
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'XYZ');
  assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'JKL');
  assert.equal(L.parse(fs.readFileSync(file,'utf8')).flags,4);
  assert.equal(sent.length,2);
});
for(const flag of [1044,1046])test('empty-transfer '+flag+' is taken over only after local verification',async t=>{
  const {s,run,file,text,root}=fixture(t);
  fs.writeFileSync(file,text.replace('"StateFlags" "518"','"StateFlags" "'+flag+'"'));
  await run('scan');assert.equal(s.phase,'ready',s.message);
  assert.match(s.stateInfo.text,/UpdateStarted/);
  await run('start');await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(L.parse(fs.readFileSync(file,'utf8')).flags,4);
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'XYZ');
});
test('update-started flags with transfer progress are still refused',async t=>{
  const {s,run,file,text}=fixture(t);
  fs.writeFileSync(file,text.replace('"StateFlags" "518"','"StateFlags" "1044"')
    .replace('"BytesDownloaded" "0"','"BytesDownloaded" "5"'));
  await run('scan');
  assert.equal(s.diagnostic.code,'ARK-1109');
  assert.match(s.message,/已启动更新并锁定安装/);
  assert.equal(s.rebuild,undefined);
});
test('166 with a missing executable uses self-check and restores it instead of failing detection',async t=>{
  const {s,run,root,file,text}=fixture(t);
  fs.unlinkSync(path.join(root,main));
  t.mock.method(L,'locate',opts=>native({...opts,steam:path.dirname(path.dirname(file))}));
  fs.writeFileSync(file,text.replace('"StateFlags" "518"','"StateFlags" "166"'));
  await run('scan');assert.equal(s.phase,'ready',s.message);
  assert.equal(s.rebuilt.count,1);
  await run('start');await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'XYZ');
});
test('3301 same-build manifest change is self-checked, allowed and repaired',async t=>{
  const {s,run,file,text,root}=fixture(t);
  fs.writeFileSync(file,text.replace('"buildid" "10" "TargetBuildID" "11"','"buildid" "11" "TargetBuildID" "11"'));
  await run('scan');assert.equal(s.phase,'ready',s.message);
  assert.match(s.message,/按公开清单修正版本记录/);
  await run('start');await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(L.parse(fs.readFileSync(file,'utf8')).build,'11');
  assert.equal(L.parse(fs.readFileSync(file,'utf8')).flags,4);
  assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'JKL');
});
test('3301 with same-build manifest change plus a damaged file asks for the rebuild confirmation',async t=>{
  const {s,run,file,text,root}=fixture(t);
  fs.writeFileSync(file,text.replace('"buildid" "10" "TargetBuildID" "11"','"buildid" "11" "TargetBuildID" "11"'));
  fs.writeFileSync(path.join(root,'dlc.bin'),'ZZZ');
  await run('scan');
  assert.equal(s.phase,'blocked',s.message);
  assert.equal(s.diagnostic.code,'ARK-3301');
  assert.deepEqual(s.rebuild,{count:1,bytes:3,missing:0,missingBytes:0});
  await run('rebuild-damaged');assert.equal(s.phase,'ready',s.message);
  await run('start');await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'JKL');
});
test('an interrupted in-place rebuild keeps its rebuild list across recovery',async t=>{
  const {s,run,root,file,text,work}=fixture(t);
  fs.writeFileSync(file,text.replace('"StateFlags" "518"','"StateFlags" "166"'));
  fs.writeFileSync(path.join(root,'dlc.bin'),'ZZZ');
  const write=E.writeJob;
  t.mock.method(E,'writeJob',write);
  await run('scan');assert.equal(s.phase,'blocked',s.message);
  await run('rebuild-damaged');assert.equal(s.phase,'ready',s.message);
  E.writeJob.mock.mockImplementationOnce(async()=>{throw Error('power loss');});
  await run('start');await run('confirm-skip');assert.equal(s.phase,'error');
  assert(fs.existsSync(path.join(work,'started.json')));
  await run('scan');assert.equal(s.phase,'ready',s.message);
  assert(s.recovery);
  assert.equal(s.rebuilt.rebuild,1);
  await run('start');assert.equal(s.phase,'review',s.message);
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'JKL');
});
test('restart between cyclic moves uses the journal when the source has been overwritten',async t=>{
  const {root,work}=fixture(t);
  const name='cycle.bin',file=path.join(root,name);
  fs.writeFileSync(file,'AABB');
  const manifest=values=>({files:[{filename:name,sha_content:L.sha(values.join('')),size:4,
    chunks:values.map((v,i)=>({offset:i*2,sha:L.sha(v),cb_original:2,cb_compressed:2}))}]});
  const job=()=>E.makeJob({id:2399831,target:'200'},manifest(['AA','BB']),manifest(['BB','AA']));
  const g={root,work,durable:true};
  const fetch=async()=>assert.fail('Expected local recovery');
  const writer={check(){},async sync(){},async write(_,offset,bytes){
    const fd=fs.openSync(file,'r+');
    try{fs.writeSync(fd,bytes,0,bytes.length,offset);}finally{fs.closeSync(fd);}
  }};
  await assert.rejects(E.writeJob(g,job(),fetch,()=>{throw Error('power loss');},false,writer),/power loss/);
  assert.match(fs.readFileSync(file,'utf8'),/^(AAAA|BBBB)$/);
  const blocks=()=>fs.readdirSync(path.join(work,'2399831','recovery')).filter(v=>v.endsWith('.block'));
  assert.equal(blocks().length,1);
  await E.writeJob(g,job(),fetch,()=>{},true,writer);
  assert.equal(fs.readFileSync(file,'utf8'),'BBAA');
  assert.equal(blocks().length,0);
});
test('Steam v42 sharded index rejects bad header, key table and record digest',t=>{
  const {get}=fixture(t),{steam}=get();
  const {openProducts}=require('../src/steam-catalog'),{crc32}=require('node:zlib');
  const dir=path.join(steam,'appcache','appinfo'),shard=path.join(dir,'appinfo_00.vdf');
  fs.mkdirSync(dir,{recursive:true});
  const keys=Buffer.from('appinfo\0appid\0'),table=Buffer.alloc(80),head=Buffer.alloc(44);
  const data=Buffer.from([0,0,0,0,0,2,1,0,0,0,0,0,0,0,8,8]);
  data.writeUInt32LE(L.APP,10);
  const record=Buffer.concat([Buffer.from(L.sha(data),'hex'),data]);
  table.writeUInt32LE(L.APP,0);table.writeUInt32LE(record.length,8);
  [0x0756442a,1,0,256,1,80,2,keys.length,record.length,crc32(keys,crc32(table))].forEach((v,i)=>head.writeUInt32LE(v,i*4));
  head.writeUInt32LE(crc32(head.subarray(0,40)),40);
  const bytes=Buffer.concat([head,table,keys,record]);
  for(const pos of [-1,40,124,bytes.length-2]){
    const b=Buffer.from(bytes);if(pos!==-1)b[pos]^=1;
    fs.writeFileSync(shard,b);
    const db=openProducts(steam);
    try{assert.equal(db.get(L.APP)?.appid,pos===-1?L.APP:undefined);}finally{db.close();}
  }
});

test('client probes one chunk, pipelines batches, cancels safely and resumes only missing blocks',async t=>{
  const {get,content}=fixture(t),g=get(),data=new Map(),d=g.depots[0];
  const downloads=new Map();
  for(let i=0;i<37;i++){
    const value=Buffer.alloc(256,i),sha=L.sha(value);
    data.set(sha,value);downloads.set(sha,{sha,file:'payload',compressed:128,len:256});
  }
  const sent=[],windows=[],job={downloads,d};
  let cancelled=false,done=0,network=0;
  const run=()=>downloader(g,[job],(n,_,file,bytes)=>{
    done+=n;network+=bytes;
    if(done===128&&sent.length===1&&bytes>0)cancelled=true;
  },async()=>{if(cancelled)throw Error('cancel');},n=>windows.push(n),{
    authenticate:async()=>{},sleep:async()=>{},send:async(_,args)=>{
      const hashes=args.slice(4).filter((_,k)=>k%4===3);
      sent.push(hashes);
      for(const hash of hashes)fs.writeFileSync(path.join(content,L.APP+'_'+d.id+'_'+hash+'.chunk'),data.get(hash));
    }
  });
  await assert.rejects(run,/cancel/);assert.equal(sent.length,1);assert.equal(sent[0].length,1);
  done=0;cancelled=false;
  await run();
  assert.deepEqual(sent.map(batch=>batch.length),[1,1,18,17]);
  assert.equal(new Set(sent.flat()).size,37);assert.equal(network,37*128);assert.equal(done,37*128);
  assert(Math.max(...windows)<=36);assert.equal(fs.readdirSync(content).length,37);
});

test('delayed Steam delivery refills a bounded queue as soon as slots free',async t=>{
  const {get,content}=fixture(t),g=get(),d=g.depots[0],downloads=new Map(),files=new Map();
  for(let i=0;i<92;i++){
    const value=Buffer.alloc(256,i),sha=L.sha(value);
    files.set(sha,value);downloads.set(sha,{sha,file:'large',compressed:128,len:256});
  }
  let now=0,received=0;
  const queued=[],sent=new Set(),windows=[],batches=[];
  await downloader(g,[{downloads,d}],()=>received++,async()=>{},n=>windows.push(n),{
    now:()=>now, authenticate:async()=>{},send:async(_,args)=>{
      const batch=args.slice(4).filter((_,k)=>k%4===3);
      assert(batch.length<=36);
      batches.push(batch.length);
      for(const hash of batch){assert(!sent.has(hash));sent.add(hash);queued.push(hash);}
    },sleep:async ms=>{
      now+=ms;assert(now<10000);
      for(const hash of queued.splice(0,9))
        fs.writeFileSync(path.join(content,L.APP+'_'+d.id+'_'+hash+'.chunk'),files.get(hash));
    }
  });
  assert.equal(received,92);assert.equal(batches[0],1);assert.equal(batches[1],18);
  assert(Math.max(...windows)>16 && Math.max(...windows)<=36);
  assert.equal(windows.at(-1),0);assert.equal(fs.readdirSync(content).length,92);
});

test('1002 tells a missing executable apart from an absent library',async t=>{
  const {root,file,text,run,s}=fixture(t);
  fs.unlinkSync(path.join(root,main));
  const report={};
  assert(!native({steam:path.dirname(path.dirname(file)),report}));
  assert.equal(report.missingExe,true);
  t.mock.method(L,'locate',({report})=>native({steam:path.dirname(path.dirname(file)),report}));
  await run('scan');
  assert.equal(s.diagnostic?.code,'ARK-1002');assert.match(s.message,/ArkAscended\.exe/);
  assert.equal(fs.readFileSync(file,'utf8'),text);
});

test('slow client probe keeps a smaller queue, without duplicate retries',async t=>{
  const {get,content}=fixture(t),g=get(),d=g.depots[0],downloads=new Map(),files=new Map();
  for(let i=0;i<23;i++){
    const data=Buffer.alloc(256,i),sha=L.sha(data);
    files.set(sha,data);downloads.set(sha,{sha,file:'large',compressed:128,len:256});
  }
  const windows=[],queued=[],sent=[];
  let now=0;
  await downloader(g,[{downloads,d}],()=>{},async()=>{},n=>windows.push(n),{
    now:()=>now,authenticate:async()=>{},send:async(_,args)=>{
      const batch=args.slice(4).filter((_,k)=>k%4===3);
      queued.push(...batch);sent.push(...batch);
    },sleep:async()=>{
      now+=11000;
      const hashes=queued.splice(0,5);
      for(const hash of hashes)fs.writeFileSync(path.join(content,L.APP+'_'+d.id+'_'+hash+'.chunk'),files.get(hash));
    }
  });
  assert.equal(sent.length,23);assert.equal(Math.max(...windows),9);
});

function missingState(t,flags,bytes='0'){
  const f=fixture(t);
  fs.writeFileSync(f.file,f.text.replace('"StateFlags" "518"','"StateFlags" "'+flags+'"')
    .replace('"BytesStaged" "0"','"BytesStaged" "'+bytes+'"'));
  return f;
}
for(const flag of [54,566])test('reconcile '+flag+' with no staged data, install missing changed file without an extra user action',async t=>{
  const {root,file,s,run,sent}=missingState(t,flag);
  fs.unlinkSync(path.join(root,'dlc.bin'));
  await run('scan');
  assert.equal(s.phase,'ready',s.message);assert.equal(s.reconcile.missing,1);
  await run('start');assert.equal(s.phase,'review',s.message);
  assert(!fs.existsSync(path.join(root,'dlc.bin')));assert.equal(sent.length,0);
  await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'JKL');
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'XYZ');
  assert.equal(L.parse(fs.readFileSync(file,'utf8')).flags,4);
});
test('reconcile stops on nonzero staging or an active staging directory',async t=>{
  const {file,run,s,sent}=missingState(t,566,'1');
  await run('scan');assert.equal(s.diagnostic.code,'ARK-1109');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('"BytesStaged" "1"','"BytesStaged" "0"'));
  const stage=path.join(path.dirname(file),'downloading','2399830');
  fs.mkdirSync(stage,{recursive:true});fs.writeFileSync(path.join(stage,'pending'),'data');
  await run('scan');assert.equal(s.diagnostic.code,'ARK-3303');assert.equal(sent.length,0);
});
test('reconcile verifies unchanged DLC too and stops before writing on any mismatch',async t=>{
  const {root,file,s,run}=missingState(t,54);
  const before=fs.readFileSync(file,'utf8');
  fs.writeFileSync(path.join(root,'unknown.bin'),'BAD');
  await run('scan');await run('start');await run('confirm-skip');
  assert.equal(s.diagnostic?.code,'ARK-4001');assert.equal(s.failedFile,'unknown.bin');
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'AAA');
  assert.equal(fs.readFileSync(file,'utf8'),before);
});
test('interruption after restoring a file replays the same addition on the next scan',async t=>{
  const {root,file,s,run}=missingState(t,566);
  fs.unlinkSync(path.join(root,'dlc.bin'));
  t.mock.method(E,'commit',E.commit);
  E.commit.mock.mockImplementationOnce(()=>{throw Error('injected interruption');});
  await run('scan');await run('start');await run('confirm-skip');
  assert.equal(s.phase,'error');assert.equal(fs.readFileSync(path.join(root,'dlc.bin'),'utf8'),'JKL');
  await run('scan');assert.equal(s.phase,'ready',s.message);assert(s.recovery);
  await run('start');await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(L.parse(fs.readFileSync(file,'utf8')).build,'11');
});
test('exact complete files do not trigger 4001 or duplicate writes',async t=>{
  const {root,s,run}=fixture(t);
  fs.writeFileSync(path.join(root,main),'XYZ');
  const before=fs.statSync(path.join(root,main)).mtimeMs;
  await run('scan');await run('start');await run('confirm-skip');
  assert.equal(s.phase,'finished',s.message);
  assert.equal(fs.statSync(path.join(root,main)).mtimeMs,before);
});
test('backup and confirm continues only after a verified snapshot; cancellation or failure keeps review open',async t=>{
  const {s,run,sent,root,action}=fixture(t), B=require('../src/backup');
  const dir=path.join(path.dirname(path.dirname(root)),'backups');fs.mkdirSync(dir);
  const choose=t.mock.method(B,'choose',async()=>dir);
  choose.mock.mockImplementationOnce(async()=>null);
  const snap=t.mock.method(B,'snapshot',async()=>({bytes:5,name:'verified'}));
  snap.mock.mockImplementationOnce(async()=>{throw Error('disk full');});
  await run('scan');await run('start');
  for(const state of ['idle','failed']){
    // Snapshot & picker mocks return immediately, allowing the UI to poll.
    action('confirm-backup');await new Promise(r=>setImmediate(r));
    assert.equal(s.phase,'review');assert.equal(s.backup.status,state);assert.equal(sent.length,0);
  }
  await run('confirm-backup');assert.equal(s.phase,'finished',s.message);
  assert.equal(snap.mock.callCount(),2);
});

test('a freed client slot is refilled immediately, without waiting for a batch to finish',async t=>{
  const {get,content}=fixture(t),g=get(),d=g.depots[0],downloads=new Map(),files=new Map();
  for(let i=0;i<30;i++){
    const data=Buffer.alloc(256,i),sha=L.sha(data);
    files.set(sha,data);downloads.set(sha,{sha,file:'large',compressed:128,len:256});
  }
  const queued=[],batches=[];let now=0;
  await downloader(g,[{downloads,d}],()=>{},async()=>{},()=>{},{
    now:()=>now,authenticate:async()=>{},send:async(_,args)=>{
      const batch=args.slice(4).filter((_,k)=>k%4===3);
      batches.push(batch.length);queued.push(...batch);
    },sleep:async ms=>{
      now+=ms;
      const hash=queued.shift();
      if(hash)fs.writeFileSync(path.join(content,L.APP+'_'+d.id+'_'+hash+'.chunk'),files.get(hash));
    }
  });
  assert.deepEqual(batches.slice(0,2),[1,18]);
  assert(batches.slice(2).length>0&&batches.slice(2).every(n=>n===1));
});

test('client download uses the Steam content file in place instead of copying',async t=>{
  const {get,content}=fixture(t),g=get(),d=g.depots[0],downloads=new Map(),files=new Map();
  for(let i=0;i<3;i++){
    const data=Buffer.alloc(256,i),sha=L.sha(data);
    files.set(sha,data);downloads.set(sha,{sha,file:'large',compressed:128,len:256});
  }
  let stores=0;
  t.mock.method(E,'storeChunk',async()=>{stores++;throw Error('must not copy');});
  const job={downloads,d};
  await downloader(g,[job],()=>{},async()=>{},()=>{},{
    authenticate:async()=>{},sleep:async()=>{},
    send:async(_,args)=>{
      for(const hash of args.slice(4).filter((_,k)=>k%4===3))
        fs.writeFileSync(path.join(content,L.APP+'_'+d.id+'_'+hash+'.chunk'),files.get(hash));
    }
  });
  assert.equal(stores,0);
  for(const op of downloads.values()){
    const file=E.cacheFile(g,job,op);
    assert.equal(path.dirname(file),content);
    assert.deepEqual(E.cached(g,job,op),files.get(op.sha));
  }
  E.cleanup(g,[job]);
  assert.equal(fs.readdirSync(content).length,0);
});
test('client restores a missing executable only with matching locked state and manifests',async t=>{
  const {root,file,s,run}=missingState(t,566);
  fs.unlinkSync(path.join(root,main));
  t.mock.method(L,'locate',opts=>native({...opts,steam:path.dirname(path.dirname(file))}));
  await run('scan');assert.equal(s.phase,'ready',s.message);assert.equal(s.reconcile.missing,1);
  await run('start');await run('confirm-skip');assert.equal(s.phase,'finished',s.message);
  assert.equal(fs.readFileSync(path.join(root,main),'utf8'),'XYZ');
});
