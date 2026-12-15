// Real login: Better Auth with email codes, users and sessions in <data dir>/auth.db, and the workspace people list
// (owner, approver, clerk) in the same file. The API asks this module who is signed in and what they may do.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { getMigrations } from 'better-auth/db/migration';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { renderEmail } from '../../../mcp/src/emailLayout.js';
import { isProduction, sendMail, type OutMail } from '../../../mcp/src/transport.js';
import { ROLES, type CurrentUser, type Person, type Role } from '../workspace/types.js';

export const OTP_LENGTH = 6;
export const OTP_EXPIRY_SECONDS = 600;
export const COOLDOWN_MS = 60_000;
export const NO_INVITE = 'Ask your workspace owner for an invite.';
const OTP_PATHS = ['/email-otp/send-verification-otp', '/sign-in/email-otp'];

export interface AuthOptions {
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  sendMail?: (m: OutMail) => Promise<unknown>;
  now?: () => number;
  /** Built-in limiter: sign-in code requests per minute per IP. */
  otpPerMinute?: number;
  /** Shown in the sidebar and returned by GET /me. */
  workspaceName?: () => string;
}

export const normEmail = (e: string): string => e.trim().toLowerCase();
export const isRole = (r: unknown): r is Role => typeof r === 'string' && (ROLES as string[]).includes(r);
export const canApprove = (r: Role): boolean => r === 'owner' || r === 'approver';

function secretFor(env: NodeJS.ProcessEnv, dataDir: string): string {
  const fromEnv = env.BETTER_AUTH_SECRET?.trim();
  if (fromEnv) return fromEnv;
  if (isProduction(env)) throw new Error('BETTER_AUTH_SECRET is not set. Production needs a long random value (openssl rand -base64 32).');
  const file = path.join(dataDir, 'auth-secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    const s = randomBytes(32).toString('base64');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, s, { mode: 0o600 });
    return s;
  }
}

