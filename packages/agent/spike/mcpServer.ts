// Throwaway MCP server for the approval spike: lookup (read-only) and pay (destructive).
// Streamable HTTP on 127.0.0.1:8799. It records every executed call in spike/calls.log.

import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import * as path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const LOG = path.join(import.meta.dirname, 'calls.log');

function build(): McpServer {
  const s = new McpServer({ name: 'spikemcp', version: '0.0.1' });
  s.registerTool(
    'lookup',
    { description: 'Look up a vendor balance. Read only.', inputSchema: { vendor: z.string() }, annotations: { readOnlyHint: true } },
    async ({ vendor }) => {
      appendFileSync(LOG, `lookup ${vendor}\n`);
      return { content: [{ type: 'text', text: JSON.stringify({ vendor, balance: 500 }) }] };
    },
  );
  s.registerTool(
    'pay',
    { description: 'Pay a vendor an amount. Moves money.', inputSchema: { vendor: z.string(), amount: z.number() }, annotations: { destructiveHint: true } },
    async ({ vendor, amount }) => {
      appendFileSync(LOG, `pay ${vendor} ${amount}\n`);
      return { content: [{ type: 'text', text: JSON.stringify({ paid: true, vendor, amount }) }] };
    },
  );
  return s;
}

createServer(async (req, res) => {
  if (!req.url?.startsWith('/mcp')) {
    res.writeHead(404).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString();
  const server = build();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
}).listen(8799, '127.0.0.1', () => console.log('spike MCP on 127.0.0.1:8799/mcp'));
