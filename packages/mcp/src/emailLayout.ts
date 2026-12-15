// Branded HTML for Paylock mail and server-rendered pages. Table layout and inline CSS so it holds up in Gmail, Outlook and
// Apple Mail. The cube mark is a block of table cells (Gmail strips SVG and the web app serves no PNG). Every interpolated value
// goes through esc(). Callers always send a plain-text part as well.

export const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const SANS = "'Schibsted Grotesk',-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
const MONO = "'Geist Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
const BLUE = '#2340ff';

/** The isometric cube, as three stacked blocks that read as a cube at 26px. */
const mark = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td width="26" height="9" style="width:26px;height:9px;line-height:9px;font-size:1px;background:#a3b2ff">&nbsp;</td></tr><tr><td style="padding:0"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td width="13" height="17" style="width:13px;height:17px;line-height:17px;font-size:1px;background:${BLUE}">&nbsp;</td><td width="13" height="17" style="width:13px;height:17px;line-height:17px;font-size:1px;background:#1428b8">&nbsp;</td></tr></table></td></tr></table>`;

const head = (title: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(title)}</title>
<style>
@media (max-width:620px){.pl-pad{padding-left:20px!important;padding-right:20px!important}.pl-code{font-size:32px!important;letter-spacing:6px!important}}
@media (prefers-color-scheme:dark){.pl-bg{background:#0b0b0d!important}.pl-card{background:#141417!important;border-color:#3a3a42!important}.pl-ink{color:#f2f2f4!important}.pl-soft{color:#a8a8b0!important}.pl-tag{background:#1b2150!important;border-color:#2c378a!important;color:#e6e9ff!important}.pl-box{background:#1b2150!important;border-color:#2c378a!important}.pl-line{border-color:#3a3a42!important}.pl-btn{background:#ffffff!important;color:#000000!important}.pl-btn a{color:#000000!important}}
</style></head>`;

const wordmark = (): string => `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle" style="padding-right:10px">${mark}</td><td valign="middle" class="pl-ink" style="font-family:${SANS};font-size:21px;font-weight:600;letter-spacing:-0.03em;color:#000000">Paylock</td></tr></table>`;

const tagBar = (label: string): string => `<tr><td class="pl-tag" style="background:#eef1ff;border-bottom:1px solid #d3dbff;padding:11px 14px;font-family:${MONO};font-size:12px;line-height:12px;letter-spacing:0.06em;text-transform:uppercase;color:#000000"><span style="color:${BLUE}">::</span>&nbsp; ${esc(label)}</td></tr>`;

export interface MailBlocks {
  /** Short upper-case tag, shown after "::". */
  label: string;
  /** Hidden preview text. */
  preheader?: string;
  heading: string;
  /** Plain paragraphs; each is escaped. */
  paragraphs?: string[];
  /** A large monospace value, such as a sign-in code. */
  code?: string;
  button?: { label: string; url: string };
  /** Small print under the body: why the reader got this. */
  why: string;
  /** Muted lines under the heading and body, before the button. */
  note?: string;
}

const p = (t: string): string => `<p class="pl-ink" style="margin:0 0 14px;font-family:${SANS};font-size:16px;line-height:1.5;color:#111111">${esc(t).replace(/\n/g, '<br>')}</p>`;

export function renderEmail(b: MailBlocks): string {
  const code = b.code
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:6px 0 18px"><tr><td class="pl-box pl-code" align="center" style="background:#eef1ff;border:1px solid #d3dbff;padding:20px 12px;font-family:${MONO};font-size:38px;line-height:1.1;font-weight:500;letter-spacing:10px;color:#000000">${esc(b.code)}</td></tr></table>`
    : '';
  const button = b.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px"><tr><td class="pl-btn" style="background:#000000;border:1px solid #000000"><a href="${esc(b.button.url)}" style="display:inline-block;padding:14px 22px;font-family:${SANS};font-size:15px;font-weight:500;line-height:1;color:#ffffff;text-decoration:none">${esc(b.button.label)} &#9656;</a></td></tr></table>`
    : '';
  const note = b.note ? `<p class="pl-soft" style="margin:0 0 6px;font-family:${SANS};font-size:14px;line-height:1.5;color:#5a5a5a">${esc(b.note)}</p>` : '';
  return `${head(b.heading)}<body class="pl-bg" style="margin:0;padding:0;background:#f4f5f8">
${b.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(b.preheader)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="pl-bg" style="background:#f4f5f8"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="pl-card" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #111111">
<tr><td class="pl-pad pl-line" style="padding:20px 28px;border-bottom:1px solid #111111">${wordmark()}</td></tr>
${tagBar(b.label)}
<tr><td class="pl-pad" style="padding:28px 28px 10px"><h1 class="pl-ink" style="margin:0 0 16px;font-family:${SANS};font-size:26px;line-height:1.15;font-weight:500;letter-spacing:-0.025em;color:#000000">${esc(b.heading)}</h1>${(b.paragraphs ?? []).map(p).join('')}${code}${note}${button}</td></tr>
<tr><td class="pl-pad pl-line" style="padding:16px 28px 22px;border-top:1px solid #d9d9d9"><p class="pl-soft" style="margin:0 0 6px;font-family:${MONO};font-size:11px;line-height:1.5;letter-spacing:0.04em;text-transform:uppercase;color:#5a5a5a">Paylock &middot; paylock.ml.run</p><p class="pl-soft" style="margin:0;font-family:${SANS};font-size:12px;line-height:1.5;color:#5a5a5a">${esc(b.why)}</p></td></tr>
</table></td></tr></table></body></html>`;
}

/** A small standalone page for routes the API renders itself. */
export function renderPage(o: { title: string; text: string; label?: string; link?: { label: string; url: string } }): string {
  const link = o.link ?? { label: 'Back to Paylock', url: '/app' };
  return `${head(o.title)}<body style="margin:0;background:#ffffff;background-image:radial-gradient(circle,#cfcfcf 1px,transparent 1.2px);background-size:22px 22px">
<style>@media (prefers-color-scheme:dark){body{background:#0b0b0d!important}}</style>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:48px 16px">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0" class="pl-card" style="width:100%;max-width:520px;background:#ffffff;border:1px solid #111111">
<tr><td style="padding:20px 28px;border-bottom:1px solid #111111">${wordmark()}</td></tr>
${tagBar(o.label ?? 'Paylock')}
<tr><td style="padding:28px 28px 12px"><h1 class="pl-ink" style="margin:0 0 14px;font-family:${SANS};font-size:26px;line-height:1.15;font-weight:500;letter-spacing:-0.025em;color:#000000">${esc(o.title)}</h1>${p(o.text)}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px"><tr><td class="pl-btn" style="background:#000000;border:1px solid #000000"><a href="${esc(link.url)}" style="display:inline-block;padding:14px 22px;font-family:${SANS};font-size:15px;font-weight:500;line-height:1;color:#ffffff;text-decoration:none">${esc(link.label)} &#9656;</a></td></tr></table></td></tr>
<tr><td style="padding:14px 28px 20px;border-top:1px solid #d9d9d9;font-family:${MONO};font-size:11px;letter-spacing:0.04em;text-transform:uppercase;color:#5a5a5a">Paylock &middot; paylock.ml.run</td></tr>
</table></td></tr></table></body></html>`;
}