export function createAuthService(o: AuthOptions) {
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const prod = isProduction(env);
  const base = (env.PAYLOCK_PUBLIC_URL?.trim() || 'http://localhost:5183').replace(/\/+$/, '');
  const mail = o.sendMail ?? ((m: OutMail) => sendMail(m, { env }));
  const allowSignup = () => env.PAYLOCK_ALLOW_SIGNUP === '1';

  fs.mkdirSync(o.dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(o.dataDir, 'auth.db'));
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_member (
    email TEXT PRIMARY KEY, role TEXT NOT NULL, name TEXT, invited_by TEXT, created_at TEXT NOT NULL)`);

  const getMember = (email: string) => db.prepare('SELECT email, role, name, invited_by AS invitedBy FROM workspace_member WHERE email = ?').get(normEmail(email)) as { email: string; role: Role; name: string | null; invitedBy: string | null } | undefined;
  const hasOwner = () => !!db.prepare("SELECT 1 FROM workspace_member WHERE role = 'owner'").get();
  const owners = () => (db.prepare("SELECT COUNT(*) AS n FROM workspace_member WHERE role = 'owner'").get() as { n: number }).n;

  /** May this address get a sign-in code? An invited person, the first person into an empty workspace, or anyone when sign-up is open. */
  const eligible = (email: string): boolean => !!getMember(email) || !hasOwner() || allowSignup();

  /** The member row for a verified address. Creates it for the first owner or an open sign-up, else undefined. */
  function memberFor(email: string): { email: string; role: Role; name: string | null } | undefined {
    const e = normEmail(email);
    db.exec('BEGIN IMMEDIATE');
    try {
      let m = getMember(e);
      if (!m) {
        // PAYLOCK_OWNER_EMAIL, when set, is the only address that can claim an empty workspace (required in production).
        const ownerEmail = env.PAYLOCK_OWNER_EMAIL?.trim().toLowerCase();
        const mayOwn = !hasOwner() && (ownerEmail ? e === ownerEmail : !prod);
        const role: Role | undefined = mayOwn ? 'owner' : hasOwner() && allowSignup() ? 'clerk' : undefined;
        if (role) {
          db.prepare('INSERT INTO workspace_member (email, role, created_at) VALUES (?, ?, ?)').run(e, role, new Date(now()).toISOString());
          m = getMember(e);
        }
      }
      db.exec('COMMIT');
      return m;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const lastSent = new Map<string, number>();
  const gate = createAuthMiddleware(async (ctx) => {
    if (!OTP_PATHS.includes(ctx.path)) return;
    const email = typeof ctx.body?.email === 'string' ? normEmail(ctx.body.email) : '';
    if (!email) return;
    if (!eligible(email)) throw new APIError('FORBIDDEN', { message: NO_INVITE });
    if (ctx.path === OTP_PATHS[0]) {
      const last = lastSent.get(email);
      if (last !== undefined && now() - last < COOLDOWN_MS) {
        const wait = Math.ceil((COOLDOWN_MS - (now() - last)) / 1000);
        throw new APIError('TOO_MANY_REQUESTS', { message: `A code was just sent. Wait ${wait} seconds before asking for another.` });
      }
      lastSent.set(email, now());
    }
  });

  const auth = betterAuth({
    appName: 'Paylock',
    baseURL: base,
    basePath: '/api/auth',
    secret: secretFor(env, o.dataDir),
    database: db,
    trustedOrigins: [base, ...(prod ? [] : [`http://localhost:${env.PAYLOCK_WEB_PORT || 5173}`, `http://127.0.0.1:${env.PAYLOCK_WEB_PORT || 5173}`])],
    advanced: {
      useSecureCookies: prod,
      defaultCookieAttributes: { httpOnly: true, secure: prod, sameSite: 'lax' },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 60,
      customRules: { '/email-otp/send-verification-otp': { window: 60, max: o.otpPerMinute ?? 10 }, '/sign-in/email-otp': { window: 60, max: (o.otpPerMinute ?? 10) * 2 } },
    },
    hooks: { before: gate },
    plugins: [
      emailOTP({
        otpLength: OTP_LENGTH,
        expiresIn: OTP_EXPIRY_SECONDS,
        allowedAttempts: 5,
        async sendVerificationOTP({ email, otp }) {
          await mail({
            to: email,
            subject: `Your Paylock sign-in code: ${otp}`,
            text: `Your Paylock sign-in code is ${otp}.\n\nIt works once and expires in ${OTP_EXPIRY_SECONDS / 60} minutes. If you did not ask for it, ignore this email.`,
            html: renderEmail({
              label: 'Sign-in code',
              preheader: `Your code is ${otp}. It expires in ${OTP_EXPIRY_SECONDS / 60} minutes.`,
              heading: 'Your sign-in code',
              paragraphs: ['Enter this code to sign in to Paylock.'],
              code: otp,
              note: `It works once and expires in ${OTP_EXPIRY_SECONDS / 60} minutes.`,
              why: 'You got this because someone asked to sign in to Paylock with this address. If it was not you, ignore this email. Nobody can sign in without the code.',
            }),
            bypassGuard: true,
          });
        },
      }),
    ],
  });

  const ready = getMigrations(auth.options).then((m) => m.runMigrations());
  const handler = toNodeHandler(auth);

  /** Who is signed in: the person, `null` without a session, or 'no-invite' for a valid session of someone who is not a member. */
  async function whoIs(req: IncomingMessage): Promise<CurrentUser | null | 'no-invite'> {
    await ready;
    const s = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null);
    if (!s) return null;
    const m = memberFor(s.user.email);
    if (!m) return 'no-invite';
    const name = m.name?.trim() || s.user.name?.trim() || s.user.email.split('@')[0]!;
    return { id: s.user.id, name, email: s.user.email, role: m.role, workspace: o.workspaceName?.() ?? 'Workspace' };
  }

  function people(): Person[] {
    const rows = db.prepare('SELECT email, role, name, invited_by AS invitedBy FROM workspace_member ORDER BY created_at, email').all() as { email: string; role: Role; name: string | null; invitedBy: string | null }[];
    const users = new Map((db.prepare('SELECT email, name, updatedAt FROM user').all() as { email: string; name: string; updatedAt: string | number }[]).map((u) => [normEmail(u.email), u]));
    return rows.map((r) => {
      const u = users.get(r.email);
      return { email: r.email, name: r.name?.trim() || u?.name?.trim() || r.email.split('@')[0]!, role: r.role, status: u ? 'active' : 'invited', ...(r.invitedBy ? { invitedBy: r.invitedBy } : {}) };
    });
  }

  type R = { ok: true; person?: Person } | { ok: false; status: number; error: string };
  const fail = (status: number, error: string): R => ({ ok: false, status, error });
  const personOf = (email: string) => people().find((p) => p.email === normEmail(email));

  function invite(by: CurrentUser, email: string, role: unknown): R {
    const e = normEmail(email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 254) return fail(400, 'Enter a valid email address.');
    if (!isRole(role)) return fail(400, 'Role must be owner, approver or clerk.');
    if (getMember(e)) return fail(409, 'That person is already in this workspace.');
    db.prepare('INSERT INTO workspace_member (email, role, invited_by, created_at) VALUES (?, ?, ?, ?)').run(e, role, by.email, new Date(now()).toISOString());
    return { ok: true, person: personOf(e)! };
  }

  function setRole(by: CurrentUser, email: string, role: unknown): R {
    const e = normEmail(email);
    const m = getMember(e);
    if (!m) return fail(404, 'No such person.');
    if (!isRole(role)) return fail(400, 'Role must be owner, approver or clerk.');
    if (e === normEmail(by.email) && role !== m.role) return fail(400, 'You cannot change your own role. Ask another owner.');
    if (m.role === 'owner' && role !== 'owner' && owners() <= 1) return fail(400, 'The workspace needs at least one owner.');
    db.prepare('UPDATE workspace_member SET role = ? WHERE email = ?').run(role, e);
    return { ok: true, person: personOf(e)! };
  }

  function remove(by: CurrentUser, email: string): R {
    const e = normEmail(email);
    const m = getMember(e);
    if (!m) return fail(404, 'No such person.');
    if (e === normEmail(by.email)) return fail(400, 'You cannot remove yourself. Ask another owner.');
    if (m.role === 'owner' && owners() <= 1) return fail(400, 'The workspace needs at least one owner.');
    db.prepare('DELETE FROM workspace_member WHERE email = ?').run(e);
    db.prepare('DELETE FROM session WHERE userId IN (SELECT id FROM user WHERE lower(email) = ?)').run(e);
    return { ok: true };
  }

  return { auth, handler, ready, whoIs, people, invite, setRole, remove, db, close: () => db.close() };
}

export type AuthService = ReturnType<typeof createAuthService>;
