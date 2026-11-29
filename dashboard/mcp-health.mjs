/** Passive browser proxy readiness; shared decoder and protocol checks. */
import health from './connection-health.cjs';
export function probeMcp(url='http://127.0.0.1:8940/mcp',fetchImpl=fetch){
 return health.requireMcp(url,['browser_tabs','browser_snapshot'],fetchImpl);
}
