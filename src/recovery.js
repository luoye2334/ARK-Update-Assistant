'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const L=require('./local');
const conflict=()=>require('./desktop').problem(3308);
const pathFor=(g,j,name)=>path.join(g.work,String(j.d.id),name);
function addDownload(j,op,file,totals){
  if(j.downloads.has(op.sha))return;
  j.downloads.set(op.sha,{...op,file});
  j.counts.download+=op.compressed;
  totals.download+=op.compressed;
  totals.cache+=op.len;
  totals.reserve+=op.len;
}
function prepare(g,plan,recover){
  const E=require('./engine'), {jobs,totals}=plan;
  if(g.interrupted&&!recover)throw conflict();
  if(!recover)return;
  const marker=path.join(g.work,'started.json'),identity=E.identityOf(plan);
  if(L.plain(marker).size!==Buffer.byteLength(identity)||fs.readFileSync(marker,'utf8')!==identity)throw conflict();
  let foundExe=false;
  for(const j of jobs){
    if(j.missing)continue;
    j.missing=[];
    for(const f of j.plan.files){
      const dest=L.confined(g.root,f.filename);
      if(!fs.existsSync(dest)){
        L.installPath(path.dirname(dest),true);
        if(/^ShooterGame[\\/]Binaries[\\/]Win64[\\/]ArkAscended\.exe$/i.test(f.filename))foundExe=true;
        j.missing.push(f);
        // Growth already includes the part exceeding the old size.
        const extra=Math.min(f.oldSize,f.size);
        totals.grow+=extra;totals.reserve+=extra;
        for(const op of f.ops)addDownload(j,op,f.filename,totals);
      }
    }
    const request=pathFor(g,j,'repair.sha');
    if(fs.existsSync(request)){
      if(L.plain(request).size!==40)throw conflict();
      const hash=fs.readFileSync(request,'utf8');
      const f=j.plan.files.find(f=>f.ops.some(o=>o.sha===hash));
      if(!f)throw conflict();
      addDownload(j,f.ops.find(o=>o.sha===hash),f.filename,totals);
    }
  }
  if(g.missingExe&&!foundExe&&!jobs.some(j=>j.restored?.some(n=>/^ShooterGame[\\/]Binaries[\\/]Win64[\\/]ArkAscended\.exe$/i.test(n)))&&!jobs.some(j=>j.missing.some(f=>/ArkAscended\.exe$/i.test(f.filename))))throw conflict();
}
async function rebuild(g,jobs,gate){
  const E=require('./engine');
  for(const j of jobs)for(const f of j.missing||[]){
    E.checkIdle(g);
    const dest=L.confined(g.root,f.filename);
    L.installPath(path.dirname(dest),true);
    if(fs.existsSync(dest))throw conflict();
    const tmp=dest+'.'+crypto.randomUUID()+'.restore';
    const fd=fs.openSync(tmp,'wx');
    try{
      try{
        for(let i=0;i<f.ops.length;i++){
          if(i%64===0){await new Promise(r=>setImmediate(r));await gate();E.checkIdle(g);}
          const op=f.ops[i],buf=E.cached(g,j,op);
          if(!buf)throw conflict();
          fs.writeFileSync(fd,buf);
        }
        fs.fsyncSync(fd);
      }finally{fs.closeSync(fd);}
      if(L.plain(tmp).size!==f.size||await E.digest(tmp)!==f.expected)throw conflict();
      await gate();E.checkIdle(g);
      // Fail rather than replace an independently recreated destination.
      fs.linkSync(tmp,dest);
    }finally{fs.unlinkSync(tmp);}
  }
}
// Durable copies cover live cycle buffers and partially overlapping writes.
// Cursor records are informational. Recovery always rechecks destination hashes.
// A journal block is used only after its SHA-1 matches (see read()). A missing
// or torn block is therefore treated like any other missing block and falls
// back to the cache or to a fresh download. Do not fsync every block here:
// waiting for the disk on each ~1 MiB copy cost more than the copy itself.
// Publish the complete block with a rename; the normal checkpoint still
// flushes the game files and this rename is cheap.
function persist(file,data){
  const temp=file+'.'+crypto.randomUUID()+'.tmp';
  fs.writeFileSync(temp,data,{flag:'wx'});
  try{fs.renameSync(temp,file);}catch(e){fs.unlinkSync(temp);throw e;}
}
function journal(g,j){
  const dir=pathFor(g,j,'recovery');
  L.folder(dir);
  const filename=o=>path.join(dir,o.id+'-'+o.sha+'.block');
  const retired=new Set();
  const position=path.join(dir,'progress.json');
  let count=0;
  return {
    protect(o,b){
      const file=filename(o);
      if(fs.existsSync(file)){
        if(L.plain(file).size===o.len && L.sha(fs.readFileSync(file))===o.sha)return;
      }
      persist(file,b);
    },
    read(o){
      const file=filename(o);
      if(!fs.existsSync(file)||L.plain(file).size!==o.len)return null;
      const buf=fs.readFileSync(file);
      return L.sha(buf)===o.sha?buf:null;
    },
    retire(o,protectedBlock){
      count++;
      if(protectedBlock)retired.add(filename(o));
    },
    synced(){
      L.atomic(position,JSON.stringify({depot:j.d.id,target:j.d.target,checked:count}));
      for(const file of retired)if(fs.existsSync(file)){L.plain(file);fs.unlinkSync(file);}
      retired.clear();
    }
  };
}
function cleanup(g,jobs){
  for(const j of jobs)for(const name of ['repair.sha',path.join('recovery','progress.json')]){
    const p=pathFor(g,j,name);
    if(fs.existsSync(p)){L.plain(p);fs.unlinkSync(p);}
  }
}
module.exports={prepare,rebuild,journal,cleanup};
