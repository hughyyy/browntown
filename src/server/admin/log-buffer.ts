/**
 * The system console's log tail (`FR-52`, `D-49`).
 *
 * A module singleton that keeps the last 500 JSON log lines in memory, newest
 * last. Anything whose key matches `token` / `secret` / `password` /
 * `authorization` is replaced with `[redacted]` before it is stored, so a
 * provider token or a cookie header that reaches a log line cannot be read back
 * from the console (`D-50`).
 *
 * Wiring (owned by `app.ts`): hand `logBufferStream` to pino as an extra
 * destination, e.g. `pino.multistream([{ stream: stdout }, { stream: logBufferStream }])`.
 * It only needs `write(line: string)`.
 */
export const LOG_BUFFER_LIMIT = 500;
const MAX_DEPTH = 6;
const SECRET_KEY = /token|secret|password|authorization/i;
const REDACTED = "[redacted]";

/** One parsed pino line. `level`/`time`/`msg` are pino's own fields. */
export interface LogLine {
  [key: string]: unknown;
  level?: number;
  time?: number;
  msg?: string;
}

/** The subset of pino's `DestinationStream` this module implements. */
export interface LogDestination {
  write(line: string): void;
}

function redact(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return "[truncated]";
  if (Buffer.isBuffer(value) || value instanceof Date) return String(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      copy[key] = SECRET_KEY.test(key) ? REDACTED : redact(child, depth + 1);
    }
    return copy;
  }
  return value;
}

export class LogBuffer {
  private readonly lines: LogLine[] = [];

  constructor(private readonly limit: number = LOG_BUFFER_LIMIT) {}

  get size(): number {
    return this.lines.length;
  }

  /** Accepts one pino JSON line; anything unparseable is dropped, not echoed. */
  push(line: string): void {
    const trimmed = line.trim();
    if (trimmed === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return;
    this.lines.push(redact(parsed, 0) as LogLine);
    if (this.lines.length > this.limit) {
      this.lines.splice(0, this.lines.length - this.limit);
    }
  }

  /** The last `limit` lines in chronological order (oldest first). */
  recent(limit: number = this.limit): LogLine[] {
    const take = Math.max(0, Math.min(limit, this.lines.length));
    return this.lines.slice(this.lines.length - take);
  }
}

export const logBuffer = new LogBuffer(LOG_BUFFER_LIMIT);

export const logBufferStream: LogDestination = {
  write(line: string): void {
    logBuffer.push(line);
  },
};
