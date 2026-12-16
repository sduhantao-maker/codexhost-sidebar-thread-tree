import type {
  ThreadGroupsSnapshot,
  ThreadTreeSnapshot,
  WebExtensionApi,
  WebExtensionMount,
} from "@codexhost/shared-contracts";
import {
  GROUP_AVATARS_KEY,
  MAX_REMEMBERED_GROUP_AVATARS,
  createGroupAvatarStore,
  extractGroupAvatars,
  groupAvatarsSignature,
  type RememberedGroupAvatarItem,
} from "./group-avatars.js";
import {
  FORMER_MEMBER_ATTRIBUTE,
  FORMER_ROOM_ATTRIBUTE,
  GROUP_SEATS_KEY,
  MAX_REMEMBERED_SEATS,
  SEAT_REFRESH_INTERVAL_MS,
  createGroupSeatHistory,
  formerGroupOf,
} from "./group-seats.js";
import {
  PLACEHOLDER_ICON_ATTRIBUTE,
  alignBranchThreadIndent,
  drawThreadBranch,
} from "./drawn-row.js";
import { layoutOffset, threadIdOfRow } from "./handoff-web.js";
import { handedOffCount, handedOffParts, type HandoffThreadInfo } from "../handoff.js";
import {
  MIRROR_KEY_ATTRIBUTE,
  MOUNT_SELECTOR,
  closestElement,
  forwardMenu,
  forwardPress,
  mirrorOf,
  watchMirrors,
  type View,
} from "./mirror.js";
import { SIDEBAR_REGION_SELECTOR, createSidebarObserver } from "./sidebar-observer.js";

export {
  GROUP_AVATARS_KEY,
  GROUP_SEATS_KEY,
  MAX_REMEMBERED_GROUP_AVATARS,
  MAX_REMEMBERED_SEATS,
  SEAT_REFRESH_INTERVAL_MS,
  formerGroupOf,
};

/**
 * Group chats in codexhost Web's sidebar.
 *
 * codexhost 0.33.0 starts a Thread for every member of a group chat. Web lists those Threads in
 * Recent among all the others, each with the group's name before its title, and the group's own
 * row among them, so the members of a group spread over Recent. This folds them under the group's
 * row there: collapsed, a summary line inside the group's row (on a wrapped second line) says how
 * many member Threads the group has and how many of those Web shows run or wait for the user, as
 * the summary line of Web's own tree does, so Web's hover, selection and wallpaper surfaces paint
 * both lines as one.
 *
 * codexhost tells extensions nothing of group chats, so the page says which Thread belongs to which
 * group: the group's row (`data-group-room-id`, the group's name in a `span[title]`) and the prefix
 * of a member's row (`data-group-prefix`, the group's name as its title, and from codexhost 0.34.0
 * on the group's `data-group-room-id`). A member goes with the group its prefix's id names; without
 * an id, with the group of its name, unless two groups have that name. Members placed by id are
 * counted as Recent shows them: the group's row in the Group chats or Pinned section counts every
 * member, also those codexhost keeps out of the sidebar once a group can hide them
 * (BytePioneer-AI/codex-host#1641). Members placed by name are counted where Web shows the group's
 * size, on that row, as Recent may not list them all.
 * The running and waiting members are counted from the member rows Web shows
 * (`data-session-status`). A number the page does not show is not written. Members in Pinned stay
 * there, and are not counted.
 *
 * Expanded, copies of the members' rows hang under the group's row, one level in, on rounded guides
 * in the look of Web's tree. Web's rows are never moved: a member's own branch is hidden through
 * an extension mark, and its copy (mirror.ts) is rebuilt whenever Web changes the row; a press, a
 * secondary press or a press on one of its buttons goes to Web's own row. The group's name before a
 * member's title is left out of the copy, where the group's row above says it.
 *
 * As on a parent of Web's tree, the group's avatars turn into an arrow under the pointer, on its row
 * or its summary line, and while the arrow has keyboard focus; the arrow and the summary line expand
 * or collapse the members, and the rest of the row opens the group chat, as before. The arrow is the
 * extension's own button, in a container inside the avatars.
 *
 * Groups start collapsed. The ones the user expands are remembered in this browser, by their id;
 * opening a member's Thread expands its group for the current window only, as opening a Thread
 * expands its parents on Desktop.
 *
 * Project folders, custom sections and codexhost 0.46.0's Activity view (`ActivityViewList`) list
 * the members of a group one by one, each with the group's name before its title, as codexhost
 * draws a group's row in Recent, Group chats and Pinned only. Where such a list (a `role="group"`
 * list or Activity view's `role="tree"` list paired with a direct sibling `role="region"` toolbar
 * sharing the same `aria-label`; its Threads are `session:` rows at its top: no Pinned, no tree Web
 * shows through another project) holds members whose prefixes carry a group's id, and the list
 * itself has no row of the group, the extension places a group row where the list's first member
 * stands and folds that list's members under it, as it does in Recent. When the page shows a row of
 * that group elsewhere, the row is a copy of it (preferring Recent's, then Group chats', then
 * Pinned's), rebuilt whenever Web changes it, so presses, menus and keys go to Web's own row and
 * open the group chat. When the page shows no row of that group anywhere (for example when Recent
 * and Group chats are collapsed, or while Activity view unmounts them), the extension draws a group
 * row of its own using the group name from the member prefix and stacked member avatars (Role
 * avatars, falling back to Agent icons), styled after a resting Web row on the page; because Web's
 * extension API has no way to open a group chat, clicking or pressing Enter/Space on a drawn row
 * toggles its members and right-clicking suppresses menus. Once a native row of the group appears
 * or disappears, the seat switches in place without losing expansion state or duplicating the row.
 * Each list folds the members it lists and remembers the choice of its own, apart from Recent's.
 * Where the list already has a row of the group, nothing is drawn.
 *
 * A member that a handoff group holds, codexhost's or another extension's (handoff-web.ts), stays
 * with its handoff where it is when matched only by name (before codexhost 0.34.0) or when it is
 * not the newest Thread of the chain. When the newest Thread of a handoff chain is a member whose
 * prefix carries the group's id (`data-group-room-id`, codexhost 0.34.0 and later) — or an unpinned
 * top-level former seat resolved via `formerGroupOf` — and the group folds in the same list, the
 * chain follows that seat into the group instead: a member folds under the group's members, a
 * former seat folds into the group's replaced-sessions section (counted as 1), and when expanded
 * the handoff attaches its folded line and older Threads after that seat's copy.
 *
 * The extension's settings turn it off (`foldGroupMembers`, read through `api.storage`); it then
 * leaves Web's sidebar exactly as it is. Until the settings are read, nothing folds.
 */

const ROOM_ATTRIBUTE = "data-group-room-id";
const ROW_KEY_ATTRIBUTE = "data-row-key";
const ROW_SELECTOR = `[${ROW_KEY_ATTRIBUTE}]`;
/** Group rows in Recent, whose members fold under them. */
const RECENT_KEY = "recent-group:";
/** Group rows of the Group chats and Pinned sections, which show how many members a group has. */
const COUNT_KEYS = ["group:", "pinned-group:"] as const;
/** The rows a copy can be made of, in the order to prefer them (see the header). */
const COPY_KEYS = [RECENT_KEY, "group:", "pinned-group:"] as const;
/**
 * A Thread's row in a project folder, a custom section or Pinned; Recent's are `recent:`, and a tree
 * Web shows through another project is `linked:`.
 */
const FOLDER_ROW_KEY = "session:";
/** What Web calls a project folder, and a custom section, on the element that holds its list. */
const PROJECT_ATTRIBUTE = "data-sidebar-group";
const SECTION_ATTRIBUTE = "data-sidebar-custom-section";
/** Web's Pinned list, or what holds it; a codexhost that marks none is told by its rows. */
const PINNED_SELECTOR = '[data-sidebar-pinned="true"]';
const PINNED_MARK_SELECTOR = "[data-sidebar-pinned]";
const PINNED_ROW_ATTRIBUTE = "data-thread-pinned";
/** The extension's group row in a folder/section (copied or drawn): web.css paints it as Web's. */
const GROUP_ROW_ATTRIBUTE = "data-cxh-group-row";
/** Marks a group row drawn by the extension itself when the page shows no native row of the group. */
const GROUP_DRAWN_ATTRIBUTE = "data-cxh-group-drawn";
/** The container of a folder/section group row, in the branch of its first member. */
const SEAT_CLASS = "cxh-group-seat";
const DRAWN_AVATARS_CLASS = "cxh-group-drawn-avatars";
const DRAWN_STACK_CLASS = "cxh-group-drawn-stack";
const DRAWN_AVATAR_CLASS = "cxh-group-drawn-avatar";
const DRAWN_HARNESS_CLASS = "cxh-group-drawn-harness";
const DRAWN_EMPTY_CLASS = "cxh-group-drawn-empty";
const DRAWN_TITLE_CLASS = "cxh-group-drawn-title";
const ROLE_AVATAR_SELECTOR = "[data-role-avatar]";
/** Compact group avatar stacks show up to three members, matching codexhost's GroupAvatarStack. */
const MAX_STACKED_AVATARS = 3;
const DRAWN_AVATAR_PX = 18;
const DRAWN_HARNESS_ICON_PX = 11;
const SVG_NS = "http://www.w3.org/2000/svg";
const PREFIX_ATTRIBUTE = "data-group-prefix";
const PREFIX_SELECTOR = `[${PREFIX_ATTRIBUTE}]`;
/** A copy's prefix: kept in its place, so presses find their way to Web's row, and hidden. */
const MIRROR_PREFIX_ATTRIBUTE = "data-cxh-group-prefix";
const BRANCH_SELECTOR = "[data-thread-branch]";
const STATUS_ATTRIBUTE = "data-session-status";
const ICON_SELECTOR = "[data-harness-id]";
/** Marks the stand-in of a former seat's copy without an agent icon so it fades with web.css. */
const ICON_MARK_ATTRIBUTE = "data-cxh-icon";
const ICON_STAND_INS = [
  `[${PLACEHOLDER_ICON_ATTRIBUTE}]`,
  "[data-thread-icon-toggle]",
  "[data-role-avatar]",
  "[data-group-prefix]",
  "[data-role-badge]",
] as const;
const TITLE_SELECTOR = "[data-session-title]";
/** On the own row of a former seat's copy, which web.css sets behind like handed-off rows. */
const FORMER_SEAT_ATTRIBUTE = "data-cxh-former-seat";
/** On the button below expanded members that folds or unfolds a group's replaced seats. */
const FORMER_FOLD_ATTRIBUTE = "data-group-former-fold";
/** On a drawn former-seat row: the Thread tree says its Thread is running or waiting. */
const DRAWN_STATE_ATTRIBUTE = "data-cxh-thread-status";
/** codexhost 0.47+'s native expand toggle on a group row (`GroupSidebarRow.tsx`). */
const NATIVE_EXPAND_SELECTOR = "button[data-group-expand]";
const NATIVE_MEMBERS_ATTRIBUTE = "data-group-members-of";
const NATIVE_MEMBER_ID_ATTRIBUTE = "data-group-member-id";
const NATIVE_DELEGATED_ATTRIBUTE = "data-group-delegated-thread-id";
/** codexhost 0.48+'s native group tree branch wrapper (`GroupThreadTreeBranch`). */
const NATIVE_THREAD_BRANCH_ATTRIBUTE = "data-group-thread-branch";
const NATIVE_FORMER_CLASS = "cxh-native-group-former";
const NATIVE_LAYOUT_ATTRIBUTE = "data-cxh-native-layout";
/** Aligns orphan former seats in a 0.47 native group footer with native role rows (`8px + 25px = 33px`). */
const NATIVE_FORMER_INDENT = "25px";
/** Aligns orphan former seats in a 0.48 native group footer with depth-1 member rows (`24px`). */
const NATIVE_TREE_FORMER_INDENT = "24px";
/** Seat name badge mounted before the title on 0.48 expanded member rows without `[data-role-badge]`. */
const SEAT_BADGE_ATTRIBUTE = "data-cxh-seat-badge";
const SEAT_BADGE_MOUNT_CLASS = "cxh-seat-badge-mount";
const SEAT_BADGE_CLASS = "cxh-seat-badge";
/**
 * What a group member's guide elbow turns into, in order: its agent icon, the agent icon mounted
 * for an expandable Role parent when Role avatars are hidden, its Role avatar, its fold button,
 * its Role label (when Role avatars are hidden on a standalone member), or its title.
 */
const MEMBER_ANCHOR_SELECTORS = [
  "[data-harness-id]",
  `[${PLACEHOLDER_ICON_ATTRIBUTE}]`,
  "[data-cxh-role-agent]",
  "[data-role-avatar]",
  "[data-thread-icon-toggle]",
  "[data-role-badge]",
  "[data-session-title]",
] as const;
/** How far Web indents a list's rows and their guides, which a copy one level in extends. */
const INDENT_PROPERTY = "--dsh-workspace-indent";
/** One level of Web's tree. */
const LEVEL_PX = 24;
/** Room left below the group's avatars before the guide starts, as Web leaves below a parent. */
const GUIDE_GAP_PX = 10;
const SUMMARY_SELECTOR = "[data-thread-summary]";
const RING_SELECTOR = "[data-thread-ring]";
/** Where Web keeps its own sidebar preferences in this browser, the tree style among them. */
const WEB_PREFERENCES_KEY = "codexhost.web.preferences.v1:ui-workspace";
/** The extension's setting that folds group chat members; on unless turned off. */
export const FOLD_GROUP_MEMBERS_SETTING = "foldGroupMembers";

/** Whether the extension's settings, as codexhost reports them, let group members fold. */
export function foldGroupMembersOf(values: unknown): boolean {
  return !(
    typeof values === "object" &&
    values !== null &&
    (values as Record<string, unknown>)[FOLD_GROUP_MEMBERS_SETTING] === false
  );
}

/**
 * `api.storage` of codexhost Web's extension API (`packages/shared-contracts/src/
 * web-native-extensions.ts`), which contracts/shared-contracts.ts does not copy; it reads and reports
 * the extension's settings. Older hosts may not hand it.
 */
interface SettingsApi {
  readonly storage?: Partial<{
    get(): Promise<Record<string, unknown>>;
    onChange(listener: (values: Record<string, unknown>) => void): () => void;
  }>;
}

/** The groups the user expanded, by id, in this browser's local storage. */
export const GROUP_FOLDS_KEY = "codexhost.sidebar-thread-tree.web-group-folds.v1";
const MAX_REMEMBERED = 200;
/** A count codexhost shows on a group's row: the bare number, or with its word for members. */
const COUNT_PATTERN = /^(\d{1,4})(?:\s*(?:人|members?))?$/u;

/**
 * A group row of Web's, or the container of the extension's copy of one, whose members fold under
 * it; its avatars; a member's own branch; the branch of a folder's first member, which holds the
 * copy of the row and shows nothing else.
 */
type Mark = "group" | "group-avatars" | "grouped" | "group-host";

/** How Web's tree shows a collapsed parent: a summary line, or a ring round its icon. */
type CollapseStyle = "summary" | "ring";

/** The Threads another part of the extension holds, which a group leaves where they are. */
export interface ThreadClaims {
  current(): ReadonlySet<string>;
  subscribe(listener: () => void): () => void;
}

/** Claims one part of the extension tells (`publish`) and another reads. */
export function createThreadClaims(): ThreadClaims & {
  publish(threadIds: ReadonlySet<string>): void;
} {
  let held: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  return {
    current: () => held,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(threadIds) {
      held = new Set(threadIds);
      for (const listener of [...listeners]) listener();
    },
  };
}

/** A group member or former seat that can host a handoff chain whose newest Thread is that seat. */
export interface GroupHandoffSlot {
  readonly roomId: string;
  /** Fold key (`roomId` in Recent, or folder/section key + `roomId`), scoping auto-reveals per list. */
  readonly foldKey: string;
  /** Whether the hosted chain head is an active member or a replaced former seat. */
  readonly kind: "member" | "former";
  /** The `.cxh-group-member` or `.cxh-group-former-row` holding the copy while visible; null otherwise. */
  readonly wrapper: HTMLElement | null;
  /** The `.cxh-group-fold` carrying `--cxh-group-axis` while the group is expanded; null otherwise. */
  readonly foldContainer: HTMLElement | null;
  /** Whether another visible row follows this wrapper in the expanded group. */
  readonly followed: boolean;
  /** The list indent (`calc(base + 24px)`), or null when padded on the wrapper instead. */
  readonly indent: string | null;
  /** Changes when the copy or the group's guide axis changes, so the handoff re-measures. */
  readonly revision: string;
}

/** An open Thread inside a group-hosted handoff chain, telling `group-web.ts` what to reveal. */
export interface GroupHandoffOpen {
  readonly threadId: string;
  readonly former: boolean;
}

/** State of one folding group chat in a sidebar list, shared with `handoff-web.ts`. */
export interface FoldingRoomState {
  readonly roomId: string;
  readonly foldKey: string;
  readonly name: string;
  readonly expanded: boolean;
  /** True in Recent (native group row); false in folders, custom sections and Activity view. */
  readonly isRecent: boolean;
  readonly foldContainer: HTMLElement | null;
  readonly indent: string | null;
  readonly memberWrappers: ReadonlyMap<string, HTMLElement>;
  readonly revision: string;
}

/** Recognized codexhost native group expansion layout: 0.47 role rows, 0.48 thread tree, or unknown. */
export type NativeGroupLayout = "role-rows" | "thread-tree" | "unknown";

/** A group row that carries codexhost 0.47+'s native member-expand button (`GroupSidebarRow`). */
export interface NativeGroupView {
  readonly roomId: string;
  readonly rowKey: string;
  readonly name: string;
  /** The section container holding this group row (Recent `[role="group"]`, Group Chats, or Pinned). */
  readonly list: HTMLElement;
  /** True for `recent-group:` rows (whose `recent:` member rows stay hidden outside the group). */
  readonly isRecent: boolean;
  readonly groupRow: HTMLElement;
  /** Which codexhost native expansion layout this row matches, or `"unknown"` when unrecognized. */
  readonly layout: NativeGroupLayout;
  /** Whether the native group row currently reports `aria-expanded="true"`. */
  readonly expanded: boolean;
  /**
   * Expanded native members container:
   * - `"role-rows"` (0.47): `[role="group"][data-group-members-of]`
   * - `"thread-tree"` (0.48): `[data-group-thread-branch] > [role="group"]:not([hidden])`
   * - `null` while collapsed or when `layout === "unknown"`.
   */
  readonly membersContainer: HTMLElement | null;
}

/** Group-folding and `watchGroups` state published by `group-web.ts` to `handoff-web.ts`. */
export interface GroupWatchContext {
  readonly hasWatchGroups: boolean;
  readonly enabled: boolean;
  readonly snapshot: ThreadGroupsSnapshot | null;
  readonly snapshotVersion: number;
  readonly seatHistoryVersion: number;
  readonly foldingRooms: ReadonlyMap<Element, ReadonlyMap<string, FoldingRoomState>>;
  readonly nativeGroups: readonly NativeGroupView[];
  readonly nativeRecentMemberIds: ReadonlyMap<Element, ReadonlySet<string>>;
  /** Native group `rowKey`s whose orphan footer could not be mounted (safety rule: do not hide). */
  readonly failedNativeFooters: ReadonlySet<string>;
  readonly rememberedRoomOf: (threadId: string) => string | null;
}

/** An orphan former seat (no incumbent in this list) rendered in a group's footer drawer. */
export interface OrphanFormerEntry {
  readonly threadId: string;
  readonly native: HTMLElement | null;
  readonly ownTopBranch: HTMLElement | null;
  readonly status: "ongoing" | "warning" | "done" | null;
  readonly drawn: {
    readonly info: HandoffThreadInfo;
    readonly busy: "running" | "waiting" | null;
    readonly open: boolean;
    readonly placeholder?: boolean;
  } | null;
}

const EMPTY_GROUP_CONTEXT: GroupWatchContext = {
  hasWatchGroups: false,
  enabled: false,
  snapshot: null,
  snapshotVersion: 0,
  seatHistoryVersion: 0,
  foldingRooms: new Map(),
  nativeGroups: [],
  nativeRecentMemberIds: new Map(),
  failedNativeFooters: new Set(),
  rememberedRoomOf: () => null,
};

