/**
 * Former seats in codexhost Web's sidebar. For rows without host markers, keep a bounded
 * history of the groups whose active member prefixes this browser has seen.
 */
import { MOUNT_SELECTOR } from "./mirror.js";

export const FORMER_ROOM_ATTRIBUTE = "data-former-group-room-id";
export const FORMER_MEMBER_ATTRIBUTE = "data-former-group-member-id";
const FORMER_SEAT_SELECTOR = `[${FORMER_ROOM_ATTRIBUTE}][${FORMER_MEMBER_ATTRIBUTE}]`;

/** Browser local storage key for observed `threadId -> { roomId, seenAt }` group seat history. */
export const GROUP_SEATS_KEY = "codexhost.sidebar-thread-tree.web-group-seats.v1";

/** Maximum number of Thread -> group seat records kept in local storage. */
export const MAX_REMEMBERED_SEATS = 500;

/** Minimum age before refreshing an unchanged Thread -> group record's `seenAt` timestamp (1 day). */
export const SEAT_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface GroupSeatRecord {
  readonly roomId: string;
  readonly seenAt: number;
}

export interface GroupSeatHistory {
  /** The last group room ID recorded for `threadId`, or null when never observed. */
  roomOf(threadId: string): string | null;
  /** Records observed `threadId -> roomId` pairs at `seenAt` (ms since epoch) and persists. */
  record(observed: ReadonlyMap<string, string>, seenAt: number): void;
  /**
   * Reloads seat records from storage (for example after another tab updates it).
   * Returns `true` only when the `threadId -> roomId` mapping changed.
   */
  reload(): boolean;
}

function sameRoomMapping(
  left: ReadonlyMap<string, GroupSeatRecord>,
  right: ReadonlyMap<string, GroupSeatRecord>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [threadId, record] of left) {
    if (right.get(threadId)?.roomId !== record.roomId) return false;
  }
  return true;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function loadSeats(storage: Storage | null, max: number): Map<string, GroupSeatRecord> {
  const loaded: Array<[string, GroupSeatRecord]> = [];
  try {
    const raw = storage?.getItem(GROUP_SEATS_KEY);
    if (!raw) return new Map();
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return new Map();
    for (const [rawThreadId, value] of Object.entries(parsed)) {
      const threadId = rawThreadId.trim();
      if (!threadId || !isPlainRecord(value)) continue;
      const roomId = typeof value.roomId === "string" ? value.roomId.trim() : "";
      const seenAt = value.seenAt;
      if (!roomId || typeof seenAt !== "number" || !Number.isFinite(seenAt) || seenAt < 0) continue;
      loaded.push([threadId, { roomId, seenAt }]);
    }
  } catch {
    // Unreadable or blocked storage starts with an empty record.
    return new Map();
  }
  loaded.sort((left, right) => left[1].seenAt - right[1].seenAt);
  return new Map(loaded.slice(-max));
}

function saveSeats(storage: Storage | null, entries: ReadonlyMap<string, GroupSeatRecord>): void {
  if (!storage) return;
  try {
    const out: Record<string, GroupSeatRecord> = Object.create(null) as Record<
      string,
      GroupSeatRecord
    >;
    for (const [threadId, record] of entries) out[threadId] = record;
    storage.setItem(GROUP_SEATS_KEY, JSON.stringify(out));
  } catch {
    // Quota or blocked storage skips persistence silently without affecting other features.
  }
}

export function createGroupSeatHistory(
  storage: Storage | null,
  max: number = MAX_REMEMBERED_SEATS,
  refreshIntervalMs: number = SEAT_REFRESH_INTERVAL_MS,
): GroupSeatHistory {
  const limit = Math.max(1, Math.floor(max));
  const refreshAfter = Number.isFinite(refreshIntervalMs) && refreshIntervalMs > 0 ? refreshIntervalMs : SEAT_REFRESH_INTERVAL_MS;
  let entries = loadSeats(storage, limit);

  return {
    roomOf(threadId) {
      const key = threadId.trim();
      return key ? (entries.get(key)?.roomId ?? null) : null;
    },
    record(observed, seenAt) {
      if (observed.size === 0) return;
      const at = Number.isFinite(seenAt) && seenAt >= 0 ? seenAt : 0;
      let dirty = false;
      for (const [rawThreadId, rawRoomId] of observed) {
        const threadId = rawThreadId.trim();
        const roomId = rawRoomId.trim();
        if (!threadId || !roomId) continue;
        const current = entries.get(threadId);
        if (current && current.roomId === roomId && at - current.seenAt < refreshAfter) continue;
        // Re-insert so Map iteration order matches recency when timestamps tie.
        entries.delete(threadId);
        entries.set(threadId, { roomId, seenAt: at });
        dirty = true;
      }
      if (!dirty) return;
      if (entries.size > limit) {
        const ordered = [...entries.entries()].sort((left, right) => left[1].seenAt - right[1].seenAt);
        const excess = entries.size - limit;
        for (let index = 0; index < excess; index += 1) {
          const evicted = ordered[index];
          if (evicted) entries.delete(evicted[0]);
        }
      }
      saveSeats(storage, entries);
    },
    reload() {
      const next = loadSeats(storage, limit);
      const changed = !sameRoomMapping(entries, next);
      entries = next;
      return changed;
    },
  };
}

/**
 * Resolve a non-member's native row against the groups folding in its own list. History
 * breaks ties between marked rooms and supplies the fallback on hosts without markers.
 */
export function formerGroupOf(
  threadId: string,
  seats: Pick<GroupSeatHistory, "roomOf">,
  context?: { row: Element; rooms: ReadonlyMap<string, unknown> },
): string | null {
  if (context) {
    const markedRooms = new Set<string>();
    for (const marker of context.row.querySelectorAll(FORMER_SEAT_SELECTOR)) {
      if (marker.closest(MOUNT_SELECTOR)) continue;
      const roomId = marker.getAttribute(FORMER_ROOM_ATTRIBUTE)?.trim();
      if (roomId && marker.getAttribute(FORMER_MEMBER_ATTRIBUTE)?.trim()) markedRooms.add(roomId);
    }
    if (markedRooms.size > 0) {
      const eligible = [...markedRooms].filter((roomId) => context.rooms.has(roomId));
      if (eligible.length > 1) {
        const remembered = seats.roomOf(threadId);
        if (remembered && eligible.includes(remembered)) return remembered;
      }
      return eligible[0] ?? null;
    }
  }
  return seats.roomOf(threadId);
}
