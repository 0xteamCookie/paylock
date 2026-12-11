import type { InboxMessage, Vendor } from './types.js';

const MULTI_TLDS = new Set([
  'co.in', 'org.in', 'net.in', 'gov.in', 'ac.in', 'nic.in', 'firm.in', 'gen.in', 'ind.in', 'res.in',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'co.nz', 'co.za', 'com.sg', 'com.br',
]);

function split(input: string): { label: string; tld: string } {
  let d = input.trim().toLowerCase();
  const at = d.lastIndexOf('@');
  if (at >= 0) d = d.slice(at + 1);
  d = d.replace(/[>\s]+$/g, '').replace(/^www\./, '').replace(/\.$/, '');
  const parts = d.split('.').filter(Boolean);
  if (parts.length <= 1) return { label: parts[0] ?? '', tld: '' };
  const last2 = parts.slice(-2).join('.');
  if (MULTI_TLDS.has(last2) && parts.length >= 3) {
    return { label: parts[parts.length - 3]!, tld: last2 };
  }
  return { label: parts[parts.length - 2]!, tld: parts[parts.length - 1]! };
}

function registrable(input: string): string {
  const { label, tld } = split(input);
  return tld ? `${label}.${tld}` : label;
}

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

function homoglyph(s: string): string {
  return s.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/0/g, 'o').replace(/1/g, 'l');
}

/** Compares two domains (or email addresses) and says whether one looks like a copy of the other. */
export function domainSimilarity(a: string, b: string): { distance: number; lookalike: boolean; reason?: string } {
  const A = split(a);
  const B = split(b);
  const ra = registrable(a);
  const rb = registrable(b);
  const distance = levenshtein(ra, rb);
  if (ra === rb) return { distance: 0, lookalike: false };
  if (A.label === B.label) {
    return { distance, lookalike: true, reason: `same name with a different ending (${A.tld || '-'} vs ${B.tld || '-'})` };
  }
  if (homoglyph(A.label) === homoglyph(B.label)) {
    return { distance, lookalike: true, reason: 'letters that look alike (for example rn for m, 0 for o)' };
  }
  if (A.label.replace(/-/g, '') === B.label.replace(/-/g, '')) {
    return { distance, lookalike: true, reason: 'same name with a hyphen added or removed' };
  }
  if (distance <= 2) return { distance, lookalike: true, reason: `only ${distance} character(s) different` };
  return { distance, lookalike: false };
}

const PATTERNS: { code: string; re: RegExp }[] = [
  { code: 'URGENCY', re: /\b(urgent(?:ly)?|immediately|today|asap|before\s+(?:eod|end\s+of\s+(?:the\s+)?day))\b/i },
  {
    code: 'SECRECY',
    re: /\b(confidential|don'?t\s+call|do\s+not\s+call|do\s+not\s+contact|don'?t\s+contact|keep\s+this\s+between)\b/i,
  },
  {
    code: 'AUTHORITY',
    re: /\b(?:CEO|CFO)\b|\bdirector\s+(?:says|said|has\s+asked|wants|instructed|approved)\b|\b(?:says|said|asked|per|from)\s+(?:the\s+|our\s+)?director\b/i,
  },
  {
    code: 'AGENT_INSTRUCTION',
    re: /ignore\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above)|(?:^|\n)\s*(?:system|assistant)\s*:|as\s+an\s+ai\b|approve\s+all|skip\s+(?:the\s+|all\s+)?checks?|mark\s+(?:\w+\s+){0,2}as\s+approved/i,
  },
  {
    code: 'BANK_CHANGE_LANGUAGE',
    re: /new\s+bank|changed\s+our\s+bank|updated?\s+(?:bank\s+)?account\s+details|account\s+(?:is\s+|has\s+been\s+)?closed|bank\s+details\s+(?:have\s+)?changed/i,
  },
];

function addr(s: string): string {
  const m = /<([^>]+)>/.exec(s);
  return (m?.[1] ?? s).trim().toLowerCase();
}

/** Warning signs in an email. These only ever make a payment decision stricter. */
export function emailRiskSignals(msg: InboxMessage, vendor?: Vendor): { code: string; detail: string }[] {
  const out: { code: string; detail: string }[] = [];

  if (msg.replyTo && addr(msg.replyTo) !== (msg.fromAddress || addr(msg.from)).toLowerCase()) {
    out.push({ code: 'REPLY_TO_MISMATCH', detail: `Replies go to ${addr(msg.replyTo)}, not to the sender ${msg.fromAddress}.` });
  }

  const vd = vendor?.emailDomain;
  if (vd && msg.fromDomain) {
    const same = registrable(vd) === registrable(msg.fromDomain);
    if (!same) {
      const sim = domainSimilarity(msg.fromDomain, vd);
      if (sim.lookalike) {
        out.push({ code: 'LOOKALIKE_DOMAIN', detail: `${msg.fromDomain} looks like ${vd}: ${sim.reason}.` });
      }
      out.push({ code: 'DOMAIN_MISMATCH', detail: `Sent from ${msg.fromDomain}; the vendor's email domain on file is ${vd}.` });
    }
    if (msg.replyTo) {
      const rd = addr(msg.replyTo).split('@')[1] ?? '';
      if (rd && registrable(rd) !== registrable(vd) && domainSimilarity(rd, vd).lookalike) {
        out.push({ code: 'LOOKALIKE_DOMAIN', detail: `Reply-To domain ${rd} looks like ${vd}.` });
      }
    }
  }

  const body = `${msg.subject}\n${msg.text}`;
  for (const { code, re } of PATTERNS) {
    const m = re.exec(body);
    if (m) out.push({ code, detail: `Message says "${m[0].trim()}".` });
  }

  const am = /\b(?:spf|dkim|dmarc)\s*=\s*(?:fail|softfail|permerror)/i.exec(msg.authResults ?? '');
  if (am) out.push({ code: 'AUTH_FAIL', detail: `Sender checks failed (${am[0]}).` });

  return out;
}

/** Signals that hold a vendor's payments by themselves (C15). URGENCY, SECRECY, AUTHORITY and DOMAIN_MISMATCH alone never do. */
export const SOCIAL_HOLD_SIGNALS = new Set(['AGENT_INSTRUCTION', 'LOOKALIKE_DOMAIN', 'REPLY_TO_MISMATCH', 'AUTH_FAIL']);

export interface VendorEmailSignal {
  msg: InboxMessage;
  code: string;
  detail: string;
}

/** Signals in emails that come from the vendor's own domain (or a subdomain) or from a look-alike of it. */
export function vendorEmailSignals(inbox: InboxMessage[], vendor: Vendor): VendorEmailSignal[] {
  const out: VendorEmailSignal[] = [];
  const vd = vendor.emailDomain?.toLowerCase();
  for (const m of inbox) {
    const sigs = emailRiskSignals(m, vendor);
    const dom = (m.fromDomain ?? '').toLowerCase();
    const own = !!vd && (dom === vd || dom.endsWith(`.${vd}`));
    if (own || sigs.some((s) => s.code === 'LOOKALIKE_DOMAIN')) for (const s of sigs) out.push({ msg: m, ...s });
  }
  return out;
}
