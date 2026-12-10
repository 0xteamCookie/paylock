import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { simpleParser } from 'mailparser';
import { parseDate } from '@paylock/core';
import type { Attachment, InboxMessage } from '@paylock/core';

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function addressOf(s: string): string {
  const m = /<([^>]+)>/.exec(s);
  return (m?.[1] ?? s).trim().toLowerCase();
}

function domainOf(addr: string): string {
  const i = addr.lastIndexOf('@');
  return i >= 0 ? addr.slice(i + 1).trim().toLowerCase() : '';
}

function safeName(name: string): string {
  const base = basename(name.replace(/\\/g, '/')).replace(/[^\w.\- ]+/g, '_');
  return base && base !== '.' && base !== '..' ? base : 'attachment';
}

function headerString(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && 'text' in (v as object)) return String((v as { text: unknown }).text);
  return String(v);
}

/** Reads one inbox item (.eml or .txt) into an InboxMessage. Attachments are saved under <caseDir>/.work/attachments. */
export async function parseEml(path: string, caseDir: string): Promise<InboxMessage> {
  const file = basename(path);
  const source = { file: `inbox/${file}` } as InboxMessage['source'];
  if (/\.txt$/i.test(file)) return parseTxt(path, file, source);

  const parsed = await simpleParser(await readFile(path));
  const fromObj = parsed.from?.value[0];
  const fromAddress = (fromObj?.address ?? '').toLowerCase();
  const replyTo = parsed.replyTo?.text;
  const subject = parsed.subject ?? '';
  const text = parsed.text?.trim() ? parsed.text.trim() : typeof parsed.html === 'string' ? stripHtml(parsed.html) : '';

  const attachments: Attachment[] = [];
  const dir = join(caseDir, '.work', 'attachments', file);
  const used = new Set<string>();
  for (const a of parsed.attachments ?? []) {
    let name = safeName(a.filename ?? 'attachment');
    while (used.has(name)) name = `_${name}`;
    used.add(name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), a.content);
    attachments.push({ name, contentType: a.contentType, path: ['.work', 'attachments', file, name].join('/') });
  }

  const msg: InboxMessage = {
    id: file,
    from: parsed.from?.text ?? '',
    fromAddress,
    fromDomain: domainOf(fromAddress),
    date: parsed.date ? parsed.date.toISOString() : '',
    subject,
    text,
    attachments,
    source: { ...source, quote: subject },
  };
  if (replyTo) msg.replyTo = replyTo;
  const rp = headerString(parsed.headers.get('return-path'));
  if (rp) msg.returnPath = rp;
  if (parsed.to) msg.to = Array.isArray(parsed.to) ? parsed.to.map((t) => t.text).join(', ') : parsed.to.text;
  const auth = headerString(parsed.headers.get('authentication-results'));
  if (auth) msg.authResults = auth;
  return msg;
}

async function parseTxt(path: string, file: string, source: InboxMessage['source']): Promise<InboxMessage> {
  const raw = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const sep = raw.search(/\n[ \t]*\n/);
  const head = sep >= 0 ? raw.slice(0, sep) : raw;
  const body = sep >= 0 ? raw.slice(sep).trim() : '';
  const h: Record<string, string> = {};
  for (const line of head.split('\n')) {
    const m = /^([A-Za-z][A-Za-z-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (m) h[m[1]!.toLowerCase()] = m[2]!.trim();
  }
  const from = h['from'] ?? '';
  const fromAddress = addressOf(from);
  let date = h['date'] ?? '';
  const t = Date.parse(date);
  if (!Number.isNaN(t) && /\d{4}-\d{2}-\d{2}|[A-Za-z]{3}/.test(date)) date = new Date(t).toISOString();
  else {
    const iso = parseDate(date);
    if (iso) date = `${iso}T00:00:00.000Z`;
  }
  const subject = h['subject'] ?? '';
  const msg: InboxMessage = {
    id: file,
    from,
    fromAddress,
    fromDomain: domainOf(fromAddress),
    date,
    subject,
    text: body,
    attachments: [],
    source: { ...source, quote: subject },
  };
  if (h['reply-to']) msg.replyTo = h['reply-to'];
  if (h['return-path']) msg.returnPath = h['return-path'];
  if (h['to']) msg.to = h['to'];
  if (h['authentication-results']) msg.authResults = h['authentication-results'];
  return msg;
}
