// `npm run inbound`: a small SMTP receiver for the forwarding inbox. It accepts mail only for this deployment's workspace
// addresses, never relays, and stores each message as <data>/inbound/<id>.eml with a small <id>.json envelope record.
// The inbox poller (PAYLOCK_INBOX_SOURCE=folder) reads that folder. Plain SMTP only: no STARTTLS yet.
import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';
import { loadEnv } from './env.js';
import { acceptsRecipient, DEFAULT_INBOUND_PORT, inboundDir, inboundDomain, inboundWorkspaces, workspaceAddress } from './inboundConfig.js';

export const MAX_MESSAGE_BYTES = 10 * 1024 * 1024;

export interface InboundOptions {
  env?: NodeJS.ProcessEnv;
  port?: number;
  host?: string;
  dir?: string;
  maxBytes?: number;
  maxConnections?: number;
  maxPerIp?: number;
  maxRecipients?: number;
  /** Messages one address may send per minute. */
  perIpPerMinute?: number;
  log?: (line: string) => void;
}

export interface Envelope { id: string; receivedAt: string; mailFrom: string; rcptTo: string[]; remoteAddress: string }

const num = (v: string | undefined, d: number): number => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

export function createInbound(o: InboundOptions = {}): SMTPServer {
  const env = o.env ?? process.env;
  const dir = o.dir ?? inboundDir(env);
  const maxBytes = o.maxBytes ?? MAX_MESSAGE_BYTES;
  const maxPerIp = o.maxPerIp ?? num(env.PAYLOCK_INBOUND_MAX_PER_IP, 5);
  const maxRcpt = o.maxRecipients ?? 5;
  const perMinute = o.perIpPerMinute ?? num(env.PAYLOCK_INBOUND_PER_MINUTE, 30);
  const log = o.log ?? ((l) => console.log(l));
  mkdirSync(dir, { recursive: true });

  const open = new Map<string, number>();
  const recent = new Map<string, number[]>();

  const options: SMTPServerOptions = {
    name: inboundDomain(env) || 'paylock',
    banner: 'Paylock inbound mail',
    size: maxBytes,
    maxClients: o.maxConnections ?? num(env.PAYLOCK_INBOUND_MAX_CONNECTIONS, 20),
    socketTimeout: 60_000,
    closeTimeout: 5_000,
    disabledCommands: ['AUTH', 'STARTTLS'],
    authOptional: true,
    disableReverseLookup: true,
    maxAllowedUnauthenticatedCommands: 50,
    onConnect(session, cb) {
      const ip = session.remoteAddress;
      const n = (open.get(ip) ?? 0) + 1;
      if (n > maxPerIp) return cb(Object.assign(new Error('Too many connections from your address'), { responseCode: 421 }));
      open.set(ip, n);
      cb();
    },
    onClose(session) {
      const ip = session.remoteAddress;
      const n = (open.get(ip) ?? 1) - 1;
      if (n <= 0) open.delete(ip);
      else open.set(ip, n);
    },
    onMailFrom(address, session, cb) {
      const now = Date.now();
      const hits = (recent.get(session.remoteAddress) ?? []).filter((t) => now - t < 60_000);
      if (hits.length >= perMinute) return cb(Object.assign(new Error('Slow down, try again later'), { responseCode: 450 }));
      hits.push(now);
      recent.set(session.remoteAddress, hits);
      cb();
    },
    onRcptTo(address, session, cb) {
      if (!acceptsRecipient(env, address.address)) return cb(Object.assign(new Error('Relaying denied: no such recipient here'), { responseCode: 550 }));
      if (session.envelope.rcptTo.length >= maxRcpt) return cb(Object.assign(new Error('Too many recipients'), { responseCode: 452 }));
      cb();
    },
    onData(stream, session, cb) {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        if (stream.sizeExceeded) return cb(Object.assign(new Error(`Message exceeds ${maxBytes} bytes`), { responseCode: 552 }));
        const id = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 17)}-${randomBytes(4).toString('hex')}`;
        const env_: Envelope = {
          id, receivedAt: new Date().toISOString(),
          mailFrom: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
          rcptTo: session.envelope.rcptTo.map((r) => r.address.toLowerCase()),
          remoteAddress: session.remoteAddress,
        };
        try {
          // Write the envelope first and the .eml last, through a temp name: the poller only ever sees complete pairs.
          writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(env_));
          writeFileSync(path.join(dir, `.${id}.tmp`), Buffer.concat(chunks));
          renameSync(path.join(dir, `.${id}.tmp`), path.join(dir, `${id}.eml`));
        } catch (e) {
          log(`inbound: could not store a message: ${(e as Error).message}`);
          return cb(Object.assign(new Error('Local error, try again later'), { responseCode: 451 }));
        }
        log(`inbound: stored ${id} (${chunks.reduce((n, c) => n + c.length, 0)} bytes) for ${env_.rcptTo.join(', ')}`);
        cb(null, `Queued as ${id}`);
      });
      stream.on('error', (e: Error) => cb(e));
    },
  };
  const server = new SMTPServer(options);
  server.on('error', (e) => log(`inbound: ${e.message}`));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  loadEnv();
  const env = process.env;
  if (!inboundDomain(env)) {
    console.error('Set PAYLOCK_INBOUND_DOMAIN (for example in.paylock.ml.run) before starting the inbound receiver.');
    process.exit(1);
  }
  const port = num(env.PAYLOCK_INBOUND_PORT, DEFAULT_INBOUND_PORT);
  const host = env.PAYLOCK_INBOUND_HOST || '0.0.0.0';
  const server = createInbound();
  server.listen(port, host, () => {
    console.log(`Paylock inbound mail on ${host}:${port} for ${inboundWorkspaces(env).map((w) => workspaceAddress(env, w)).join(', ')} (saving to ${inboundDir(env)})`);
  });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => process.exit(0)));
}
