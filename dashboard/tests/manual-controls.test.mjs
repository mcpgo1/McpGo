import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('web manual controls remain usable for stale and unknown health, including old busy state',()=>{
 const source=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
 const actions=['start','stop','restart','recover-tunnel'];
 const groups=Object.fromEntries(['terminal','playwright'].map(g=>[g,actions.map(action=>({dataset:{action},disabled:false}))]));
 const elements=new Map();
 const element=id=>{if(!elements.has(id))elements.set(id,{});return elements.get(id)};
 const context=vm.createContext({document:{getElementById:element,querySelector:sel=>({querySelectorAll:()=>groups[sel.match(/"(.*?)"/)[1]]})},McpGoConnectionPresentation:{project:()=>({state:'stale',label:'stale',canRecover:false}),detail:()=>''}});
 vm.runInContext(source.slice(0,source.indexOf('let refreshing=false;')),context);
 const data={busy:true,terminal:{oneshot:{running:false},tunnel:{running:false}},playwright:{browser:{running:false},proxy:{running:false},tunnel:{running:false}},updatedAt:new Date().toISOString()};
 context.data=data;
 vm.runInContext('render(data,true)',context);
 for(const g of Object.values(groups))assert.deepEqual(g.map(b=>b.disabled),[true,true,true,true]);
 vm.runInContext('receivedAt=Date.now()-31000;render(data)',context);
 for(const g of Object.values(groups))assert.deepEqual(g.map(b=>b.disabled),[false,false,false,true]);
 vm.runInContext("working.add('terminal');render(data)",context);
 assert.deepEqual(groups.terminal.map(b=>b.disabled),[true,true,true,true]);
 assert.deepEqual(groups.playwright.map(b=>b.disabled),[false,false,false,true]);
 vm.runInContext('working.clear();data.busy=false;render(data,true)',context);
 for(const g of Object.values(groups))assert.deepEqual(g.map(b=>b.disabled),[false,false,false,true]);
});
test('native service actions are independent of health and refresh installation identity before POST',()=>{
 const s=fs.readFileSync(new URL('../../native/main.swift',import.meta.url),'utf8');
 for(const title of ['Запустить','Стоп','Рестарт']){
  const line=s.split('\n').find(l=>l.includes('ActionButton(title: "'+title+'"'));
  assert.match(line,/disabled: model\.isBusy\(group\)\)/);
 }
 const method=s.slice(s.indexOf('func perform('),s.indexOf('func openFolder('));
 assert.ok(method.indexOf('defer {activeGroups.remove(actionSlot)}')<method.indexOf('await refresh()'));
 assert.ok(method.indexOf('await refresh()')<method.indexOf('guard state?.installationRoot == root'));
 assert.ok(method.indexOf('guard state?.installationRoot == root')<method.indexOf('req.httpMethod="POST"'));
});
test('Windows global restart is not health-gated and unlocks after IPC failure',()=>{
 const s=fs.readFileSync(new URL('../../windows/app/renderer.js',import.meta.url),'utf8');
 const method=s.slice(s.indexOf("$('restart').addEventListener"),s.indexOf("$('browser-install-extension')"));
 assert.match(method,/if\(button.disabled\)return;/);
 assert.match(method,/finally\{button.disabled=false\}/);
 assert.doesNotMatch(method,/channelView|canRecover|stale/);
});
