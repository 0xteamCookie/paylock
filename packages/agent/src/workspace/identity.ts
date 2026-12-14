// The signed-in user comes from the auth service (../auth). This stub is only for the API started with auth off (tests).
import type { CurrentUser, Role } from './types.js';
import { ROLES } from './types.js';

export function devUser(env: NodeJS.ProcessEnv = process.env): CurrentUser {
  const pick = (v: string | undefined, fallback: string) => v?.trim() || fallback;
  const role = pick(env.PAYLOCK_DEV_USER_ROLE, 'owner');
  return {
    id: pick(env.PAYLOCK_DEV_USER_ID, 'dev-user'),
    name: pick(env.PAYLOCK_DEV_USER_NAME, 'Workspace owner'),
    email: pick(env.PAYLOCK_DEV_USER_EMAIL, ''),
    role: (ROLES as string[]).includes(role) ? (role as Role) : 'owner',
    workspace: pick(env.PAYLOCK_DEV_WORKSPACE, 'Workspace'),
  };
}
