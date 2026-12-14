/**
 * Presence (`FR-9`): one derived state per user, never hand-set.
 *
 * The state machine (`docs/01-requirements.md`, "Presence rules"):
 * - `online`  — at least one live socket, the page is visible and there was
 *               input within the last five minutes;
 * - `away`    — a live socket but the page is hidden, or no input for five
 *               minutes;
 * - `offline` — no live socket for sixty seconds (the grace window that
 *               survives a reload or a network blip).
 *
 * Inputs are the socket count (connections.ts calls `connected`/`disconnected`),
 * the visibility the client reports in a `presence` frame, and activity on any
 * client frame. Only *transitions* are written: `users.last_seen_at` moves and a
 * `presence_events` row is appended for the "last seen" line. The derived state
 * itself is live truth, never stored. Events older than seven days are pruned
 * on a timer.
 *
 * A transition is broadcast to everyone who shares a DM or group with the
 * subject; a subject who is a channel participant is shared with every
 * registered user, so their audience widens to all active users.
 */
import type { ClientPresence, ServerFrame } from "../../shared/protocol.js";
import type { Presence } from "../../shared/types.js";
import type { Db } from "../db.js";
import type { Hub } from "./hub.js";

/** Timings of the state machine; tests compress them, production uses these. */
export interface PresenceTimings {
  /** Input idleness after which `online` becomes `away` (`FR-9`). */
  idleMs: number;
  /** How long a user with no sockets keeps their last state before `offline`. */
  offlineGraceMs: number;
  /** How often pending transitions are evaluated. */
  tickMs: number;
  /** How often old `presence_events` rows are pruned. */
  pruneMs: number;
  /** How long `presence_events` is kept. */
  retentionMs: number;
}

export const DEFAULT_PRESENCE_TIMINGS: PresenceTimings = {
  idleMs: 5 * 60_000,
  offlineGraceMs: 60_000,
  tickMs: 5_000,
  pruneMs: 60 * 60_000,
  retentionMs: 7 * 24 * 60 * 60_000,
};

/**
 * The same machine on a compressed clock, so integration tests can watch the
 * grace and idle transitions without waiting minutes. Selected by
 * `NODE_ENV=test` in connections.ts; never used in production.
 */
export const TEST_PRESENCE_TIMINGS: PresenceTimings = {
  idleMs: 2_000,
  offlineGraceMs: 120,
  tickMs: 20,
  pruneMs: 60_000,
  retentionMs: 7 * 24 * 60 * 60_000,
};

export interface PresenceOptions {
  db: Db;
  hub: Hub;
  timings?: PresenceTimings;
  now?: () => number;
}

export interface PresenceService {
  /** A socket authenticated for `userId` opened. */
  connected(userId: number): void;
  /** A socket for `userId` closed, for any reason. */
  disconnected(userId: number): void;
  /** The page reported its visibility; `away` means hidden. */
  reportVisibility(userId: number, state: ClientPresence): void;
  /** Input arrived on a live socket; resets the idle clock. */
  activity(userId: number): void;
  /** The state the rules derive right now; `offline` for an unknown user. */
  state(userId: number): Presence;
  start(): void;
  stop(): void;
}

interface PresenceEntry {
  sockets: number;
  /** Last visibility the client reported; a fresh connection starts visible. */
  visible: boolean;
  /** Last client frame (or connection) time, epoch ms. */
  lastActivityAt: number;
  /** When the socket count last reached zero; `null` while connected. */
  offlineSince: number | null;
  /** Last state broadcast, so a recomputation that changes nothing is silent. */
  state: Presence;
}

