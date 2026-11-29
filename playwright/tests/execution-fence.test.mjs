import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ExecutionFence,markExecutionComplete,markExecutorIsolated} from '../execution-fence.mjs';

test('proxy restart cannot dispatch until matching proof and atomic recovery fence',()=>{
 const root=mkdtempSync(join(tmpdir(),'mcpgo-execution-fence-'));
 try{
  const original=new ExecutionFence(8931,root);
  const token=original.begin();
  const restarted=new ExecutionFence(8931,root);
  assert.equal(restarted.pending(),token);
  assert.equal(restarted.proved(token),false);
  assert.throws(()=>restarted.begin(),/EEXIST/);
  assert.throws(()=>restarted.advance(token),/NOT_PROVED/);
  markExecutionComplete(token,root);
  assert.ok(restarted.proved(token));
  const probe=restarted.advance(token);
  assert.notEqual(probe,token);
  markExecutionComplete(token,root);
  assert.equal(restarted.proved(probe),false,'late proof cannot unlock new execution');
  assert.equal(markExecutorIsolated(token,root),false,'stale isolation evidence ignored');
  assert.ok(markExecutorIsolated(probe,root));
  assert.ok(restarted.isolated(probe));
  const next=restarted.advance(probe);
  assert.equal(restarted.proved(next),false);
  restarted.clear(next);
  assert.equal(restarted.pending(),null);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('malformed persistent fence fails closed rather than silently forgetting it',()=>{
 const root=mkdtempSync(join(tmpdir(),'mcpgo-execution-fence-'));
 try{
  const fence=new ExecutionFence(8931,root);fence.begin();
  writeFileSync(fence.file,'{"token":"bad"}');
  assert.throws(()=>new ExecutionFence(8931,root).pending(),/INVALID_EXECUTION_FENCE/);
  assert.throws(()=>fence.begin(),/EEXIST/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
