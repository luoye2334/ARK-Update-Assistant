'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {describeFlags}=require('../src/diagnostics');
const {eligible,takeoverEligible}=require('../src/online');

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
