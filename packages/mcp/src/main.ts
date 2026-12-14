// Entry point: `npm run mcp`. Streamable HTTP MCP server on 127.0.0.1:8787/mcp.
import { createHttpServer } from './server.js';
import { assertMailConfigured } from './transport.js';

try { process.loadEnvFile(new URL('../../../.env', import.meta.url)); } catch { /* no .env: defaults apply */ }
assertMailConfigured();
const port = Number(process.env.PAYLOCK_MCP_PORT ?? 8787);
const host = '127.0.0.1';

createHttpServer().listen(port, host, () => {
  console.log(`paylock MCP listening on http://${host}:${port}/mcp (bank: ${process.env.PAYLOCK_BANK ?? 'mock'})`);
});
