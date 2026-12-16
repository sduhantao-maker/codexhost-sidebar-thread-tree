import type { ThreadGroupsSnapshot } from "@codexhost/shared-contracts";

/**
 * Pure seat-history indexing and resolution from codexhost 0.47.0+'s `api.threads.watchGroups`.
 *
 * A seat is `(roomId, memberId)`. Its incumbent Threads are entries in `memberships` whose status
 * is not `"removed"` (`"active"` or `"muted"`). A Thread that is currently an incumbent of any seat
 * stays at its own member row and is never folded as a former seat under another seat or in a group
 * footer. Every other Thread listed in `formerMemberships`, or in `memberships` with status
 * `"removed"`, is resolved once per list to a single target `(roomId, memberId)`.
 */

export interface FormerSeatRef {
  readonly roomId: string;
  readonly memberId: string;
  /** Monotonic position in snapshot seat history: higher means replaced later. */
  readonly historyOrder: number;
}

export interface ActiveSeatRef {
  readonly roomId: string;
  readonly memberId: string;
}

export interface ParsedGroupSeats {
  /** Threads currently holding at least one seat (`status !== "removed"`). */
  readonly activeMemberThreads: ReadonlySet<string>;
  /** Seat key (`roomId\0memberId`) -> incumbent Thread IDs in snapshot order. */
  readonly incumbentsBySeat: ReadonlyMap<string, readonly string[]>;
  /** Incumbent Thread ID -> active/muted seats it holds. */
  readonly seatsOfIncumbent: ReadonlyMap<string, readonly ActiveSeatRef[]>;
  /** Non-incumbent Thread ID -> former seat refs in snapshot order. */
  readonly formerRefsByThread: ReadonlyMap<string, readonly FormerSeatRef[]>;
  /** Highest `historyOrder` assigned across the snapshot. */
  readonly maxHistoryOrder: number;
}

