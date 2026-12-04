/**
 * Compatibility patches for Playwright MCP 0.0.86 / playwright-core 1.66-alpha.
 * In personal Chrome, a page may never resolve page.title() (e.g. modal or
 * devtools page), and browser_tabs(list) awaits titles of EVERY open tab.
 * Bound the optional per-tab metadata, not the whole MCP operation.
 * Applied after npm ci; fail closed if an upstream version changes the block.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const original = `      async headerSnapshot() {
        let title;
        let consoleCounts = { total: 0, errors: 0, warnings: 0 };
        if (!this.crashed) {
          await this._raceAgainstModalStates(async () => {
            title = await this.page.title();
          });
          consoleCounts = await this.consoleMessageCount();
        }
`;
const previousPatched = `      async headerSnapshot() {
        let title;
        let consoleCounts = { total: 0, errors: 0, warnings: 0 };
        if (!this.crashed) {
          // McpGo: an unresponsive tab must not block listing all personal Chrome tabs.
          let metadataTimer;
          try {
            await Promise.race([
              this._raceAgainstModalStates(async () => { title = await this.page.title(); }),
              new Promise(resolve => { metadataTimer = setTimeout(resolve, 2500); })
            ]);
          } finally { clearTimeout(metadataTimer); }
          let consoleTimer;
          try {
            consoleCounts = await Promise.race([
              this.consoleMessageCount(),
              new Promise(resolve => { consoleTimer = setTimeout(() => resolve(consoleCounts), 1200); })
            ]);
          } finally { clearTimeout(consoleTimer); }
        }
`;
const patchedV1 = `      async headerSnapshot() {
        let title;
        let consoleCounts = { total: 0, errors: 0, warnings: 0 };
        if (!this.crashed) {
          // McpGo: reuse a pending title request for an unresponsive Chrome tab.
          // Otherwise each bounded browser_tabs call leaves another modal listener.
          const currentUrl = this.page.url();
          let request = this._mcpGoTitleRequest;
          if (!request || request.url !== currentUrl || request.finished) {
            request = { url: currentUrl, title: void 0, finished: false, promise: null };
            const active = request;
            request.promise = this._raceAgainstModalStates(async () => {
              active.title = await this.page.title();
            }).catch(() => {}).finally(() => { active.finished = true; });
            this._mcpGoTitleRequest = request;
          }
          let metadataTimer;
          try {
            await Promise.race([
              request.promise,
              new Promise(resolve => { metadataTimer = setTimeout(resolve, 2500); })
            ]);
          } finally { clearTimeout(metadataTimer); }
          title = request.title;
          let consoleTimer;
          try {
            consoleCounts = await Promise.race([
              this.consoleMessageCount(),
              new Promise(resolve => { consoleTimer = setTimeout(() => resolve(consoleCounts), 1200); })
            ]);
          } finally { clearTimeout(consoleTimer); }
        }
`;
// Optional titles/console counts are not ownership facts. In a personal
// Chrome with dozens of tabs, 2500+1200 ms PER unresponsive tab can exceed
// the proxy's 12 s read budget and quarantine the entire shared queue.
// Preserve the old exact patch for safe migration and keep bounded one-shot
// promises so the same hung tab never accumulates modal/title listeners.
const patched=patchedV1.replace('metadataTimer = setTimeout(resolve, 2500)',
  'metadataTimer = setTimeout(resolve, 250)')
  .replace('consoleTimer = setTimeout(() => resolve(consoleCounts), 1200)',
    'consoleTimer = setTimeout(() => resolve(consoleCounts), 100)');
const toolReturn = '      const mergedResult = mergeTextParts(toolResult);';
const completionPatch = `      // McpGo execution fence: completion is independent of the HTTP reply.
      try {
        const token = request2.params._meta?.mcpgoExecutionFence;
        if (typeof token === "string" && /^\\d{1,5}:[a-f0-9-]{36}$/.test(token)) {
          const fs = require("node:fs"), path = require("node:path");
          const root = process.env.MCPGO_EXECUTION_ROOT || path.join(require("node:os").homedir(), ".mcpgo-browser-execution");
          const pending = path.join(root, token.split(":")[0] + ".pending.json");
          if (JSON.parse(fs.readFileSync(pending, "utf8")).token === token)
            fs.writeFileSync(path.join(root, token.replace(":", "-") + ".done"), "", {flag:"wx", mode:0o600});
        }
      } catch {}
`;
// v1 wrote completion only on success. Migrate either regex spelling
// explicitly so an installed bundle never retains the old success-only marker.
const completionV2 = String.raw`      // McpGo execution fence v2: handler settled, including exceptions.
      try {
        const token = request2.params._meta?.mcpgoExecutionFence;
        if (typeof token === "string" && /^\d{1,5}:[a-f0-9-]{36}$/.test(token)) {
          const fs = require("node:fs"), path = require("node:path");
          const root = process.env.MCPGO_EXECUTION_ROOT || path.join(require("node:os").homedir(), ".mcpgo-browser-execution");
          const pending = path.join(root, token.split(":")[0] + ".pending.json");
          if (JSON.parse(fs.readFileSync(pending, "utf8")).token === token)
            fs.writeFileSync(path.join(root, token.replace(":", "-") + ".done"), "", {flag:"wx", mode:0o600});
        }
      } catch {}
`;
const toolHandlerEnd = '        isError: true\n      };\n    }\n  });\n  return server;';
const patchedHandlerEnd = '        isError: true\n      };\n    } finally {\n'+completionV2+'    }\n  });\n  return server;';
export function patchExecutionSource(source) {
  if (source.includes(patchedHandlerEnd)) return {source,modified:false};
  const oldVariants=[completionPatch,completionPatch.replace('/^\\d{1,5}', '/^d{1,5}')];
  for(const old of oldVariants)if(source.includes(old))source=source.replace(old,'');
  const begin=source.indexOf(toolReturn);
  if(begin<0||source.indexOf(toolReturn,begin+toolReturn.length)!==-1)
    throw Error("Unsupported Playwright tool completion signature");
  const end=source.indexOf(toolHandlerEnd,begin);
  if(end<0||end-begin>1500)throw Error("Unsupported Playwright tool handler end");
  return {source:source.slice(0,end)+patchedHandlerEnd+source.slice(end+toolHandlerEnd.length),modified:true};
}
export function patchSource(source) {
  if (source.includes(patched)) return {source,modified:false};
  const match=source.includes(patchedV1)?patchedV1:
    source.includes(previousPatched)?previousPatched:original;
  if(source.split(match).length!==2)throw Error("Unsupported Playwright bundle: headerSnapshot() signature changed");
  return {source:source.replace(match,patched),modified:true};
}
const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const file=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'node_modules/playwright-core/lib/coreBundle.js');
  const source=fs.readFileSync(file,'utf8');
  const metadata=patchSource(source);
  const execution=patchExecutionSource(metadata.source);
  const result={source:execution.source,modified:metadata.modified||execution.modified};
  if (result.modified) fs.writeFileSync(file,result.source);
  console.log(result.modified?'McpGo Playwright metadata workaround applied':'McpGo Playwright patches already applied');
}
