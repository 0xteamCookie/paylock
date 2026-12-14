/** Thrown when a run has no live session on the server (it finished before the API restarted). */
export class NoSession extends Error {}

/** The agent API did not answer. */
export class ApiDown extends Error {
  constructor() { super('Paylock cannot reach its server. Nothing is lost; try again in a moment.'); }
}

/** No session, or the session's person is not in the workspace. */
export class NotSignedIn extends Error {
  constructor(readonly invited: boolean, message: string) { super(message); }
}

export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