export function createPresence(options: PresenceOptions): PresenceService {
  const { db, hub, now = Date.now } = options;
  const timings = options.timings ?? DEFAULT_PRESENCE_TIMINGS;
  const users = new Map<number, PresenceEntry>();
  let tickTimer: NodeJS.Timeout | undefined;
  let pruneTimer: NodeJS.Timeout | undefined;

  function entryFor(userId: number): PresenceEntry {
    let entry = users.get(userId);
    if (entry === undefined) {
      entry = {
        sockets: 0,
        visible: true,
        lastActivityAt: now(),
        offlineSince: null,
        state: "offline",
      };
      users.set(userId, entry);
    }
    return entry;
  }

  /** The rules, pure. */
  function derive(entry: PresenceEntry, at: number): Presence {
    if (entry.sockets === 0) {
      // Inside the grace window the last state stands: a reload must not flap
      // everyone's dot to offline and back.
      if (entry.offlineSince !== null && at - entry.offlineSince >= timings.offlineGraceMs) {
        return "offline";
      }
      return entry.state;
    }
    if (!entry.visible) return "away";
    if (at - entry.lastActivityAt >= timings.idleMs) return "away";
    return "online";
  }

  function evaluate(userId: number, entry: PresenceEntry, at: number): void {
    const next = derive(entry, at);
    if (next === entry.state) return;
    entry.state = next;

    db.transaction(() => {
      db.run("UPDATE users SET last_seen_at = ? WHERE id = ?", at, userId);
      db.run(
        "INSERT INTO presence_events (user_id, state, at) VALUES (?, ?, ?)",
        userId,
        next,
        at,
      );
    });

    const frame: ServerFrame = { t: "presence.changed", userId, state: next };
    for (const audienceId of audience(userId)) hub.toUser(audienceId, frame);

    // A fully offline user carries no live state any more; the next connection
    // starts from a fresh entry (and therefore announces `online`).
    if (next === "offline" && entry.sockets === 0) users.delete(userId);
  }

  /**
   * Everyone who may see this user's dot: co-members of their DMs and groups,
   * plus everyone active once the subject participates in a channel (a channel
   * is readable by every registered user, so it is shared with all of them).
   */
  function audience(userId: number): number[] {
    const ids = new Set<number>([userId]);
    for (const row of db.all<{ id: number }>(
      `SELECT DISTINCT other.user_id AS id
         FROM conversation_members mine
         JOIN conversations c ON c.id = mine.conversation_id
         JOIN conversation_members other ON other.conversation_id = mine.conversation_id
        WHERE mine.user_id = ?
          AND c.kind IN ('dm', 'group')`,
      userId,
    )) {
      ids.add(row.id);
    }
    const channelParticipant = db.get<{ ok: number }>(
      `SELECT 1 AS ok
         FROM conversation_members m
         JOIN conversations c ON c.id = m.conversation_id
        WHERE m.user_id = ? AND c.kind = 'channel'`,
      userId,
    );
    if (channelParticipant !== undefined) {
      for (const row of db.all<{ id: number }>("SELECT id FROM users WHERE is_active = 1")) {
        ids.add(row.id);
      }
    }
    return [...ids];
  }

  function evaluateAll(): void {
    const at = now();
    for (const [userId, entry] of users) evaluate(userId, entry, at);
  }

  function prune(): void {
    const cutoff = now() - timings.retentionMs;
    db.run("DELETE FROM presence_events WHERE at < ?", cutoff);
  }

  return {
    connected(userId: number): void {
      const entry = entryFor(userId);
      entry.sockets += 1;
      if (entry.sockets === 1) {
        // A new page is visible until it says otherwise.
        entry.visible = true;
        entry.lastActivityAt = now();
        entry.offlineSince = null;
      }
      evaluate(userId, entry, now());
    },

    disconnected(userId: number): void {
      const entry = users.get(userId);
      if (entry === undefined) return;
      entry.sockets = Math.max(0, entry.sockets - 1);
      if (entry.sockets === 0) entry.offlineSince = now();
      evaluate(userId, entry, now());
    },

    reportVisibility(userId: number, state: ClientPresence): void {
      const entry = entryFor(userId);
      entry.visible = state === "online";
      entry.lastActivityAt = now();
      evaluate(userId, entry, now());
    },

    activity(userId: number): void {
      const entry = users.get(userId);
      if (entry === undefined) return;
      entry.lastActivityAt = now();
      evaluate(userId, entry, now());
    },

    state(userId: number): Presence {
      const entry = users.get(userId);
      return entry === undefined ? "offline" : derive(entry, now());
    },

    start(): void {
      if (tickTimer !== undefined) return;
      prune();
      tickTimer = setInterval(evaluateAll, timings.tickMs);
      tickTimer.unref();
      pruneTimer = setInterval(prune, timings.pruneMs);
      pruneTimer.unref();
    },

    stop(): void {
      clearInterval(tickTimer);
      clearInterval(pruneTimer);
      tickTimer = undefined;
      pruneTimer = undefined;
      users.clear();
    },
  };
}
