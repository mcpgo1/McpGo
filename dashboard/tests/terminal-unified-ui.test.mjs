import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const page=readFileSync(new URL('../index.html',import.meta.url),'utf8');
test('dashboard exposes exactly the unified terminal and its tunnel',()=>{
 assert.match(server,/terminal:\s*\['com\.chatterminalhub\.oneshot','com\.chatterminalhub\.tunnel'\]/);
 assert.match(server,/terminal:\{oneshot:terminal\[0\],tunnel:terminal\[1\],configured:terminalConfigured\}/);
 assert.doesNotMatch(app,/t\.server\./);
 assert.doesNotMatch(page,/terminal-server|Command server/);
 assert.match(page,/terminal-oneshot/);
});
test('terminal restart waits for launchd unload and the port to close',()=>{
 assert.match(server,/groups\[group\]\.every\(label=>job\(label\)\.loaded===false\)/);
 assert.match(server,/group==='terminal' && !await waitFor\(async\(\)=>!\(await alive\(12848\)\)/);
 assert.match(server,/job\(groups\.terminal\[0\]\)\.running && await alive\(12848\)/);
});

test('macOS status endpoint reads completed channel snapshots, not network probes',()=>{
 const status=server.slice(server.indexOf('async function status()'),server.indexOf('function load(label)'));
 assert.match(status,/snapshots\.read\('browser',jobsKey\(browser\)\)/);
 assert.match(status,/channelHealth\('terminal',terminal\)/);
 assert.doesNotMatch(status,/await (?:alive|fetch|refreshHealth|collectHealth)|probeMcp|readTelemetry|tunnelHealth/);
 assert.match(server,/new connectionHealth\.HealthSnapshots\(channelKey/);
 assert.match(server,/for\(const channel of \['terminal','browser'\]\)\{\s*const tick=/);
 assert.match(server,/setInterval\(tick,5000\)/);
});
