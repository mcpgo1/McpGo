import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {patchSource,patchExecutionSource} from '../patch-playwright.mjs';
import {createRequire} from 'node:module';
import os from 'node:os';
import {ExecutionFence} from '../execution-fence.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const upstream=path.resolve(root,'../node_modules/playwright-core/lib/coreBundle.js');
test('metadata patch is applied and repeatable',()=>{
 const source=fs.readFileSync(upstream,'utf8');
 const result=patchSource(source);
 assert.equal(result.modified,false);
 assert.match(source,/metadataTimer = setTimeout\(resolve, 250\)/);
 assert.match(source,/consoleTimer = setTimeout\(\(\) => resolve\(consoleCounts\), 100\)/);
});
test('fail closed on unexpected upstream signature',()=>{
 assert.throws(()=>patchSource('unrelated source'),/Unsupported Playwright/);
});

test('a hung page title does not block browser-tabs metadata forever',async()=>{
 const bundle=fs.readFileSync(upstream,'utf8');
 const begin=bundle.indexOf('      async headerSnapshot() {');
 const end=bundle.indexOf('\n      isCurrentTab() {',begin);
 assert.ok(begin>=0&&end>begin,'headerSnapshot implementation found');
 const method=bundle.slice(begin,end);
 const fakeFactory=new Function('tabHeaderEquals',`return ({${method}});`);
 const behavior=fakeFactory(()=>false);
 let titleCalls=0;
 const fake={
   ...behavior,
   crashed:false,
   page:{title:()=>{titleCalls++;return new Promise(()=>{});},url:()=>'chrome://unresponsive'},
   _raceAgainstModalStates:fn=>fn(),
   consoleMessageCount:async()=>({total:0,errors:0,warnings:0}),
   isCurrentTab:()=>true,
   _lastHeader:null,
   _mainDocumentStatus:null,
 };
 const start=Date.now();
 const header=await fake.headerSnapshot();
 const elapsed=Date.now()-start;
 assert.ok(elapsed>=210 && elapsed<1700,`bounded timeout, got ${elapsed} ms`);
 assert.equal(header.title,'');
 assert.equal(header.url,'chrome://unresponsive');
 await fake.headerSnapshot();
 assert.equal(titleCalls,1,'reused pending title request; no repeated modal listeners');
});
test('migration from the previous long per-tab metadata timeouts preserves the exact bundle',()=>{
 const source=fs.readFileSync(upstream,'utf8');
 const previous=source.replace('metadataTimer = setTimeout(resolve, 250)',
  'metadataTimer = setTimeout(resolve, 2500)')
  .replace('consoleTimer = setTimeout(() => resolve(consoleCounts), 100)',
    'consoleTimer = setTimeout(() => resolve(consoleCounts), 1200)');
 assert.notEqual(previous,source);
 const migrated=patchSource(previous);
 assert.equal(migrated.modified,true);
 assert.equal(migrated.source,source);
 assert.deepEqual(patchSource(source),{source,modified:false});
});
test('eight unresponsive Chrome tab titles fit inside the proxy 12-second inspection budget',async()=>{
 const bundle=fs.readFileSync(upstream,'utf8');
 const begin=bundle.indexOf('      async headerSnapshot() {');
 const end=bundle.indexOf('\n      isCurrentTab() {',begin);
 assert.ok(begin>=0&&end>begin);
 const build=new Function('tabHeaderEquals',`return ({${bundle.slice(begin,end)}});`);
 const start=Date.now();
 for(let i=0;i<8;i++){
  const fake={...build(()=>false),crashed:false,
   page:{url:()=>`chrome://slow-${i}`,title:()=>new Promise(()=>{})},
   _raceAgainstModalStates:fn=>fn(),consoleMessageCount:async()=>({total:0,errors:0,warnings:0}),
   isCurrentTab:()=>i===0,_lastHeader:null,_mainDocumentStatus:null};
  await fake.headerSnapshot();
 }
 const elapsed=Date.now()-start;
 assert.ok(elapsed<5500,`Eight stuck titles must not cause a 12s tab-list timeout; got ${elapsed}ms`);
});

test('completion patch is repeatable and runs after a thrown handler without losing its regex',async()=>{
 const bundle=fs.readFileSync(upstream,'utf8');
 assert.equal(patchExecutionSource(bundle).modified,false);
 const fragmentStart=bundle.indexOf('      // McpGo execution fence v2:');
 const fragmentEnd=bundle.indexOf('      } catch {}',fragmentStart)+'      } catch {}'.length;
 assert.ok(fragmentStart>=0&&fragmentEnd>fragmentStart);
 const fragment=bundle.slice(fragmentStart,fragmentEnd);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcpgo-fence-patch-'));
 try{
  const fence=new ExecutionFence(8931,dir),token=fence.begin();
  const run=new Function('require','process','request2','work',
    'return (async()=>{try{return await work();}finally{'+fragment+'}})()');
  const req={params:{_meta:{mcpgoExecutionFence:token}}};
  let settle;
  const pending=run(createRequire(import.meta.url),{env:{MCPGO_EXECUTION_ROOT:dir}},req,
    ()=>new Promise((resolve,reject)=>{settle=reject;}));
  assert.equal(fence.proved(token),false,'running handler must not be marked complete');
  settle(Error('mock tool failure'));
  await assert.rejects(pending,/mock tool failure/);
  assert.equal(fence.proved(token),true,'rejected handler must leave a matching completion marker');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
