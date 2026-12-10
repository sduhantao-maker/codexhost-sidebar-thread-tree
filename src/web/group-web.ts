import type { WebExtensionApi, WebExtensionMount } from "@codexhost/shared-contracts";
import {
  FORMER_MEMBER_ATTRIBUTE,
  FORMER_ROOM_ATTRIBUTE,
  GROUP_SEATS_KEY,
  MAX_REMEMBERED_SEATS,
  SEAT_REFRESH_INTERVAL_MS,
  createGroupSeatHistory,
  formerGroupOf,
} from "./group-seats.js";
import { layoutOffset, threadIdOfRow } from "./handoff-web.js";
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

export { GROUP_SEATS_KEY, MAX_REMEMBERED_SEATS, SEAT_REFRESH_INTERVAL_MS, formerGroupOf };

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
 * Project folders and custom sections list the members of a group one by one, each with the group's
 * name before its title, as codexhost draws a group's row in Recent, Group chats and Pinned only.
 * Where such a list (its Threads are `session:` rows at its top: no Pinned, no tree Web shows
 * through another project) holds members whose prefixes carry a group's id, and the page shows a row
 * of that group somewhere else, the extension draws a copy of that row where the list's first
 * member stands, and folds that list's members under it, as it does in Recent. Recent's row is the
 * one to copy when the page shows it, as it says when the group last had news; then Group chats',
 * then Pinned's. The copy stands in a container of the extension's in the first member's branch,
 * whose own row gives way to it (a mark), and is rebuilt whenever Web changes the row it copies; a
 * press, a secondary press or a key on it goes to Web's own row, so the group chat opens as it does
 * from there. Each list folds the members it lists and remembers the choice of its own, apart from
 * Recent's. Where the page shows no row of the group, or where the list already has one, nothing is
 * drawn.
 *
 * A member that a handoff group holds, codexhost's or another extension's (handoff-web.ts), stays
 * with its handoff where it is when matched only by name (before codexhost 0.34.0) or when it is
 * not the newest Thread of the chain. When the newest Thread of a handoff chain is a member whose
 * prefix carries the group's id (`data-group-room-id`, codexhost 0.34.0 and later) and the group
 * has its own row in the same list, the chain follows that member into the group instead: the
 * member folds normally, the group's summary counts only members, and when expanded the handoff
 * attaches its folded line and older Threads after that member's copy.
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
/** The extension's copy of a group's row: web.css paints it as it paints Web's. */
const GROUP_ROW_ATTRIBUTE = "data-cxh-group-row";
/** The container of such a copy, in the branch of a folder's first member. */
const SEAT_CLASS = "cxh-group-seat";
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
/**
 * What a group member's guide elbow turns into, in order: its agent icon, the agent icon mounted
 * for an expandable Role parent when Role avatars are hidden, its Role avatar, its fold button,
 * its Role label (when Role avatars are hidden on a standalone member), or its title.
 */