export interface SeatOlderEntry {
  readonly threadId: string;
  readonly updatedAtMs: number | undefined;
  readonly historyOrder: number;
  readonly chainOrder: number;
  /** True when the former seat is absent from both the sidebar and `watchTree` (renders as a placeholder). */
  readonly placeholder?: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function seatKeyOf(roomId: string, memberId: string): string {
  return `${roomId}\u0000${memberId}`;
}

export function seatFoldKey(roomId: string, memberId: string): string {
  return `group-seat:${roomId}:${memberId}`;
}

/** Parses a `ThreadGroupsSnapshot` into incumbent and former-seat indices. */
export function parseGroupSeats(snapshot: ThreadGroupsSnapshot): ParsedGroupSeats {
  const activeMemberThreads = new Set<string>();
  const incumbentsBySeat = new Map<string, string[]>();
  const seatsOfIncumbent = new Map<string, ActiveSeatRef[]>();
  const memberships: unknown = snapshot.memberships;

  if (isPlainRecord(memberships)) {
    for (const [rawThreadId, list] of Object.entries(memberships)) {
      const threadId = nonEmptyId(rawThreadId);
      if (!threadId || !Array.isArray(list)) continue;
      for (const entry of list) {
        if (!isPlainRecord(entry)) continue;
        const roomId = nonEmptyId(entry.roomId);
        const memberId = nonEmptyId(entry.memberId);
        const status = entry.status;
        if (!roomId || !memberId) continue;
        if (status !== "active" && status !== "muted") continue;
        activeMemberThreads.add(threadId);
        const key = seatKeyOf(roomId, memberId);
        let incumbents = incumbentsBySeat.get(key);
        if (!incumbents) incumbentsBySeat.set(key, (incumbents = []));
        if (!incumbents.includes(threadId)) incumbents.push(threadId);
        let seats = seatsOfIncumbent.get(threadId);
        if (!seats) seatsOfIncumbent.set(threadId, (seats = []));
        if (!seats.some((seat) => seat.roomId === roomId && seat.memberId === memberId)) {
          seats.push({ roomId, memberId });
        }
      }
    }
  }

  const formerRefsByThread = new Map<string, FormerSeatRef[]>();
  const addFormer = (threadId: string, roomId: string, memberId: string, historyOrder: number) => {
    let refs = formerRefsByThread.get(threadId);
    if (!refs) formerRefsByThread.set(threadId, (refs = []));
    if (refs.some((ref) => ref.roomId === roomId && ref.memberId === memberId)) return;
    refs.push({ roomId, memberId, historyOrder });
  };

  let order = 0;
  const formerMemberships: unknown = snapshot.formerMemberships;
  if (isPlainRecord(formerMemberships)) {
    for (const [rawThreadId, list] of Object.entries(formerMemberships)) {
      const threadId = nonEmptyId(rawThreadId);
      if (!threadId || !Array.isArray(list)) continue;
      order += 1;
      if (activeMemberThreads.has(threadId)) continue;
      for (const entry of list) {
        if (!isPlainRecord(entry)) continue;
        const roomId = nonEmptyId(entry.roomId);
        const memberId = nonEmptyId(entry.memberId);
        if (!roomId || !memberId) continue;
        addFormer(threadId, roomId, memberId, order);
      }
    }
  }

  if (isPlainRecord(memberships)) {
    for (const [rawThreadId, list] of Object.entries(memberships)) {
      const threadId = nonEmptyId(rawThreadId);
      if (!threadId || !Array.isArray(list)) continue;
      let hadRemoved = false;
      for (const entry of list) {
        if (!isPlainRecord(entry) || entry.status !== "removed") continue;
        const roomId = nonEmptyId(entry.roomId);
        const memberId = nonEmptyId(entry.memberId);
        if (!roomId || !memberId) continue;
        if (!hadRemoved) {
          order += 1;
          hadRemoved = true;
        }
        if (activeMemberThreads.has(threadId)) continue;
        addFormer(threadId, roomId, memberId, order);
      }
    }
  }

  return {
    activeMemberThreads,
    incumbentsBySeat,
    seatsOfIncumbent,
    formerRefsByThread,
    maxHistoryOrder: order,
  };
}

/**
 * Picks at most one `(roomId, memberId)` target for a former-seat Thread in one sidebar list:
 * 1. Prefer rooms currently folding in this list (falling back to rooms with a visible incumbent
 *    in this list only when none of the candidate rooms are folding here).
 * 2. Among multiple remaining rooms, prefer the room this device most recently observed the Thread
 *    holding (`rememberedRoomId`).
 * 3. Otherwise take the first remaining room in snapshot order.
 * Within the winning room, prefer a seat whose incumbent is present in this list, else the first.
 */
export function resolveFormerSeatForList(
  refs: readonly FormerSeatRef[],
  foldingRoomIds: ReadonlySet<string>,
  hasVisibleIncumbent: (roomId: string, memberId: string) => boolean,
  rememberedRoomId: string | null,
): FormerSeatRef | null {
  if (refs.length === 0) return null;
  const inFolding = refs.filter((ref) => foldingRoomIds.has(ref.roomId));
  const candidates =
    inFolding.length > 0
      ? inFolding
      : refs.filter((ref) => hasVisibleIncumbent(ref.roomId, ref.memberId));
  if (candidates.length === 0) return null;

  const roomIds: string[] = [];
  for (const ref of candidates) {
    if (!roomIds.includes(ref.roomId)) roomIds.push(ref.roomId);
  }
  const winningRoomId =
    roomIds.length > 1 && rememberedRoomId !== null && roomIds.includes(rememberedRoomId)
      ? rememberedRoomId
      : roomIds[0];
  if (!winningRoomId) return null;

  const inRoom = candidates.filter((ref) => ref.roomId === winningRoomId);
  return inRoom.find((ref) => hasVisibleIncumbent(ref.roomId, ref.memberId)) ?? inRoom[0] ?? null;
}

/**
 * Display order for a seat's folded sessions: normal rows first, placeholder rows last; within
 * each group, most recently active first (`updatedAtMs`), breaking ties (or missing timestamps)
 * by seat history with later-replaced sessions on top, then newer within a pulled handoff chain,
 * then Thread ID.
 */
export function compareSeatOlder(left: SeatOlderEntry, right: SeatOlderEntry): number {
  const leftPlaceholder = left.placeholder === true;
  const rightPlaceholder = right.placeholder === true;
  if (leftPlaceholder !== rightPlaceholder) return leftPlaceholder ? 1 : -1;
  if (left.updatedAtMs !== right.updatedAtMs) {
    if (left.updatedAtMs === undefined) return 1;
    if (right.updatedAtMs === undefined) return -1;
    return right.updatedAtMs - left.updatedAtMs;
  }
  if (left.historyOrder !== right.historyOrder) return right.historyOrder - left.historyOrder;
  if (left.chainOrder !== right.chainOrder) return left.chainOrder - right.chainOrder;
  return left.threadId < right.threadId ? -1 : left.threadId > right.threadId ? 1 : 0;
}

/** All Thread IDs referenced as former or removed seats in `snapshot`, in sorted order. */
export function referencedSeatThreads(snapshot: ThreadGroupsSnapshot | null): string[] {
  if (!snapshot) return [];
  const ids = new Set<string>();
  const former: unknown = snapshot.formerMemberships;
  if (isPlainRecord(former)) {
    for (const rawId of Object.keys(former)) {
      const id = nonEmptyId(rawId);
      if (id) ids.add(id);
    }
  }
  const memberships: unknown = snapshot.memberships;
  if (isPlainRecord(memberships)) {
    for (const [rawId, list] of Object.entries(memberships)) {
      const id = nonEmptyId(rawId);
      if (!id || !Array.isArray(list)) continue;
      if (list.some((entry) => isPlainRecord(entry) && entry.status === "removed")) ids.add(id);
    }
  }
  return [...ids].sort();
}
