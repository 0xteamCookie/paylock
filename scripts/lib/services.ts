// Starts the local services an eval needs when they are not already running, and stops only the ones it started.
import type { Server } from 'node:http';
import { loadEnv } from '../../packages/agent/src/env.js';

/** The MCP port, from PAYLOCK_MCP_PORT (set in .env) or 8787. */
export function mcpPort(): number {
  loadEnv();
  return Number(process.env.PAYLOCK_MCP_PORT || 8787);
}

export interface Services {
  started: string[];
  stop(): Promise<void>;
}

/** True when anything answers HTTP at the url (any status counts: the MCP endpoint rejects a plain GET). */
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

export async function startServices(opts: { mcp: boolean; trueforge: boolean; log?: (l: string) => void }): Promise<Services> {
  const log = opts.log ?? ((l) => console.log(l));
  const started: string[] = [];
  let mcpServer: Server | undefined;
  let tf: { stop: () => void } | undefined;

  if (opts.mcp) {
    if (await answers(`http://127.0.0.1:${mcpPort()}/mcp`)) {
      log(`MCP server already running on ${mcpPort()}`);
    } else {
      const { createHttpServer } = (await import('@paylock/mcp')) as typeof import('../../packages/mcp/src/index.js');
      const server = createHttpServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(mcpPort(), '127.0.0.1', () => resolve());
      });
      mcpServer = server;
      started.push('mcp');
      log(`started MCP server on ${mcpPort()}`);
    }
  }

  if (opts.trueforge) {
    const agent = (await import('@paylock/agent')) as typeof import('../../packages/agent/src/index.js');
    const state = await agent.startTrueForge({ log });
    if (state === 'failed') {
      await stopMcp();
      throw new Error('TrueForge did not start (is it installed? run npm ci; see the lines above)');
    }
    if (state === 'running') {
      started.push('trueforge');
      tf = { stop: agent.stopTrueForge };
    } else log('TrueForge already running, using it');
  }

  async function stopMcp(): Promise<void> {
    const s = mcpServer;
    mcpServer = undefined;
    if (!s) return;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections();
    });
  }

  return {
    started,
    async stop() {
      tf?.stop();
      tf = undefined;
      await stopMcp();
    },
  };
}
