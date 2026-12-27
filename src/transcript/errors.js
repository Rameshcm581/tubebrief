/**
 * Raised when no caption source produced a transcript. `attempts` records what
 * every strategy saw, so a failure can be explained instead of guessed at.
 */
export class TranscriptError extends Error {
  constructor(code, message, attempts = []) {
    super(message);
    this.name = "TranscriptError";
    this.code = code;
    this.attempts = attempts;
  }
}

/** One line per strategy, e.g. `watch-page: no player response (consent page?)`. */
export function describeAttempts(attempts) {
  return attempts.map((a) => {
    const detail = a.notes.length ? a.notes.join("; ") : a.ok ? "ok" : "no detail";
    return `${a.strategy}: ${detail}`;
  });
}
