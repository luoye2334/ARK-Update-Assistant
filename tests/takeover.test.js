'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {describeFlags}=require('../src/diagnostics');
const {eligible,takeoverEligible}=require('../src/online');
const E=require('../src/engine'),L=require('../src/local');

const state=flags=>({
  branch:'public',build:'27587035',
  depots:[{id:2399831,owner:2399830,old:'1',size:1}],
  flags,emptyTransfer:true,downloadedBytes:0,stagedBytes:0,
});

test('StateFlags diagnostics name the relevant bits',()=>{
  assert.equal(describeFlags(166),'UpdateRequired | FullyInstalled | FilesMissing | FilesCorrupt');
  assert.equal(describeFlags(1044),'FullyInstalled | Locked | UpdateStarted');
  assert.equal(describeFlags(4),'FullyInstalled');
  assert.equal(describeFlags(0),'');
});

test('quiescent corrupt/locked/update-started flags are takeover-eligible; transfer progress is not',()=>{
  for(const flags of [166,132,134,198,678,54,566,1044,1046,1556,1558])
    assert.equal(takeoverEligible(state(flags)),true,String(flags));
  for(const flags of [166,1044])
    assert.throws(()=>eligible(state(flags),false,false),e=>e.code==='ARK-1109');
  for(const flags of [166,1044,1046,1558])
    assert.doesNotThrow(()=>eligible(state(flags),false,false,true));
  const staged=state(166);
  staged.emptyTransfer=false;staged.stagedBytes=1;staged.downloadedBytes=1;
  assert.equal(takeoverEligible(staged),false);
  assert.throws(()=>eligible(staged,false,false,true),e=>e.code==='ARK-1109');
  assert.equal(takeoverEligible(state(166|131072)),false);
  assert.equal(takeoverEligible({...state(166),interrupted:true}),false);
  assert.equal(takeoverEligible(state(6)),false);
});

function file(name,text){
  const buf=Buffer.from(text);
  return {filename:name,size:buf.length,sha_content:L.sha(buf),
    chunks:[{sha:L.sha(buf),offset:0,cb_original:buf.length,cb_compressed:buf.length}]};
}
test('rebuild forces every target chunk to download even when content hashes match',()=>{
  const d={id:2399831,target:'2'};
  const same={files:[file('a.bin','AAAA')]};
  assert.equal(E.makeJob(d,same,same).plan.files.length,0);
  const job=E.makeJob(d,same,same,new Map([['a.bin',4]]));
  assert.equal(job.plan.files.length,1);
  assert.equal(job.plan.files[0].rebuild,true);
  assert.equal(job.plan.files[0].oldSize,4);
  assert(job.plan.files[0].ops.every(op=>op.type==='download'));
  assert.equal(job.counts.added,0);
});
test('a rebuilt file cannot be used as a move source for another file',()=>{
  const d={id:2399831,target:'2'};
  const old={files:[file('a.bin','AAAA'),file('b.bin','BBBB')]};
  const next={files:[file('a.bin','CCCC'),file('b.bin','AAAA')]};
  const job=E.makeJob(d,old,next,new Map([['a.bin',4]]));
  assert.equal(job.plan.files.length,2);
  for(const f of job.plan.files)
    assert(f.ops.every(op=>op.type==='download'&&!op.src),f.filename);
  assert(job.plan.files.some(f=>f.rebuild));
});
