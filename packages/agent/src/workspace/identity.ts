// Who is signed in. One function, so a real login (Clerk) replaces it in one place.
import type { IncomingMessage } from 'node:http';
import type { CurrentUser } from './types.js';

export function currentUser(_req: IncomingMessage, env: NodeJS.ProcessEnv = process.env): CurrentUser {
  const pick = (v: string | undefined, fallback: string) => v?.trim() || fallback;
  return {
    name: pick(env.PAYLOCK_DEV_USER_NAME, 'Workspace owner'),
    email: pick(env.PAYLOCK_DEV_USER_EMAIL, ''),
    role: pick(env.PAYLOCK_DEV_USER_ROLE, 'owner'),
  };
}
