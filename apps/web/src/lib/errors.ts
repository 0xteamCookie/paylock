/** Thrown when a run has no live session on the server (it finished before the API restarted). */
export class NoSession extends Error {}

export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