/**
 * Coordinates group-hosted handoffs and `watchGroups` seat history between `group-web.ts` and
 * `handoff-web.ts`:
 * - `group-web.ts` publishes every `(list, threadId)` active member matched by `data-group-room-id`
 *   (and in 0.6.7 fallback without `watchGroups`, every eligible top-level former seat) together
 *   with its expanded `.cxh-group-member` / `.cxh-group-former-row` wrapper, plus the live
 *   `GroupWatchContext` (`watchGroups` snapshot, folding rooms, and local seat history).
 * - `handoff-web.ts` reads those slots and context to merge seat history with handoff chains under
 *   each incumbent (top-level or delegated), hides delegated former seats, publishes orphan former
 *   seats back for each group's bottom footer, and publishes open-Thread reveals for `group-web.ts`.
 */
export interface GroupHandoffBridge {
  slot(list: Element, threadId: string): GroupHandoffSlot | undefined;
  subscribeSlots(listener: () => void): () => void;
  openInFold(foldKey: string): GroupHandoffOpen | null;
  subscribeOpens(listener: () => void): () => void;
  groupContext(): GroupWatchContext;
  subscribeContext(listener: () => void): () => void;
  orphanFormerOf(list: Element, roomId: string): readonly OrphanFormerEntry[];
  subscribeOrphanFormer(listener: () => void): () => void;
  publishSlots(slots: ReadonlyMap<Element, ReadonlyMap<string, GroupHandoffSlot>>): void;
  publishOpens(openByFold: ReadonlyMap<string, GroupHandoffOpen>): void;
  publishContext(context: GroupWatchContext): void;
  publishOrphanFormer(
    orphans: ReadonlyMap<Element, ReadonlyMap<string, readonly OrphanFormerEntry[]>>,
  ): void;
}

function sameSlot(a: GroupHandoffSlot | undefined, b: GroupHandoffSlot): boolean {
  return (
    a !== undefined &&
    a.roomId === b.roomId &&
    a.foldKey === b.foldKey &&
    a.kind === b.kind &&
    a.wrapper === b.wrapper &&
    a.foldContainer === b.foldContainer &&
    a.followed === b.followed &&
    a.indent === b.indent &&
    a.revision === b.revision
  );
}

function sameFoldingRoom(a: FoldingRoomState | undefined, b: FoldingRoomState): boolean {
  if (
    a === undefined ||
    a.roomId !== b.roomId ||
    a.foldKey !== b.foldKey ||
    a.name !== b.name ||
    a.expanded !== b.expanded ||
    a.isRecent !== b.isRecent ||
    a.foldContainer !== b.foldContainer ||
    a.indent !== b.indent ||
    a.revision !== b.revision ||
    a.memberWrappers.size !== b.memberWrappers.size
  )
    return false;
  for (const [threadId, wrapper] of b.memberWrappers) {
    if (a.memberWrappers.get(threadId) !== wrapper) return false;
  }
  return true;
}

function sameContext(a: GroupWatchContext, b: GroupWatchContext): boolean {
  if (
    a.hasWatchGroups !== b.hasWatchGroups ||
    a.enabled !== b.enabled ||
    a.snapshotVersion !== b.snapshotVersion ||
    a.seatHistoryVersion !== b.seatHistoryVersion ||
    a.foldingRooms.size !== b.foldingRooms.size ||
    a.nativeGroups.length !== b.nativeGroups.length ||
    a.nativeRecentMemberIds.size !== b.nativeRecentMemberIds.size ||
    a.failedNativeFooters.size !== b.failedNativeFooters.size
  )
    return false;
  for (const [list, nextRooms] of b.foldingRooms) {
    const prevRooms = a.foldingRooms.get(list);
    if (!prevRooms || prevRooms.size !== nextRooms.size) return false;
    for (const [roomId, room] of nextRooms) {
      if (!sameFoldingRoom(prevRooms.get(roomId), room)) return false;
    }
  }
  for (let i = 0; i < b.nativeGroups.length; i += 1) {
    const left = a.nativeGroups[i];
    const right = b.nativeGroups[i];
    if (
      !left ||
      !right ||
      left.roomId !== right.roomId ||
      left.rowKey !== right.rowKey ||
      left.name !== right.name ||
      left.list !== right.list ||
      left.isRecent !== right.isRecent ||
      left.groupRow !== right.groupRow ||
      left.layout !== right.layout ||
      left.expanded !== right.expanded ||
      left.membersContainer !== right.membersContainer
    )
      return false;
  }
  for (const [list, nextIds] of b.nativeRecentMemberIds) {
    const prevIds = a.nativeRecentMemberIds.get(list);
    if (!prevIds || prevIds.size !== nextIds.size) return false;
    for (const id of nextIds) if (!prevIds.has(id)) return false;
  }
  for (const key of b.failedNativeFooters) if (!a.failedNativeFooters.has(key)) return false;
  return true;
}

function sameOrphanList(
  a: readonly OrphanFormerEntry[] | undefined,
  b: readonly OrphanFormerEntry[],
): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.threadId !== right.threadId ||
      left.native !== right.native ||
      left.ownTopBranch !== right.ownTopBranch ||
      left.status !== right.status ||
      JSON.stringify(left.drawn) !== JSON.stringify(right.drawn)
    )
      return false;
  }
  return true;
}

/** Creates the small bridge wired in `index.ts` between `group-web.ts` and `handoff-web.ts`. */
export function createGroupHandoffBridge(): GroupHandoffBridge {
  let slots = new Map<Element, Map<string, GroupHandoffSlot>>();
  let opens = new Map<string, GroupHandoffOpen>();
  let context: GroupWatchContext = EMPTY_GROUP_CONTEXT;
  let orphanFormer = new Map<Element, Map<string, readonly OrphanFormerEntry[]>>();
  const slotListeners = new Set<() => void>();
  const openListeners = new Set<() => void>();
  const contextListeners = new Set<() => void>();
  const orphanListeners = new Set<() => void>();
  return {
    slot: (list, threadId) => slots.get(list)?.get(threadId),
    subscribeSlots(listener) {
      slotListeners.add(listener);
      return () => {
        slotListeners.delete(listener);
      };
    },
    openInFold: (foldKey) => opens.get(foldKey) ?? null,
    subscribeOpens(listener) {
      openListeners.add(listener);
      return () => {
        openListeners.delete(listener);
      };
    },
    groupContext: () => context,
    subscribeContext(listener) {
      contextListeners.add(listener);
      return () => {
        contextListeners.delete(listener);
      };
    },
    orphanFormerOf: (list, roomId) => orphanFormer.get(list)?.get(roomId) ?? [],
    subscribeOrphanFormer(listener) {
      orphanListeners.add(listener);
      return () => {
        orphanListeners.delete(listener);
      };
    },
    publishSlots(next) {
      let equal = next.size === slots.size;
      if (equal) {
        for (const [list, nextMembers] of next) {
          const prevMembers = slots.get(list);
          if (!prevMembers || prevMembers.size !== nextMembers.size) {
            equal = false;
            break;
          }
          for (const [threadId, slot] of nextMembers) {
            if (!sameSlot(prevMembers.get(threadId), slot)) {
              equal = false;
              break;
            }
          }
          if (!equal) break;
        }
      }
      if (equal) return;
      slots = new Map([...next].map(([list, members]) => [list, new Map(members)]));
      for (const listener of [...slotListeners]) listener();
    },
    publishOpens(next) {
      let equal = next.size === opens.size;
      if (equal) {
        for (const [foldKey, open] of next) {
          const prev = opens.get(foldKey);
          if (!prev || prev.threadId !== open.threadId || prev.former !== open.former) {
            equal = false;
            break;
          }
        }
      }
      if (equal) return;
      opens = new Map(next);
      for (const listener of [...openListeners]) listener();
    },
    publishContext(next) {
      if (sameContext(context, next)) return;
      context = {
        ...next,
        foldingRooms: new Map(
          [...next.foldingRooms].map(([list, rooms]) => [
            list,
            new Map(
              [...rooms].map(([roomId, room]) => [
                roomId,
                { ...room, memberWrappers: new Map(room.memberWrappers) },
              ]),
            ),
          ]),
        ),
        nativeGroups: [...next.nativeGroups],
        nativeRecentMemberIds: new Map(
          [...next.nativeRecentMemberIds].map(([list, ids]) => [list, new Set(ids)]),
        ),
        failedNativeFooters: new Set(next.failedNativeFooters),
      };
      for (const listener of [...contextListeners]) listener();
    },
    publishOrphanFormer(next) {
      let equal = next.size === orphanFormer.size;
      if (equal) {
        for (const [list, nextRooms] of next) {
          const prevRooms = orphanFormer.get(list);
          if (!prevRooms || prevRooms.size !== nextRooms.size) {
            equal = false;
            break;
          }
          for (const [roomId, entries] of nextRooms) {
            if (!sameOrphanList(prevRooms.get(roomId), entries)) {
              equal = false;
              break;
            }
          }
          if (!equal) break;
        }
      }
      if (equal) return;
      orphanFormer = new Map(
        [...next].map(([list, rooms]) => [
          list,
          new Map([...rooms].map(([roomId, entries]) => [roomId, [...entries]])),
        ]),
      );
      for (const listener of [...orphanListeners]) listener();
    },
  };
}

export interface WebGroupOptions {
  root?: Document;
  now?: () => number;
  /** Threads a handoff group holds: they stay with their handoff. */
  claims?: ThreadClaims;
  /** Shared bridge for handoff chains whose newest Thread is a member identified by room id. */
  groupHandoffs?: GroupHandoffBridge;
}

/** A former seat rendered in a group's bottom footer drawer. */
interface FormerSeat {
  threadId: string;
  /** Native branch to mirror (in this list or another); null when drawn from `watchTree`. */
  branch: HTMLElement | null;
  /** Native top-level branch in this list to hide with `grouped`; null otherwise. */
  ownTopBranch: HTMLElement | null;
  /** Web's state mark: "ongoing", "warning", "done", or none. */
  status: string | null;
  /** Tree metadata & live state for a drawn row (`branch === null`). */
  drawn: {
    info: HandoffThreadInfo;
    busy: "running" | "waiting" | null;
    open: boolean;
    placeholder?: boolean;
  } | null;
}

/** A member Thread's row in a list of Web's: Recent, a project folder or a custom section. */
interface Member {
  threadId: string;
  branch: HTMLElement;
  row: HTMLElement;
  /** Web's state mark on the row: "ongoing", "warning", "done", or none. */
  status: string | null;
  /** The group its prefix names: by id from codexhost 0.34.0 on, and by name. */
  roomId: string | null;
  name: string;
}

/** A group's row in a list, Web's own or the extension's copy, and what hangs from it. */
interface Place {
  /** What holds the row and, after it, the fold. */
  item: HTMLElement;
  /** The row (`[role="treeitem"]`), which hosts the collapsed summary line. */
  row: HTMLElement;
  /** The group's avatars, at the start of its row. */
  avatars: HTMLElement;
}

/** What a group chat folds in one list, as the page shows it. */
interface Room {
  /**
   * What the fold, and whether it is expanded, are known by: the group's id in Recent, else the
   * list's folder or section and the group's id, as a list of its own remembers its own choice.
   */
  key: string;
  roomId: string;
  name: string;
  /** Web's list of Threads: Recent, or a project folder's, or a custom section's. */
  list: HTMLElement;
  /** Web's own row of the group in this list (Recent); null where the extension draws a copy. */
  own: Place | null;
  /**
   * Where the list has no row of the group's own: the row of Web's to copy (or null when the page
   * shows no row of the group anywhere and the extension draws one), and the branch of the list's
   * first member, where the row goes.
   */
  seat: { source: HTMLElement | null; host: HTMLElement } | null;
  members: Member[];
  /** Non-member top-level Threads folded as former seats of this group in this list. */
  former: FormerSeat[];
  /** The member Web shows open, if any. */
  open: string | null;
  /** The former seat Web shows open (or whose tree holds the open Thread), if any. */
  openFormer: string | null;
  /**
   * How many member Threads the line counts: those this list shows when their prefixes carry the
   * group's id, else the group's size where the page shows it.
   */
  total: number | null;
  running: number;
  waiting: number;
}

/** The extension's group row (copied from Web or drawn) in the first member's branch of a list. */
interface Seat {
  key: string;
  /** The first member's branch, which holds the container. */
  host: HTMLElement;
  /** The row of Web's it copies, or null when the extension draws the row itself. */
  source: HTMLElement | null;
  mount: WebExtensionMount;
  /** The row, with its avatars, as of the state that built it; null before the first render. */
  place: Place | null;
  signature: string;
}

/** An avatar sampled from a native member row for a drawn group row's avatar stack. */
type AvatarSource =
  | { kind: "role"; element: HTMLElement; sig: string }
  | { kind: "harness"; element: HTMLElement; sig: string };

interface Fold {
  key: string;
  roomId: string;
  item: HTMLElement;
  /** The group chat's row (`[role="treeitem"]`), which hosts the collapsed summary line. */
  row: HTMLElement;
  mount: WebExtensionMount;
  /** The summary line inside Web's group row while collapsed in Detailed style; null otherwise. */
  summaryMount: WebExtensionMount | null;
  summaryAbort: AbortController | null;
  /** The arrow over the group's avatars, in a container of its own inside them. */
  avatars: HTMLElement;
  arrowMount: WebExtensionMount;
  arrow: HTMLButtonElement;
  /** The copy of each member's branch, by its Thread, and Web's own branch. */
  wrappers: Map<string, HTMLElement>;
  natives: Map<string, HTMLElement>;
  /** The copy of each expanded former seat's branch, by its Thread, and Web's own branch. */
  formerWrappers: Map<string, HTMLElement>;
  formerNatives: Map<string, HTMLElement>;
  /** Container for the group's former-seat line and its expanded copies; null when absent. */
  formerSection: HTMLElement | null;
}

/** Collapsed in-row summary mounted inside a codexhost native-expandable group row. */
interface NativeSummary {
  key: string;
  row: HTMLElement;
  mount: WebExtensionMount;
  abort: AbortController;
}

/** Orphan former-seat footer mounted at the bottom of an expanded native group member list. */
interface NativeFooter {
  key: string;
  roomId: string;
  layout: NativeGroupLayout;
  membersContainer: HTMLElement;
  mount: WebExtensionMount;
  formerSection: HTMLElement | null;
  formerWrappers: Map<string, HTMLElement>;
  formerNatives: Map<string, HTMLElement>;
}

/** Seat name badge mounted before `[data-session-title]` on a 0.48 expanded member row. */
interface SeatBadge {
  row: HTMLElement;
  parent: HTMLElement;
  titleEl: HTMLElement;
  mount: WebExtensionMount;
  badge: HTMLSpanElement;
  label: string;
  accent: string;
}

/** What the group's former-seat line counts. */
export interface FormerSeatCounts {
  count: number;
  running: number;
  pending: number;
  unread: number;
}

/** A segment of that line; one that counts a state says which. */
export interface FormerSeatPart {
  text: string;
  activity?: "running" | "pending" | "unread";
}

function formerSeatCount(count: number, chinese: boolean): string {
  return chinese
    ? `群里还有 ${handedOffCount(count, true)}`
    : `${String(count)} more handed-off session${count === 1 ? "" : "s"} in this group`;
}

/** The handoff summary under the group's members counts only the former seats themselves. */
export function formerSeatParts(
  fold: FormerSeatCounts & { expanded: boolean },
  chinese: boolean,
): FormerSeatPart[] {
  const parts = handedOffParts({ ...fold, children: { pending: 0, running: 0 } }, chinese);
  if (!fold.expanded) parts[0] = { text: formerSeatCount(fold.count, chinese) };
  return parts;
}

/** What the former-seats line reads out: the group's name, what the line says, what a press does. */
export function formerSeatLabel(
  name: string,
  fold: FormerSeatCounts & { expanded: boolean },
  chinese: boolean,
): string {
  const said = fold.expanded
    ? formerSeatCount(fold.count, chinese)
    : formerSeatParts(fold, chinese)
        .map((part) => part.text)
        .join(" · ");
  return chinese
    ? `${name}，${said}，${fold.expanded ? "收起" : "展开"}`
    : `${name}, ${said}, ${fold.expanded ? "collapse" : "expand"}`;
}

/** The wording of a group's fold, in the language of Web's page. */
export function groupFoldLabels(chinese: boolean) {
  return {
    members: (total: number | null): string =>
      total === null
        ? chinese
          ? "成员会话"
          : "Member sessions"
        : chinese
          ? `${String(total)} 个成员会话`
          : `${String(total)} member session${total === 1 ? "" : "s"}`,
    running: (count: number): string =>
      chinese ? `${String(count)} 运行中` : `${String(count)} running`,
    waiting: (count: number): string =>
      chinese ? `${String(count)} 待处理` : `${String(count)} waiting`,
    expandSummary: (name: string, summary: string): string =>
      chinese ? `${name}，${summary}，展开` : `${name}, ${summary}, expand`,
    expand: (total: number | null): string =>
      chinese
        ? `展开${total === null ? "" : ` ${String(total)} 个`}成员会话`
        : `Expand ${total === null ? "member sessions" : groupFoldLabels(false).members(total)}`,
    collapse: (total: number | null): string =>
      chinese
        ? `收起${total === null ? "" : ` ${String(total)} 个`}成员会话`
        : `Collapse ${total === null ? "member sessions" : groupFoldLabels(false).members(total)}`,
    drawnRowTitle: (name: string, total: number | null, expanded: boolean): string => {
      const action = chinese
        ? `${expanded ? "点击收起" : "点击展开"}${total === null ? "" : ` ${String(total)} 个`}成员会话`
        : `Click to ${expanded ? "collapse" : "expand"} ${total === null ? "member sessions" : groupFoldLabels(false).members(total)}`;
      return name ? `${name} · ${action}` : action;
    },
    drawnRowLabel: (name: string, total: number | null, expanded: boolean): string => {
      const labels = groupFoldLabels(chinese);
      const action = expanded ? labels.collapse(total) : labels.expand(total);
      return name ? (chinese ? `${name}，${action}` : `${name}, ${action}`) : action;
    },
  };
}

