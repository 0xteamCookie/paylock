// npm run workspace:reindex: drops <data dir>/workspace.db and rebuilds it from the run folders and data files.
import { loadCase } from '../packages/core/src/index.js';
import { REPO_ROOT, loadEnv } from '../packages/agent/src/env.js';
import { workspaceRunsDir } from '../packages/mcp/src/workspaceData.js';
import { makeCtx, reindex } from '../packages/agent/src/workspace/index.js';

loadEnv();
const ctx = makeCtx({ repoRoot: REPO_ROOT, runsDir: workspaceRunsDir() }, (dir) => loadCase(dir));
const t = Date.now();
const counts = await reindex(ctx);
ctx.state.index?.close();
console.log(`Reindexed ${ctx.dataDir}/workspace.db in ${Date.now() - t} ms: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}.`);