const MEMBER_ANCHOR_SELECTORS = [
  "[data-harness-id]",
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

/** A group member in Recent that can host a handoff chain whose newest Thread is that member. */
export interface GroupHandoffSlot {
  readonly roomId: string;
  /** The `.cxh-group-member` holding the member's copy while the group is expanded; null otherwise. */
  readonly wrapper: HTMLElement | null;
  /** The `.cxh-group-fold` carrying `--cxh-group-axis` while the group is expanded; null otherwise. */
  readonly foldContainer: HTMLElement | null;
  /** Whether another member follows this member in the expanded group. */
  readonly followed: boolean;
  /** The member's list indent (`calc(base + 24px)`), or null when padded on the wrapper instead. */
  readonly indent: string | null;
  /** Changes when the member's copy or the group's guide axis changes, so the handoff re-measures. */
  readonly revision: string;
}

/**
 * Coordinates group-hosted handoffs between `group-web.ts` and `handoff-web.ts`:
 * - `group-web.ts` publishes every `(list, threadId)` member matched by `data-group-room-id` in a
 *   list that also shows `recent-group:<roomId>` (while `foldGroupMembers` is on), together with
 *   its expanded `.cxh-group-member` wrapper once rendered.
 * - `handoff-web.ts` reads those slots to place chains whose newest Thread is such a member inside
 *   its group, and publishes which groups hold an open older Thread so `group-web.ts` expands them
 *   for the current window.
 */
export interface GroupHandoffBridge {
  slot(list: Element, threadId: string): GroupHandoffSlot | undefined;
  subscribeSlots(listener: () => void): () => void;
  openInRoom(roomId: string): string | null;
  subscribeOpens(listener: () => void): () => void;
  publishSlots(slots: ReadonlyMap<Element, ReadonlyMap<string, GroupHandoffSlot>>): void;
  publishOpens(openByRoom: ReadonlyMap<string, string>): void;
}

function sameSlot(a: GroupHandoffSlot | undefined, b: GroupHandoffSlot): boolean {
  return (
    a !== undefined &&
    a.roomId === b.roomId &&
    a.wrapper === b.wrapper &&
    a.foldContainer === b.foldContainer &&
    a.followed === b.followed &&
    a.indent === b.indent &&
    a.revision === b.revision
  );
}

/** Creates the small bridge wired in `index.ts` between `group-web.ts` and `handoff-web.ts`. */
export function createGroupHandoffBridge(): GroupHandoffBridge {
  let slots = new Map<Element, Map<string, GroupHandoffSlot>>();
  let opens = new Map<string, string>();
  const slotListeners = new Set<() => void>();
  const openListeners = new Set<() => void>();
  return {
    slot: (list, threadId) => slots.get(list)?.get(threadId),
    subscribeSlots(listener) {
      slotListeners.add(listener);
      return () => {
        slotListeners.delete(listener);
      };
    },
    openInRoom: (roomId) => opens.get(roomId) ?? null,
    subscribeOpens(listener) {
      openListeners.add(listener);
      return () => {
        openListeners.delete(listener);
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
        for (const [roomId, threadId] of next) {
          if (opens.get(roomId) !== threadId) {
            equal = false;
            break;
          }
        }
      }
      if (equal) return;
      opens = new Map(next);
      for (const listener of [...openListeners]) listener();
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

/** A top-level non-member Thread that used to hold a group's seat. */
interface FormerSeat {
  threadId: string;
  branch: HTMLElement;
  row: HTMLElement;
  /** Web's state mark on the row: "ongoing", "warning", "done", or none. */
  status: string | null;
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
   * Where the list has no row of the group's own: the row of Web's to copy, and the branch of the
   * list's first member, where the copy goes.
   */
  seat: { source: HTMLElement; host: HTMLElement } | null;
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

/** The extension's copy of a group's row in the first member's branch of a list. */
interface Seat {
  key: string;
  /** The first member's branch, which holds the container. */
  host: HTMLElement;
  /** The row of Web's it copies. */
  source: HTMLElement;
  mount: WebExtensionMount;
  /** The copy, with its avatars, as of the `source` change that made it; null before the first. */
  place: Place | null;
  signature: string;
}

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
  /** Container for the "N replaced sessions" line and its expanded copies; null when absent. */
  formerSection: HTMLElement | null;
}

/** What the "N replaced sessions" line counts of a group's former seats. */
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
    ? `${String(count)} 个换下的会话`
    : `${String(count)} replaced session${count === 1 ? "" : "s"}`;
}

/**
 * The line under a group's expanded members for Threads replaced from its seats, in the style of
 * `handedOffParts` in `src/handoff.ts`.
 */
export function formerSeatParts(
  fold: FormerSeatCounts & { expanded: boolean },
  chinese: boolean,
): FormerSeatPart[] {
  if (fold.expanded) return [{ text: chinese ? "收起换下的会话" : "Collapse replaced sessions" }];
  const parts: FormerSeatPart[] = [{ text: formerSeatCount(fold.count, chinese) }];
  if (fold.running > 0)
    parts.push({
      text: chinese ? `${String(fold.running)} 运行中` : `${String(fold.running)} running`,
      activity: "running",
    });
  if (fold.pending > 0)
    parts.push({
      text: chinese ? `${String(fold.pending)} 待处理` : `${String(fold.pending)} waiting`,
      activity: "pending",
    });
  if (fold.unread > 0)
    parts.push({
      text: chinese ? `${String(fold.unread)} 未读` : `${String(fold.unread)} unread`,
      activity: "unread",
    });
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
   * Assign top-level non-member Threads to the groups folding in this list. Excludes any
   * row currently carrying a group prefix, pinned rows, handoff-claimed Threads, nested branches,
   * and (in folders/sections) cross-project `linked:` rows.
   */
  const collectFormerSeats = (
    list: HTMLElement,
    rooms: ReadonlyMap<string, Room>,
    folderOnly: boolean,
    claimed: ReadonlySet<string>,
  ): void => {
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
      if (!threadId || claimed.has(threadId)) continue;
      const roomId = formerGroupOf(threadId, seatHistory, { row, rooms });
      const room = roomId ? rooms.get(roomId) : undefined;
      if (!room || room.members.some((member) => member.threadId === threadId)) continue;
      const status =
        row.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE) ?? null;
      room.former.push({ threadId, branch: child, row, status });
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
   * A member matched to its group by `data-group-room-id` in a list that shows the group's row, or
   * where the extension draws a copy of one; `key` is the fold's.
   */
  interface HostedMember {
    list: HTMLElement;
    key: string;
    roomId: string;
    threadId: string;
  }

  /** The lists whose top holds Thread branches with a group's prefix: where Web lists members. */
  const listsOfMembers = (scope: Element): HTMLElement[] => {
    const lists = new Set<HTMLElement>();
    for (const prefix of scope.querySelectorAll(PREFIX_SELECTOR)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const list = prefix.closest(ROW_SELECTOR)?.closest(BRANCH_SELECTOR)?.parentElement;
      if (list?.getAttribute("role") === "group" && !list.closest(BRANCH_SELECTOR)) lists.add(list);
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
   * What a group's fold in a project folder or custom section is known by: the folder or section
   * Web names on the element that holds the list, and the group.
   */
  const seatKey = (list: Element, roomId: string): string => {
    const holder = list.closest(`[${PROJECT_ATTRIBUTE}], [${SECTION_ATTRIBUTE}]`);
    const section = holder?.getAttribute(SECTION_ATTRIBUTE);
    const scope =
      section !== null && section !== undefined
        ? `section:${section}`
        : `group:${holder?.getAttribute(PROJECT_ATTRIBUTE) ?? ""}`;
    return JSON.stringify([scope, roomId]);
  };

  /**
   * The group chats whose members fold, in Recent under the group's row, and in a project folder
   * or custom section under a copy of one drawn where its first member stands, plus every member
   * matched by `data-group-room-id` in a list that shows its group's row or gets a copy; null when
   * the page is not built as the extension knows it, which leaves the whole sidebar as Web shows it.
   */
  const plan = (): { rooms: Room[]; idMembers: HostedMember[] } | null => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (!scope) return { rooms: [], idMembers: [] };
    // From codexhost 0.34.0 on, a member's prefix carries its group's id too; it is no group row.
    const groupRows = [
      ...scope.querySelectorAll<HTMLElement>(`[${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR})`),
    ].filter((row) => !row.closest(MOUNT_SELECTOR));
    const rowsOfRoom = new Map<string, HTMLElement[]>();
    /** The groups of every name the page shows. */
    const roomsNamed = new Map<string, Set<string>>();
    for (const row of groupRows) {
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row);
      // Every group row is a tree item with Web's row key, the group's id and its name.
      if (!roomId || name === null || row.getAttribute("role") !== "treeitem") return null;
      if (!row.getAttribute(ROW_KEY_ATTRIBUTE)) return null;
      let rows = rowsOfRoom.get(roomId);
      if (!rows) rowsOfRoom.set(roomId, (rows = []));
      rows.push(row);
      let named = roomsNamed.get(name);
      if (!named) roomsNamed.set(name, (named = new Set()));
      named.add(roomId);
    }
    recordObservedSeats(scope);
    const members = new Map<Element, Member[]>();
    const claimed = options.claims?.current() ?? new Set<string>();
    const rooms: Room[] = [];
    const idMembers: HostedMember[] = [];
    for (const row of groupRows) {
      if (!row.getAttribute(ROW_KEY_ATTRIBUTE)?.startsWith(RECENT_KEY)) continue;
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row) ?? "";
      const list = row.parentElement?.closest<HTMLElement>('[role="group"]');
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
      // Publish every id-matched member before filtering by claims so a newly enabled group fold
      // can take back a chain even when its newest member is the only member of the group.
      for (const member of own) {
        if (member.roomId === roomId)
          idMembers.push({ list, key: roomId, roomId, threadId: member.threadId });
      }
      // A member a handoff group holds stays with its handoff.
      const folding = own.filter((member) => !claimed.has(member.threadId));
      if (folding.length === 0) continue;
      // From codexhost 0.34.0 on, prefixes carry the group's id and Recent lists every member the
      // sidebar shows, while the group's row in Group chats or Pinned counts every member, the ones
      // codexhost hides from the sidebar too (BytePioneer-AI/codex-host#1641). The line then counts
      // the members Recent shows. Matched by name, Recent may not list them all: the group's row counts.
      const byId = own.some((member) => member.roomId !== null);
      rooms.push({
        key: roomId,
        roomId,
        name,
        list,
        own: { item, row, avatars },
        seat: null,
        members: folding,
        former: [],
        open:
          folding.find((member) => member.row.getAttribute("aria-current") === "page")?.threadId ??
          options.groupHandoffs?.openInRoom(roomId) ??
          null,
        openFormer: null,
        total: byId ? own.length : totalOf(rowsOfRoom.get(roomId) ?? [], own.length),
        running: own.filter((member) => member.status === "ongoing").length,
        waiting: own.filter((member) => member.status === "warning").length,
      });
    }
    // The lists of a project folder or custom section hold members and no row of their group's: the
    // extension draws a copy of a row the page shows elsewhere where the first member stands. Their
    // Threads are `session:` rows, which Recent's (`recent:`) are not; Pinned keeps its members,
    // and a tree Web shows through another project (`linked:`) stays as Web shows it.
    const pinnedMarked = scope.querySelector(PINNED_MARK_SELECTOR) !== null;
    for (const list of listsOfMembers(scope)) {
      if (members.has(list) || inPinned(list, pinnedMarked)) continue;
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
        if (rows.some((row) => row.parentElement?.closest('[role="group"]') === list)) continue;
        const source = sourceOf(rows);
        if (!source) continue;
        const key = seatKey(list, roomId);
        for (const member of own) idMembers.push({ list, key, roomId, threadId: member.threadId });
        // A member a handoff group holds stays with its handoff.
        const folding = own.filter((member) => !claimed.has(member.threadId));
        const [first] = folding;
        if (!first) continue;
        rooms.push({
          key,
          roomId,
          name: groupName(source) ?? "",
          list,
          own: null,
          seat: { source, host: first.branch },
          members: folding,
          former: [],
          open:
            folding.find((member) => member.row.getAttribute("aria-current") === "page")
              ?.threadId ??
            options.groupHandoffs?.openInRoom(roomId) ??
            null,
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
      collectFormerSeats(list, targets, !members.has(list), claimed);
    }
    return { rooms, idMembers };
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
        mirrored.add(former.branch);
        fold.formerNatives.set(former.threadId, former.branch);
        let wrapper = fold.formerWrappers.get(former.threadId);
        if (!wrapper) {
          wrapper = root.createElement("div");
          wrapper.className = "cxh-group-former-row";
          wrapper.dataset.thread = former.threadId;
        }
        const signature = `${mirrors.signature(former.branch)}:${indent ?? "pad"}`;
        if (wrapper.dataset.signature !== signature) {
          const copy = mirrorOf(former.branch);
          const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
          if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
          if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
          setAttribute(wrapper, "data-indent", indent ? null : "pad");
          wrapper.replaceChildren(copy);
          wrapper.dataset.signature = signature;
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
      const button = folds
        .get(key)
        ?.formerSection?.querySelector<HTMLElement>(".cxh-group-former-summary");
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
      const wrapper = closestElement(target, ".cxh-group-member, .cxh-group-former-row");
      const copy = wrapper?.firstElementChild ?? null;
      const threadId = wrapper?.dataset.thread ?? "";
      const native = wrapper
        ? wrapper.classList.contains("cxh-group-former-row")
          ? fold.formerNatives.get(threadId)
          : fold.natives.get(threadId)
        : undefined;
      return wrapper &&
        copy &&
        native &&
        container.contains(wrapper) &&
        copy.contains(target as Node)
        ? { wrapper, copy, native }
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
        const formerButton = formerFoldAt(event.target);
        if (!formerButton) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggleFormer(fold.key, formerButton);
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

  /** A fold for a group: its container after the group's row, and the arrow over its avatars. */
  const createFold = (room: Room, place: Place): Fold | null => {
    const mount = api.dom.mount(place.item, "append");
    const arrowMount = mount ? api.dom.mount(place.avatars, "append") : undefined;
    if (!mount || !arrowMount) {
      mount?.dispose();
      return null;
    }
    mount.container.classList.add("cxh-group-fold");
    arrowMount.container.classList.add("cxh-group-toggle-mount");
    const arrow = root.createElement("button");
    arrow.type = "button";
    arrow.className = "cxh-group-toggle";
    const chevron = root.createElement("span");
    chevron.className = "cxh-group-chevron";
    chevron.setAttribute("aria-hidden", "true");
    arrow.append(chevron);
    arrowMount.container.append(arrow);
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
   * Presses on the copy of a group's row go to Web's own row of the group, as presses on a member's
   * copy go to Web's row of the member: a press or one of its buttons is the same press on the
   * same place of Web's row, a secondary press opens Web's menu there, and Enter or Space opens the
   * group chat as Web's row does. The arrow and the summary line, which stop their own presses, never
   * get this far. Web's row handlers never see a press meant for the extension's elements.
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
        forwardPress(view, row, row, seat.source, placeOf(row, event.target));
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
        if (!event.repeat) forwardPress(view, row, row, seat.source, row);
      },
      { signal },
    );
  };

  /**
   * Where a list has no row of the group's own, a copy of the row `room.seat.source` in a container
   * of the extension's inside the branch of the list's first member, whose own row gives way to it
   * (a mark). The copy is rebuilt whenever Web changes the row it copies; null when it cannot be
   * drawn, which leaves the members as Web shows them.
   */
  const drawSeat = (room: Room, mirrored: Set<HTMLElement>): Place | null => {
    if (!room.seat) return null;
    const { source, host } = room.seat;
    let seat = seats.get(room.key);
    if (seat && (seat.host !== host || !seat.mount.container.isConnected)) {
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
    mirrored.add(source);
    const signature = mirrors.signature(source);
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
      if (seat.place) seat.place.row.replaceWith(copy);
      else seat.mount.container.prepend(copy);
      seat.place = { item: seat.mount.container, row: copy, avatars };
      seat.source = source;
      seat.signature = signature;
    }
    // Web may add elements of its own; the container stays last in the branch.
    if (host.lastElementChild !== seat.mount.container) host.append(seat.mount.container);
    return seat.place;
  };

  const render = (rooms: readonly Room[], idMembers: readonly HostedMember[]): void => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    const style = scope ? collapseStyle(scope) : "summary";
    const nextMarks = new Map<Element, Mark>();
    const live = new Set<string>();
    const mirrored = new Set<HTMLElement>();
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
    for (const key of [...formerRevealedFor.keys()])
      if (!rooms.some((room) => room.key === key)) formerRevealedFor.delete(key);
    for (const room of rooms) {
      // Web's own row of the group, or the copy the extension draws where a list has none.
      const place = room.own ?? drawSeat(room, mirrored);
      if (!place) continue;
      let fold = folds.get(room.key);
      if (
        fold &&
        (fold.item !== place.item ||
          fold.row !== place.row ||
          fold.avatars !== place.avatars ||
          !fold.mount.container.isConnected ||
          !fold.arrowMount.container.isConnected)
      ) {
        disposeFold(fold);
        fold = undefined;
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
      for (const former of room.former) nextMarks.set(former.branch, "grouped");
      const shown = isExpanded(room.key);
      setAttribute(fold.mount.container, "data-expanded", String(shown));
      const labels = groupFoldLabels(chineseLocale());
      const label = shown ? labels.collapse(room.total) : labels.expand(room.total);
      setAttribute(fold.arrow, "aria-expanded", String(shown));
      setAttribute(fold.arrow, "aria-label", label);
      setAttribute(fold.arrow, "title", label);
      if (shown) renderMembers(fold, room, mirrored);
      else renderSummary(fold, room, style);
      // Web may add elements of its own; the fold stays after the group's row, the arrow last in
      // its avatars.
      if (fold.item.lastElementChild !== fold.mount.container)
        fold.item.append(fold.mount.container);
      if (fold.avatars.lastElementChild !== fold.arrowMount.container)
        fold.avatars.append(fold.arrowMount.container);
      measure(fold);
    }
    for (const fold of [...folds.values()]) if (!live.has(fold.key)) disposeFold(fold);
    for (const seat of [...seats.values()]) if (!live.has(seat.key)) disposeSeat(seat);
    const watched = new Set<Element>();
    for (const room of rooms) {
      const fold = folds.get(room.key);
      if (fold) watched.add(fold.row).add(fold.mount.container);
    }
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
    mirrors.release(mirrored);
    if (options.groupHandoffs) {
      const nextSlots = new Map<Element, Map<string, GroupHandoffSlot>>();
      const orders = new Map<string, string[]>();
      for (const { list, key, roomId, threadId } of idMembers) {
        let byThread = nextSlots.get(list);
        if (!byThread) nextSlots.set(list, (byThread = new Map()));
        const fold = folds.get(key);
        const wrapper = fold && isExpanded(key) ? (fold.wrappers.get(threadId) ?? null) : null;
        if (fold && wrapper && wrapper.isConnected) {
          let order = orders.get(key);
          if (!order) orders.set(key, (order = [...fold.wrappers.keys()]));
          const index = order.indexOf(threadId);
          const axis = fold.mount.container.style.getPropertyValue("--cxh-group-axis");
          byThread.set(threadId, {
            roomId,
            wrapper,
            foldContainer: fold.mount.container,
            followed: index >= 0 && (index < order.length - 1 || fold.formerWrappers.size > 0),
            indent: indentOf(list),
            revision: `${wrapper.dataset.signature ?? ""}|${axis}|${fold.formerWrappers.size > 0 ? "1" : "0"}`,
          });
        } else {
          byThread.set(threadId, {
            roomId,
            wrapper: null,
            foldContainer: null,
            followed: false,
            indent: null,
            revision: "",
          });
        }
      }
      options.groupHandoffs.publishSlots(nextSlots);
    }
  };

  const apply = (): void => {
    scheduled = false;
    rafId = undefined;
    if (disposed || api.signal.aborted) return;
    const planned = enabled === true ? plan() : null;
    render(planned?.rooms ?? [], planned?.idMembers ?? []);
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
      "aria-current",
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
  const onStorage = (event: StorageEvent): void => {
    if (disposed || (event.key !== null && event.key !== GROUP_SEATS_KEY)) return;
    if (seatHistory.reload()) schedule();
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
    view.removeEventListener("storage", onStorage);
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
    // After an abort, the host takes its marks away itself.
    if (!api.signal.aborted) for (const element of [...marks.keys()]) setMark(element, null);
    marks.clear();
    options.groupHandoffs?.publishSlots(new Map());
  };
  api.track(dispose);
  return dispose;
}