function setAttribute(element: Element, name: string, value: string | null): void {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** The element of `list` that holds `node`. */
function itemOf(list: Element, node: Element): HTMLElement | null {
  let current: Element | null = node;
  while (current && current.parentElement !== list) current = current.parentElement;
  return current as HTMLElement | null;
}

/** A group row's name: the text of its `span[title]`, which a remote group's title extends. */
function groupName(row: Element): string | null {
  const span = row.querySelector(":scope > span[title]");
  const text = span?.textContent?.trim();
  const title = span?.getAttribute("title")?.trim();
  if (!text || !title) return null;
  return title === text || title.startsWith(`${text} · `) ? text : null;
}

/** The group's avatars: what comes before its name in its row. */
function avatarsOf(row: Element): HTMLElement | null {
  const slot = row.querySelector(":scope > span[title]")?.previousElementSibling;
  return slot?.querySelector('[aria-hidden="true"]') ? (slot as HTMLElement) : null;
}

/** codexhost 0.47+'s own member-expand button inside `row`, skipping extension mounts. */
function nativeExpandButtonOf(row: Element): HTMLButtonElement | null {
  for (const button of row.querySelectorAll<HTMLButtonElement>(NATIVE_EXPAND_SELECTOR)) {
    if (!button.closest(MOUNT_SELECTOR)) return button;
  }
  return null;
}

/** Whether a native group row carries codexhost 0.47+'s own member-expand button. */
function hasNativeGroupExpand(row: Element): boolean {
  return nativeExpandButtonOf(row) !== null;
}

/**
 * The numbers a group's row shows as text of their own: outside its buttons and outside what
 * carries a title, which its name, a remote Host's badge and a state mark do.
 */
function shownNumbers(row: Element): number[] {
  const numbers: number[] = [];
  for (const element of row.querySelectorAll("*")) {
    if (element.childElementCount > 0) continue;
    const titled = element.closest("button, [title]");
    if (titled && row.contains(titled)) continue;
    const match = COUNT_PATTERN.exec(element.textContent?.trim() ?? "");
    if (match) numbers.push(Number(match[1]));
  }
  return numbers;
}

export function activateWebGroups(api: WebExtensionApi, options: WebGroupOptions = {}): () => void {
  const root = options.root ?? document;
  const view = (root.defaultView ?? window) as View;
  const now = options.now ?? Date.now;
  let disposed = false;
  let scheduled = false;
  let rafId: number | undefined;
  const folds = new Map<string, Fold>();
  /** The copies of a group's row the extension draws, by the fold they hold. */
  const seats = new Map<string, Seat>();
  /** Orphan former-seat footers mounted inside expanded native group member containers. */
  const nativeFooters = new Map<string, NativeFooter>();
  /** Collapsed summary lines mounted inside codexhost native-expandable group rows. */
  const nativeSummaries = new Map<string, NativeSummary>();
  /** Seat name badges mounted on 0.48 expanded member rows without native `[data-role-badge]`. */
  const seatBadges = new Map<HTMLElement, SeatBadge>();
  /** Drawn rows whose remembered avatar stack hit an image load error, keyed by `room.key -> sig`. */
  const failedRememberedAvatars = new Map<string, string>();
  const marks = new Map<Element, Mark>();
  const { storage: settings } = api as WebExtensionApi & SettingsApi;
  const readsSettings =
    typeof settings?.get === "function" && typeof settings.onChange === "function";
  /** Whether the settings let members fold; unknown until they are read, where codexhost has them. */
  let enabled: boolean | null = readsSettings ? null : true;
  const warn = (message: string, error: unknown): void => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };
  const local = (() => {
    try {
      return view.localStorage;
    } catch {
      return null;
    }
  })();
  /**
   * The folds the user expanded, remembered in this browser: a group's id for its fold in Recent,
   * and a list's and a group's for each fold in a project folder or custom section.
   */
  const remembered = (() => {
    try {
      const saved: unknown = JSON.parse(local?.getItem(GROUP_FOLDS_KEY) ?? "[]");
      if (Array.isArray(saved))
        return new Set(saved.filter((id): id is string => typeof id === "string" && id !== ""));
    } catch {
      // An unreadable entry starts every group collapsed.
    }
    return new Set<string>();
  })();
  /**
   * The folds expanded only to show the open member. They hold for this window and are never
   * saved, so the sidebar does not stay expanded wherever the user has looked.
   */
  const revealed = new Set<string>();
  /** For each fold, the open member or former seat it was already expanded for. */
  const revealedFor = new Map<string, string>();
  /** The former-seat drawers expanded by hand in this window, by fold key. */
  const formerExpanded = new Set<string>();
  /** The former-seat drawers expanded only to show the open former seat, for this window. */
  const formerRevealed = new Set<string>();
  /** For each fold, the open former seat its former-seat drawer was already expanded for. */
  const formerRevealedFor = new Map<string, string>();
  const seatHistory = createGroupSeatHistory(local);
  const groupAvatars = createGroupAvatarStore(local);
  let hasWatchGroups = false;
  let groupsSnapshot: ThreadGroupsSnapshot | null = null;
  let treeSnapshot: ThreadTreeSnapshot | null = null;
  let snapshotVersion = 0;
  let seatHistoryVersion = 0;
  const openThread = (threadId: string): void => {
    void api.navigate?.openThread(threadId).catch((error: unknown) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the Thread", error);
    });
  };
  const isExpanded = (key: string): boolean => remembered.has(key) || revealed.has(key);
  const isFormerExpanded = (key: string): boolean =>
    formerExpanded.has(key) || formerRevealed.has(key);
  const save = (): void => {
    try {
      local?.setItem(GROUP_FOLDS_KEY, JSON.stringify([...remembered].slice(-MAX_REMEMBERED)));
    } catch {
      // A full or blocked storage keeps the choice for this window only.
    }
  };
  /** Rebuilds a copy whenever Web changes the row it copies. */
  const mirrors = watchMirrors(view, () => {
    schedule();
  });
  /**
   * Measures again when a group's row or fold changes size without Web changing the page, as when
   * the sidebar shows again or Web's rows grow on a touch screen.
   */
  const resizeObserver =
    typeof view.ResizeObserver === "function"
      ? new view.ResizeObserver(() => {
          schedule();
        })
      : null;
  const resized = new Set<Element>();

  const setMark = (element: Element, mark: Mark | null): void => {
    const current = marks.get(element);
    if (current === mark) return;
    if (current) api.dom.unmark(element, current);
    if (mark) {
      api.dom.mark(element, mark);
      marks.set(element, mark);
    } else {
      marks.delete(element);
    }
  };

  const chineseLocale = (): boolean =>
    /^zh\b/iu.test(root.documentElement.lang || view.navigator.language || "");

  /** Web's tree style: what its collapsed parents show, or else what this browser saved for it. */
  const collapseStyle = (scope: Element): CollapseStyle => {
    const shown = (selector: string) =>
      [...scope.querySelectorAll(selector)].some((element) => !element.closest(MOUNT_SELECTOR));
    const ring = shown(RING_SELECTOR);
    const summary = shown(SUMMARY_SELECTOR);
    if (ring !== summary) return ring ? "ring" : "summary";
    try {
      const saved: unknown = JSON.parse(view.localStorage.getItem(WEB_PREFERENCES_KEY) ?? "null");
      const style = (saved as { user?: { threadTreeCollapseStyle?: unknown } } | null)?.user
        ?.threadTreeCollapseStyle;
      if (style === "ring") return "ring";
    } catch {
      // Web's own default.
    }
    return "summary";
  };

  /** A branch's own row, skipping rows inside nested child groups or extension mounts. */
  const ownRowOfBranch = (branch: Element): HTMLElement | null => {
    for (const row of branch.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      if (row.closest(`[role="group"], ${BRANCH_SELECTOR}`) === branch) return row;
    }
    return null;
  };

  /**
   * Records every native member row carrying `data-group-room-id` across the sidebar (Recent,
   * project folders, custom sections, etc.) into this browser's seat history.
   */
  const recordObservedSeats = (scope: Element): void => {
    const observed = new Map<string, string>();
    for (const prefix of scope.querySelectorAll(`${PREFIX_SELECTOR}[${ROOM_ATTRIBUTE}]`)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const roomId = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      if (!roomId) continue;
      const row = prefix.closest<HTMLElement>(ROW_SELECTOR);
      if (!row || row.getAttribute("role") !== "treeitem") continue;
      const branch = row.closest<HTMLElement>(BRANCH_SELECTOR);
      if (!branch || ownRowOfBranch(branch) !== row) continue;
      const threadId = threadIdOfRow(row, branch);
      if (threadId) observed.set(threadId, roomId);
    }
    seatHistory.record(observed, now());
  };

  /** Whether a branch's own row or a descendant native row in its tree is currently open. */
  const openInBranch = (branch: HTMLElement, row: HTMLElement): boolean =>
    row.getAttribute("aria-current") === "page" ||
    [...branch.querySelectorAll(`[${ROW_KEY_ATTRIBUTE}][aria-current="page"]`)].some(
      (element) => !element.closest(MOUNT_SELECTOR),
    );

  /**
   * Assign top-level non-member Threads to the groups folding in this list, and record every
   * eligible former seat in `hosted` before filtering by handoff claims so a chain whose newest
   * Thread is a former seat can follow it into this group's replaced-sessions section. Excludes
   * any row currently carrying a group prefix, pinned rows, nested branches, and (in
   * folders/sections) cross-project `linked:` rows.
   */
  const collectFormerSeats = (
    list: HTMLElement,
    rooms: ReadonlyMap<string, Room>,
    folderOnly: boolean,
    claimed: ReadonlySet<string>,
    hosted: HostedSeat[],
  ): void => {
    const seen = new Set<string>();
    for (const child of list.children) {
      if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch"))
        continue;
      if (child.closest(MOUNT_SELECTOR)) continue;
      const row = ownRowOfBranch(child);
      if (!row || row.getAttribute("role") !== "treeitem") continue;
      const rowKey = row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
      if (folderOnly ? !rowKey.startsWith(FOLDER_ROW_KEY) : rowKey.startsWith("linked:")) continue;
      if (row.getAttribute(PINNED_ROW_ATTRIBUTE) === "true") continue;
      if (
        [...row.querySelectorAll(PREFIX_SELECTOR)].some(
          (prefix) => !prefix.closest(MOUNT_SELECTOR),
        )
      )
        continue;
      const threadId = threadIdOfRow(row, child);
      if (!threadId || seen.has(threadId)) continue;
      seen.add(threadId);
      const roomId = formerGroupOf(threadId, seatHistory, { row, rooms });
      const room = roomId ? rooms.get(roomId) : undefined;
      if (!room || room.members.some((member) => member.threadId === threadId)) continue;
      // Publish before filtering by claims so `handoff-web.ts` can release the chain head to us
      // while keeping older Threads of the chain claimed and hidden.
      hosted.push({ list, key: room.key, roomId: room.roomId, threadId, kind: "former" });
      if (claimed.has(threadId)) continue;
      const status =
        row.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE) ?? null;
      room.former.push({
        threadId,
        branch: child,
        ownTopBranch: child,
        status,
        drawn: null,
      });
      if (room.openFormer === null && openInBranch(child, row)) room.openFormer = threadId;
    }
  };

  /**
   * The member rows at the top of a list of Web's; null when one is not built as Web builds them: a
   * prefix naming its group (by id, by name or both), in a Thread's row, in that Thread's branch.
   */
  const membersOf = (list: Element): Member[] | null => {
    const members: Member[] = [];
    for (const prefix of list.querySelectorAll(PREFIX_SELECTOR)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const name = prefix.getAttribute("title")?.trim() ?? "";
      const roomId = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() || null;
      const row = prefix.closest<HTMLElement>(ROW_SELECTOR);
      const branch = row?.closest<HTMLElement>(BRANCH_SELECTOR);
      const threadId = threadIdOfRow(row);
      if ((!name && !roomId) || !row || row.getAttribute("role") !== "treeitem") return null;
      if (!branch || !threadId || !list.contains(branch)) return null;
      // Only a Thread at the top of the list folds; a member below another Thread stays in its tree.
      if (branch.parentElement !== list || branch.querySelector(ROW_SELECTOR) !== row) continue;
      const status = row.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE);
      members.push({ threadId, branch, row, status: status ?? null, roomId, name });
    }
    return members;
  };

  /** How many members the group has, as its row in Group chats or Pinned shows it. */
  const totalOf = (rows: readonly Element[], shown: number): number | null => {
    const counts = new Set<number>();
    for (const row of rows) {
      const key = row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
      if (!COUNT_KEYS.some((prefix) => key.startsWith(prefix))) continue;
      const numbers = shownNumbers(row);
      if (numbers.length > 1) return null;
      if (numbers[0] !== undefined) counts.add(numbers[0]);
    }
    const [total] = counts;
    // Rows that disagree, or a count below the members Recent shows, are not to be trusted.
    return counts.size === 1 && total !== undefined && total >= shown ? total : null;
  };

  /**
   * A member (matched by `data-group-room-id`) or eligible former seat in a list where its group
   * folds, able to host a handoff chain whose newest Thread is that seat; `key` is the fold's.
   */
  interface HostedSeat {
    list: HTMLElement;
    key: string;
    roomId: string;
    threadId: string;
    kind: "member" | "former";
  }

  /**
   * Whether `list` is codexhost's Activity view list (`ActivityViewList`): a `role="tree"` list
   * whose parent holds a direct sibling `role="region"` toolbar with the same non-empty
   * `aria-label`. Matched by structure alone (no locale strings or generated class names), so
   * normal sidebar trees and flat lists (`groupBy: "flat"`) stay untouched.
   */
  const isActivityList = (list: Element): boolean => {
    if (list.getAttribute("role") !== "tree") return false;
    const label = list.getAttribute("aria-label")?.trim();
    const parent = list.parentElement;
    if (!label || !parent) return false;
    for (const sibling of parent.children) {
      if (sibling === list || sibling.matches(MOUNT_SELECTOR)) continue;
      if (
        sibling.getAttribute("role") === "region" &&
        sibling.getAttribute("aria-label")?.trim() === label
      )
        return true;
    }
    return false;
  };

  /** The lists whose top holds Thread branches with a group's prefix: where Web lists members. */
  const listsOfMembers = (scope: Element): HTMLElement[] => {
    const lists = new Set<HTMLElement>();
    for (const prefix of scope.querySelectorAll(PREFIX_SELECTOR)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const list = prefix.closest(ROW_SELECTOR)?.closest(BRANCH_SELECTOR)?.parentElement;
      if (
        list &&
        (list.getAttribute("role") === "group" || isActivityList(list)) &&
        !list.closest(BRANCH_SELECTOR)
      )
        lists.add(list);
    }
    return [...lists];
  };

  /**
   * Whether a list is Web's Pinned, whose members stay there: the list Web marks so; on a codexhost
   * that marks none, a list whose Threads are all a pinned Thread's.
   */
  const inPinned = (list: HTMLElement, marked: boolean): boolean => {
    if (marked) return list.closest(PINNED_SELECTOR) !== null;
    const rows = [...list.children]
      .filter((child) => child.hasAttribute("data-thread-branch"))
      .map((child) => child.querySelector(ROW_SELECTOR));
    return (
      rows.length > 0 && rows.every((row) => row?.getAttribute(PINNED_ROW_ATTRIBUTE) === "true")
    );
  };

  /** The row of the group to copy: Recent's, else Group chats', else Pinned's. */
  const sourceOf = (rows: readonly HTMLElement[]): HTMLElement | undefined => {
    for (const key of COPY_KEYS) {
      const row = rows.find(
        (candidate) =>
          (candidate.getAttribute(ROW_KEY_ATTRIBUTE) ?? "").startsWith(key) && avatarsOf(candidate),
      );
      if (row) return row;
    }
    return undefined;
  };

  /**
   * What a group's fold in Activity view, a project folder or a custom section is known by: its
   * list scope (`activity`, or the folder/section Web names on the element holding the list) and
   * the group.
   */
  const seatKey = (list: Element, roomId: string): string => {
    if (isActivityList(list)) return JSON.stringify(["activity", roomId]);
    const holder = list.closest(`[${PROJECT_ATTRIBUTE}], [${SECTION_ATTRIBUTE}]`);
    const section = holder?.getAttribute(SECTION_ATTRIBUTE);
    const scope =
      section !== null && section !== undefined
        ? `section:${section}`
        : `group:${holder?.getAttribute(PROJECT_ATTRIBUTE) ?? ""}`;
    return JSON.stringify([scope, roomId]);
  };

  /**
   * Detects codexhost's native group expansion structure on a group row carrying
   * `button[data-group-expand]`:
   * - `"thread-tree"` (codexhost 0.48+ `GroupThreadTreeBranch`): `[data-group-thread-branch="<rowKey>"]`
   *   holding a `[role="group"]` that renders `[data-thread-branch]` member rows with
   *   `data-row-key="<rowKey>:<threadId>"` when expanded (or carries `hidden` while collapsed).
   * - `"role-rows"` (codexhost 0.47 `GroupSidebarMemberRows`): a leading direct-child
   *   `button[data-group-expand]` (without `data-thread-icon-toggle`) before avatars while collapsed,
   *   and a sibling `[role="group"][data-group-members-of="<roomId>"]` with `[data-group-member-id]`
   *   role rows when expanded.
   * - `"unknown"`: any unrecognized collapsed or expanded structure (safety rule: hide nothing).
   */
  const detectNativeGroup = (
    row: HTMLElement,
    roomId: string,
    rowKey: string,
    expandButton: HTMLButtonElement,
  ): { layout: NativeGroupLayout; expanded: boolean; membersContainer: HTMLElement | null } => {
    const expanded =
      row.getAttribute("aria-expanded") === "true" ||
      expandButton.getAttribute("aria-expanded") === "true";

    // Check 0.48 GroupThreadTreeBranch layout.
    const branchAncestor = row.closest<HTMLElement>(`[${NATIVE_THREAD_BRANCH_ATTRIBUTE}]`);
    const groupBranch =
      branchAncestor &&
      !branchAncestor.closest(MOUNT_SELECTOR) &&
      branchAncestor.getAttribute(NATIVE_THREAD_BRANCH_ATTRIBUTE) === rowKey
        ? branchAncestor
        : null;
    let treeGroup: HTMLElement | null = null;
    if (groupBranch) {
      for (const child of groupBranch.children) {
        if (
          child instanceof view.HTMLElement &&
          !child.matches(MOUNT_SELECTOR) &&
          child.getAttribute("role") === "group" &&
          !child.hasAttribute(NATIVE_MEMBERS_ATTRIBUTE)
        ) {
          treeGroup = child;
          break;
        }
      }
    } else if (expanded) {
      const slotOrRow =
        row.parentElement && row.parentElement.hasAttribute("data-slot") ? row.parentElement : row;
      const sibling = slotOrRow.nextElementSibling;
      if (
        sibling instanceof view.HTMLElement &&
        !sibling.matches(MOUNT_SELECTOR) &&
        sibling.getAttribute("role") === "group" &&
        !sibling.hasAttribute(NATIVE_MEMBERS_ATTRIBUTE) &&
        !sibling.hasAttribute("hidden")
      ) {
        treeGroup = sibling;
      }
    }
    if (treeGroup) {
      if (!expanded) {
        if (groupBranch !== null) {
          return { layout: "thread-tree", expanded: false, membersContainer: null };
        }
      } else if (!treeGroup.hasAttribute("hidden")) {
        const keyPrefix = `${rowKey}:`;
        const hasMemberBranch = [...treeGroup.children].some((child) => {
          if (
            !(child instanceof view.HTMLElement) ||
            child.matches(MOUNT_SELECTOR) ||
            !child.hasAttribute("data-thread-branch")
          )
            return false;
          const memberRow = ownRowOfBranch(child);
          if (!memberRow || memberRow.getAttribute("role") !== "treeitem") return false;
          const memberKey = memberRow.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
          return (
            memberKey.startsWith(keyPrefix) ||
            memberRow.getAttribute("data-thread-parent") === rowKey
          );
        });
        if (hasMemberBranch) {
          return { layout: "thread-tree", expanded: true, membersContainer: treeGroup };
        }
      }
    }

    // Check 0.47 GroupSidebarMemberRows layout.
    const next = row.nextElementSibling;
    const roleContainer =
      next instanceof view.HTMLElement &&
      next.getAttribute("role") === "group" &&
      next.getAttribute(NATIVE_MEMBERS_ATTRIBUTE) === roomId &&
      !next.closest(MOUNT_SELECTOR)
        ? next
        : null;
    if (expanded) {
      if (roleContainer) {
        const hasRoleRow = [...roleContainer.children].some(
          (child) =>
            child instanceof view.HTMLElement &&
            !child.matches(MOUNT_SELECTOR) &&
            Boolean(child.getAttribute(NATIVE_MEMBER_ID_ATTRIBUTE)?.trim()),
        );
        if (hasRoleRow) {
          return { layout: "role-rows", expanded: true, membersContainer: roleContainer };
        }
      }
      return { layout: "unknown", expanded: true, membersContainer: null };
    }

    const avatars = avatarsOf(row);
    const is047Collapsed =
      groupBranch === null &&
      expandButton.parentElement === row &&
      !expandButton.hasAttribute("data-thread-icon-toggle") &&
      avatars !== null &&
      (expandButton.compareDocumentPosition(avatars) & 4) !== 0;
    if (is047Collapsed) {
      return { layout: "role-rows", expanded: false, membersContainer: null };
    }
    return { layout: "unknown", expanded: false, membersContainer: null };
  };

  /** The sidebar section container holding a native group row (`Recent`, `Group chats`, `Pinned`). */
  const sectionListOf = (row: HTMLElement, isRecent: boolean): HTMLElement | null => {
    if (isRecent) {
      const container = row.parentElement?.closest<HTMLElement>('[role="group"], [role="tree"]');
      return container && (container.getAttribute("role") === "group" || isActivityList(container))
        ? container
        : null;
    }
    const container = row.parentElement?.closest<HTMLElement>(
      '[role="group"], [role="tree"], [data-sidebar-pinned]',
    );
    return container ?? row.parentElement;
  };

  /**
   * The group chats whose members fold, in Recent under the group's row, and in a project folder
   * or custom section under a copied or drawn group row where its first member stands, plus every
   * member matched by `data-group-room-id` and eligible former seat in those lists, and every
   * codexhost 0.47+ native-expandable group row; null when the page is not built as the extension
   * knows it, which leaves the whole sidebar as Web shows it.
   */
  const plan = (): {
    rooms: Room[];
    hosted: HostedSeat[];
    nativeGroups: NativeGroupView[];
    nativeHiddenBranches: HTMLElement[];
    nativeRecentMemberIds: Map<Element, Set<string>>;
  } | null => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (!scope) {
      return {
        rooms: [],
        hosted: [],
        nativeGroups: [],
        nativeHiddenBranches: [],
        nativeRecentMemberIds: new Map(),
      };
    }
    // From codexhost 0.34.0 on, a member's prefix carries its group's id too; it is no group row.
    const groupRows = [
      ...scope.querySelectorAll<HTMLElement>(`[${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR})`),
    ].filter((row) => !row.closest(MOUNT_SELECTOR));
    const rowsOfRoom = new Map<string, HTMLElement[]>();
    /** The groups of every name the page shows. */
    const roomsNamed = new Map<string, Set<string>>();
    const nativeGroups: NativeGroupView[] = [];
    const nativeRecentRoomsByList = new Map<HTMLElement, Map<string, string>>();
    for (const row of groupRows) {
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row);
      // Every group row is a tree item with Web's row key, the group's id and its name.
      if (!roomId || name === null || row.getAttribute("role") !== "treeitem") return null;
      const rowKey = row.getAttribute(ROW_KEY_ATTRIBUTE);
      if (!rowKey) return null;
      let rows = rowsOfRoom.get(roomId);
      if (!rows) rowsOfRoom.set(roomId, (rows = []));
      rows.push(row);
      let named = roomsNamed.get(name);
      if (!named) roomsNamed.set(name, (named = new Set()));
      named.add(roomId);
      const expandButton = nativeExpandButtonOf(row);
      if (expandButton) {
        const isRecent = rowKey.startsWith(RECENT_KEY);
        const list = sectionListOf(row, isRecent);
        if (list) {
          const detected = detectNativeGroup(row, roomId, rowKey, expandButton);
          nativeGroups.push({
            roomId,
            rowKey,
            name,
            list,
            isRecent,
            groupRow: row,
            layout: detected.layout,
            expanded: detected.expanded,
            membersContainer: detected.membersContainer,
          });
          // Safety rule: only hide Recent member rows outside the group when its expansion
          // structure is recognized (0.47 role rows or 0.48 thread tree).
          if (isRecent && detected.layout !== "unknown") {
            let byRoom = nativeRecentRoomsByList.get(list);
            if (!byRoom) nativeRecentRoomsByList.set(list, (byRoom = new Map()));
            byRoom.set(roomId, name);
          }
        }
      }
    }
    recordObservedSeats(scope);
    const observedAvatars = new Map<string, readonly RememberedGroupAvatarItem[]>();
    for (const [roomId, rows] of rowsOfRoom) {
      for (const keyPrefix of COPY_KEYS) {
        const candidate = rows.find((row) =>
          (row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "").startsWith(keyPrefix),
        );
        const avatars = candidate ? avatarsOf(candidate) : null;
        if (!avatars) continue;
        const extracted = extractGroupAvatars(avatars);
        if (extracted.length > 0) {
          observedAvatars.set(roomId, extracted);
          break;
        }
      }
    }
    groupAvatars.record(observedAvatars, now());
    const members = new Map<Element, Member[]>();
    const nativeHiddenBranches: HTMLElement[] = [];
    const nativeRecentMemberIds = new Map<Element, Set<string>>();
    // For native-expandable groups in Recent, hide active/muted member rows (`recent:<id>`) outside
    // the group whether collapsed or expanded, and publish their IDs so `handoff-web.ts` never
    // draws member handoff chains outside the group.
    for (const [list, nativeRooms] of nativeRecentRoomsByList) {
      const found = membersOf(list);
      if (found) members.set(list, found);
      const memberIds = new Set<string>();
      const memberships = groupsSnapshot?.memberships;
      if (memberships && typeof memberships === "object") {
        for (const [threadId, entries] of Object.entries(memberships)) {
          if (!threadId || !Array.isArray(entries)) continue;
          if (
            entries.some(
              (entry) =>
                entry &&
                typeof entry === "object" &&
                typeof entry.roomId === "string" &&
                nativeRooms.has(entry.roomId) &&
                (entry.status === "active" || entry.status === "muted"),
            )
          ) {
            memberIds.add(threadId);
          }
        }
      }
      for (const child of list.children) {
        if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch"))
          continue;
        if (child.closest(MOUNT_SELECTOR)) continue;
        const row = ownRowOfBranch(child);
        if (!row || row.getAttribute("role") !== "treeitem") continue;
        const rowKey = row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
        if (rowKey.startsWith("linked:") || row.getAttribute(PINNED_ROW_ATTRIBUTE) === "true")
          continue;
        const threadId = threadIdOfRow(row, child);
        if (!threadId) continue;
        let matchesNative = memberIds.has(threadId);
        if (!matchesNative) {
          for (const prefix of row.querySelectorAll(PREFIX_SELECTOR)) {
            if (prefix.closest(MOUNT_SELECTOR)) continue;
            const prefixRoom = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() || null;
            const prefixName = prefix.getAttribute("title")?.trim() ?? "";
            if (prefixRoom !== null) {
              if (nativeRooms.has(prefixRoom)) {
                matchesNative = true;
                break;
              }
            } else if (prefixName && (roomsNamed.get(prefixName)?.size ?? 0) === 1) {
              for (const roomName of nativeRooms.values()) {
                if (roomName === prefixName) {
                  matchesNative = true;
                  break;
                }
              }
              if (matchesNative) break;
            }
          }
        }
        if (matchesNative) {
          memberIds.add(threadId);
          nativeHiddenBranches.push(child);
        }
      }
      if (memberIds.size > 0) nativeRecentMemberIds.set(list, memberIds);
    }
    const claimed = options.claims?.current() ?? new Set<string>();
    const rooms: Room[] = [];
    const hosted: HostedSeat[] = [];
    for (const row of groupRows) {
      if (!row.getAttribute(ROW_KEY_ATTRIBUTE)?.startsWith(RECENT_KEY)) continue;
      // Leave expansion, collapse and memory to codexhost whenever the group row has its own button.
      if (hasNativeGroupExpand(row)) continue;
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row) ?? "";
      const container = row.parentElement?.closest<HTMLElement>('[role="group"], [role="tree"]');
      const list =
        container && (container.getAttribute("role") === "group" || isActivityList(container))
          ? container
          : null;
      const item = list ? itemOf(list, row) : null;
      const avatars = avatarsOf(row);
      if (!list || !item || !avatars) return null;
      let listed = members.get(list);
      if (!listed) {
        const found = membersOf(list);
        if (!found) return null;
        members.set(list, (listed = found));
      }
      // A prefix names its group by id from codexhost 0.34.0 on; before that only by name, which
      // two groups may share: a member it could place in either stays where Web shows it.
      const named = (roomsNamed.get(name)?.size ?? 0) === 1;
      const own = listed.filter((member) =>
        member.roomId !== null ? member.roomId === roomId : named && member.name === name,
      );
      const key = isActivityList(list) ? seatKey(list, roomId) : roomId;
      // Publish every id-matched member before filtering by claims so a newly enabled group fold
      // can take back a chain even when its newest member is the only member of the group.
      for (const member of own) {
        if (member.roomId === roomId)
          hosted.push({ list, key, roomId, threadId: member.threadId, kind: "member" });
      }
      // A member a handoff group holds stays with its handoff.
      const folding = own.filter((member) => !claimed.has(member.threadId));
      if (folding.length === 0) continue;
      // From codexhost 0.34.0 on, prefixes carry the group's id and Recent lists every member the
      // sidebar shows, while the group's row in Group chats or Pinned counts every member, the ones
      // codexhost hides from the sidebar too (BytePioneer-AI/codex-host#1641). The line then counts
      // the members Recent shows. Matched by name, Recent may not list them all: the group's row counts.
      const byId = own.some((member) => member.roomId !== null);
      const handoffOpen = options.groupHandoffs?.openInFold(key) ?? null;
      rooms.push({
        key,
        roomId,
        name,
        list,
        own: { item, row, avatars },
        seat: null,
        members: folding,
        former: [],
        open:
          folding.find((member) => member.row.getAttribute("aria-current") === "page")?.threadId ??
          (handoffOpen && !handoffOpen.former ? handoffOpen.threadId : null),
        openFormer: null,
        total: byId ? own.length : totalOf(rowsOfRoom.get(roomId) ?? [], own.length),
        running: own.filter((member) => member.status === "ongoing").length,
        waiting: own.filter((member) => member.status === "warning").length,
      });
    }
    // The lists of a project folder, custom section or Activity view hold members and no row of
    // their group's: the extension places a copied or drawn group row where the first member stands.
    // Their Threads are `session:` rows, which Recent's (`recent:`) are not; Pinned keeps its
    // members, and a tree Web shows through another project (`linked:`) stays as Web shows it.
    const pinnedMarked = scope.querySelector(PINNED_MARK_SELECTOR) !== null;
    for (const list of listsOfMembers(scope)) {
      const activity = isActivityList(list);
      if (members.has(list) || (!activity && inPinned(list, pinnedMarked))) continue;
      const listed = membersOf(list);
      if (!listed) continue;
      const byRoom = new Map<string, Member[]>();
      for (const member of listed) {
        // Placed by the id on its prefix, as an older codexhost's prefix names its group only.
        if (member.roomId === null) continue;
        if (!member.row.getAttribute(ROW_KEY_ATTRIBUTE)?.startsWith(FOLDER_ROW_KEY)) continue;
        let own = byRoom.get(member.roomId);
        if (!own) byRoom.set(member.roomId, (own = []));
        own.push(member);
      }
      for (const [roomId, own] of byRoom) {
        const rows = rowsOfRoom.get(roomId) ?? [];
        // A row of the group in this very list is Web's to show; the extension adds none.
        if (rows.some((row) => row.parentElement?.closest('[role="group"], [role="tree"]') === list))
          continue;
        const source = sourceOf(rows) ?? null;
        const name = source
          ? (groupName(source) ?? "")
          : (own.find((member) => member.name)?.name ?? "");
        if (!source && !name) continue;
        const key = seatKey(list, roomId);
        for (const member of own)
          hosted.push({ list, key, roomId, threadId: member.threadId, kind: "member" });
        // A member a handoff group holds stays with its handoff.
        const folding = own.filter((member) => !claimed.has(member.threadId));
        const [first] = folding;
        if (!first) continue;
        const handoffOpen = options.groupHandoffs?.openInFold(key) ?? null;
        rooms.push({
          key,
          roomId,
          name,
          list,
          own: null,
          seat: { source, host: first.branch },
          members: folding,
          former: [],
          open:
            folding.find((member) => member.row.getAttribute("aria-current") === "page")
              ?.threadId ??
            (handoffOpen && !handoffOpen.former ? handoffOpen.threadId : null),
          openFormer: null,
          total: own.length,
          running: own.filter((member) => member.status === "ongoing").length,
          waiting: own.filter((member) => member.status === "warning").length,
        });
      }
    }
    // A marked row can name several groups. Only folds planned in its own list can receive it.
    const roomsByList = new Map<HTMLElement, Map<string, Room>>();
    for (const room of rooms) {
      let targets = roomsByList.get(room.list);
      if (!targets) roomsByList.set(room.list, (targets = new Map()));
      targets.set(room.roomId, room);
    }
    for (const [list, targets] of roomsByList) {
      if (hasWatchGroups) {
        for (const room of targets.values()) {
          const orphans = options.groupHandoffs?.orphanFormerOf(list, room.roomId) ?? [];
          for (const entry of orphans) {
            room.former.push({
              threadId: entry.threadId,
              branch: entry.native,
              ownTopBranch: entry.ownTopBranch,
              status: entry.status,
              drawn: entry.drawn
                ? {
                    info: entry.drawn.info,
                    busy: entry.drawn.busy,
                    open: entry.drawn.open,
                    ...(entry.drawn.placeholder ? { placeholder: true } : {}),
                  }
                : null,
            });
            if (room.openFormer === null) {
              if (entry.drawn?.open) {
                room.openFormer = entry.threadId;
              } else if (entry.native) {
                const row = ownRowOfBranch(entry.native);
                if (row && openInBranch(entry.native, row)) room.openFormer = entry.threadId;
              }
            }
          }
        }
      } else {
        collectFormerSeats(list, targets, !members.has(list), claimed, hosted);
      }
      for (const room of targets.values()) {
        if (room.former.length > 0 && room.openFormer === null) {
          const handoffOpen = options.groupHandoffs?.openInFold(room.key);
          if (handoffOpen?.former) room.openFormer = handoffOpen.threadId;
        }
      }
    }
    return { rooms, hosted, nativeGroups, nativeHiddenBranches, nativeRecentMemberIds };
  };

  /** Web's list indent extended by one level, or null when the list gives none. */
  const indentOf = (list: HTMLElement): string | null => {
    const base = list.style.getPropertyValue(INDENT_PROPERTY).trim();
    return base ? `calc(${base} + ${String(LEVEL_PX)}px)` : null;
  };

  const disposeSummary = (fold: Fold): void => {
    fold.summaryAbort?.abort();
    fold.summaryAbort = null;
    fold.summaryMount?.dispose();
    fold.summaryMount = null;
  };

  /** Copies of the members' rows, one level in, in the order Web lists them. */
  const renderMembers = (fold: Fold, room: Room, mirrored: Set<HTMLElement>): void => {
    disposeSummary(fold);
    const container = fold.mount.container;
    let list = container.querySelector<HTMLElement>(":scope > .cxh-group-members");
    if (!list) {
      list = root.createElement("div");
      list.className = "cxh-group-members";
      list.setAttribute("role", "group");
    }
    setAttribute(list, "aria-label", room.name);
    // Web indents a list's rows, and the guides of their trees, by this property; a copy one level
    // in extends it. Without it, the copy is set in by its own padding instead.
    const indent = indentOf(room.list);
    const wrappers = new Map<string, HTMLElement>();
    fold.natives = new Map();
    for (const member of room.members) {
      mirrored.add(member.branch);
      fold.natives.set(member.threadId, member.branch);
      let wrapper = fold.wrappers.get(member.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = "cxh-group-member";
        wrapper.dataset.thread = member.threadId;
      }
      const signature = `${mirrors.signature(member.branch)}:${indent ?? "pad"}`;
      if (wrapper.dataset.signature !== signature) {
        const copy = mirrorOf(member.branch);
        const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        for (const prefix of row?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
          prefix.removeAttribute(PREFIX_ATTRIBUTE);
          prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
        }
        if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
        setAttribute(wrapper, "data-indent", indent ? null : "pad");
        // Keep any handoff container appended after the member's copy intact when rebuilding it.
        const previous = wrapper.querySelector(":scope > [data-thread-branch]");
        if (previous) previous.replaceWith(copy);
        else wrapper.prepend(copy);
        wrapper.dataset.signature = signature;
      }
      wrappers.set(member.threadId, wrapper);
    }
    fold.wrappers = wrappers;
    const children = [...wrappers.values()];
    const current = [...list.children];
    if (current.length !== children.length || children.some((child, index) => current[index] !== child))
      list.replaceChildren(...children);

    if (room.former.length === 0) {
      fold.formerWrappers.clear();
      fold.formerNatives.clear();
      fold.formerSection = null;
      setAttribute(list, "data-followed", null);
      if (container.firstElementChild !== list || container.childElementCount !== 1)
        container.replaceChildren(list);
      return;
    }

    const formerShown = isFormerExpanded(room.key);
    setAttribute(list, "data-followed", formerShown ? "true" : null);
    let section = fold.formerSection;
    if (!section) {
      section = root.createElement("div");
      section.className = "cxh-group-former";
      section.setAttribute("role", "group");
      const line = root.createElement("div");
      line.className = "cxh-group-former-fold";
      const button = root.createElement("button");
      button.type = "button";
      button.className = "cxh-group-former-summary";
      button.setAttribute(FORMER_FOLD_ATTRIBUTE, "true");
      line.append(button);
      section.append(line);
      fold.formerSection = section;
    }
    setAttribute(section, "data-expanded", String(formerShown));
    const line = section.firstElementChild as HTMLElement;
    const button = line.firstElementChild as HTMLButtonElement;
    const chinese = chineseLocale();
    const counts: FormerSeatCounts & { expanded: boolean } = {
      count: room.former.length,
      running: room.former.filter((item) => item.status === "ongoing").length,
      pending: room.former.filter((item) => item.status === "warning").length,
      unread: room.former.filter((item) => item.status === "done").length,
      expanded: formerShown,
    };
    const lineSignature = JSON.stringify([chinese, room.name, counts]);
    if (line.dataset.signature !== lineSignature) {
      button.setAttribute("aria-expanded", String(formerShown));
      button.setAttribute("aria-label", formerSeatLabel(room.name, counts, chinese));
      button.replaceChildren(
        ...formerSeatParts(counts, chinese).map((part, index): Node => {
          const text = `${index > 0 ? " · " : ""}${part.text}`;
          if (!part.activity) return root.createTextNode(text);
          const span = root.createElement("span");
          span.setAttribute("data-cxh-activity", part.activity);
          span.textContent = text;
          return span;
        }),
      );
      line.dataset.signature = lineSignature;
    }
    const nextFormerWrappers = new Map<string, HTMLElement>();
    fold.formerNatives = new Map();
    if (formerShown) {
      for (const former of room.former) {
        let wrapper = fold.formerWrappers.get(former.threadId);
        if (!wrapper) {
          wrapper = root.createElement("div");
          wrapper.className = "cxh-group-former-row";
          wrapper.dataset.thread = former.threadId;
        }
        if (former.branch) {
          mirrored.add(former.branch);
          fold.formerNatives.set(former.threadId, former.branch);
          const signature = `mirror:${mirrors.signature(former.branch)}:${indent ?? "pad"}`;
          if (wrapper.dataset.signature !== signature) {
            const copy = mirrorOf(former.branch);
            const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
            if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
            for (const prefix of row?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
              prefix.removeAttribute(PREFIX_ATTRIBUTE);
              prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
            }
            alignBranchThreadIndent(copy, "0px");
            if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
            setAttribute(wrapper, "data-indent", indent ? null : "pad");
            // Keep any handoff container appended after the former seat's copy intact when rebuilding it.
            const previous = wrapper.querySelector(":scope > [data-thread-branch]");
            if (previous) previous.replaceWith(copy);
            else wrapper.prepend(copy);
            wrapper.dataset.signature = signature;
          }
        } else if (former.drawn) {
          const drawnInfo = former.drawn;
          const isPlaceholder = drawnInfo.placeholder === true;
          const signature = isPlaceholder
            ? `placeholder:${chinese ? "zh" : "en"}:${indent ?? "pad"}`
            : `drawn:${JSON.stringify(drawnInfo.info)}:${chinese ? "zh" : "en"}:${String(
                Math.floor(now() / 60_000),
              )}:${indent ?? "pad"}`;
          if (wrapper.dataset.signature !== signature) {
            const copy = drawThreadBranch(
              root,
              api,
              now(),
              chinese,
              former.threadId,
              isPlaceholder ? {} : drawnInfo.info,
              { placeholder: isPlaceholder },
            );
            if (copy) {
              const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
              if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
              if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
              setAttribute(wrapper, "data-indent", indent ? null : "pad");
              const previous = wrapper.querySelector(":scope > [data-thread-branch]");
              if (previous) previous.replaceWith(copy);
              else wrapper.prepend(copy);
            }
            wrapper.dataset.signature = signature;
          }
          const drawnRow = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
          if (drawnRow) {
            setAttribute(drawnRow, "aria-selected", String(drawnInfo.open));
            setAttribute(drawnRow, "aria-current", drawnInfo.open ? "page" : null);
            setAttribute(drawnRow, DRAWN_STATE_ATTRIBUTE, isPlaceholder ? null : (drawnInfo.busy ?? null));
          }
        }
        nextFormerWrappers.set(former.threadId, wrapper);
      }
    }
    fold.formerWrappers = nextFormerWrappers;
    const sectionChildren = [line, ...nextFormerWrappers.values()];
    const currentSection = [...section.children];
    if (
      currentSection.length !== sectionChildren.length ||
      sectionChildren.some((child, index) => currentSection[index] !== child)
    )
      section.replaceChildren(...sectionChildren);
    if (
      container.childElementCount !== 2 ||
      container.children[0] !== list ||
      container.children[1] !== section
    )
      container.replaceChildren(list, section);
  };

  /**
   * Collapsed: the summary line inside Web's group row in Web's Detailed tree style; nothing in
   * its Compact style. Mounting inside the treeitem lets Web's own hover, selection and wallpaper
   * surfaces span both lines as one rounded highlight.
   */
  const renderSummary = (fold: Fold, room: Room, style: CollapseStyle): void => {
    fold.wrappers.clear();
    fold.natives.clear();
    fold.formerWrappers.clear();
    fold.formerNatives.clear();
    fold.formerSection = null;
    if (fold.mount.container.childElementCount > 0) fold.mount.container.replaceChildren();
    if (style !== "summary") {
      disposeSummary(fold);
      return;
    }
    if (
      fold.summaryMount &&
      (!fold.summaryMount.container.isConnected ||
        fold.summaryMount.container.parentElement !== fold.row)
    ) {
      disposeSummary(fold);
    }
    if (!fold.summaryMount) {
      const summaryMount = api.dom.mount(fold.row, "append");
      if (!summaryMount) return;
      summaryMount.container.classList.add("cxh-group-summary-mount");
      summaryMount.container.setAttribute("data-cxh-group-summary", "");
      const summaryAbort = new AbortController();
      wireSummary(fold, summaryMount.container, summaryAbort.signal);
      fold.summaryMount = summaryMount;
      fold.summaryAbort = summaryAbort;
    }
    const container = fold.summaryMount.container;
    const chinese = chineseLocale();
    const labels = groupFoldLabels(chinese);
    const signature = JSON.stringify([chinese, room.name, room.total, room.running, room.waiting]);
    let summary = container.querySelector<HTMLButtonElement>(":scope > .cxh-group-summary");
    if (!summary) {
      summary = root.createElement("button");
      summary.type = "button";
      summary.className = "cxh-group-summary";
      summary.setAttribute("aria-expanded", "false");
    }
    if (summary.dataset.signature !== signature) {
      const parts: Node[] = [root.createTextNode(labels.members(room.total))];
      for (const [state, count, label] of [
        ["running", room.running, labels.running],
        ["waiting", room.waiting, labels.waiting],
      ] as const) {
        if (count === 0) continue;
        const span = root.createElement("span");
        span.setAttribute("data-cxh-activity", state);
        span.textContent = ` · ${label(count)}`;
        parts.push(span);
      }
      summary.replaceChildren(...parts);
      summary.setAttribute("aria-label", labels.expandSummary(room.name, summary.textContent ?? ""));
      summary.dataset.signature = signature;
    }
    if (container.firstElementChild !== summary || container.childElementCount !== 1)
      container.replaceChildren(summary);
    if (fold.row.lastElementChild !== container) fold.row.append(container);
  };

  /**
   * Places the summary line under the group's name, and the guides from the group's first avatar to
   * each member's icon, from the rows as laid out; it does not change their layout. Positions come
   * from layout offsets, which leave out the transforms Web glides moved rows with.
   */
  const measure = (fold: Fold): void => {
    const container = fold.mount.container;
    const name = fold.row.querySelector<HTMLElement>(":scope > span[title]");
    if (!name) return;
    const px = (value: number) => `${String(Math.round(value * 2) / 2)}px`;
    const set = (element: HTMLElement, property: string, value: string) => {
      if (element.style.getPropertyValue(property) !== value)
        element.style.setProperty(property, value);
    };
    const summaryContainer = fold.summaryMount?.container;
    if (summaryContainer && summaryContainer.offsetParent !== null) {
      set(
        summaryContainer,
        "--cxh-group-title-x",
        px(layoutOffset(name).x - layoutOffset(summaryContainer).x),
      );
    }
    if (container.offsetParent === null) return;
    const box = layoutOffset(container);
    // The arrow takes the place of the group's first avatar, where the guides leave from its
    // middle, as Web's leave a parent's icon.
    const stack = fold.avatars.querySelector<HTMLElement>(':scope > [aria-hidden="true"]');
    const first = stack?.firstElementChild;
    const avatar = first instanceof view.HTMLElement ? first : (stack ?? fold.avatars);
    const avatarBox = layoutOffset(avatar);
    const slot = fold.arrowMount.container;
    set(slot, "--cxh-chevron-x", px(avatarBox.x - layoutOffset(fold.avatars).x));
    set(slot, "--cxh-chevron-w", px(avatar.offsetWidth));
    if (fold.wrappers.size === 0) return;
    const visible = (element: HTMLElement): boolean =>
      element.offsetWidth > 0 &&
      element.offsetHeight > 0 &&
      view.getComputedStyle(element).visibility !== "hidden";
    const anchorOf = (row: Element): HTMLElement | null => {
      for (const selector of MEMBER_ANCHOR_SELECTORS)
        for (const candidate of row.querySelectorAll<HTMLElement>(selector))
          if (visible(candidate)) return candidate;
      return null;
    };
    const axis = avatarBox.x - box.x + avatar.offsetWidth / 2 + 0.5;
    const avatarBottom = avatarBox.y - box.y + avatar.offsetHeight;
    set(container, "--cxh-group-axis", px(axis));
    let index = 0;
    for (const wrapper of fold.wrappers.values()) {
      const top = layoutOffset(wrapper).y - box.y;
      const row = wrapper.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      const icon = row ? anchorOf(row) : null;
      if (icon) {
        const iconBox = layoutOffset(icon);
        set(wrapper, "--cxh-icon-cy", px(iconBox.y - box.y - top + icon.offsetHeight / 2));
        set(wrapper, "--cxh-elbow-w", px(Math.max(4, iconBox.x - box.x - axis - 3)));
      }
      set(
        wrapper,
        "--cxh-stem-start",
        px(index === 0 ? Math.max(0, avatarBottom + GUIDE_GAP_PX - top) : 0),
      );
      index += 1;
    }
    const formerSection = fold.formerSection;
    if (!formerSection || !formerSection.isConnected) return;
    const summaryStartOf = (row: Element): number | null => {
      const summary = row.querySelector<HTMLElement>(SUMMARY_SELECTOR);
      if (summary && visible(summary)) {
        const padding = Number.parseFloat(view.getComputedStyle(summary).paddingLeft);
        return layoutOffset(summary).x + (Number.isFinite(padding) ? padding : 0);
      }
      for (const badge of row.querySelectorAll<HTMLElement>("[data-role-badge]"))
        if (visible(badge)) return layoutOffset(badge).x;
      const title = row.querySelector<HTMLElement>(TITLE_SELECTOR);
      return title ? layoutOffset(title).x : null;
    };
    const memberWrappers = [...fold.wrappers.values()];
    const referenceRow =
      memberWrappers
        .at(-1)
        ?.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`) ??
      memberWrappers[0]?.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`) ??
      null;
    const formerStart = referenceRow ? summaryStartOf(referenceRow) : null;
    if (formerStart !== null)
      set(formerSection, "--cxh-former-title-x", px(formerStart - layoutOffset(formerSection).x));
    const standInOf = (row: Element): HTMLElement | null => {
      for (const selector of ICON_STAND_INS)
        for (const candidate of row.querySelectorAll<HTMLElement>(selector))
          if (visible(candidate)) return candidate;
      return null;
    };
    for (const wrapper of fold.formerWrappers.values()) {
      const top = layoutOffset(wrapper).y - box.y;
      const row = wrapper.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (!row) continue;
      const icon = anchorOf(row);
      if (icon) {
        const iconBox = layoutOffset(icon);
        set(wrapper, "--cxh-icon-cy", px(iconBox.y - box.y - top + icon.offsetHeight / 2));
        set(wrapper, "--cxh-elbow-w", px(Math.max(4, iconBox.x - box.x - axis - 3)));
      }
      // On a Role row without an agent icon, mark the first visible stand-in so web.css fades it.
      const standIn = !row.querySelector(ICON_SELECTOR) ? standInOf(row) : null;
      for (const marked of row.querySelectorAll(`[${ICON_MARK_ATTRIBUTE}]`))
        if (marked !== standIn) marked.removeAttribute(ICON_MARK_ATTRIBUTE);
      if (standIn && !standIn.hasAttribute(ICON_MARK_ATTRIBUTE))
        standIn.setAttribute(ICON_MARK_ATTRIBUTE, "");
    }
  };

  const toggleFormer = (key: string, source: HTMLElement): void => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && source.contains(root.activeElement);
    if (isFormerExpanded(key)) {
      formerExpanded.delete(key);
      formerRevealed.delete(key);
    } else {
      formerExpanded.add(key);
    }
    apply();
    if (focused) {
      const section = folds.get(key)?.formerSection ?? nativeFooters.get(key)?.formerSection;
      const button = section?.querySelector<HTMLElement>(".cxh-group-former-summary");
      button?.focus({ preventScroll: true });
    }
  };

  const toggle = (key: string, source: HTMLElement): void => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && source.contains(root.activeElement);
    // What the user expands is remembered, a revealed group included once expanded again by hand;
    // what the user collapses is no longer expanded either way.
    if (isExpanded(key)) {
      remembered.delete(key);
      revealed.delete(key);
    } else {
      remembered.add(key);
    }
    save();
    apply();
    // The summary line leaves once the members show; keyboard focus moves to the group's arrow,
    // as Web's tree moves it to the parent's.
    if (focused && !source.isConnected) folds.get(key)?.arrow.focus({ preventScroll: true });
  };

  /** The arrow's presses and keys are its own: the group's row would open the group chat. */
  const wireArrow = (fold: Fold): void => {
    const arrow = fold.arrow;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick"])
      arrow.addEventListener(type, (event) => event.stopPropagation(), { signal });
    arrow.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggle(fold.key, arrow);
      },
      { signal },
    );
    arrow.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(fold.key, arrow);
      },
      { signal },
    );
  };

  /**
   * The summary line lives inside Web's group row: presses and keys on the summary button toggle
   * the members and never bubble to the row, while presses outside the button open the group.
   */
  const wireSummary = (fold: Fold, container: HTMLElement, signal: AbortSignal): void => {
    const summaryAt = (target: EventTarget | null): HTMLElement | null => {
      const summary = closestElement(target, ".cxh-group-summary");
      return summary && container.contains(summary) ? summary : null;
    };
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"]) {
      container.addEventListener(
        type,
        (event) => {
          if (summaryAt(event.target)) event.stopPropagation();
        },
        { signal },
      );
    }
    container.addEventListener(
      "click",
      (event) => {
        const summary = summaryAt(event.target);
        if (!summary) return;
        event.preventDefault();
        event.stopPropagation();
        toggle(fold.key, summary);
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const summary = summaryAt(event.target);
        if (!summary) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(fold.key, summary);
      },
      { signal },
    );
  };

  /** Presses in a fold: copies' presses and menus go to Web's own rows. */
  const wire = (fold: Fold): void => {
    const container = fold.mount.container;
    const signal = api.signal;
    // Web's row handlers (presses, drags) never see a press meant for the extension's elements.
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"])
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    const memberAt = (target: EventTarget | null) => {
      if (closestElement(target, ".cxh-handoff")) return null;
      const wrapper = closestElement(target, ".cxh-group-member, .cxh-group-former-row");
      const copy = wrapper?.firstElementChild ?? null;
      const threadId = wrapper?.dataset.thread ?? "";
      const isFormer = wrapper?.classList.contains("cxh-group-former-row") ?? false;
      const native = wrapper
        ? isFormer
          ? (fold.formerNatives.get(threadId) ?? null)
          : (fold.natives.get(threadId) ?? null)
        : null;
      return wrapper &&
        copy &&
        threadId &&
        (native !== null || isFormer) &&
        container.contains(wrapper) &&
        copy.contains(target as Node)
        ? { wrapper, copy, native, threadId }
        : null;
    };
    const formerFoldAt = (target: EventTarget | null): HTMLElement | null => {
      const button = closestElement(target, `[${FORMER_FOLD_ATTRIBUTE}]`);
      return button && container.contains(button) ? button : null;
    };
    container.addEventListener(
      "click",
      (event) => {
        const formerButton = formerFoldAt(event.target);
        if (formerButton) {
          event.preventDefault();
          event.stopPropagation();
          toggleFormer(fold.key, formerButton);
          return;
        }
        const member = memberAt(event.target);
        if (!member) return;
        event.preventDefault();
        event.stopPropagation();
        if (!member.native) {
          openThread(member.threadId);
          return;
        }
        forwardPress(
          view,
          member.wrapper,
          member.copy,
          member.native,
          event.target as Element,
        );
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const formerButton = formerFoldAt(event.target);
        if (formerButton) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) toggleFormer(fold.key, formerButton);
          return;
        }
        const member = memberAt(event.target);
        if (!member || member.native) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) openThread(member.threadId);
      },
      { signal },
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const member = memberAt(event.target);
        if (!member) return;
        event.preventDefault();
        event.stopPropagation();
        if (!member.native) return;
        forwardMenu(
          view,
          member.copy,
          member.native,
          event.target as Element,
          event.clientX,
          event.clientY,
        );
      },
      { signal },
    );
  };

  const disposeFold = (fold: Fold): void => {
    folds.delete(fold.key);
    disposeSummary(fold);
    fold.mount.dispose();
    fold.arrowMount.dispose();
  };

  const disposeNativeFooter = (footer: NativeFooter): void => {
    nativeFooters.delete(footer.key);
    footer.mount.dispose();
  };

  const disposeNativeSummary = (entry: NativeSummary): void => {
    nativeSummaries.delete(entry.key);
    entry.abort.abort();
    entry.mount.dispose();
  };

  /** Presses and Enter/Space on a native group row's summary toggle `[data-group-expand]` without opening the group. */
  const wireNativeSummary = (
    row: HTMLElement,
    container: HTMLElement,
    signal: AbortSignal,
  ): void => {
    const summaryAt = (target: EventTarget | null): HTMLElement | null => {
      const summary = closestElement(target, ".cxh-group-summary");
      return summary && container.contains(summary) ? summary : null;
    };
    const triggerExpand = (summary: HTMLElement): void => {
      if (disposed || api.signal.aborted) return;
      const expandButton = nativeExpandButtonOf(row);
      if (!expandButton) return;
      if (root.activeElement !== null && summary.contains(root.activeElement)) {
        expandButton.focus({ preventScroll: true });
      }
      expandButton.click();
    };
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"]) {
      container.addEventListener(
        type,
        (event) => {
          if (summaryAt(event.target)) event.stopPropagation();
        },
        { signal },
      );
    }
    container.addEventListener(
      "click",
      (event) => {
        const summary = summaryAt(event.target);
        if (!summary) return;
        event.preventDefault();
        event.stopPropagation();
        triggerExpand(summary);
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const summary = summaryAt(event.target);
        if (!summary) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) triggerExpand(summary);
      },
      { signal },
    );
  };

  /** Collects live per-Thread status and delegation parent hints from native sidebar rows. */
  const collectDomThreadInfo = (
    scope: Element | null,
  ): {
    statuses: Map<string, "running" | "waiting" | "idle">;
    parents: Map<string, string>;
  } => {
    const statuses = new Map<string, "running" | "waiting" | "idle">();
    const parents = new Map<string, string>();
    if (!scope) return { statuses, parents };
    const rank = (state: "running" | "waiting" | "idle"): number =>
      state === "waiting" ? 2 : state === "running" ? 1 : 0;
    for (const row of scope.querySelectorAll<HTMLElement>(
      `[role="treeitem"][${ROW_KEY_ATTRIBUTE}]:not([${ROOM_ATTRIBUTE}])`,
    )) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      const branch = row.closest<HTMLElement>(BRANCH_SELECTOR);
      const threadId = threadIdOfRow(row, branch);
      if (!threadId) continue;
      let statusAttr: string | null = null;
      for (const node of row.querySelectorAll(`[${STATUS_ATTRIBUTE}]`)) {
        if (!node.closest(MOUNT_SELECTOR)) {
          statusAttr = node.getAttribute(STATUS_ATTRIBUTE);
          break;
        }
      }
      const nextState: "running" | "waiting" | "idle" =
        statusAttr === "warning" ? "waiting" : statusAttr === "ongoing" ? "running" : "idle";
      const prevState = statuses.get(threadId);
      if (prevState === undefined || rank(nextState) > rank(prevState)) {
        statuses.set(threadId, nextState);
      }
      const rawParent = row.getAttribute("data-thread-parent")?.trim() ?? "";
      if (
        rawParent &&
        rawParent !== threadId &&
        !COPY_KEYS.some((prefix) => rawParent.startsWith(prefix)) &&
        !parents.has(threadId)
      ) {
        parents.set(threadId, rawParent);
      }
    }
    return { statuses, parents };
  };

  /**
   * Derives `(total, running, waiting)` for a collapsed native group row following codexhost's
   * `deriveRoomActivity()` (`GroupSidebarRow.tsx` / `derive.ts` / `subsessions.ts`):
   * - `total`: non-removed seats (`status !== "removed"`) in `watchGroups` (`activeCount`).
   * - `running` / `waiting`: active (non-muted) seats + recursive delegated descendants of any
   *   non-removed seat (excluding threads that are themselves seats of the room).
   */
  const deriveNativeGroupCounts = (
    roomId: string,
    domStatuses: ReadonlyMap<string, "running" | "waiting" | "idle">,
    domParents: ReadonlyMap<string, string>,
  ): { total: number; running: number; waiting: number } | null => {
    const memberships = groupsSnapshot?.memberships;
    if (!memberships || typeof memberships !== "object") return null;
    const activeSeatThreads: string[] = [];
    const seatThreadIds = new Set<string>();
    const seenMemberIds = new Set<string>();
    let activeCount = 0;
    for (const [threadId, entries] of Object.entries(memberships)) {
      if (!threadId || !Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!entry || typeof entry !== "object" || entry.roomId !== roomId) continue;
        if (entry.status === "removed") continue;
        const memberId = typeof entry.memberId === "string" ? entry.memberId.trim() : "";
        if (memberId) {
          if (seenMemberIds.has(memberId)) continue;
          seenMemberIds.add(memberId);
        }
        activeCount += 1;
        seatThreadIds.add(threadId);
        if (entry.status === "active") activeSeatThreads.push(threadId);
      }
    }
    if (activeCount === 0) return null;

    const nodes = treeSnapshot?.nodes as
      | Readonly<Record<string, { readonly status?: unknown; readonly archived?: unknown }>>
      | undefined;
    const activityOf = (threadId: string): "running" | "waiting" | "idle" => {
      const node =
        nodes && typeof nodes === "object" && Object.hasOwn(nodes, threadId)
          ? nodes[threadId]
          : undefined;
      const isArchived = node?.archived === true;
      if (!isArchived && domStatuses.has(threadId)) return domStatuses.get(threadId)!;
      if (node?.status === "waiting") return "waiting";
      if (node?.status === "running") return "running";
      return "idle";
    };

    let running = 0;
    let waiting = 0;
    for (const threadId of activeSeatThreads) {
      const state = activityOf(threadId);
      if (state === "waiting") waiting += 1;
      else if (state === "running") running += 1;
    }

    const parents = new Map<string, string>();
    const treeParents = treeSnapshot?.parents;
    if (treeParents && typeof treeParents === "object") {
      for (const [child, parent] of Object.entries(treeParents)) {
        if (child && typeof parent === "string" && parent) parents.set(child, parent);
      }
    }
    for (const [child, parent] of domParents) {
      if (!parents.has(child)) parents.set(child, parent);
    }

    for (const candidateId of parents.keys()) {
      if (seatThreadIds.has(candidateId)) continue;
      const visited = new Set<string>([candidateId]);
      let cursor = parents.get(candidateId);
      let ownedByRoom = false;
      while (cursor !== undefined && !visited.has(cursor)) {
        visited.add(cursor);
        if (seatThreadIds.has(cursor)) {
          ownedByRoom = true;
          break;
        }
        cursor = parents.get(cursor);
      }
      if (!ownedByRoom) continue;
      const state = activityOf(candidateId);
      if (state === "waiting") waiting += 1;
      else if (state === "running") running += 1;
    }

    return { total: activeCount, running, waiting };
  };

  /** Mounts or updates the collapsed summary line inside a codexhost native group row. */
  const renderNativeSummary = (
    nativeGroup: NativeGroupView,
    counts: { total: number; running: number; waiting: number },
  ): NativeSummary | null => {
    let entry = nativeSummaries.get(nativeGroup.rowKey);
    if (
      entry &&
      (entry.row !== nativeGroup.groupRow ||
        !entry.mount.container.isConnected ||
        entry.mount.container.parentElement !== nativeGroup.groupRow)
    ) {
      disposeNativeSummary(entry);
      entry = undefined;
    }
    if (!entry) {
      const mount = api.dom.mount(nativeGroup.groupRow, "append");
      if (!mount) return null;
      mount.container.classList.add("cxh-group-summary-mount");
      mount.container.setAttribute("data-cxh-group-summary", "");
      const abort = new AbortController();
      wireNativeSummary(nativeGroup.groupRow, mount.container, abort.signal);
      entry = { key: nativeGroup.rowKey, row: nativeGroup.groupRow, mount, abort };
      nativeSummaries.set(nativeGroup.rowKey, entry);
    }
    const container = entry.mount.container;
    const chinese = chineseLocale();
    const labels = groupFoldLabels(chinese);
    const signature = JSON.stringify([chinese, counts.total, counts.running, counts.waiting]);
    let summary = container.querySelector<HTMLButtonElement>(":scope > .cxh-group-summary");
    if (!summary) {
      summary = root.createElement("button");
      summary.type = "button";
      summary.className = "cxh-group-summary";
      summary.setAttribute("aria-expanded", "false");
    }
    if (summary.dataset.signature !== signature) {
      const parts: Node[] = [root.createTextNode(labels.members(counts.total))];
      for (const [state, count, label] of [
        ["running", counts.running, labels.running],
        ["waiting", counts.waiting, labels.waiting],
      ] as const) {
        if (count === 0) continue;
        const span = root.createElement("span");
        span.setAttribute("data-cxh-activity", state);
        span.textContent = ` · ${label(count)}`;
        parts.push(span);
      }
      summary.replaceChildren(...parts);
      summary.setAttribute("aria-label", labels.expand(counts.total));
      summary.dataset.signature = signature;
    }
    if (container.firstElementChild !== summary || container.childElementCount !== 1) {
      container.replaceChildren(summary);
    }
    if (nativeGroup.groupRow.lastElementChild !== container) {
      nativeGroup.groupRow.append(container);
    }
    return entry;
  };

  /** Aligns a native group row's collapsed summary line under the group's title. */
  const measureNativeSummary = (entry: NativeSummary): void => {
    const name = entry.row.querySelector<HTMLElement>(":scope > span[title]");
    const container = entry.mount.container;
    if (!name || container.offsetParent === null) return;
    const value = `${String(Math.round((layoutOffset(name).x - layoutOffset(container).x) * 2) / 2)}px`;
    if (container.style.getPropertyValue("--cxh-group-title-x") !== value) {
      container.style.setProperty("--cxh-group-title-x", value);
    }
  };

  /** Presses in a native group's orphan former-seat footer: toggle or forward/open rows. */
  const wireNativeFooter = (footer: NativeFooter): void => {
    const container = footer.mount.container;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"])
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    const formerRowAt = (target: EventTarget | null) => {
      const wrapper = closestElement(target, ".cxh-group-former-row");
      const copy = wrapper?.firstElementChild ?? null;
      const threadId = wrapper?.dataset.thread ?? "";
      const native = wrapper ? (footer.formerNatives.get(threadId) ?? null) : null;
      return wrapper && copy && threadId && container.contains(wrapper) && copy.contains(target as Node)
        ? { wrapper, copy, native, threadId }
        : null;
    };
    const formerFoldAt = (target: EventTarget | null): HTMLElement | null => {
      const button = closestElement(target, `[${FORMER_FOLD_ATTRIBUTE}]`);
      return button && container.contains(button) ? button : null;
    };
    container.addEventListener(
      "click",
      (event) => {
        const formerButton = formerFoldAt(event.target);
        if (formerButton) {
          event.preventDefault();
          event.stopPropagation();
          toggleFormer(footer.key, formerButton);
          return;
        }
        const entry = formerRowAt(event.target);
        if (!entry) return;
        event.preventDefault();
        event.stopPropagation();
        if (!entry.native) {
          openThread(entry.threadId);
          return;
        }
        forwardPress(view, entry.wrapper, entry.copy, entry.native, event.target as Element);
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const formerButton = formerFoldAt(event.target);
        if (formerButton) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) toggleFormer(footer.key, formerButton);
          return;
        }
        const entry = formerRowAt(event.target);
        if (!entry || entry.native) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) openThread(entry.threadId);
      },
      { signal },
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const entry = formerRowAt(event.target);
        if (!entry) return;
        event.preventDefault();
        event.stopPropagation();
        if (!entry.native) return;
        forwardMenu(
          view,
          entry.copy,
          entry.native,
          event.target as Element,
          event.clientX,
          event.clientY,
        );
      },
      { signal },
    );
  };

  /** Renders an orphan former-seat footer inside an expanded native `[data-group-members-of]`. */
  const renderNativeFooter = (
    footer: NativeFooter,
    nativeGroup: NativeGroupView,
    orphans: readonly OrphanFormerEntry[],
    mirrored: Set<HTMLElement>,
  ): void => {
    const container = footer.mount.container;
    const formerShown = isFormerExpanded(footer.key);
    let section = footer.formerSection;
    if (!section) {
      section = root.createElement("div");
      section.className = "cxh-group-former";
      section.setAttribute("role", "group");
      const line = root.createElement("div");
      line.className = "cxh-group-former-fold";
      const button = root.createElement("button");
      button.type = "button";
      button.className = "cxh-group-former-summary";
      button.setAttribute(FORMER_FOLD_ATTRIBUTE, "true");
      line.append(button);
      section.append(line);
      footer.formerSection = section;
    }
    setAttribute(section, "data-expanded", String(formerShown));
    const line = section.firstElementChild as HTMLElement;
    const button = line.firstElementChild as HTMLButtonElement;
    const chinese = chineseLocale();
    const counts: FormerSeatCounts & { expanded: boolean } = {
      count: orphans.length,
      running: orphans.filter((item) => item.status === "ongoing").length,
      pending: orphans.filter((item) => item.status === "warning").length,
      unread: orphans.filter((item) => item.status === "done").length,
      expanded: formerShown,
    };
    const lineSignature = JSON.stringify([chinese, nativeGroup.name, counts]);
    if (line.dataset.signature !== lineSignature) {
      button.setAttribute("aria-expanded", String(formerShown));
      button.setAttribute("aria-label", formerSeatLabel(nativeGroup.name, counts, chinese));
      button.replaceChildren(
        ...formerSeatParts(counts, chinese).map((part, index): Node => {
          const text = `${index > 0 ? " · " : ""}${part.text}`;
          if (!part.activity) return root.createTextNode(text);
          const span = root.createElement("span");
          span.setAttribute("data-cxh-activity", part.activity);
          span.textContent = text;
          return span;
        }),
      );
      line.dataset.signature = lineSignature;
    }
    const nextFormerWrappers = new Map<string, HTMLElement>();
    footer.formerNatives = new Map();
    if (formerShown) {
      for (const former of orphans) {
        let wrapper = footer.formerWrappers.get(former.threadId);
        if (!wrapper) {
          wrapper = root.createElement("div");
          wrapper.className = "cxh-group-former-row";
          wrapper.dataset.thread = former.threadId;
        }
        if (former.native) {
          mirrored.add(former.native);
          footer.formerNatives.set(former.threadId, former.native);
          const layoutIndent =
            footer.layout === "thread-tree" ? NATIVE_TREE_FORMER_INDENT : NATIVE_FORMER_INDENT;
          const signature = `mirror:${mirrors.signature(former.native)}:${footer.layout}:${layoutIndent}`;
          if (wrapper.dataset.signature !== signature) {
            const copy = mirrorOf(former.native);
            const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
            if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
            for (const prefix of row?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
              prefix.removeAttribute(PREFIX_ATTRIBUTE);
              prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
            }
            if (footer.layout === "thread-tree") {
              alignBranchThreadIndent(copy, NATIVE_TREE_FORMER_INDENT);
              copy.style.removeProperty(INDENT_PROPERTY);
            } else {
              alignBranchThreadIndent(copy, "0px");
              copy.style.setProperty(INDENT_PROPERTY, NATIVE_FORMER_INDENT);
            }
            const previous = wrapper.querySelector(":scope > [data-thread-branch]");
            if (previous) previous.replaceWith(copy);
            else wrapper.prepend(copy);
            wrapper.dataset.signature = signature;
          }
        } else if (former.drawn) {
          const drawnInfo = former.drawn;
          const isPlaceholder = drawnInfo.placeholder === true;
          const layoutIndent =
            footer.layout === "thread-tree" ? NATIVE_TREE_FORMER_INDENT : NATIVE_FORMER_INDENT;
          const signature = isPlaceholder
            ? `placeholder:${chinese ? "zh" : "en"}:${footer.layout}:${layoutIndent}`
            : `drawn:${JSON.stringify(drawnInfo.info)}:${chinese ? "zh" : "en"}:${String(
                Math.floor(now() / 60_000),
              )}:${footer.layout}:${layoutIndent}`;
          if (wrapper.dataset.signature !== signature) {
            const copy = drawThreadBranch(
              root,
              api,
              now(),
              chinese,
              former.threadId,
              isPlaceholder ? {} : drawnInfo.info,
              { placeholder: isPlaceholder },
            );
            if (copy) {
              const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
              if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
              if (footer.layout === "thread-tree") {
                alignBranchThreadIndent(copy, NATIVE_TREE_FORMER_INDENT);
                copy.style.removeProperty(INDENT_PROPERTY);
              } else {
                copy.style.setProperty(INDENT_PROPERTY, NATIVE_FORMER_INDENT);
              }
              const previous = wrapper.querySelector(":scope > [data-thread-branch]");
              if (previous) previous.replaceWith(copy);
              else wrapper.prepend(copy);
            }
            wrapper.dataset.signature = signature;
          }
          const drawnRow = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
          if (drawnRow) {
            setAttribute(drawnRow, "aria-selected", String(drawnInfo.open));
            setAttribute(drawnRow, "aria-current", drawnInfo.open ? "page" : null);
            setAttribute(drawnRow, DRAWN_STATE_ATTRIBUTE, isPlaceholder ? null : (drawnInfo.busy ?? null));
          }
        }
        nextFormerWrappers.set(former.threadId, wrapper);
      }
    }
    footer.formerWrappers = nextFormerWrappers;
    const sectionChildren = [line, ...nextFormerWrappers.values()];
    const currentSection = [...section.children];
    if (
      currentSection.length !== sectionChildren.length ||
      sectionChildren.some((child, index) => currentSection[index] !== child)
    )
      section.replaceChildren(...sectionChildren);
    if (container.firstElementChild !== section || container.childElementCount !== 1)
      container.replaceChildren(section);
  };

  /** Aligns a native group footer summary with the role/member titles and marks stand-in icons. */
  const measureNativeFooter = (footer: NativeFooter): void => {
    const section = footer.formerSection;
    if (!section || !section.isConnected) return;
    const visible = (element: HTMLElement): boolean =>
      element.offsetWidth > 0 &&
      element.offsetHeight > 0 &&
      view.getComputedStyle(element).visibility !== "hidden";
    const px = (value: number) => `${String(Math.round(value * 2) / 2)}px`;
    if (footer.layout === "thread-tree") {
      const firstMemberBranch = [...footer.membersContainer.children].find(
        (child): child is HTMLElement =>
          child instanceof view.HTMLElement &&
          !child.matches(MOUNT_SELECTOR) &&
          child.hasAttribute("data-thread-branch") &&
          visible(child),
      );
      const memberRow = firstMemberBranch ? ownRowOfBranch(firstMemberBranch) : null;
      let startX: number | null = null;
      if (memberRow) {
        const summary = memberRow.querySelector<HTMLElement>(SUMMARY_SELECTOR);
        if (summary && visible(summary)) {
          const padding = Number.parseFloat(view.getComputedStyle(summary).paddingLeft);
          startX = layoutOffset(summary).x + (Number.isFinite(padding) ? padding : 0);
        } else {
          for (const selector of [`[${SEAT_BADGE_ATTRIBUTE}]`, "[data-role-badge]"]) {
            for (const badge of memberRow.querySelectorAll<HTMLElement>(selector)) {
              if (visible(badge)) {
                startX = layoutOffset(badge).x;
                break;
              }
            }
            if (startX !== null) break;
          }
          if (startX === null) {
            const title = memberRow.querySelector<HTMLElement>(TITLE_SELECTOR);
            if (title && visible(title)) startX = layoutOffset(title).x;
          }
        }
      }
      if (startX !== null) {
        const value = px(startX - layoutOffset(section).x);
        if (section.style.getPropertyValue("--cxh-former-title-x") !== value)
          section.style.setProperty("--cxh-former-title-x", value);
      }
    } else {
      const roleName = footer.membersContainer.querySelector<HTMLElement>(
        `:scope > [${NATIVE_MEMBER_ID_ATTRIBUTE}] > span:nth-of-type(2)`,
      );
      if (roleName && visible(roleName)) {
        const value = px(layoutOffset(roleName).x - layoutOffset(section).x);
        if (section.style.getPropertyValue("--cxh-former-title-x") !== value)
          section.style.setProperty("--cxh-former-title-x", value);
      }
    }
    const standInOf = (row: Element): HTMLElement | null => {
      for (const selector of ICON_STAND_INS)
        for (const candidate of row.querySelectorAll<HTMLElement>(selector))
          if (visible(candidate)) return candidate;
      return null;
    };
    for (const wrapper of footer.formerWrappers.values()) {
      const row = wrapper.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (!row) continue;
      const standIn = !row.querySelector(ICON_SELECTOR) ? standInOf(row) : null;
      for (const marked of row.querySelectorAll(`[${ICON_MARK_ATTRIBUTE}]`))
        if (marked !== standIn) marked.removeAttribute(ICON_MARK_ATTRIBUTE);
      if (standIn && !standIn.hasAttribute(ICON_MARK_ATTRIBUTE))
        standIn.setAttribute(ICON_MARK_ATTRIBUTE, "");
    }
  };

  const mountArrow = (avatars: HTMLElement, arrow: HTMLButtonElement): WebExtensionMount | null => {
    const arrowMount = api.dom.mount(avatars, "append");
    if (!arrowMount) return null;
    arrowMount.container.classList.add("cxh-group-toggle-mount");
    arrowMount.container.append(arrow);
    return arrowMount;
  };

  /** A fold for a group: its container after the group's row, and the arrow over its avatars. */
  const createFold = (room: Room, place: Place): Fold | null => {
    const mount = api.dom.mount(place.item, "append");
    if (!mount) return null;
    const arrow = root.createElement("button");
    arrow.type = "button";
    arrow.className = "cxh-group-toggle";
    const chevron = root.createElement("span");
    chevron.className = "cxh-group-chevron";
    chevron.setAttribute("aria-hidden", "true");
    arrow.append(chevron);
    const arrowMount = mountArrow(place.avatars, arrow);
    if (!arrowMount) {
      mount.dispose();
      return null;
    }
    mount.container.classList.add("cxh-group-fold");
    const fold: Fold = {
      key: room.key,
      roomId: room.roomId,
      item: place.item,
      row: place.row,
      mount,
      summaryMount: null,
      summaryAbort: null,
      avatars: place.avatars,
      arrowMount,
      arrow,
      wrappers: new Map(),
      natives: new Map(),
      formerWrappers: new Map(),
      formerNatives: new Map(),
      formerSection: null,
    };
    wire(fold);
    wireArrow(fold);
    return fold;
  };

  const disposeSeat = (seat: Seat): void => {
    seats.delete(seat.key);
    seat.mount.dispose();
  };

  /**
   * Presses on a folder/section group row: when copied from Web (`seat.source`), clicks, menus and
   * Enter/Space forward to Web's own row to open the group chat; when drawn by the extension
   * (`seat.source === null`), clicks and Enter/Space toggle the group's members and contextmenu is
   * suppressed without forwarding. The arrow and summary line stop their own presses before here.
   */
  const wireSeat = (seat: Seat): void => {
    const container = seat.mount.container;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"])
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    const rowAt = (target: EventTarget | null): HTMLElement | null => {
      const row = seat.place?.row ?? null;
      return row && target instanceof view.Node && row.contains(target) ? row : null;
    };
    /**
     * Where on Web's row a press on `target` lands: the same place of it. The extension's own
     * containers in the row, such as the margin of the summary line, are the row's; Web's row has no
     * place for them.
     */
    const placeOf = (row: HTMLElement, target: EventTarget | null): Element => {
      const mount = closestElement(target, MOUNT_SELECTOR);
      return mount && mount !== container && row.contains(mount) ? row : (target as Element);
    };
    container.addEventListener(
      "click",
      (event) => {
        const row = rowAt(event.target);
        if (!row) return;
        event.preventDefault();
        event.stopPropagation();
        if (seat.source) {
          forwardPress(view, row, row, seat.source, placeOf(row, event.target));
        } else {
          toggle(seat.key, row);
        }
      },
      { signal },
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const row = rowAt(event.target);
        if (!row) return;
        event.preventDefault();
        event.stopPropagation();
        if (!seat.source) return;
        forwardMenu(
          view,
          row,
          seat.source,
          placeOf(row, event.target),
          event.clientX,
          event.clientY,
        );
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const row = seat.place?.row;
        if (!row || event.target !== row) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (seat.source) forwardPress(view, row, row, seat.source, row);
        else toggle(seat.key, row);
      },
      { signal },
    );
  };

  /**
   * Samples Web's resting row class for a drawn group row without hardcoding generated class names:
   * prefers a resting native group row elsewhere in the sidebar, else a resting top-level session
   * row (preferring single-class resting rows over extra state classes such as archived or
   * dragging). Returns "" when no resting row exists; web.css provides a token-based fallback.
   */
  const templateClassForDrawn = (scope: Element | null): string => {
    if (!scope) return "";
    let groupFallback: HTMLElement | null = null;
    for (const row of scope.querySelectorAll<HTMLElement>(
      `[${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR})`,
    )) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      if (row.getAttribute("role") !== "treeitem" || !row.getAttribute(ROW_KEY_ATTRIBUTE)) continue;
      if (row.getAttribute("aria-selected") === "true") continue;
      if (row.querySelector('button[aria-expanded="true"]')) continue;
      if (!avatarsOf(row)) continue;
      if (row.classList.length === 1) return row.className;
      groupFallback ??= row;
    }
    if (groupFallback) return groupFallback.className;

    let singlePinned: HTMLElement | null = null;
    let multiUnexpanded: HTMLElement | null = null;
    let expandedFallback: HTMLElement | null = null;
    for (const row of scope.querySelectorAll<HTMLElement>(
      `${ROW_SELECTOR}[data-thread-depth="0"]`,
    )) {
      if (row.closest(MOUNT_SELECTOR) || !row.closest(BRANCH_SELECTOR)) continue;
      if (row.getAttribute("aria-selected") === "true") continue;
      if (row.querySelector('button[aria-expanded="true"]')) continue;
      const single = row.classList.length === 1;
      if (row.hasAttribute("aria-expanded")) {
        if (single) expandedFallback ??= row;
        continue;
      }
      const pinned = row.getAttribute(PINNED_ROW_ATTRIBUTE) === "true";
      if (single && !pinned) return row.className;
      if (single) singlePinned ??= row;
      else if (row.classList.length > 0) multiUnexpanded ??= row;
    }
    return (singlePinned ?? multiUnexpanded ?? expandedFallback)?.className ?? "";
  };

  const cleanAvatarClone = (element: HTMLElement): HTMLElement => {
    const clone = element.cloneNode(true) as HTMLElement;
    for (const node of [clone, ...clone.querySelectorAll("*")]) {
      for (const name of [...node.getAttributeNames()]) {
        if (name.startsWith("data-cx-ext-") || name.startsWith("data-cxh-"))
          node.removeAttribute(name);
      }
      node.removeAttribute("id");
    }
    clone.removeAttribute("title");
    clone.removeAttribute("role");
    clone.removeAttribute("aria-label");
    clone.setAttribute("aria-hidden", "true");
    return clone;
  };

  /** The Role avatar or Agent icon of a native member row, skipping extension mounts. */
  const memberAvatarSource = (row: HTMLElement): AvatarSource | null => {
    for (const avatar of row.querySelectorAll<HTMLElement>(ROLE_AVATAR_SELECTOR)) {
      if (avatar.closest(MOUNT_SELECTOR)) continue;
      const imgSrc = avatar.querySelector("img")?.getAttribute("src") ?? "";
      const ring = avatar.style.getPropertyValue("--role-avatar-ring").trim();
      return {
        kind: "role",
        element: avatar,
        sig: `r:${avatar.className}:${ring}:${imgSrc}`,
      };
    }
    for (const icon of row.querySelectorAll<HTMLElement>(ICON_SELECTOR)) {
      if (icon.closest(MOUNT_SELECTOR)) continue;
      const harnessId = icon.getAttribute("data-harness-id") ?? "";
      const imgSrc = icon.querySelector("img")?.getAttribute("src") ?? "";
      const hasSvg = icon.querySelector("svg") ? "1" : "0";
      return {
        kind: "harness",
        element: icon,
        sig: `h:${harnessId}:${imgSrc}:${hasSvg}`,
      };
    }
    return null;
  };

  /** Fallback group icon when no member row yields a Role avatar or Agent icon. */
  const emptyGroupIcon = (): HTMLElement => {
    const empty = root.createElement("span");
    empty.className = DRAWN_EMPTY_CLASS;
    empty.setAttribute("aria-hidden", "true");
    const svg = root.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "17");
    svg.setAttribute("height", "17");
    svg.setAttribute("fill", "none");
    const c1 = root.createElementNS("http://www.w3.org/2000/svg", "circle");
    c1.setAttribute("cx", "5.5");
    c1.setAttribute("cy", "6");
    c1.setAttribute("r", "2.2");
    c1.setAttribute("stroke", "currentColor");
    c1.setAttribute("stroke-width", "1.25");
    const c2 = root.createElementNS("http://www.w3.org/2000/svg", "circle");
    c2.setAttribute("cx", "10.8");
    c2.setAttribute("cy", "6.6");
    c2.setAttribute("r", "1.9");
    c2.setAttribute("stroke", "currentColor");
    c2.setAttribute("stroke-width", "1.25");
    const p1 = root.createElementNS("http://www.w3.org/2000/svg", "path");
    p1.setAttribute("d", "M2.2 12.6c.4-2 1.7-3.1 3.3-3.1s2.9 1.1 3.3 3.1");
    p1.setAttribute("stroke", "currentColor");
    p1.setAttribute("stroke-width", "1.25");
    p1.setAttribute("stroke-linecap", "round");
    const p2 = root.createElementNS("http://www.w3.org/2000/svg", "path");
    p2.setAttribute("d", "M9.4 12.6c.3-1.4 1.2-2.2 2.4-2.2 1.1 0 1.9.8 2.2 2.2");
    p2.setAttribute("stroke", "currentColor");
    p2.setAttribute("stroke-width", "1.25");
    p2.setAttribute("stroke-linecap", "round");
    svg.append(c1, c2, p1, p2);
    empty.append(svg);
    return empty;
  };

  /** Reconstructs a group's remembered avatar stack using DOM methods only (never `innerHTML`). */
  const buildRememberedAvatarStack = (
    items: readonly RememberedGroupAvatarItem[],
    onImageError: () => void,
  ): HTMLElement => {
    const stack = root.createElement("span");
    stack.className = DRAWN_STACK_CLASS;
    stack.setAttribute("aria-hidden", "true");
    items.forEach((entry, index) => {
      const item = root.createElement("span");
      item.className = DRAWN_AVATAR_CLASS;
      item.style.zIndex = String(items.length - index);
      if (entry.accent) item.style.setProperty("--group-accent", entry.accent);
      if (entry.kind === "role" && entry.src) {
        const role = root.createElement("span");
        role.setAttribute("data-role-avatar", "");
        role.setAttribute("aria-hidden", "true");
        role.style.width = `${String(DRAWN_AVATAR_PX)}px`;
        role.style.height = `${String(DRAWN_AVATAR_PX)}px`;
        if (entry.accent) role.style.setProperty("--role-avatar-ring", entry.accent);
        const img = root.createElement("img");
        img.setAttribute("src", entry.src);
        img.width = DRAWN_AVATAR_PX;
        img.height = DRAWN_AVATAR_PX;
        img.alt = "";
        img.draggable = false;
        img.addEventListener("error", onImageError, { once: true, signal: api.signal });
        role.append(img);
        item.append(role);
      } else {
        const chip = root.createElement("span");
        chip.className = DRAWN_HARNESS_CLASS;
        chip.setAttribute("aria-hidden", "true");
        if (entry.accent) chip.style.setProperty("--group-accent", entry.accent);
        if (entry.src) {
          const img = root.createElement("img");
          img.setAttribute("src", entry.src);
          img.width = DRAWN_HARNESS_ICON_PX;
          img.height = DRAWN_HARNESS_ICON_PX;
          img.alt = "";
          img.draggable = false;
          img.addEventListener("error", onImageError, { once: true, signal: api.signal });
          chip.append(img);
        } else if (entry.vector) {
          const svg = root.createElementNS(SVG_NS, "svg");
          svg.setAttribute("viewBox", entry.vector.viewBox);
          svg.setAttribute("width", String(DRAWN_HARNESS_ICON_PX));
          svg.setAttribute("height", String(DRAWN_HARNESS_ICON_PX));
          svg.setAttribute("aria-hidden", "true");
          svg.setAttribute("focusable", "false");
          if (entry.vector.fill) svg.style.fill = entry.vector.fill;
          for (const pathSpec of entry.vector.paths) {
            const pathEl = root.createElementNS(SVG_NS, "path");
            pathEl.setAttribute("d", pathSpec.d);
            if (pathSpec.fill) pathEl.setAttribute("fill", pathSpec.fill);
            if (pathSpec.fillRule) pathEl.setAttribute("fill-rule", pathSpec.fillRule);
            svg.append(pathEl);
          }
          chip.append(svg);
        }
        item.append(chip);
      }
      stack.append(item);
    });
    return stack;
  };

  /** Builds a group row in the look of Web's GroupSidebarRow when no native group row exists. */
  const buildDrawnRow = (
    room: Room,
    templateClass: string,
    avatarContent:
      | { readonly kind: "remembered"; readonly items: readonly RememberedGroupAvatarItem[]; readonly onImageError: () => void }
      | { readonly kind: "members"; readonly sources: readonly AvatarSource[] },
  ): { row: HTMLElement; avatars: HTMLElement } => {
    const row = root.createElement("div");
    if (templateClass) row.className = templateClass;
    row.setAttribute("role", "treeitem");
    row.setAttribute("tabindex", "0");
    row.setAttribute(ROOM_ATTRIBUTE, room.roomId);
    row.setAttribute("aria-selected", "false");
    row.setAttribute(GROUP_ROW_ATTRIBUTE, "");
    row.setAttribute(GROUP_DRAWN_ATTRIBUTE, "");

    const avatars = root.createElement("span");
    avatars.className = DRAWN_AVATARS_CLASS;
    if (avatarContent.kind === "remembered") {
      avatars.append(buildRememberedAvatarStack(avatarContent.items, avatarContent.onImageError));
    } else if (avatarContent.sources.length === 0) {
      avatars.append(emptyGroupIcon());
    } else {
      const { sources } = avatarContent;
      const stack = root.createElement("span");
      stack.className = DRAWN_STACK_CLASS;
      stack.setAttribute("aria-hidden", "true");
      sources.forEach((source, index) => {
        const item = root.createElement("span");
        item.className = DRAWN_AVATAR_CLASS;
        item.style.zIndex = String(sources.length - index);
        if (source.kind === "role") {
          const clone = cleanAvatarClone(source.element);
          clone.style.width = `${String(DRAWN_AVATAR_PX)}px`;
          clone.style.height = `${String(DRAWN_AVATAR_PX)}px`;
          for (const img of clone.querySelectorAll("img")) {
            img.width = DRAWN_AVATAR_PX;
            img.height = DRAWN_AVATAR_PX;
            img.alt = "";
            img.draggable = false;
          }
          item.append(clone);
        } else {
          const chip = root.createElement("span");
          chip.className = DRAWN_HARNESS_CLASS;
          chip.setAttribute("aria-hidden", "true");
          const clone = cleanAvatarClone(source.element);
          clone.style.width = `${String(DRAWN_HARNESS_ICON_PX)}px`;
          clone.style.height = `${String(DRAWN_HARNESS_ICON_PX)}px`;
          for (const img of clone.querySelectorAll("img")) {
            img.width = DRAWN_HARNESS_ICON_PX;
            img.height = DRAWN_HARNESS_ICON_PX;
            img.alt = "";
            img.draggable = false;
          }
          chip.append(clone);
          item.append(chip);
        }
        stack.append(item);
      });
      avatars.append(stack);
    }

    const title = root.createElement("span");
    title.className = DRAWN_TITLE_CLASS;
    title.setAttribute("title", room.name);
    title.textContent = room.name;

    row.append(avatars, title);
    return { row, avatars };
  };

  /**
   * Where a list has no row of the group's own, places either a copy of `room.seat.source` or a
   * drawn group row inside a container of the extension's in the branch of the list's first member,
   * whose own row gives way to it (a mark). Switches cleanly in place between copied and drawn rows
   * as native group rows appear or disappear.
   */
  const drawSeat = (
    room: Room,
    scope: Element | null,
    mirrored: Set<HTMLElement>,
  ): Place | null => {
    if (!room.seat) return null;
    const { source, host } = room.seat;
    let seat = seats.get(room.key);
    let hadSeatFocus = false;
    if (seat && (seat.host !== host || !seat.mount.container.isConnected)) {
      hadSeatFocus = seat.place !== null && root.activeElement === seat.place.row;
      disposeSeat(seat);
      seat = undefined;
    }
    if (!seat) {
      const mount = api.dom.mount(host, "append");
      if (!mount) return null;
      mount.container.classList.add(SEAT_CLASS);
      seat = { key: room.key, host, source, mount, place: null, signature: "" };
      seats.set(room.key, seat);
      wireSeat(seat);
    }
    const replaceRow = (nextRow: HTMLElement, avatars: HTMLElement): void => {
      const hadFocus = hadSeatFocus || (seat.place !== null && root.activeElement === seat.place.row);
      hadSeatFocus = false;
      if (seat.place) seat.place.row.replaceWith(nextRow);
      else seat.mount.container.prepend(nextRow);
      seat.place = { item: seat.mount.container, row: nextRow, avatars };
      if (hadFocus) nextRow.focus({ preventScroll: true });
    };
    if (source) {
      mirrored.add(source);
      const signature = `copy:${mirrors.signature(source)}`;
      if (!seat.place || seat.source !== source || seat.signature !== signature) {
        const copy = mirrorOf(source);
        const avatars = avatarsOf(copy);
        if (!avatars) {
          disposeSeat(seat);
          return null;
        }
        // Web's keyboard and motion code skip the copy (`data-cxh-row-key`); a key reaches it.
        copy.setAttribute(GROUP_ROW_ATTRIBUTE, "");
        copy.setAttribute("tabindex", "0");
        if (hasNativeGroupExpand(source)) copy.removeAttribute("aria-expanded");
        replaceRow(copy, avatars);
        seat.source = source;
        seat.signature = signature;
      }
    } else {
      const templateClass = templateClassForDrawn(scope);
      const rememberedItems = groupAvatars.get(room.roomId);
      const rememberedSig = rememberedItems ? groupAvatarsSignature(rememberedItems) : null;
      const useRemembered =
        rememberedItems !== null &&
        rememberedItems.length > 0 &&
        rememberedSig !== null &&
        failedRememberedAvatars.get(room.key) !== rememberedSig;
      if (useRemembered) {
        const signature = `drawn:remembered:${templateClass}:${rememberedSig}`;
        if (!seat.place || seat.source !== null || seat.signature !== signature) {
          const onImageError = (): void => {
            if (disposed || api.signal.aborted) return;
            if (failedRememberedAvatars.get(room.key) === rememberedSig) return;
            failedRememberedAvatars.set(room.key, rememberedSig);
            schedule();
          };
          const { row, avatars } = buildDrawnRow(room, templateClass, {
            kind: "remembered",
            items: rememberedItems,
            onImageError,
          });
          replaceRow(row, avatars);
          seat.source = null;
          seat.signature = signature;
        }
      } else {
        const sources: AvatarSource[] = [];
        for (const member of room.members) {
          const found = memberAvatarSource(member.row);
          if (found) sources.push(found);
          if (sources.length >= MAX_STACKED_AVATARS) break;
        }
        const signature = `drawn:members:${templateClass}:${sources.map((item) => item.sig).join("|")}`;
        if (!seat.place || seat.source !== null || seat.signature !== signature) {
          const { row, avatars } = buildDrawnRow(room, templateClass, {
            kind: "members",
            sources,
          });
          replaceRow(row, avatars);
          seat.source = null;
          seat.signature = signature;
        }
      }
    }
    // Web may add elements of its own; the container stays last in the branch.
    if (host.lastElementChild !== seat.mount.container) host.append(seat.mount.container);
    return seat.place;
  };

  const render = (
    rooms: readonly Room[],
    hosted: readonly HostedSeat[],
    nativeGroups: readonly NativeGroupView[],
    nativeHiddenBranches: readonly HTMLElement[],
    nativeRecentMemberIds: ReadonlyMap<Element, ReadonlySet<string>>,
  ): void => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    const style = scope ? collapseStyle(scope) : "summary";
    const nextMarks = new Map<Element, Mark>();
    const live = new Set<string>();
    const liveNativeFooters = new Set<string>();
    const mirrored = new Set<HTMLElement>();
    for (const branch of nativeHiddenBranches) nextMarks.set(branch, "grouped");
    // Opening a member expands its group once; it can be collapsed again while the member is open.
    // It stays expanded after another Thread opens, so rows never move under the pointer.
    // A list that shows the open member does the same, each for itself.
    for (const room of rooms) {
      const openInGroup = room.open ?? room.openFormer;
      if (openInGroup === null) revealedFor.delete(room.key);
      else if (revealedFor.get(room.key) !== openInGroup) {
        revealedFor.set(room.key, openInGroup);
        if (!isExpanded(room.key)) revealed.add(room.key);
      }
      if (room.openFormer === null) formerRevealedFor.delete(room.key);
      else if (formerRevealedFor.get(room.key) !== room.openFormer) {
        formerRevealedFor.set(room.key, room.openFormer);
        if (!isFormerExpanded(room.key)) formerRevealed.add(room.key);
      }
    }
    for (const key of [...revealedFor.keys()])
      if (!rooms.some((room) => room.key === key)) revealedFor.delete(key);
    const activeNativeKeys = new Set(nativeGroups.map((group) => group.rowKey));
    for (const key of [...formerRevealedFor.keys()])
      if (!rooms.some((room) => room.key === key) && !activeNativeKeys.has(key))
        formerRevealedFor.delete(key);
    for (const room of rooms) {
      const previousFold = room.seat ? folds.get(room.key) : undefined;
      const focused =
        previousFold && root.activeElement !== null
          ? root.activeElement === previousFold.arrow
            ? "arrow"
            : previousFold.summaryMount?.container.contains(root.activeElement)
              ? "summary"
              : null
          : null;
      // Web's own row of the group, or the copied/drawn row the extension places in a folder.
      const place = room.own ?? drawSeat(room, scope, mirrored);
      if (!place) continue;
      let fold = folds.get(room.key);
      if (fold) {
        const rowChanged = fold.row !== place.row || fold.avatars !== place.avatars;
        const sameSeat =
          room.seat !== null && fold.item === place.item && fold.mount.container.isConnected;
        if (sameSeat && rowChanged) {
          // Keep the fold container and member wrappers intact when only the seat's row was
          // replaced, so handoff lines and path marks mounted inside them never drop out.
          const nextArrowMount = mountArrow(place.avatars, fold.arrow);
          if (nextArrowMount) {
            fold.arrowMount.dispose();
            fold.arrowMount = nextArrowMount;
            fold.row = place.row;
            fold.avatars = place.avatars;
          } else {
            disposeFold(fold);
            fold = undefined;
          }
        } else if (
          fold.item !== place.item ||
          rowChanged ||
          !fold.mount.container.isConnected ||
          !fold.arrowMount.container.isConnected
        ) {
          disposeFold(fold);
          fold = undefined;
        }
      }
      if (!fold) {
        const created = createFold(room, place);
        if (!created) continue;
        folds.set(room.key, (fold = created));
      }
      live.add(room.key);
      nextMarks.set(place.item, "group");
      nextMarks.set(place.avatars, "group-avatars");
      // Where the extension draws the row, it stands in the first member's branch, which shows
      // nothing else; the other members' branches are hidden.
      for (const member of room.members)
        nextMarks.set(member.branch, member.branch === room.seat?.host ? "group-host" : "grouped");
      for (const former of room.former) {
        if (former.ownTopBranch) nextMarks.set(former.ownTopBranch, "grouped");
      }
      const shown = isExpanded(room.key);
      setAttribute(fold.mount.container, "data-expanded", String(shown));
      const labels = groupFoldLabels(chineseLocale());
      const label = shown ? labels.collapse(room.total) : labels.expand(room.total);
      setAttribute(fold.arrow, "aria-expanded", String(shown));
      setAttribute(fold.arrow, "aria-label", label);
      setAttribute(fold.arrow, "title", label);
      if (room.seat && room.seat.source === null) {
        const rowTitle = labels.drawnRowTitle(room.name, room.total, shown);
        const rowLabel = labels.drawnRowLabel(room.name, room.total, shown);
        setAttribute(fold.row, "aria-expanded", String(shown));
        setAttribute(fold.row, "aria-label", rowLabel);
        setAttribute(fold.row, "title", rowTitle);
        const titleSpan = fold.row.querySelector<HTMLElement>(":scope > span[title]");
        if (titleSpan) {
          if (titleSpan.textContent !== room.name) titleSpan.textContent = room.name;
          setAttribute(titleSpan, "title", rowTitle);
        }
      }
      if (shown) renderMembers(fold, room, mirrored);
      else renderSummary(fold, room, style);
      if (focused === "arrow" && root.activeElement !== fold.arrow && fold.arrow.isConnected)
        fold.arrow.focus({ preventScroll: true });
      else if (focused === "summary") {
        const summary =
          fold.summaryMount?.container.querySelector<HTMLElement>(".cxh-group-summary");
        if (summary && root.activeElement !== summary && summary.isConnected)
          summary.focus({ preventScroll: true });
      }
      // Web may add elements of its own; the fold stays after the group's row, the arrow last in
      // its avatars.
      if (fold.item.lastElementChild !== fold.mount.container)
        fold.item.append(fold.mount.container);
      if (fold.avatars.lastElementChild !== fold.arrowMount.container)
        fold.avatars.append(fold.arrowMount.container);
    }
    for (const fold of [...folds.values()]) if (!live.has(fold.key)) disposeFold(fold);
    for (const seat of [...seats.values()]) if (!live.has(seat.key)) disposeSeat(seat);
    const failedNativeFooters = new Set<string>();
    // Rule 4: mount seat name badges on 0.48 expanded member rows (including nested seat rows)
    // that have no native `[data-role-badge]`, using `watchGroups` `displayName`.
    const liveSeatRows = new Set<HTMLElement>();
    if (enabled === true && groupsSnapshot && typeof groupsSnapshot.memberships === "object") {
      const seatNameOf = (roomId: string, threadId: string): string | null => {
        const entries = groupsSnapshot?.memberships?.[threadId];
        if (!Array.isArray(entries)) return null;
        for (const entry of entries) {
          if (
            entry &&
            typeof entry === "object" &&
            entry.roomId === roomId &&
            (entry.status === "active" || entry.status === "muted") &&
            typeof entry.displayName === "string"
          ) {
            const label = entry.displayName.trim();
            if (label) return label;
          }
        }
        return null;
      };
      for (const nativeGroup of nativeGroups) {
        if (
          nativeGroup.layout !== "thread-tree" ||
          !nativeGroup.expanded ||
          !nativeGroup.membersContainer ||
          !nativeGroup.membersContainer.isConnected
        )
          continue;
        for (const branch of nativeGroup.membersContainer.querySelectorAll<HTMLElement>(
          BRANCH_SELECTOR,
        )) {
          if (branch.closest(MOUNT_SELECTOR)) continue;
          const row = ownRowOfBranch(branch);
          if (!row || row.getAttribute("role") !== "treeitem") continue;
          const threadId = threadIdOfRow(row, branch);
          if (!threadId) continue;
          const label = seatNameOf(nativeGroup.roomId, threadId);
          if (!label) continue;
          const hasNativeRoleBadge = [...row.querySelectorAll("[data-role-badge]")].some(
            (badge) => !badge.closest(MOUNT_SELECTOR),
          );
          if (hasNativeRoleBadge) continue;
          const titleEl =
            [...row.querySelectorAll<HTMLElement>(TITLE_SELECTOR)].find(
              (el) => !el.closest(MOUNT_SELECTOR),
            ) ?? null;
          const parent = titleEl?.parentElement ?? null;
          if (!titleEl || !parent) continue;
          const roleAvatar =
            [...row.querySelectorAll<HTMLElement>(ROLE_AVATAR_SELECTOR)].find(
              (el) => !el.closest(MOUNT_SELECTOR),
            ) ?? null;
          const accent = roleAvatar?.style.getPropertyValue("--role-avatar-ring").trim() ?? "";
          let entry = seatBadges.get(row);
          if (
            entry &&
            (entry.parent !== parent ||
              entry.titleEl !== titleEl ||
              !entry.mount.container.isConnected)
          ) {
            entry.mount.dispose();
            seatBadges.delete(row);
            entry = undefined;
          }
          if (!entry) {
            const mount = api.dom.mount(parent, "prepend");
            if (!mount) continue;
            mount.container.classList.add(SEAT_BADGE_MOUNT_CLASS);
            if (mount.container.nextElementSibling !== titleEl) titleEl.before(mount.container);
            const badge = root.createElement("span");
            badge.className = SEAT_BADGE_CLASS;
            badge.setAttribute(SEAT_BADGE_ATTRIBUTE, "");
            badge.textContent = label;
            badge.setAttribute("title", label);
            if (accent) badge.style.setProperty("--role-accent", accent);
            mount.container.append(badge);
            entry = { row, parent, titleEl, mount, badge, label, accent };
            seatBadges.set(row, entry);
          } else {
            if (entry.label !== label) {
              entry.badge.textContent = label;
              entry.badge.setAttribute("title", label);
              entry.label = label;
            }
            if (entry.accent !== accent) {
              if (accent) entry.badge.style.setProperty("--role-accent", accent);
              else entry.badge.style.removeProperty("--role-accent");
              entry.accent = accent;
            }
            if (entry.mount.container.nextElementSibling !== titleEl)
              titleEl.before(entry.mount.container);
          }
          liveSeatRows.add(row);
        }
      }
    }
    for (const [row, entry] of [...seatBadges]) {
      if (!liveSeatRows.has(row)) {
        entry.mount.dispose();
        seatBadges.delete(row);
      }
    }
    for (const nativeGroup of nativeGroups) {
      const membersContainer = nativeGroup.membersContainer;
      if (
        nativeGroup.layout === "unknown" ||
        !nativeGroup.expanded ||
        !membersContainer ||
        !membersContainer.isConnected
      ) {
        formerRevealedFor.delete(nativeGroup.rowKey);
        continue;
      }
      const orphans =
        options.groupHandoffs?.orphanFormerOf(nativeGroup.list, nativeGroup.roomId) ?? [];
      if (orphans.length === 0) {
        formerRevealedFor.delete(nativeGroup.rowKey);
        continue;
      }
      let openFormer: string | null = null;
      for (const entry of orphans) {
        if (entry.drawn?.open) {
          openFormer = entry.threadId;
          break;
        }
        if (entry.native) {
          const row = ownRowOfBranch(entry.native);
          if (row && openInBranch(entry.native, row)) {
            openFormer = entry.threadId;
            break;
          }
        }
      }
      if (openFormer === null) {
        const handoffOpen = options.groupHandoffs?.openInFold(nativeGroup.rowKey);
        if (handoffOpen?.former) openFormer = handoffOpen.threadId;
      }
      if (openFormer === null) formerRevealedFor.delete(nativeGroup.rowKey);
      else if (formerRevealedFor.get(nativeGroup.rowKey) !== openFormer) {
        formerRevealedFor.set(nativeGroup.rowKey, openFormer);
        if (!isFormerExpanded(nativeGroup.rowKey)) formerRevealed.add(nativeGroup.rowKey);
      }
      let footer = nativeFooters.get(nativeGroup.rowKey);
      if (
        footer &&
        (footer.membersContainer !== membersContainer ||
          footer.layout !== nativeGroup.layout ||
          !footer.mount.container.isConnected)
      ) {
        disposeNativeFooter(footer);
        footer = undefined;
      }
      if (!footer) {
        const mount = api.dom.mount(membersContainer, "append");
        if (!mount) {
          failedNativeFooters.add(nativeGroup.rowKey);
          continue;
        }
        mount.container.classList.add("cxh-group-fold", NATIVE_FORMER_CLASS);
        mount.container.setAttribute(NATIVE_LAYOUT_ATTRIBUTE, nativeGroup.layout);
        footer = {
          key: nativeGroup.rowKey,
          roomId: nativeGroup.roomId,
          layout: nativeGroup.layout,
          membersContainer,
          mount,
          formerSection: null,
          formerWrappers: new Map(),
          formerNatives: new Map(),
        };
        wireNativeFooter(footer);
        nativeFooters.set(nativeGroup.rowKey, footer);
      }
      liveNativeFooters.add(nativeGroup.rowKey);
      renderNativeFooter(footer, nativeGroup, orphans, mirrored);
      if (membersContainer.lastElementChild !== footer.mount.container)
        membersContainer.append(footer.mount.container);
    }
    for (const footer of [...nativeFooters.values()])
      if (!liveNativeFooters.has(footer.key)) disposeNativeFooter(footer);
    // S6 Rule 1: mount collapsed in-row summary on codexhost native-expandable group rows
    // (`recent-group:`, `group:`, `pinned-group:`) in Detailed style when enabled.
    const liveNativeSummaries = new Set<string>();
    if (enabled === true && style === "summary" && nativeGroups.some((group) => !group.expanded)) {
      const { statuses: domStatuses, parents: domParents } = collectDomThreadInfo(scope);
      const countsByRoom = new Map<string, { total: number; running: number; waiting: number } | null>();
      for (const nativeGroup of nativeGroups) {
        if (nativeGroup.expanded || !nativeGroup.groupRow.isConnected) continue;
        let counts = countsByRoom.get(nativeGroup.roomId);
        if (counts === undefined) {
          counts = deriveNativeGroupCounts(nativeGroup.roomId, domStatuses, domParents);
          countsByRoom.set(nativeGroup.roomId, counts);
        }
        if (!counts) continue;
        const mounted = renderNativeSummary(nativeGroup, counts);
        if (mounted) liveNativeSummaries.add(mounted.key);
      }
    }
    for (const entry of [...nativeSummaries.values()]) {
      if (!liveNativeSummaries.has(entry.key)) disposeNativeSummary(entry);
    }
    const watched = new Set<Element>();
    for (const room of rooms) {
      const fold = folds.get(room.key);
      if (fold) watched.add(fold.row).add(fold.mount.container);
    }
    for (const footer of nativeFooters.values()) watched.add(footer.mount.container);
    for (const entry of nativeSummaries.values()) watched.add(entry.row);
    for (const element of resized) {
      if (watched.has(element)) continue;
      resizeObserver?.unobserve(element);
      resized.delete(element);
    }
    for (const element of watched) {
      if (resized.has(element)) continue;
      resizeObserver?.observe(element);
      resized.add(element);
    }
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    for (const room of rooms) {
      const fold = folds.get(room.key);
      if (fold) measure(fold);
    }
    for (const footer of nativeFooters.values()) measureNativeFooter(footer);
    for (const entry of nativeSummaries.values()) measureNativeSummary(entry);
    mirrors.release(mirrored);
    if (options.groupHandoffs) {
      const nextSlots = new Map<Element, Map<string, GroupHandoffSlot>>();
      const memberOrders = new Map<string, string[]>();
      const formerOrders = new Map<string, string[]>();
      for (const { list, key, roomId, threadId, kind } of hosted) {
        let byThread = nextSlots.get(list);
        if (!byThread) nextSlots.set(list, (byThread = new Map()));
        // Active member slots take precedence if a list somehow repeats a Thread id.
        if (kind === "former" && byThread.has(threadId)) continue;
        const fold = folds.get(key);
        const wrapper =
          fold && isExpanded(key)
            ? kind === "member"
              ? (fold.wrappers.get(threadId) ?? null)
              : isFormerExpanded(key)
                ? (fold.formerWrappers.get(threadId) ?? null)
                : null
            : null;
        if (fold && wrapper && wrapper.isConnected) {
          const orders = kind === "member" ? memberOrders : formerOrders;
          const map = kind === "member" ? fold.wrappers : fold.formerWrappers;
          let order = orders.get(key);
          if (!order) orders.set(key, (order = [...map.keys()]));
          const index = order.indexOf(threadId);
          const axis = fold.mount.container.style.getPropertyValue("--cxh-group-axis");
          const followed =
            kind === "member"
              ? index >= 0 && (index < order.length - 1 || fold.formerWrappers.size > 0)
              : index >= 0 && index < order.length - 1;
          byThread.set(threadId, {
            roomId,
            foldKey: key,
            kind,
            wrapper,
            foldContainer: fold.mount.container,
            followed,
            indent: indentOf(list),
            revision: `${wrapper.dataset.signature ?? ""}|${axis}|${followed ? "1" : "0"}`,
          });
        } else {
          byThread.set(threadId, {
            roomId,
            foldKey: key,
            kind,
            wrapper: null,
            foldContainer: null,
            followed: false,
            indent: null,
            revision: "",
          });
        }
      }
      options.groupHandoffs.publishSlots(nextSlots);
      const nextFoldingRooms = new Map<Element, Map<string, FoldingRoomState>>();
      for (const room of rooms) {
        const fold = folds.get(room.key);
        if (!fold) continue;
        let byRoom = nextFoldingRooms.get(room.list);
        if (!byRoom) nextFoldingRooms.set(room.list, (byRoom = new Map()));
        const expanded = isExpanded(room.key);
        const axis = fold.mount.container.style.getPropertyValue("--cxh-group-axis");
        const memberSigs = expanded
          ? [...fold.wrappers.entries()]
              .map(([id, wrapper]) => `${id}:${wrapper.dataset.signature ?? ""}`)
              .join(";")
          : "";
        byRoom.set(room.roomId, {
          roomId: room.roomId,
          foldKey: room.key,
          name: room.name,
          expanded,
          isRecent: room.own !== null,
          foldContainer: expanded ? fold.mount.container : null,
          indent: indentOf(room.list),
          memberWrappers: expanded ? new Map(fold.wrappers) : new Map(),
          revision: `${expanded ? "1" : "0"}|${axis}|${memberSigs}`,
        });
      }
      options.groupHandoffs.publishContext({
        hasWatchGroups,
        enabled: enabled === true,
        snapshot: groupsSnapshot,
        snapshotVersion,
        seatHistoryVersion,
        foldingRooms: nextFoldingRooms,
        nativeGroups,
        nativeRecentMemberIds,
        failedNativeFooters,
        rememberedRoomOf: (threadId) => seatHistory.roomOf(threadId),
      });
    }
  };

  const apply = (): void => {
    scheduled = false;
    rafId = undefined;
    if (disposed || api.signal.aborted) return;
    const planned = enabled === true ? plan() : null;
    render(
      planned?.rooms ?? [],
      planned?.hosted ?? [],
      planned?.nativeGroups ?? [],
      planned?.nativeHiddenBranches ?? [],
      planned?.nativeRecentMemberIds ?? new Map(),
    );
  };

  const schedule = (): void => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(apply);
    else queueMicrotask(apply);
  };

  /** Whether a change in Web's sidebar is Web's own, rather than the extension's. */
  const concerns = (mutation: MutationRecord): boolean => {
    const target =
      mutation.target.nodeType === 1 ? (mutation.target as Element) : mutation.target.parentElement;
    if (!target || target.closest(MOUNT_SELECTOR)) return false;
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
      return false;
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return !(
      mutation.type === "childList" &&
      nodes.every((node) => node.nodeType === 1 && (node as Element).matches(MOUNT_SELECTOR))
    );
  };

  // Web's sidebar, and only it, is watched (issue #6, sidebar-observer.ts): a reply streaming into
  // the conversation never wakes the extension. Before a sidebar is there, nothing folds; its coming
  // is a change of the sidebar.
  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [
      ROW_KEY_ATTRIBUTE,
      ROOM_ATTRIBUTE,
      FORMER_ROOM_ATTRIBUTE,
      FORMER_MEMBER_ATTRIBUTE,
      "data-group-prefix",
      "data-thread-branch",
      PINNED_ROW_ATTRIBUTE,
      STATUS_ATTRIBUTE,
      "title",
      "role",
      "aria-label",
      "aria-current",
      "aria-expanded",
      "data-group-expand",
      NATIVE_MEMBERS_ATTRIBUTE,
      NATIVE_MEMBER_ID_ATTRIBUTE,
      NATIVE_DELEGATED_ATTRIBUTE,
      NATIVE_THREAD_BRANCH_ATTRIBUTE,
      "hidden",
      "data-thread-parent",
      "data-thread-depth",
      "data-role-badge",
      "data-role-avatar",
      "data-group-status",
      "src",
    ],
    onMutations(mutations, attached) {
      if (!disposed && attached && mutations.some(concerns)) schedule();
    },
    onSidebarChange() {
      if (!disposed) schedule();
    },
  });

  // Watch `<html lang>` directly (non-subtree): a change of the page's language rewords the folds.
  const langObserver = new view.MutationObserver(() => {
    if (!disposed) schedule();
  });
  langObserver.observe(root.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
    subtree: false,
  });
  const stopClaims = options.claims?.subscribe(schedule);
  const stopOpens = options.groupHandoffs?.subscribeOpens(schedule);
  const stopOrphans = options.groupHandoffs?.subscribeOrphanFormer(schedule);
  let stopWatchTree: (() => void) | undefined;
  const watchTree = api.threads?.watchTree;
  if (typeof watchTree === "function") {
    try {
      stopWatchTree = watchTree((snapshot) => {
        if (disposed) return;
        treeSnapshot = snapshot;
        schedule();
      });
    } catch (error) {
      warn("codexhost could not watch the Thread tree", error);
    }
  }
  let stopWatchGroups: (() => void) | undefined;
  const watchGroups = api.threads?.watchGroups;
  if (typeof watchGroups === "function") {
    try {
      hasWatchGroups = true;
      stopWatchGroups = watchGroups((snapshot) => {
        if (disposed) return;
        groupsSnapshot = snapshot;
        snapshotVersion += 1;
        schedule();
      });
    } catch (error) {
      hasWatchGroups = false;
      warn("codexhost could not watch group chat memberships", error);
    }
  }
  // Rule 3: clicking the avatar stack on a native-expandable group row toggles `[data-group-expand]`
  // without opening the group chat; clicks on the group name or rest of the row stay codexhost's.
  const onNativeAvatarClick = (event: MouseEvent): void => {
    if (disposed || enabled !== true) return;
    if (closestElement(event.target, MOUNT_SELECTOR)) return;
    const row = closestElement(
      event.target,
      `[role="treeitem"][${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR})`,
    );
    if (!row || !row.closest(SIDEBAR_REGION_SELECTOR)) return;
    const expandButton = nativeExpandButtonOf(row);
    if (!expandButton) return;
    const avatars = avatarsOf(row);
    if (!avatars || !(event.target instanceof view.Node) || !avatars.contains(event.target)) return;
    const clickedButton = closestElement(event.target, "button");
    if (clickedButton && row.contains(clickedButton)) return;
    event.preventDefault();
    event.stopPropagation();
    expandButton.click();
  };
  root.addEventListener("click", onNativeAvatarClick, true);

  const onStorage = (event: StorageEvent): void => {
    if (disposed) return;
    const key = event.key;
    if (
      key !== null &&
      key !== GROUP_SEATS_KEY &&
      key !== GROUP_AVATARS_KEY &&
      key !== WEB_PREFERENCES_KEY
    )
      return;
    let changed = false;
    if ((key === null || key === GROUP_SEATS_KEY) && seatHistory.reload()) {
      seatHistoryVersion += 1;
      changed = true;
    }
    if ((key === null || key === GROUP_AVATARS_KEY) && groupAvatars.reload()) {
      failedRememberedAvatars.clear();
      changed = true;
    }
    if (key === null || key === WEB_PREFERENCES_KEY) changed = true;
    if (changed) schedule();
  };
  view.addEventListener("storage", onStorage);
  const setEnabled = (next: boolean): void => {
    if (disposed || next === enabled) return;
    enabled = next;
    schedule();
  };
  // The setting. codexhost reports what its settings form saves; the saved values are read once.
  let stopSettings: (() => void) | undefined;
  if (readsSettings && settings.get && settings.onChange) {
    // A save reported while the settings are still being read is newer than what they return.
    let saved = false;
    try {
      stopSettings = settings.onChange((values) => {
        saved = true;
        setEnabled(foldGroupMembersOf(values));
      });
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = settings.get;
    new Promise<Record<string, unknown>>((resolve) => resolve(read.call(settings))).then(
      (values) => {
        if (!saved) setEnabled(foldGroupMembersOf(values));
      },
      (error: unknown) => {
        warn("codexhost could not read the extension's settings", error);
        if (enabled === null) setEnabled(true);
      },
    );
  }
  schedule();

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stopClaims?.();
    stopOpens?.();
    stopOrphans?.();
    root.removeEventListener("click", onNativeAvatarClick, true);
    view.removeEventListener("storage", onStorage);
    try {
      stopWatchTree?.();
    } catch {
      // The host is unloading the extension and reclaims the subscription itself.
    }
    try {
      stopWatchGroups?.();
    } catch {
      // The host is unloading the extension and reclaims the subscription itself.
    }
    try {
      stopSettings?.();
    } catch {
      // The host is unloading the extension and reclaims the subscription itself.
    }
    sidebarObserver.stop();
    langObserver.disconnect();
    resizeObserver?.disconnect();
    resized.clear();
    if (rafId !== undefined) view.cancelAnimationFrame?.(rafId);
    mirrors.dispose();
    for (const fold of [...folds.values()]) disposeFold(fold);
    for (const seat of [...seats.values()]) disposeSeat(seat);
    for (const footer of [...nativeFooters.values()]) disposeNativeFooter(footer);
    for (const entry of [...nativeSummaries.values()]) disposeNativeSummary(entry);
    failedRememberedAvatars.clear();
    for (const entry of seatBadges.values()) entry.mount.dispose();
    seatBadges.clear();
    // After an abort, the host takes its marks away itself.
    if (!api.signal.aborted) for (const element of [...marks.keys()]) setMark(element, null);
    marks.clear();
    options.groupHandoffs?.publishSlots(new Map());
    options.groupHandoffs?.publishContext(EMPTY_GROUP_CONTEXT);
  };
  api.track(dispose);
  return dispose;
}
