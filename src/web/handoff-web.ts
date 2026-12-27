import type {
  ThreadGroupsSnapshot,
  ThreadTreeSnapshot,
  WebExtensionApi,
  WebExtensionMount,
} from "@codexhost/shared-contracts";
import {
  EMPTY_MERGED_HANDOFFS,
  HANDED_OFF_SEPARATOR,
  handedOffLabel,
  handedOffParts,
  handoffChainKeyAmong,
  handoffChains,
  mergeHandoffs,
  sameHandoffs,
  type HandedOffCounts,
  type HandoffThreadInfo,
  type MergedHandoffSnapshot,
} from "../handoff.js";
import {
  applyThreadLinksSnapshot,
  subscribeThreadLinks,
  type ThreadLinksV1,
} from "../thread-links.js";
import {
  MIRROR_KEY_ATTRIBUTE,
  MOUNT_SELECTOR,
  closestElement,
  forwardMenu,
  forwardPress,
  mirrorOf,
  watchMirrors,
} from "./mirror.js";
import {
  PLACEHOLDER_ICON_ATTRIBUTE,
  alignBranchThreadIndent,
  drawThreadBranch,
  webTimeLabel,
} from "./drawn-row.js";
import { repaintsGuide } from "./path-web.js";
import {
  compareSeatOlder,
  parseGroupSeats,
  referencedSeatThreads,
  resolveFormerSeatForList,
  seatFoldKey,
  seatKeyOf,
  type SeatOlderEntry,
} from "./seat-history.js";
import { createSidebarObserver } from "./sidebar-observer.js";
import type {
  FoldingRoomState,
  GroupHandoffBridge,
  GroupHandoffOpen,
  GroupHandoffSlot,
  NativeGroupView,
  OrphanFormerEntry,
} from "./group-web.js";

export { webTimeLabel };

/**
 * Context handoffs in codexhost Web's sidebar.
 *
 * Web draws the delegation tree itself. This keeps Threads that continue one another after a
 * context handoff next to each other in each sidebar list, as on Desktop: where the topmost of
 * them stands, the Thread that received context most recently first, every one at its own level.
 * After the newest Thread's own row (and its children, while Web shows them), a line in the look
 * of Web's summary line says how many older Threads the chain has; they start folded, and a press
 * on the line shows them after it. Chains the user expands are remembered in this browser; opening
 * an older Thread, or a Thread in its tree, expands its chain for this window only.
 *
 * The newest Thread of a chain, its head, is the one that received context most recently: by a
 * handoff or, when the Thread that carried the work hands its progress back to an earlier one, by
 * that hand back (handoff.ts), which makes the earlier Thread the head again.
 *
 * A chain shows in the lists that show its newest Thread: the newest one Web lists, or that the
 * Thread tree describes well enough to draw. When Web lists that one nowhere, each list that shows
 * an older one shows the chain with the newest drawn. Every other list shows the chain's Threads
 * as Web does. Pinned, whose Threads Web lists in Recent too, shows a chain only where it lists
 * the newest Thread, at its place, whichever older Threads it lists above it. An older Thread that
 * Pinned does not list is a copy of Web's row of it when Web lists it in another list, else drawn;
 * the row of a pinned older one is in the fold, with the way to unpin it, which its copy acts on. A
 * pinned older Thread on its own, its newest Thread not pinned, stays as Web draws it in Pinned:
 * no newest Thread is drawn or copied there, and nothing is folded.
 *
 * Web's rows are never moved. When the first Thread's own row is the topmost, it stays where it
 * is and the others follow inside its branch; otherwise the topmost branch shows the whole group
 * instead of its own content. A Thread whose row Web shows elsewhere in the list is hidden there
 * and mirrored in the group: the mirror is rebuilt whenever Web changes the row, and a press, a
 * secondary press or a press on one of its buttons goes to Web's own row. A Thread Web lists in
 * another list only (a pinned one beyond "Show more" in Recent, say) is mirrored from that row, so
 * Web's buttons, the one that pins included, still act on it. A Thread Web lists nowhere gets a
 * row drawn after Web's rows from what codexhost's Thread tree says of it, with its own time and
 * without Web's row buttons, which act on Web's own rows, and which Web's extension interface has
 * no way to press in their stead; selecting it opens that Thread.
 *
 * The Threads the newest one continues stand behind it: web.css sets their own rows' titles in
 * Web's tertiary label color and fades their agent icons, or on a row without one, as a Role
 * Thread's, what shows in its place, except where one needs the user or is open. A mirror shows
 * that as Web's own row does; a drawn row is marked from the Thread tree's state and from the
 * Thread open in Web's main view.
 *
 * The handoffs come from `api.threads.watchTree`, which codexhost Web offers from 0.29.0 on;
 * before that, the extension leaves Web's sidebar as it is.
 */

const BRANCH_SELECTOR = "[data-thread-branch]";
const ROW_SELECTOR = "[data-row-key]";
const ICON_SELECTOR = "[data-harness-id]";
/**
 * What shows a row's agent where Web draws no agent icon, as on a Role Thread's row, in the order
 * to try: its icon button, its Role's round avatar, its group's prefix, its Role's label.
 */
const ICON_STAND_INS = [
  `[${PLACEHOLDER_ICON_ATTRIBUTE}]`,
  "[data-thread-icon-toggle]",
  "[data-role-avatar]",
  "[data-group-prefix]",
  "[data-role-badge]",
] as const;
/** Marks the stand-in of an older Thread's copy that fades as an agent icon would (web.css). */
const ICON_MARK_ATTRIBUTE = "data-cxh-icon";
/**
 * What Web sets before a title, where a summary line under the row starts: a group's name, a Role's
 * label, or a 0.48 seat name badge.
 */
const TITLE_PREFIXES = ["[data-group-prefix]", "[data-role-badge]", "[data-cxh-seat-badge]"] as const;
const TITLE_SELECTOR = "[data-session-title]";
const SUMMARY_SELECTOR = "[data-thread-summary]";
const PREFIX_ATTRIBUTE = "data-group-prefix";
const PREFIX_SELECTOR = `[${PREFIX_ATTRIBUTE}]`;
const MIRROR_PREFIX_ATTRIBUTE = "data-cxh-group-prefix";
/** On each row of a pinned Thread, in Pinned and in Recent alike. */
const PINNED_ROW_ATTRIBUTE = "data-thread-pinned";
/** Web's Pinned list, or what holds it; a codexhost that marks it marks it so. */
const PINNED_LIST_SELECTOR = '[data-sidebar-pinned="true"]';
const PINNED_MARK_SELECTOR = "[data-sidebar-pinned]";
const SIDEBAR_REGION_SELECTOR = '[data-cx-region="sidebar"]';
const GROUP_CLASS = "cxh-handoff";
const UNIT_CLASS = "cxh-handoff-unit";
const ADOPTED_CHILDREN_CLASS = "cxh-adopted-children";
const ADOPTED_CHILD_CLASS = "cxh-adopted-child";
/** The line under the newest Thread of a chain, and its button. */
const FOLD_CLASS = "cxh-handoff-fold";
const SUMMARY_CLASS = "cxh-handoff-summary";
/** On the line's button: the Thread the chain started from (or seat fold key). */
const FOLD_ATTRIBUTE = "data-handoff-fold";
/** On the own row of an older Thread's copy, which web.css sets behind. */
const HANDED_OFF_ATTRIBUTE = "data-cxh-handed-off";
/** On a mirrored child branch inside an expanded group member hidden in favor of a seat fold. */
const MIRROR_HIDDEN_ATTRIBUTE = "data-cxh-hidden";
/** On a mirrored child branch whose guide ends at its elbow after hidden siblings follow it. */
const MIRROR_GUIDE_END_ATTRIBUTE = "data-cxh-guide-end";
/** group-web.ts: on the element of a seat lifted beside its delegator, and its mark on Web's row. */
const RAISED_SEAT_ATTRIBUTE = "data-cxh-raised-seat";
const GROUPED_MARK_ATTRIBUTE = "data-cx-ext-sidebar-thread-tree-grouped";
/** Web's list indent property, extended on copies inside a group chat fold. */
const WORKSPACE_INDENT_PROPERTY = "--dsh-workspace-indent";
/** Web's row depth indent property, aligned when cross-level former seats join a seat fold. */
const THREAD_INDENT_PROPERTY = "--dsh-thread-indent";
/** Where a group chat fold places its vertical guide stem, set by `group-web.ts`. */
const GROUP_AXIS_PROPERTY = "--cxh-group-axis";
/** codexhost 0.47+ native expanded group member list attributes (`GroupSidebarMemberRows.tsx`). */
const NATIVE_MEMBERS_ATTRIBUTE = "data-group-members-of";
const NATIVE_MEMBER_ID_ATTRIBUTE = "data-group-member-id";
const NATIVE_DELEGATED_ATTRIBUTE = "data-group-delegated-thread-id";
const NATIVE_DELEGATED_GUIDE_ATTRIBUTE = "data-delegated-guide";
/** codexhost 0.48+ native group tree branch wrapper (`GroupThreadTreeBranch`). */
const NATIVE_THREAD_BRANCH_ATTRIBUTE = "data-group-thread-branch";
/** Row key prefix of the group rows codexhost 0.50 draws itself in Activity view. */
const ACTIVITY_GROUP_KEY = "activity-group:";
/** Aligns expanded former seats under a native role row with delegated rows (`8px + 48px = 56px`). */
const NATIVE_MEMBER_INDENT = "48px";
/**
 * On the container of a chain among the children of one parent (`child`) or inside a group chat
 * fold (`group`). path-web.ts finds the way to child chains by `child`.
 */
const LEVEL_ATTRIBUTE = "data-cxh-level";
/** On each unit of such a chain: the newest Thread's copy (`head`) or an older one's (`older`). */
const SIBLING_ATTRIBUTE = "data-cxh-sibling";
/** On such a container while it draws the parent's guide beside its line and copies. */
const GUIDES_ATTRIBUTE = "data-cxh-guides";
/** On such a container while its line runs on below the host's elbow. */
const LEAD_ATTRIBUTE = "data-cxh-lead";
/** On an older Thread's unit whose elbow ends the parent's guide. */
const GUIDE_END_ATTRIBUTE = "data-cxh-guide";
const GUIDE_SELECTOR = '[role="group"][data-thread-guide]';
/** Where the elbow leaves the stem above an icon's middle, as Web draws it. */
const ELBOW_LEAVES_PX = 5;
/** On a drawn row: the Thread tree says its Thread is running or waiting for the user. */
const DRAWN_STATE_ATTRIBUTE = "data-cxh-thread-status";
const ROW_GAP_PX = 2;
/** Web's sidebar agent icons (`SessionHarnessIcon`). */
const ICON_PX = 14;
const MAX_ANCESTRY = 64;
/** The chains the user expanded, by the Thread each started from, in this browser. */
export const WEB_HANDOFF_FOLDS_KEY = "codexhost.sidebar-thread-tree.web-handoff-folds.v1";
const MAX_REMEMBERED_FOLDS = 200;

type Mark = "hidden" | "anchor";

/** What the Thread tree says of a Thread that needs the user's attention. */
type BusyState = "running" | "waiting";

/**
 * The main view's open Thread, which codexhost Web offers from 0.29.0 on, as it does
 * `threads.watchTree`; the shared contracts leave it out.
 */
interface WebActiveSessionApi {
  session?: {
    getActive(): { readonly id: string } | null;
    onChange(listener: (session: { readonly id: string } | null) => void): () => void;
  };
}

interface Unit {
  threadId: string;
  /**
   * Web's branch of this Thread, in the list or else in another one; none when Web lists it
   * nowhere.
   */
  native: HTMLElement | null;
  /** An older Thread of the chain, set behind the newest one. */
  older: boolean;
  /** True when the former seat is absent from both the sidebar and `watchTree`. */
  placeholder?: boolean;
  /** Top-level Activity view descendant branches adopted under this drawn former-seat unit. */
  adoptedChildren?: readonly HTMLElement[];
}

/** The line under the newest Thread of a chain: what it counts, and the title it reads out. */
interface GroupFold extends HandedOffCounts {
  chainKey: string;
  expanded: boolean;
  title: string;
}

interface Group {
  key: string;
  host: HTMLElement;
  mode: "root" | "virtual";
  /**
   * At the top of a list, among the children of one parent, inside a plugin group chat fold, or
   * under a codexhost 0.47+ native group role row.
   */
  level: "top" | "child" | "group" | "native-member";
  /** For `native-member`: the last DOM node of this role row's block inside `[data-group-members-of]`. */
  anchor: HTMLElement | null;
  /** For `native-member`: the `[data-group-member-id]` role row this fold belongs to. */
  memberRow: HTMLElement | null;
  /** Among children or inside a group fold: draws the parent/group guide beside its line and copies. */
  guides: boolean;
  /** Among children or inside a group fold: another visible item follows the host, so the guide runs on. */
  followed: boolean;
  /** Inside a group fold: the `.cxh-group-fold` container carrying `--cxh-group-axis`. */
  foldContainer: HTMLElement | null;
  /** Inside a group fold: the member's list indent (`calc(base + 24px)`), or null for padding fallback. */
  indent: string | null;
  /** Target `--dsh-thread-indent` for older copies (aligns cross-level seat history with the host). */
  threadIndent: string | null;
  /** Strip `[data-group-prefix]` on mirrored copies (inside plugin folds and native groups). */
  stripGroupPrefix: boolean;
  /** True when rendered inside codexhost's Activity view (`ActivityViewList`). */
  isActivity: boolean;
  mount: WebExtensionMount;
  /** The rendered wrapper of each unit, by its Thread. */
  wrappers: Map<string, HTMLElement>;
  /** Native branches mirrored into `.cxh-adopted-child` elements, for press/menu forwarding. */
  adoptedNatives: Map<HTMLElement, HTMLElement>;
  /** The Threads shown in the group: the newest one in virtual mode, the older ones expanded. */
  units: Unit[];
  /** The line that folds the older Threads. */
  foldLine: HTMLElement | null;
  fold: GroupFold;
}

export interface WebHandoffOptions {
  root?: Document;
  now?: () => number;
  /**
   * Told the Threads the handoff groups hold whenever they change, so another part of the extension
   * leaves them to their handoff (group-web.ts).
   */
  onClaims?: (threadIds: ReadonlySet<string>) => void;
  /** Shared bridge for chains whose newest Thread is an active member or former seat of a folding group. */
  groupHandoffs?: GroupHandoffBridge;
}

/**
 * The Thread of a Web row key such as `recent:<id>`, `session:<id>`, `linked:<group.key>:<id>`
 * (where `<group.key>` may itself contain colons), or codexhost 0.48+'s group member rows
 * `recent-group:<roomId>:<id>`, `group:<roomId>:<id>`, `pinned-group:<roomId>:<id>`, and
 * 0.50's Activity view `activity-group:<roomId>:<id>`.
 */
export function threadIdOfRowKey(key: string | null): string | null {
  if (!key) return null;
  const colon = key.indexOf(":");
  if (colon <= 0) return null;
  const kind = key.slice(0, colon);
  if (
    kind === "workspace" ||
    kind === "section" ||
    kind === "host" ||
    kind === "overflow" ||
    kind === "search"
  ) {
    return null;
  }
  if (
    kind === "group" ||
    kind === "recent-group" ||
    kind === "pinned-group" ||
    kind === "activity-group"
  ) {
    const secondColon = key.indexOf(":", colon + 1);
    if (secondColon <= colon + 1) return null;
    const roomId = key.slice(colon + 1, secondColon);
    const tail = key.slice(secondColon + 1);
    if (
      !roomId.trim() ||
      !tail.trim() ||
      tail.startsWith("overflow-children:") ||
      tail.startsWith("member:") ||
      tail.startsWith("more:") ||
      tail.startsWith("delegated:")
    ) {
      return null;
    }
    return tail;
  }
  if (kind === "linked") {
    const lastColon = key.lastIndexOf(":");
    if (lastColon <= colon + 1) return null;
    const scope = key.slice(colon + 1, lastColon);
    if (!scope.trim() || scope === "overflow-children" || scope.endsWith(":overflow-children")) {
      return null;
    }
    const id = key.slice(lastColon + 1);
    return id.trim() ? id : null;
  }
  const id = key.slice(colon + 1);
  if (id.startsWith("overflow-children:")) return null;
  return id.trim() ? id : null;
}

/**
 * The Thread of a Web row or branch: prefers the branch's `data-thread-branch` (which always
 * carries the real Thread id, even when the row key is a multi-segment `linked:<group.key>:<id>`),
 * falling back to `threadIdOfRowKey` when `data-thread-branch` is absent or only a legacy `"true"`
 * marker. The row key itself is kept intact to distinguish display positions.
 */
export function threadIdOfRow(row: Element | null, branch?: Element | null): string | null {
  const key = row?.getAttribute("data-row-key") ?? row?.getAttribute(MIRROR_KEY_ATTRIBUTE) ?? null;
  const parsed = threadIdOfRowKey(key);
  if (key !== null && parsed === null) return null;
  const owner =
    branch ??
    (row
      ? (() => {
          const closest = row.closest(`[role="group"], ${BRANCH_SELECTOR}`);
          return closest?.hasAttribute("data-thread-branch") ? closest : null;
        })()
      : null);
  const branchId = owner?.getAttribute("data-thread-branch")?.trim() ?? "";
  if (branchId && branchId !== "true") return branchId;
  return parsed;
}

/**
 * Where `element`'s box sits as laid out, from its offsets: unlike its client rect, this leaves
 * out transforms, such as the ones Web glides moved rows with.
 */
export function layoutOffset(element: HTMLElement): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.offsetParent as HTMLElement | null
  ) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return { x, y };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The Threads of `handoffs` that are running or waiting, in a fixed order. */
function busyThreads(handoffs: MergedHandoffSnapshot): Map<string, BusyState> {
  const busy = new Map<string, BusyState>();
  for (const [threadId, status] of Object.entries(handoffs.statuses)) {
    if (status === "running" || status === "waiting") busy.set(threadId, status);
  }
  return busy;
}

function setAttribute(element: Element, name: string, value: string | null): void {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

export function activateWebHandoffs(
  api: WebExtensionApi,
  options: WebHandoffOptions = {},
): () => void {
  const threads = api.threads;
  if (!threads) return () => undefined;
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const now = options.now ?? Date.now;
  let disposed = false;
  let applyScheduled = false;
  let rafId: number | undefined;
  const groups = new Map<string, Group>();
  /** Rebuilds a mirror whenever Web changes the row it copies. */
  const mirrors = watchMirrors(view, () => {
    scheduleApply();
  });
  const marks = new Map<Element, Mark>();
  const resizeObserver =
    typeof view.ResizeObserver === "function"
      ? new view.ResizeObserver(() => {
          scheduleApply();
        })
      : null;
  const observedHosts = new Set<HTMLElement>();

  /** Web's branches whose guide ends at their elbow, as Web's last child's does. */
  const guideEnds = new Set<Element>();
  const setGuideEnds = (next: ReadonlySet<Element>): void => {
    for (const element of [...guideEnds]) {
      if (next.has(element)) continue;
      api.dom.unmark(element, "guide-end");
      guideEnds.delete(element);
    }
    for (const element of next) {
      if (guideEnds.has(element)) continue;
      api.dom.mark(element, "guide-end");
      guideEnds.add(element);
    }
  };
  /** Mirrored elements inside our own group folds hidden or ending a parent guide. */
  const mirrorHidden = new Set<Element>();
  const setMirrorHidden = (next: ReadonlySet<Element>): void => {
    for (const element of [...mirrorHidden]) {
      if (next.has(element)) continue;
      element.removeAttribute(MIRROR_HIDDEN_ATTRIBUTE);
      mirrorHidden.delete(element);
    }
    for (const element of next) {
      if (mirrorHidden.has(element)) continue;
      element.setAttribute(MIRROR_HIDDEN_ATTRIBUTE, "");
      mirrorHidden.add(element);
    }
  };
  const mirrorGuideEnds = new Set<Element>();
  const setMirrorGuideEnds = (next: ReadonlySet<Element>): void => {
    for (const element of [...mirrorGuideEnds]) {
      if (next.has(element)) continue;
      element.removeAttribute(MIRROR_GUIDE_END_ATTRIBUTE);
      mirrorGuideEnds.delete(element);
    }
    for (const element of next) {
      if (mirrorGuideEnds.has(element)) continue;
      element.setAttribute(MIRROR_GUIDE_END_ATTRIBUTE, "");
      mirrorGuideEnds.add(element);
    }
  };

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

  /** Latest Thread tree from codexhost. */
  let latestTree: ThreadTreeSnapshot | undefined;
  /** A Thread's parent in the latest Thread tree; none at the top level. */
  const parentOf = (threadId: string): string | undefined => {
    const parents: unknown = latestTree?.parents;
    if (!isRecord(parents) || !Object.hasOwn(parents, threadId)) return undefined;
    const parent = parents[threadId];
    return typeof parent === "string" && parent.trim() ? parent : undefined;
  };
  /**
   * Each Thread's children in the latest Thread tree that a tree shows: described, and not
   * archived. An archived or deleted Thread is left out with everything below it, as a summary
   * line leaves it out. Worked out again whenever codexhost sends a new tree.
   */
  let treeChildren: { tree: ThreadTreeSnapshot | undefined; of: Map<string, string[]> } | undefined;
  const treeChildrenOf = (threadId: string): readonly string[] => {
    let index = treeChildren;
    if (!index || index.tree !== latestTree) {
      const of = new Map<string, string[]>();
      const nodes: unknown = latestTree?.nodes;
      const parents: unknown = latestTree?.parents;
      if (isRecord(nodes) && isRecord(parents))
        for (const [childId, parentId] of Object.entries(parents)) {
          const node = Object.hasOwn(nodes, childId) ? nodes[childId] : undefined;
          if (typeof parentId !== "string" || !isRecord(node) || node.archived === true) continue;
          let siblings = of.get(parentId);
          if (!siblings) of.set(parentId, (siblings = []));
          siblings.push(childId);
        }
      index = treeChildren = { tree: latestTree, of };
    }
    return index.of.get(threadId) ?? [];
  };
  /**
   * How many Threads below `threadIds` wait for the user or run, as the Thread tree says: the
   * Threads below a folded chain's older ones, which Web shows nowhere while they are folded.
   */
  const busyBelow = (threadIds: readonly string[]): { pending: number; running: number } => {
    const counts = { pending: 0, running: 0 };
    const nodes: unknown = latestTree?.nodes;
    if (!isRecord(nodes)) return counts;
    const seen = new Set(threadIds);
    const queue = threadIds.flatMap(treeChildrenOf);
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (seen.has(next)) continue;
      seen.add(next);
      const node = nodes[next];
      const status = isRecord(node) ? node.status : undefined;
      if (status === "waiting") counts.pending += 1;
      else if (status === "running") counts.running += 1;
      queue.push(...treeChildrenOf(next));
    }
    return counts;
  };
  /** Latest validated external link snapshots from page events, keyed by provider ID. */
  const externalLinks = new Map<string, ThreadLinksV1>();
  /** Merged handoffs of the latest Thread tree and external links. */
  let handoffs: MergedHandoffSnapshot = EMPTY_MERGED_HANDOFFS;
  /** Their Threads that are running or waiting for the user. */
  let busy = new Map<string, BusyState>();
  /** The Thread open in Web's main view, when codexhost tells. */
  let activeThreadId: string | null = null;
  const local = (() => {
    try {
      return view.localStorage;
    } catch {
      return null;
    }
  })();
  /** The chains the user expanded, remembered in this browser. */
  const rememberedFolds = (() => {
    try {
      const saved: unknown = JSON.parse(local?.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "[]");
      if (Array.isArray(saved))
        return new Set(saved.filter((id): id is string => typeof id === "string" && id !== ""));
    } catch {
      // An unreadable entry starts every chain folded.
    }
    return new Set<string>();
  })();
  /**
   * The chains expanded only to show the open Thread, for this window: it is one of their older
   * Threads, or in the tree of one.
   */
  const revealedFolds = new Set<string>();
  /** The open Thread each chain was last expanded for, so the user can fold it again meanwhile. */
  const foldsRevealedFor = new Map<string, string>();
  /**
   * Seat folds auto-expanded in Activity view to reveal an active former session or its running
   * descendant, for this window only (never persisted and never leaking into Recent).
   */
  const activityRevealedFolds = new Set<string>();
  /** The active-item signature each Activity seat fold was last auto-expanded for. */
  const foldsRevealedForActivity = new Map<string, string>();
  const isFoldExpanded = (chainKey: string, isActivity = false): boolean =>
    rememberedFolds.has(chainKey) ||
    revealedFolds.has(chainKey) ||
    (isActivity && activityRevealedFolds.has(chainKey));
  const saveFolds = (): void => {
    try {
      local?.setItem(
        WEB_HANDOFF_FOLDS_KEY,
        JSON.stringify([...rememberedFolds].slice(-MAX_REMEMBERED_FOLDS)),
      );
    } catch {
      // A full or blocked storage keeps the choice for this window only.
    }
  };
  /** The Threads the handoff groups hold, as last told to `onClaims`. */
  let claimed: ReadonlySet<string> = new Set();
  const tellClaims = (next: ReadonlySet<string>): void => {
    if (next.size === claimed.size && [...next].every((threadId) => claimed.has(threadId))) return;
    claimed = next;
    options.onClaims?.(new Set(next));
  };

  const openThread = (threadId: string): void => {
    void api.navigate?.openThread(threadId).catch((error: unknown) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the Thread", error);
    });
  };

  /** A branch's own row, skipping rows inside nested child groups or extension mounts. */
  const ownRowOfBranch = (branch: Element): HTMLElement | null => {
    for (const row of branch.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      if (row.closest(`[role="group"], ${BRANCH_SELECTOR}`) === branch) return row;
    }
    return null;
  };

  /** A native or mirrored branch's own row, skipping rows inside nested child groups or handoffs. */
  const ownRowOfAnyBranch = (branch: Element): HTMLElement | null => {
    // group-web.ts's lifted seat holds its copied branch one level down.
    const lifted = branch.hasAttribute(RAISED_SEAT_ATTRIBUTE)
      ? branch.querySelector(`:scope > ${BRANCH_SELECTOR}`)
      : null;
    if (lifted) return ownRowOfAnyBranch(lifted);
    for (const row of branch.querySelectorAll<HTMLElement>(
      `${ROW_SELECTOR}, [${MIRROR_KEY_ATTRIBUTE}]`,
    )) {
      if (row.closest(`.${GROUP_CLASS}`)) continue;
      if (row.closest(`[role="group"], ${BRANCH_SELECTOR}`) === branch) return row;
    }
    return null;
  };

  /** The Thread of a branch of Web's: its `data-thread-branch` id, or its own row's key. */
  const threadOfBranch = (branch: Element): string | null =>
    threadIdOfRow(ownRowOfBranch(branch), branch);

  /** Sidebar rows Web shows: each top-level branch with its Thread, by list, in order. */
  const nativeBranches = (): Map<Element, { branch: HTMLElement; threadId: string }[]> => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root;
    const lists = new Map<Element, { branch: HTMLElement; threadId: string }[]>();
    for (const branch of scope.querySelectorAll<HTMLElement>(BRANCH_SELECTOR)) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      if (branch.closest(`[${NATIVE_THREAD_BRANCH_ATTRIBUTE}]`)) continue;
      const list = branch.parentElement;
      if (!list || list.closest(BRANCH_SELECTOR)) continue;
      const row = ownRowOfBranch(branch);
      const rowKey = row?.getAttribute("data-row-key") ?? "";
      if (
        rowKey.startsWith("group:") ||
        rowKey.startsWith("recent-group:") ||
        rowKey.startsWith("pinned-group:")
      )
        continue;
      const threadId = row ? threadIdOfRow(row, branch) : null;
      if (!row || !threadId) continue;
      let entries = lists.get(list);
      if (!entries) lists.set(list, (entries = []));
      entries.push({ branch, threadId });
    }
    return lists;
  };

  /**
   * Which of `lists` are Pinned: inside the list Web marks so; on a codexhost that marks no list,
   * each list whose rows are all a pinned Thread's.
   */
  const pinnedLists = (
    lists: ReadonlyMap<Element, readonly { branch: HTMLElement }[]>,
  ): Set<Element> => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root;
    const marked = scope.querySelector(PINNED_MARK_SELECTOR) !== null;
    const pinned = new Set<Element>();
    for (const [list, entries] of lists) {
      if (list.getAttribute("role") === "tree") continue;
      if (
        marked
          ? list.closest(PINNED_LIST_SELECTOR) !== null
          : entries.every(
              ({ branch }) =>
                branch.querySelector(ROW_SELECTOR)?.getAttribute(PINNED_ROW_ATTRIBUTE) === "true",
            )
      )
        pinned.add(list);
    }
    return pinned;
  };

  const chineseLocale = (): boolean =>
    /^zh\b/iu.test(root.documentElement.lang || view.navigator.language || "");

  /** A row for a Thread Web shows nowhere in the sidebar, in the look of Web's rows. */
  const drawnBranch = (
    threadId: string,
    info: HandoffThreadInfo,
    placeholder = false,
  ): HTMLElement | null =>
    drawThreadBranch(root, api, now(), chineseLocale(), threadId, info, { placeholder });

  const unitOf = (group: Group, wrapper: HTMLElement): Unit | undefined =>
    group.units.find((unit) => group.wrappers.get(unit.threadId) === wrapper);

  const groupOf = (container: HTMLElement): Group | undefined => {
    for (const group of groups.values()) if (group.mount.container === container) return group;
    return undefined;
  };

  /**
   * Folds or unfolds a chain's older Threads. What the user expands is remembered, a chain expanded
   * for the open Thread included once it is folded and expanded again by hand; what the user folds
   * is no longer expanded either way.
   */
  const toggleHandoff = (chainKey: string, container: HTMLElement): void => {
    if (disposed || api.signal.aborted) return;
    const focused =
      root.activeElement !== null &&
      container.contains(root.activeElement) &&
      closestElement(root.activeElement, `[${FOLD_ATTRIBUTE}]`) !== null;
    const group = groupOf(container);
    const isActivity = group?.isActivity === true;
    if (isFoldExpanded(chainKey, isActivity)) {
      rememberedFolds.delete(chainKey);
      revealedFolds.delete(chainKey);
      if (isActivity) activityRevealedFolds.delete(chainKey);
    } else {
      rememberedFolds.add(chainKey);
    }
    saveFolds();
    apply();
    if (focused) {
      const button = [...container.querySelectorAll<HTMLElement>(`[${FOLD_ATTRIBUTE}]`)].find(
        (element) => element.getAttribute(FOLD_ATTRIBUTE) === chainKey,
      );
      button?.focus({ preventScroll: true });
    }
  };

  const wire = (container: HTMLElement): void => {
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"]) {
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    }
    container.addEventListener(
      "click",
      (event) => {
        const fold = closestElement(event.target, `[${FOLD_ATTRIBUTE}]`);
        if (fold && container.contains(fold)) {
          event.preventDefault();
          event.stopPropagation();
          const chainKey = fold.getAttribute(FOLD_ATTRIBUTE);
          if (chainKey) toggleHandoff(chainKey, container);
          return;
        }
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : undefined;
        if (!wrapper || !unit) return;
        const adopted = closestElement(event.target, `.${ADOPTED_CHILD_CLASS}`);
        if (adopted && group && wrapper.contains(adopted)) {
          const nativeAdopted = group.adoptedNatives.get(adopted);
          if (nativeAdopted) {
            event.preventDefault();
            event.stopPropagation();
            forwardPress(
              view,
              adopted,
              adopted.firstElementChild,
              nativeAdopted,
              event.target as Element,
            );
            return;
          }
        }
        event.preventDefault();
        event.stopPropagation();
        if (!unit.native) {
          openThread(unit.threadId);
          return;
        }
        forwardPress(
          view,
          wrapper,
          wrapper.firstElementChild,
          unit.native,
          event.target as Element,
        );
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat) return;
        const fold = closestElement(event.target, `[${FOLD_ATTRIBUTE}]`);
        if (fold && container.contains(fold)) {
          event.preventDefault();
          event.stopPropagation();
          const chainKey = fold.getAttribute(FOLD_ATTRIBUTE);
          if (chainKey) toggleHandoff(chainKey, container);
          return;
        }
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : undefined;
        if (!wrapper || !unit || unit.native) return;
        if (closestElement(event.target, `.${ADOPTED_CHILD_CLASS}`)) return;
        event.preventDefault();
        event.stopPropagation();
        openThread(unit.threadId);
      },
      { signal },
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : undefined;
        if (!wrapper || !unit) return;
        const adopted = closestElement(event.target, `.${ADOPTED_CHILD_CLASS}`);
        if (adopted && group && wrapper.contains(adopted)) {
          const nativeAdopted = group.adoptedNatives.get(adopted);
          if (nativeAdopted) {
            event.preventDefault();
            event.stopPropagation();
            forwardMenu(
              view,
              adopted.firstElementChild,
              nativeAdopted,
              event.target as Element,
              event.clientX,
              event.clientY,
            );
            return;
          }
        }
        event.preventDefault();
        event.stopPropagation();
        if (!unit.native) return;
        forwardMenu(
          view,
          wrapper.firstElementChild,
          unit.native,
          event.target as Element,
          event.clientX,
          event.clientY,
        );
      },
      { signal },
    );
  };

  const disposeGroup = (key: string): void => {
    const group = groups.get(key);
    if (!group) return;
    groups.delete(key);
    if (group.level === "group") group.host.style.removeProperty("--cxh-stem-end");
    group.mount.dispose();
  };

  /** Whether an element takes up room on the page and is not hidden. */
  const shows = (element: HTMLElement): boolean =>
    element.offsetWidth > 0 &&
    element.offsetHeight > 0 &&
    view.getComputedStyle(element).visibility !== "hidden";

  /**
   * Web's agent icon of a row; on a row without one, as a Role Thread's, the first stand-in for it
   * that shows, in the order of ICON_STAND_INS; else none.
   */
  const agentIconOf = (row: Element): HTMLElement | null => {
    const icon = row.querySelector<HTMLElement>(ICON_SELECTOR);
    if (icon) return icon;
    for (const selector of ICON_STAND_INS)
      for (const candidate of row.querySelectorAll<HTMLElement>(selector))
        if (shows(candidate)) return candidate;
    return null;
  };

  /**
   * Where the words of a summary line under a row start, as Web lays its own out: those of the
   * row's own summary line while it shows one; else at what Web sets before the title, a group's
   * name or a Role's label, that shows; else at the title.
   */
  const summaryStartOf = (row: Element): number | null => {
    const summary = row.querySelector<HTMLElement>(SUMMARY_SELECTOR);
    if (summary && shows(summary)) {
      // Offsets here run left to right, as the sidebar does.
      const padding = Number.parseFloat(view.getComputedStyle(summary).paddingLeft);
      return layoutOffset(summary).x + (Number.isFinite(padding) ? padding : 0);
    }
    for (const selector of TITLE_PREFIXES)
      for (const prefix of row.querySelectorAll<HTMLElement>(selector))
        if (shows(prefix)) return layoutOffset(prefix).x;
    const title = row.querySelector<HTMLElement>(TITLE_SELECTOR);
    return title ? layoutOffset(title).x : null;
  };

  /**
   * On the copy of an older Thread's row without an agent icon, marks the stand-in that shows in
   * its place, so it fades as an agent icon does. A row with none of them fades no more than its
   * title: the state's mark and the time keep their look.
   */
  const markStandIns = (group: Group): void => {
    for (const wrapper of group.wrappers.values()) {
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (!row) continue;
      const standIn =
        row.hasAttribute(HANDED_OFF_ATTRIBUTE) && !row.querySelector(ICON_SELECTOR)
          ? agentIconOf(row)
          : null;
      for (const marked of row.querySelectorAll(`[${ICON_MARK_ATTRIBUTE}]`))
        if (marked !== standIn) marked.removeAttribute(ICON_MARK_ATTRIBUTE);
      if (standIn && !standIn.hasAttribute(ICON_MARK_ATTRIBUTE))
        standIn.setAttribute(ICON_MARK_ATTRIBUTE, "");
    }
  };

  /**
   * Starts the line where Web would start a summary line under the newest Thread's row (see
   * summaryStartOf), from the rows as laid out; it does not change their layout. Positions come
   * from layout offsets, which leave out the transforms Web glides moved rows with. Among
   * children, it also places the parent's guide beside the line and the copies: where Web's stem
   * of the parent runs and how wide its elbows are, as Web draws them for the host, else from the
   * icons; from where the host's elbow leaves the stem down to the first copy, or on to the next
   * child Web shows; and where each copy's elbow meets its icon. A row without an agent icon is
   * measured from its stand-in, else from the row itself.
   */
  const measure = (group: Group): void => {
    const container = group.mount.container;
    if (container.offsetHeight === 0) return;
    markStandIns(group);
    const iconOrRow = (row: HTMLElement): HTMLElement => agentIconOf(row) ?? row;
    const px = (value: number) => `${String(Math.round(value * 2) / 2)}px`;
    const set = (element: HTMLElement, name: string, value: string | null) => {
      if (value === null) element.style.removeProperty(name);
      else if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
    };
    const box = layoutOffset(container);
    if (group.level === "native-member") {
      const roleName = group.memberRow?.querySelector<HTMLElement>(":scope > span:nth-of-type(2)");
      if (roleName && shows(roleName))
        set(container, "--cxh-title-x", px(layoutOffset(roleName).x - box.x));
      setAttribute(container, GUIDES_ATTRIBUTE, null);
      setAttribute(container, LEAD_ATTRIBUTE, null);
      return;
    }
    const headRow =
      group.mode === "root"
        ? group.level === "group"
          ? (group.host.firstElementChild?.querySelector<HTMLElement>(`[${MIRROR_KEY_ATTRIBUTE}]`) ??
            null)
          : ownRowOfAnyBranch(group.host)
        : container.querySelector<HTMLElement>(`.${UNIT_CLASS} [${MIRROR_KEY_ATTRIBUTE}]`);
    const start = headRow ? summaryStartOf(headRow) : null;
    if (start !== null) set(container, "--cxh-title-x", px(start - box.x));
    const headIcon = headRow ? iconOrRow(headRow) : null;
    const iconMiddle = (icon: HTMLElement) =>
      layoutOffset(icon).y + (icon.offsetHeight || ICON_PX) / 2;
    const olderUnits = [...container.children].filter(
      (child): child is HTMLElement =>
        child instanceof view.HTMLElement && child.getAttribute(SIBLING_ATTRIBUTE) === "older",
    );
    if (group.level === "group") {
      const axis = Number.parseFloat(
        group.foldContainer?.style.getPropertyValue(GROUP_AXIS_PROPERTY) ?? "",
      );
      setAttribute(container, LEAD_ATTRIBUTE, null);
      if (!group.guides || !headRow || !headIcon || !Number.isFinite(axis)) {
        setAttribute(container, GUIDES_ATTRIBUTE, null);
        set(group.host, "--cxh-stem-end", null);
        return;
      }
      setAttribute(container, GUIDES_ATTRIBUTE, "");
      const guideX = layoutOffset(group.host).x + axis - box.x;
      set(container, "--cxh-guide-x", px(guideX));
      let lastEnd: number | null = null;
      olderUnits.forEach((unit, index) => {
        const row = unit.querySelector<HTMLElement>(`[${MIRROR_KEY_ATTRIBUTE}]`);
        const last = index === olderUnits.length - 1 && !group.followed;
        if (row) {
          const unitIcon = iconOrRow(row);
          const midY = iconMiddle(unitIcon);
          set(unit, "--cxh-icon-cy", px(midY - layoutOffset(unit).y));
          set(unit, "--cxh-elbow-w", px(Math.max(4, layoutOffset(unitIcon).x - box.x - guideX - 3)));
          if (last) lastEnd = midY - layoutOffset(group.host).y - 8;
        }
        setAttribute(unit, GUIDE_END_ATTRIBUTE, last ? "end" : null);
      });
      // A middle member's `.cxh-group-member::before` already draws one unbroken stem straight
      // through its elbow to the next member. For the last member while expanded, extend that same
      // single stem to the top of the last older copy's 8px elbow.
      set(group.host, "--cxh-stem-end", lastEnd !== null ? px(Math.max(0, lastEnd)) : null);
      return;
    }
    setAttribute(container, GUIDES_ATTRIBUTE, group.level === "child" && group.guides ? "" : null);
    if (group.level !== "child" || !group.guides || !headRow || !headIcon) {
      setAttribute(container, LEAD_ATTRIBUTE, null);
      return;
    }
    const drawn = view.getComputedStyle(group.host, "::before");
    let guideX = Number.parseFloat(drawn.getPropertyValue("left"));
    let elbow = Number.parseFloat(drawn.getPropertyValue("width"));
    if (Number.isFinite(guideX)) guideX += layoutOffset(group.host).x - box.x;
    if (!Number.isFinite(guideX) || !Number.isFinite(elbow) || elbow <= 0) {
      // Web's stem runs down from the middle of the parent's icon; its elbow ends 6px before a
      // child's icon. A whole row tells neither, so this needs the icons or their stand-ins.
      const parentRow = group.host.parentElement?.parentElement?.querySelector(
        `${ROW_SELECTOR}, [${MIRROR_KEY_ATTRIBUTE}]`,
      );
      const parentIcon = parentRow ? agentIconOf(parentRow) : null;
      const ownIcon = agentIconOf(headRow);
      if (!parentIcon || !ownIcon) return;
      guideX =
        layoutOffset(parentIcon).x + (parentIcon.offsetWidth || ICON_PX) / 2 + 0.5 - box.x;
      elbow = layoutOffset(ownIcon).x - box.x - guideX - 6;
    }
    set(container, "--cxh-guide-x", px(guideX));
    set(container, "--cxh-elbow-w", px(Math.max(4, elbow)));
    const leadTop = iconMiddle(headIcon) - box.y - ELBOW_LEAVES_PX;
    const first = olderUnits[0];
    const leadEnd = first
      ? layoutOffset(first).y - box.y
      : group.followed
        ? container.offsetHeight + ROW_GAP_PX
        : null;
    setAttribute(container, LEAD_ATTRIBUTE, leadEnd === null ? null : "");
    set(container, "--cxh-lead-top", leadEnd === null ? null : px(leadTop));
    set(container, "--cxh-lead-h", leadEnd === null ? null : px(leadEnd - leadTop));
    olderUnits.forEach((unit, index) => {
      const row = unit.querySelector<HTMLElement>(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (row) set(unit, "--cxh-icon-cy", px(iconMiddle(iconOrRow(row)) - layoutOffset(unit).y));
      const last = index === olderUnits.length - 1 && !group.followed;
      setAttribute(unit, GUIDE_END_ATTRIBUTE, last ? "end" : null);
    });
  };

  const listIds = new WeakMap<Element, string>();
  let nextListId = 0;
  const listKey = (list: Element): string => {
    let id = listIds.get(list);
    if (id === undefined) listIds.set(list, (id = String((nextListId += 1))));
    return id;
  };

  /** The line under the newest Thread, which folds or unfolds the chain's older Threads. */
  const renderFold = (group: Group): HTMLElement => {
    const { fold } = group;
    const chinese = chineseLocale();
    let line = group.foldLine;
    if (!line) {
      line = root.createElement("div");
      line.className = FOLD_CLASS;
      const button = root.createElement("button");
      button.type = "button";
      button.className = SUMMARY_CLASS;
      line.append(button);
      group.foldLine = line;
    }
    const signature = JSON.stringify([chinese, fold]);
    const button = line.firstElementChild;
    if (line.dataset.signature !== signature && button) {
      button.setAttribute(FOLD_ATTRIBUTE, fold.chainKey);
      button.setAttribute("aria-expanded", String(fold.expanded));
      button.setAttribute("aria-label", handedOffLabel(fold.title, fold, chinese));
      // As Web's summary line, a count that needs the user is colored with what leads it; the
      // word that leads the Threads below keeps the line's color, so only their counts take one.
      button.replaceChildren(
        ...handedOffParts(fold, chinese).flatMap((part, index): Node[] => {
          const before = `${index > 0 ? HANDED_OFF_SEPARATOR : ""}${part.lead ?? ""}`;
          if (!part.activity) return [root.createTextNode(`${before}${part.text}`)];
          const span = root.createElement("span");
          span.setAttribute("data-cxh-activity", part.activity);
          span.textContent = part.lead ? part.text : `${before}${part.text}`;
          return part.lead ? [root.createTextNode(before), span] : [span];
        }),
      );
      line.dataset.signature = signature;
    }
    return line;
  };

  const renderUnits = (
    group: Group,
    info: (threadId: string) => HandoffThreadInfo | undefined,
    mirrored: Set<HTMLElement>,
  ): void => {
    const container = group.mount.container;
    const wrappers: HTMLElement[] = [];
    const next = new Map<string, HTMLElement>();
    group.adoptedNatives = new Map();
    group.units.forEach((unit) => {
      let wrapper = group.wrappers.get(unit.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = UNIT_CLASS;
      }
      let signature: string;
      const indentTag = group.threadIndent ?? "";
      if (unit.native) {
        mirrored.add(unit.native);
        signature = `mirror:${mirrors.signature(unit.native)}:${indentTag}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "1") {
          const copy = mirrorOf(unit.native);
          if (group.level === "group" || group.level === "native-member" || group.stripGroupPrefix) {
            const copyRow = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
            for (const prefix of copyRow?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
              prefix.removeAttribute(PREFIX_ATTRIBUTE);
              prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
            }
          }
          alignBranchThreadIndent(copy, group.threadIndent);
          wrapper.replaceChildren(copy);
          wrapper.dataset.native = "1";
        }
      } else if (unit.placeholder) {
        signature = `placeholder:${chineseLocale() ? "zh" : "en"}:${indentTag}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "0") {
          const drawn = drawnBranch(unit.threadId, {}, true);
          if (drawn) alignBranchThreadIndent(drawn, group.threadIndent);
          wrapper.replaceChildren(...(drawn ? [drawn] : []));
          wrapper.dataset.native = "0";
        }
        const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        if (row) {
          const open = unit.threadId === activeThreadId;
          setAttribute(row, "aria-selected", String(open));
          setAttribute(row, "aria-current", open ? "page" : null);
          setAttribute(row, DRAWN_STATE_ATTRIBUTE, null);
        }
      } else {
        const described = info(unit.threadId) ?? {};
        const adopted = unit.adoptedChildren ?? [];
        for (const childBranch of adopted) mirrored.add(childBranch);
        const adoptedSig = adopted.map((childBranch) => mirrors.signature(childBranch)).join("|");
        signature = `drawn:${JSON.stringify(described)}:${chineseLocale() ? "zh" : "en"}:${String(
          Math.floor(now() / 60_000),
        )}:${indentTag}:${adoptedSig}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "0") {
          const drawn = drawnBranch(unit.threadId, described);
          if (drawn) alignBranchThreadIndent(drawn, group.threadIndent);
          const nodes: HTMLElement[] = drawn ? [drawn] : [];
          if (adopted.length > 0) {
            const childrenWrap = root.createElement("div");
            childrenWrap.className = ADOPTED_CHILDREN_CLASS;
            childrenWrap.setAttribute("role", "group");
            for (const childBranch of adopted) {
              const childWrap = root.createElement("div");
              childWrap.className = ADOPTED_CHILD_CLASS;
              const copy = mirrorOf(childBranch);
              const copyRow = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
              for (const prefix of copyRow?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
                prefix.removeAttribute(PREFIX_ATTRIBUTE);
                prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
              }
              childWrap.append(copy);
              childrenWrap.append(childWrap);
            }
            nodes.push(childrenWrap);
          }
          wrapper.replaceChildren(...nodes);
          wrapper.dataset.native = "0";
        }
        if (adopted.length > 0) {
          const childWraps = wrapper.querySelectorAll<HTMLElement>(
            `:scope > .${ADOPTED_CHILDREN_CLASS} > .${ADOPTED_CHILD_CLASS}`,
          );
          adopted.forEach((childBranch, idx) => {
            const childWrap = childWraps[idx];
            if (childWrap) group.adoptedNatives.set(childWrap, childBranch);
          });
        }
        // Open, running or waiting, as Web would mark the row if it showed one.
        const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        if (row) {
          const open = unit.threadId === activeThreadId;
          setAttribute(row, "aria-selected", String(open));
          setAttribute(row, "aria-current", open ? "page" : null);
          setAttribute(row, DRAWN_STATE_ATTRIBUTE, busyStateOf(unit.threadId) ?? null);
        }
      }
      wrapper.dataset.signature = signature;
      // Inside a group chat fold or native role row, indent older copies to match the group level.
      if (group.level === "group" || group.level === "native-member") {
        const branch = wrapper.firstElementChild;
        if (branch instanceof view.HTMLElement) {
          if (group.indent) branch.style.setProperty(WORKSPACE_INDENT_PROPERTY, group.indent);
          else branch.style.removeProperty(WORKSPACE_INDENT_PROPERTY);
        }
      }
      // The copy's own row of an older Thread stands behind; the rows of its tree do not.
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (row) setAttribute(row, HANDED_OFF_ATTRIBUTE, unit.older ? "" : null);
      setAttribute(
        wrapper,
        SIBLING_ATTRIBUTE,
        group.level === "child" || group.level === "group" ? (unit.older ? "older" : "head") : null,
      );
      wrappers.push(wrapper);
      next.set(unit.threadId, wrapper);
    });
    group.wrappers = next;
    const line = renderFold(group);
    // The newest Thread's own row first, its copy in virtual mode; then the line.
    const [head, ...rest] = wrappers;
    const children: HTMLElement[] =
      group.mode === "virtual" && head ? [head, line, ...rest] : [line, ...wrappers];
    const current = [...container.children];
    if (
      current.length !== children.length ||
      children.some((child, index) => current[index] !== child)
    )
      container.replaceChildren(...children);
    const gap = `${String(ROW_GAP_PX)}px`;
    if (container.style.getPropertyValue("--cxh-gap") !== gap)
      container.style.setProperty("--cxh-gap", gap);
  };

  /** Live running/waiting state from merged handoffs or `latestTree.nodes`. */
  const busyStateOf = (threadId: string): BusyState | undefined => {
    const fromHandoffs = busy.get(threadId);
    if (fromHandoffs) return fromHandoffs;
    const nodes: unknown = latestTree?.nodes;
    const node = isRecord(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : undefined;
    const status = isRecord(node) ? node.status : undefined;
    return status === "running" || status === "waiting" ? status : undefined;
  };

  /**
   * What a Thread's row says that needs the user: running or waiting, as the Thread tree says, or as
   * Web marks its own row, which also says when it is unread.
   */
  const stateOf = (
    threadId: string,
    native: HTMLElement | null,
  ): "running" | "pending" | "unread" | null => {
    const state = busyStateOf(threadId);
    if (state === "running") return "running";
    if (state === "waiting") return "pending";
    const status = native
      ?.querySelector(ROW_SELECTOR)
      ?.querySelector("[data-session-status]")
      ?.getAttribute("data-session-status");
    if (status === "ongoing") return "running";
    if (status === "warning") return "pending";
    return status === "done" ? "unread" : null;
  };

  /** Extracts display metadata (never live `status`) from a `watchTree` node or `watchGroups.threads` summary. */
  const readNodeInfo = (node: unknown): HandoffThreadInfo | undefined => {
    if (!isRecord(node)) return undefined;
    const result: HandoffThreadInfo = {};
    if (typeof node.title === "string" && node.title.trim().length > 0) result.title = node.title;
    if (typeof node.harnessId === "string" && node.harnessId.trim().length > 0)
      result.agent = node.harnessId;
    if (
      typeof node.updatedAtMs === "number" &&
      Number.isFinite(node.updatedAtMs) &&
      node.updatedAtMs >= 0
    )
      result.updatedAt = node.updatedAtMs;
    if (node.archived === true) result.archived = true;
    return result;
  };

  const groupThreadSummaryOf = (
    snapshot: ThreadGroupsSnapshot | null | undefined,
    threadId: string,
  ): Record<string, unknown> | undefined => {
    const groupThreads: unknown = snapshot?.threads;
    if (!isRecord(groupThreads) || !Object.hasOwn(groupThreads, threadId)) return undefined;
    const summary = groupThreads[threadId];
    return isRecord(summary) ? summary : undefined;
  };

  /**
   * Thread metadata for seat-history rows in strict priority order:
   * merged handoffs (`watchTree` / external links) > `watchTree.nodes` > `watchGroups.threads`.
   * Live `status` is never read from `watchGroups.threads`.
   */
  const treeNodeInfo = (
    threadId: string,
    groupSnapshot?: ThreadGroupsSnapshot | null,
  ): HandoffThreadInfo | undefined => {
    if (Object.hasOwn(handoffs.threads, threadId)) return handoffs.threads[threadId];
    const nodes: unknown = latestTree?.nodes;
    if (isRecord(nodes) && Object.hasOwn(nodes, threadId) && isRecord(nodes[threadId])) {
      return readNodeInfo(nodes[threadId]);
    }
    return readNodeInfo(groupThreadSummaryOf(groupSnapshot, threadId));
  };

  /** Activity timestamp: `watchTree.nodes` > merged handoffs > `watchGroups.threads` (when absent from `watchTree`). */
  const updatedAtOf = (
    threadId: string,
    groupSnapshot?: ThreadGroupsSnapshot | null,
  ): number | undefined => {
    const nodes: unknown = latestTree?.nodes;
    const hasTreeNode =
      isRecord(nodes) && Object.hasOwn(nodes, threadId) && isRecord(nodes[threadId]);
    if (hasTreeNode) {
      const node = nodes[threadId] as Record<string, unknown>;
      if (typeof node.updatedAtMs === "number" && Number.isFinite(node.updatedAtMs))
        return node.updatedAtMs;
    }
    const fromHandoffs = Object.hasOwn(handoffs.threads, threadId)
      ? handoffs.threads[threadId]?.updatedAt
      : undefined;
    if (typeof fromHandoffs === "number" && Number.isFinite(fromHandoffs)) return fromHandoffs;
    if (hasTreeNode) return undefined;
    const summary = groupThreadSummaryOf(groupSnapshot, threadId);
    return summary &&
      typeof summary.updatedAtMs === "number" &&
      Number.isFinite(summary.updatedAtMs) &&
      summary.updatedAtMs >= 0
      ? summary.updatedAtMs
      : undefined;
  };

  /** A Thread's title as its row shows it, or as the Thread tree says. */
  const titleOf = (
    threadId: string,
    native: HTMLElement | null,
    info: (id: string) => HandoffThreadInfo | undefined,
  ): string => {
    const described = info(threadId);
    const agentId =
      native?.querySelector(ICON_SELECTOR)?.getAttribute("data-harness-id")?.trim() ||
      described?.agent ||
      "codex";
    return (
      native?.querySelector(ROW_SELECTOR)?.querySelector(TITLE_SELECTOR)?.textContent?.trim() ||
      described?.title?.trim() ||
      api.harnesses?.describe(agentId)?.name ||
      (agentId === "codex" ? "Codex" : agentId)
    );
  };

  /** The open Thread and every Thread it is shown under, as the Thread tree says. */
  const wayUpFrom = (threadId: string | null): Set<string> => {
    const way = new Set<string>();
    for (
      let current: string | undefined = threadId ?? undefined;
      current !== undefined && !way.has(current) && way.size <= MAX_ANCESTRY;
      current = parentOf(current)
    )
      way.add(current);
    return way;
  };

  /** The Thread Web marks open in its sidebar, for a host that does not tell it. */
  const openOnPage = (): string | null => {
    for (const row of root.querySelectorAll('[data-row-key][aria-current="page"]')) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      const threadId = threadIdOfRow(row);
      if (threadId) return threadId;
    }
    for (const row of root.querySelectorAll(`[${NATIVE_DELEGATED_ATTRIBUTE}][aria-selected="true"]`)) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      const threadId = row.getAttribute(NATIVE_DELEGATED_ATTRIBUTE)?.trim();
      if (threadId) return threadId;
    }
    return null;
  };

  const apply = (): void => {
    applyScheduled = false;
    if (rafId !== undefined) {
      view.cancelAnimationFrame?.(rafId);
      rafId = undefined;
    }
    if (disposed || api.signal.aborted) return;

    const lists = nativeBranches();
    const groupContext = options.groupHandoffs?.groupContext();
    const seatHistoryActive = Boolean(
      groupContext?.hasWatchGroups && groupContext.enabled && groupContext.snapshot !== null,
    );
    const groupSnapshot = seatHistoryActive ? (groupContext?.snapshot ?? null) : null;
    // Threads Web shows in no list are drawn from what the Thread tree, link snapshot, or
    // `watchGroups.threads` summary says of them.
    const info = (threadId: string): HandoffThreadInfo | undefined =>
      seatHistoryActive
        ? treeNodeInfo(threadId, groupSnapshot)
        : Object.hasOwn(handoffs.threads, threadId)
          ? handoffs.threads[threadId]
          : undefined;
    const seatUpdatedAtOf = (threadId: string): number | undefined =>
      updatedAtOf(threadId, groupSnapshot);
    const corroborated = new Set(handoffs.corroborated);
    /** Whether a row can be drawn for a Thread: it is not archived, and has a title or a witness. */
    const describable = (threadId: string): boolean => {
      const described = info(threadId);
      return (
        described?.archived !== true && (Boolean(described?.title) || corroborated.has(threadId))
      );
    };
    // The open Thread and the Threads it is shown under, which expand the chains they are older in.
    const opened = activeThreadId ?? openOnPage();
    const openWay = wayUpFrom(opened);
    /** Expands a chain once for the open Thread, when it is one of `older` or in one's tree. */
    const reveal = (chainKey: string, older: readonly string[]): void => {
      if (opened === null || !older.some((threadId) => openWay.has(threadId))) {
        foldsRevealedFor.delete(chainKey);
        return;
      }
      if (foldsRevealedFor.get(chainKey) === opened) return;
      foldsRevealedFor.set(chainKey, opened);
      if (!isFoldExpanded(chainKey)) revealedFolds.add(chainKey);
    };
    const liveActivityFoldKeys = new Set<string>();
    /** Auto-expands a seat fold in Activity view for the current window while an older session is active. */
    const revealActivity = (chainKey: string, activeSig: string | null): void => {
      if (activeSig === null) {
        foldsRevealedForActivity.delete(chainKey);
        activityRevealedFolds.delete(chainKey);
        return;
      }
      liveActivityFoldKeys.add(chainKey);
      if (foldsRevealedForActivity.get(chainKey) === activeSig) return;
      foldsRevealedForActivity.set(chainKey, activeSig);
      if (!isFoldExpanded(chainKey, true)) activityRevealedFolds.add(chainKey);
    };

    // Chains at the top level of a list, and chains among the children of one parent.
    const allChains = handoffChains(handoffs.links, () => true, parentOf);
    const chains = allChains.filter(([newest]) => newest !== undefined && parentOf(newest) === undefined);
    const childChains = allChains.filter(
      ([newest]) => newest !== undefined && parentOf(newest) !== undefined,
    );
    const nextMarks = new Map<Element, Mark>();
    const nextMirrorHidden = new Set<Element>();
    const nextGuideEnds = new Set<Element>();
    const nextMirrorGuideEnds = new Set<Element>();
    const liveGroups = new Set<string>();
    const mirrored = new Set<HTMLElement>();
    const hosts = new Set<HTMLElement>();
    const holding = new Set<string>();
    /** Earlier Threads shown on a seat's line, hidden in the trees they stand in. */
    const seatFolded = new Set<string>();
    /** Newest Threads of chains hosted inside a group chat fold: left unclaimed for `group-web.ts`. */
    const groupHostedHeads = new Set<string>();
    /** Group folds holding an open Thread in a hosted chain, so `group-web.ts` reveals them. */
    const openInFolds = new Map<string, GroupHandoffOpen>();
    /** Orphan former seats per `(list, roomId)` sent back to `group-web.ts` in `watchGroups` mode. */
    const nextOrphanFormer = new Map<Element, Map<string, OrphanFormerEntry[]>>();
    /** Each group of children (`[role="group"]`) that has placed child groups or hidden children. */
    const childGroups = new Map<HTMLElement, Group[]>();
    const touchChildGroup = (children: HTMLElement, group?: Group): void => {
      let placed = childGroups.get(children);
      if (!placed) childGroups.set(children, (placed = []));
      if (group && !placed.includes(group)) placed.push(group);
    };

    /**
     * Shows a chain where its topmost member stands among `branchOf`'s branches: in the newest
     * Thread's own branch when that is the topmost, otherwise in place of the topmost one's. In
     * Pinned (`atHead`) it stands where the newest Thread does, whichever of its older Threads
     * Pinned lists above it. `drawable` are the chain's Threads to show, newest first. A Thread
     * that `branchOf` does not have is copied from the row `copyOf` finds for it, in another list,
     * else drawn.
     */
    const placeChain = (
      key: string,
      level: "top" | "child",
      chain: readonly string[],
      drawable: readonly string[],
      branchOf: ReadonlyMap<string, HTMLElement>,
      position: ReadonlyMap<string, number>,
      copyOf: (threadId: string) => HTMLElement | null = (threadId) => branchOf.get(threadId) ?? null,
      atHead = false,
    ): Group | undefined => {
      const present = drawable.filter((threadId) => branchOf.has(threadId));
      const [head] = drawable;
      if (present.length === 0 || drawable.length < 2 || head === undefined) return undefined;
      const topmost =
        atHead && branchOf.has(head)
          ? head
          : present.reduce((best, threadId) =>
              (position.get(threadId) ?? 0) < (position.get(best) ?? 0) ? threadId : best,
            );
      const mode = topmost === head ? "root" : "virtual";
      const host = branchOf.get(topmost);
      if (!host) return undefined;
      const groupKey = `${key}\u0000${head}`;
      liveGroups.add(groupKey);
      hosts.add(host);

      // The chain is named by where it started, as the sidebar shows it.
      const chainKey = handoffChainKeyAmong(chain, drawable);
      const older = drawable.slice(1);
      reveal(chainKey, older);
      const counts = { running: 0, pending: 0, unread: 0 };
      for (const threadId of older) {
        const state = stateOf(threadId, copyOf(threadId));
        if (state) counts[state] += 1;
      }
      const fold: GroupFold = {
        chainKey,
        expanded: isFoldExpanded(chainKey),
        count: older.length,
        ...counts,
        children: busyBelow(older),
        title: titleOf(head, copyOf(head), info),
      };
      // Virtual mode shows the newest Thread too; the older ones show while expanded.
      const units: Unit[] = [
        ...(mode === "virtual" ? [head] : []),
        ...(fold.expanded ? older : []),
      ].map((threadId) => ({
        threadId,
        native: copyOf(threadId),
        older: threadId !== head,
      }));
      for (const threadId of present) {
        const branch = branchOf.get(threadId);
        if (!branch) continue;
        if (branch === host) {
          if (mode === "virtual") nextMarks.set(branch, "anchor");
        } else {
          nextMarks.set(branch, "hidden");
        }
      }
      let group = groups.get(groupKey);
      if (
        group &&
        (group.host !== host || group.mode !== mode || !group.mount.container.isConnected)
      ) {
        disposeGroup(groupKey);
        group = undefined;
      }
      if (!group) {
        const mount = api.dom.mount(host, "append");
        if (!mount) return undefined;
        mount.container.classList.add(GROUP_CLASS);
        mount.container.setAttribute("role", "group");
        mount.container.setAttribute("data-mode", mode);
        if (level === "child") mount.container.setAttribute(LEVEL_ATTRIBUTE, "child");
        wire(mount.container);
        group = {
          key: groupKey,
          host,
          mode,
          level,
          anchor: null,
          memberRow: null,
          guides: false,
          followed: false,
          foldContainer: null,
          indent: null,
          threadIndent: null,
          stripGroupPrefix: false,
          isActivity: false,
          mount,
          wrappers: new Map(),
          adoptedNatives: new Map(),
          units,
          foldLine: null,
          fold,
        };
        groups.set(groupKey, group);
      }
      group.units = units;
      group.fold = fold;
      for (const threadId of drawable) holding.add(threadId);
      renderUnits(group, info, mirrored);
      // Web may add its own children after the group; the group stays last in the branch.
      if (host.lastElementChild !== group.mount.container) host.append(group.mount.container);
      return group;
    };

    /**
     * Tucks a chain whose newest Thread is an id-matched group member or eligible former seat into
     * its group chat fold: the newest Thread stays unclaimed so `group-web.ts` folds it normally,
     * older Threads hide in the list, and while that seat's copy is visible the fold line and
     * older Threads attach after it inside `.cxh-group-member` or `.cxh-group-former-row`.
     */
    const placeGroupChain = (
      list: Element,
      slot: GroupHandoffSlot,
      chain: readonly string[],
      drawable: readonly string[],
      branchOf: ReadonlyMap<string, HTMLElement>,
      copyOf: (threadId: string) => HTMLElement | null = (threadId) => branchOf.get(threadId) ?? null,
    ): void => {
      const [head, ...older] = drawable;
      if (head === undefined || older.length === 0) return;
      groupHostedHeads.add(head);
      for (const threadId of older) {
        const branch = branchOf.get(threadId);
        if (branch) nextMarks.set(branch, "hidden");
        holding.add(threadId);
      }
      const chainKey = handoffChainKeyAmong(chain, drawable);
      reveal(chainKey, older);
      if (opened !== null && drawable.some((threadId) => openWay.has(threadId))) {
        if (!openInFolds.has(slot.foldKey))
          openInFolds.set(slot.foldKey, { threadId: opened, former: slot.kind === "former" });
      }
      const host = slot.wrapper;
      if (!host || !host.isConnected) return;
      const groupKey = `group\u0000${listKey(list)}\u0000${slot.roomId}\u0000${head}`;
      liveGroups.add(groupKey);
      hosts.add(host);
      const counts = { running: 0, pending: 0, unread: 0 };
      for (const threadId of older) {
        const state = stateOf(threadId, copyOf(threadId));
        if (state) counts[state] += 1;
      }
      const fold: GroupFold = {
        chainKey,
        expanded: isFoldExpanded(chainKey),
        count: older.length,
        ...counts,
        children: busyBelow(older),
        title: titleOf(head, copyOf(head), info),
      };
      const units: Unit[] = (fold.expanded ? older : []).map((threadId) => ({
        threadId,
        native: copyOf(threadId),
        older: true,
      }));
      let group = groups.get(groupKey);
      if (group && (group.host !== host || !group.mount.container.isConnected)) {
        disposeGroup(groupKey);
        group = undefined;
      }
      if (!group) {
        // `host` (`.cxh-group-member`) is already inside our own mounted `.cxh-group-fold`; append
        // a plain container here so we do not nest `data-cx-web-ext-mount`.
        const container = root.createElement("div");
        host.append(container);
        const mount: WebExtensionMount = { container, dispose: () => container.remove() };
        container.classList.add(GROUP_CLASS);
        container.setAttribute("role", "group");
        container.setAttribute("data-mode", "root");
        container.setAttribute(LEVEL_ATTRIBUTE, "group");
        wire(container);
        group = {
          key: groupKey,
          host,
          mode: "root",
          level: "group",
          anchor: null,
          memberRow: null,
          guides: true,
          followed: slot.followed,
          foldContainer: slot.foldContainer,
          indent: slot.indent,
          threadIndent: "0px",
          stripGroupPrefix: true,
          isActivity: false,
          mount,
          wrappers: new Map(),
          adoptedNatives: new Map(),
          units,
          foldLine: null,
          fold,
        };
        groups.set(groupKey, group);
      }
      group.guides = true;
      group.followed = slot.followed;
      group.foldContainer = slot.foldContainer;
      group.indent = slot.indent;
      group.threadIndent = "0px";
      group.units = units;
      group.fold = fold;
      renderUnits(group, info, mirrored);
      if (host.lastElementChild !== group.mount.container) host.append(group.mount.container);
    };

    const pinned = pinnedLists(lists);
    const listed = [...lists].map(([list, entries]) => {
      const position = new Map<string, number>();
      const branchOf = new Map<string, HTMLElement>();
      const nestedNative = new Map<
        string,
        { branch: HTMLElement; topAncestor: string; parentGroup: HTMLElement }
      >();
      entries.forEach(({ branch, threadId }, index) => {
        if (branchOf.has(threadId)) return;
        branchOf.set(threadId, branch);
        position.set(threadId, index);
        for (const nested of branch.querySelectorAll<HTMLElement>(BRANCH_SELECTOR)) {
          if (nested.closest(MOUNT_SELECTOR)) continue;
          const nestedId = threadOfBranch(nested);
          const parentGroup = nested.parentElement;
          if (
            !nestedId ||
            nestedNative.has(nestedId) ||
            !parentGroup ||
            parentGroup.getAttribute("role") !== "group"
          )
            continue;
          nestedNative.set(nestedId, { branch: nested, topAncestor: threadId, parentGroup });
        }
      });
      const mirroredNested = new Map<
        string,
        { branch: HTMLElement; roomId: string; foldKey: string; parentGroup: HTMLElement }
      >();
      const roomsInList = groupContext?.foldingRooms.get(list);
      if (roomsInList) {
        for (const roomState of roomsInList.values()) {
          if (!roomState.expanded) continue;
          for (const wrapper of roomState.memberWrappers.values()) {
            const copy = wrapper.firstElementChild;
            if (!(copy instanceof view.HTMLElement) || !copy.hasAttribute("data-thread-branch"))
              continue;
            for (const nested of copy.querySelectorAll<HTMLElement>(BRANCH_SELECTOR)) {
              if (nested.closest(`.${GROUP_CLASS}`)) continue;
              const nestedRow = ownRowOfAnyBranch(nested);
              const nestedId = nestedRow ? threadIdOfRow(nestedRow, nested) : null;
              const parentGroup = nested.parentElement;
              if (
                !nestedId ||
                mirroredNested.has(nestedId) ||
                !parentGroup ||
                parentGroup.getAttribute("role") !== "group"
              )
                continue;
              mirroredNested.set(nestedId, {
                branch: nested,
                roomId: roomState.roomId,
                foldKey: roomState.foldKey,
                parentGroup,
              });
            }
          }
        }
      }
      return {
        list,
        position,
        branchOf,
        nestedNative,
        mirroredNested,
        inPinned: pinned.has(list),
      };
    });
    const listedAnywhere = new Set(listed.flatMap(({ branchOf }) => [...branchOf.keys()]));
    /** Web's row of a Thread in a list other than `except`, preferring top-level rows first. */
    const branchElsewhere = (threadId: string, except: Element): HTMLElement | null => {
      for (const { list, branchOf } of listed) {
        if (list === except) continue;
        const branch = branchOf.get(threadId);
        if (branch) return branch;
      }
      for (const { list, nestedNative } of listed) {
        if (list === except) continue;
        const nested = nestedNative.get(threadId);
        if (nested) return nested.branch;
      }
      return null;
    };

    const suppressedChainsByList = new Map<Element, Set<string>>();
    const consumedByList = new Map<Element, Set<string>>();
    /** Suppressed chain heads inside each expanded 0.48 group `[role="group"]` container. */
    const seatSuppressedByContainer = new Map<HTMLElement, Set<string>>();
    /** Expanded 0.48 group `[role="group"]` containers that host an orphan former-seat footer. */
    const nativeFooterContainers = new Set<HTMLElement>();
    const listedByList = new Map(listed.map((entry) => [entry.list, entry]));
    const emptyBranchMap = new Map<string, HTMLElement>();
    const emptyNestedNative = new Map<
      string,
      { branch: HTMLElement; topAncestor: string; parentGroup: HTMLElement }
    >();
    const emptyMirroredNested = new Map<
      string,
      { branch: HTMLElement; roomId: string; foldKey: string; parentGroup: HTMLElement }
    >();

    const addSuppressed = (list: Element, headId: string): void => {
      let set = suppressedChainsByList.get(list);
      if (!set) suppressedChainsByList.set(list, (set = new Set()));
      set.add(headId);
    };

    const addContainerSuppressed = (container: HTMLElement, threadId: string): void => {
      let set = seatSuppressedByContainer.get(container);
      if (!set) seatSuppressedByContainer.set(container, (set = new Set()));
      set.add(threadId);
    };

    const addConsumed = (list: Element, threadId: string): void => {
      let set = consumedByList.get(list);
      if (!set) consumedByList.set(list, (set = new Set()));
      set.add(threadId);
    };

    /**
     * Suppresses member handoff chains outside recognized native-expandable groups in Recent
     * only while waiting for the first `watchGroups` snapshot. Once `seatHistoryActive` is live,
     * hiding and suppression are gated by layout recognition, reachability, and mount success.
     */
    if (groupContext?.enabled && groupContext.hasWatchGroups && !seatHistoryActive) {
      for (const [list, memberIds] of groupContext.nativeRecentMemberIds) {
        const entry = listedByList.get(list);
        for (const chain of allChains) {
          const [head, ...older] = chain;
          if (!head || !memberIds.has(head)) continue;
          addSuppressed(list, head);
          if (!entry) continue;
          for (const id of older) {
            const top = entry.branchOf.get(id);
            if (top) nextMarks.set(top, "hidden");
            const nested = entry.nestedNative.get(id);
            if (nested) {
              nextMarks.set(nested.branch, "hidden");
              touchChildGroup(nested.parentGroup);
            }
          }
        }
      }
    }

    /** Mounts or updates a seat-history fold line under an incumbent or native group role row. */
    const mountSeatFold = (
      groupKey: string,
      host: HTMLElement,
      level: "top" | "child" | "group" | "native-member",
      chainKey: string,
      head: string,
      headNative: HTMLElement | null,
      older: readonly string[],
      copyOf: (threadId: string) => HTMLElement | null,
      layout: {
        guides: boolean;
        followed: boolean;
        foldContainer: HTMLElement | null;
        indent: string | null;
        threadIndent: string | null;
        stripGroupPrefix?: boolean;
        anchor?: HTMLElement | null;
        memberRow?: HTMLElement | null;
        titleOverride?: string | null;
        infoOverride?: (threadId: string) => HandoffThreadInfo | undefined;
        stateOverride?: (
          threadId: string,
          native: HTMLElement | null,
        ) => "running" | "pending" | "unread" | null;
        placeholders?: ReadonlySet<string>;
        isActivity?: boolean;
        adoptedByAncestor?: ReadonlyMap<string, readonly HTMLElement[]>;
      },
    ): Group | undefined => {
      const resolveInfo = layout.infoOverride ?? info;
      const resolveState = layout.stateOverride ?? stateOf;
      const placeholders = layout.placeholders;
      const isActivity = layout.isActivity === true;
      const counts = { running: 0, pending: 0, unread: 0 };
      const countable: string[] = [];
      for (const threadId of older) {
        if (placeholders?.has(threadId)) continue;
        countable.push(threadId);
        const state = resolveState(threadId, copyOf(threadId));
        if (state) counts[state] += 1;
      }
      const fold: GroupFold = {
        chainKey,
        expanded: isFoldExpanded(chainKey, isActivity),
        count: older.length,
        ...counts,
        children: busyBelow(countable),
        title: layout.titleOverride?.trim() || titleOf(head, headNative, resolveInfo),
      };
      const units: Unit[] = (fold.expanded ? older : []).map((threadId) => {
        const isPlaceholder = placeholders?.has(threadId) === true;
        const native = isPlaceholder ? null : copyOf(threadId);
        const adoptedChildren =
          native === null && !isPlaceholder ? layout.adoptedByAncestor?.get(threadId) : undefined;
        return {
          threadId,
          native,
          older: true,
          placeholder: isPlaceholder,
          ...(adoptedChildren && adoptedChildren.length > 0 ? { adoptedChildren } : {}),
        };
      });
      let group = groups.get(groupKey);
      if (
        group &&
        (group.host !== host || group.level !== level || !group.mount.container.isConnected)
      ) {
        disposeGroup(groupKey);
        group = undefined;
      }
      if (!group) {
        const mount = host.closest(MOUNT_SELECTOR)
          ? (() => {
              const container = root.createElement("div");
              host.append(container);
              return { container, dispose: () => container.remove() };
            })()
          : api.dom.mount(host, "append");
        if (!mount) return undefined;
        mount.container.classList.add(GROUP_CLASS);
        mount.container.setAttribute("role", "group");
        mount.container.setAttribute("data-mode", "root");
        if (level !== "top") mount.container.setAttribute(LEVEL_ATTRIBUTE, level);
        wire(mount.container);
        group = {
          key: groupKey,
          host,
          mode: "root",
          level,
          anchor: layout.anchor ?? null,
          memberRow: layout.memberRow ?? null,
          guides: layout.guides,
          followed: layout.followed,
          foldContainer: layout.foldContainer,
          indent: layout.indent,
          threadIndent: layout.threadIndent,
          stripGroupPrefix: layout.stripGroupPrefix ?? false,
          isActivity,
          mount,
          wrappers: new Map(),
          adoptedNatives: new Map(),
          units,
          foldLine: null,
          fold,
        };
        groups.set(groupKey, group);
      }
      liveGroups.add(groupKey);
      hosts.add(level === "native-member" ? (layout.memberRow ?? host) : host);
      group.anchor = layout.anchor ?? null;
      group.memberRow = layout.memberRow ?? null;
      group.guides = layout.guides;
      group.followed = layout.followed;
      group.foldContainer = layout.foldContainer;
      group.indent = layout.indent;
      group.threadIndent = layout.threadIndent;
      group.stripGroupPrefix = layout.stripGroupPrefix ?? false;
      group.isActivity = isActivity;
      group.units = units;
      group.fold = fold;
      renderUnits(group, resolveInfo, mirrored);
      if (level === "native-member" && layout.anchor) {
        if (layout.anchor.nextElementSibling !== group.mount.container)
          layout.anchor.after(group.mount.container);
      } else if (host.lastElementChild !== group.mount.container) {
        host.append(group.mount.container);
      }
      return group;
    };

    if (seatHistoryActive && groupContext?.snapshot) {
      const parsed = parseGroupSeats(groupContext.snapshot);
      const chainByHead = new Map<string, string[]>();
      const chainByMember = new Map<string, string[]>();
      for (const chain of allChains) {
        const [head] = chain;
        if (!head) continue;
        chainByHead.set(head, chain);
        for (const member of chain) chainByMember.set(member, chain);
      }

      // Safety rule: only native groups with a recognized layout (0.47 role-rows or 0.48 thread-tree)
      // participate in seat folding and hiding. Unrecognized native groups stay untouched and never
      // fall back to hiding former seats under top-level member rows.
      const nativeGroupsByList = new Map<Element, Map<string, NativeGroupView>>();
      const unknownNativeRoomsByList = new Map<Element, Set<string>>();
      const emptyStringSet = new Set<string>();
      for (const nativeGroup of groupContext.nativeGroups) {
        if (nativeGroup.layout === "unknown") {
          let unknownRooms = unknownNativeRoomsByList.get(nativeGroup.list);
          if (!unknownRooms)
            unknownNativeRoomsByList.set(nativeGroup.list, (unknownRooms = new Set()));
          unknownRooms.add(nativeGroup.roomId);
          continue;
        }
        let byRoom = nativeGroupsByList.get(nativeGroup.list);
        if (!byRoom) nativeGroupsByList.set(nativeGroup.list, (byRoom = new Map()));
        byRoom.set(nativeGroup.roomId, nativeGroup);
      }

      interface TreeBranchInfo {
        readonly branch: HTMLElement;
        readonly row: HTMLElement;
        readonly parentGroup: HTMLElement;
      }

      const sectionLists: Element[] = [];
      const seenLists = new Set<Element>();
      for (const entry of listed) {
        if (entry.inPinned && !nativeGroupsByList.has(entry.list)) continue;
        seenLists.add(entry.list);
        sectionLists.push(entry.list);
      }
      for (const list of nativeGroupsByList.keys()) {
        if (seenLists.has(list)) continue;
        seenLists.add(list);
        sectionLists.push(list);
      }

      for (const list of sectionLists) {
        const entry = listedByList.get(list);
        const isPinnedSection = entry?.inPinned ?? false;
        const branchOf = entry?.branchOf ?? emptyBranchMap;
        const nestedNative = entry?.nestedNative ?? emptyNestedNative;
        const mirroredNested = entry?.mirroredNested ?? emptyMirroredNested;
        const foldingRooms = isPinnedSection
          ? new Map<string, FoldingRoomState>()
          : (groupContext.foldingRooms.get(list) ?? new Map<string, FoldingRoomState>());
        const nativeRooms = nativeGroupsByList.get(list) ?? new Map<string, NativeGroupView>();
        const unknownNativeRooms = unknownNativeRoomsByList.get(list) ?? emptyStringSet;
        const sectionRoomIds = new Set<string>([...foldingRooms.keys(), ...nativeRooms.keys()]);
        const groupHostBranches = new Set<HTMLElement>();
        const adoptedByAncestor = new Map<string, readonly HTMLElement[]>();
        for (const roomState of foldingRooms.values()) {
          if (roomState.hostBranch) groupHostBranches.add(roomState.hostBranch);
          for (const [ancestorId, branches] of roomState.adoptedByAncestor) {
            if (branches.length > 0) adoptedByAncestor.set(ancestorId, branches);
          }
        }

        // Map 0.47 native role/delegated rows and 0.48 native thread branches across expanded groups.
        const nativeRoleRowBySeat = new Map<string, HTMLElement>();
        const delegatedRowById = new Map<string, HTMLElement>();
        const treeBranchesByRoom = new Map<string, Map<string, TreeBranchInfo>>();
        for (const nativeGroup of nativeRooms.values()) {
          const membersEl = nativeGroup.membersContainer;
          if (!nativeGroup.expanded || !membersEl || !membersEl.isConnected) continue;
          if (nativeGroup.layout === "role-rows") {
            for (const child of membersEl.children) {
              if (!(child instanceof view.HTMLElement) || child.matches(MOUNT_SELECTOR)) continue;
              const memberId = child.getAttribute(NATIVE_MEMBER_ID_ATTRIBUTE)?.trim();
              if (memberId) nativeRoleRowBySeat.set(seatKeyOf(nativeGroup.roomId, memberId), child);
            }
            for (const delegatedRow of membersEl.querySelectorAll<HTMLElement>(
              `[${NATIVE_DELEGATED_ATTRIBUTE}]`,
            )) {
              if (delegatedRow.closest(MOUNT_SELECTOR)) continue;
              const threadId = delegatedRow.getAttribute(NATIVE_DELEGATED_ATTRIBUTE)?.trim();
              if (threadId && !delegatedRowById.has(threadId))
                delegatedRowById.set(threadId, delegatedRow);
            }
          } else if (nativeGroup.layout === "thread-tree") {
            const byId = new Map<string, TreeBranchInfo>();
            for (const branch of membersEl.querySelectorAll<HTMLElement>(BRANCH_SELECTOR)) {
              if (branch.closest(MOUNT_SELECTOR)) continue;
              const row = ownRowOfBranch(branch);
              const threadId = row ? threadIdOfRow(row, branch) : null;
              const parentGroup = branch.parentElement;
              if (
                !row ||
                !threadId ||
                byId.has(threadId) ||
                !parentGroup ||
                parentGroup.getAttribute("role") !== "group"
              )
                continue;
              byId.set(threadId, { branch, row, parentGroup });
            }
            // A seat group-web.ts lifted beside its delegator carries its seat history there.
            for (const [threadId, wrapper] of groupContext.raisedSeats.get(membersEl) ?? []) {
              const row = wrapper.querySelector<HTMLElement>(`[${MIRROR_KEY_ATTRIBUTE}]`);
              if (row && wrapper.isConnected) byId.set(threadId, { branch: wrapper, row, parentGroup: membersEl });
            }
            treeBranchesByRoom.set(nativeGroup.roomId, byId);
          }
        }

        const treeBranchInSection = (threadId: string): HTMLElement | null => {
          for (const byId of treeBranchesByRoom.values()) {
            const found = byId.get(threadId);
            if (found) return found.branch;
          }
          return null;
        };
        const nativeInList = (threadId: string): HTMLElement | null =>
          branchOf.get(threadId) ?? nestedNative.get(threadId)?.branch ?? null;
        const copyOf = (threadId: string): HTMLElement | null =>
          isPinnedSection
            ? (branchElsewhere(threadId, list) ??
              treeBranchInSection(threadId) ??
              nativeInList(threadId))
            : (nativeInList(threadId) ??
              treeBranchInSection(threadId) ??
              branchElsewhere(threadId, list));

        const sectionInfo = (threadId: string): HandoffThreadInfo | undefined => {
          const base = info(threadId);
          const delegatedRow = delegatedRowById.get(threadId);
          if (!delegatedRow) return base;
          const title = base?.title ?? delegatedRow.getAttribute("aria-label")?.trim();
          const agent =
            base?.agent ??
            delegatedRow.querySelector(ICON_SELECTOR)?.getAttribute("data-harness-id")?.trim();
          if (!title && !agent) return base;
          return {
            ...base,
            ...(title ? { title } : {}),
            ...(agent ? { agent } : {}),
          };
        };
        const sectionDescribable = (threadId: string): boolean => {
          const described = sectionInfo(threadId);
          return (
            described?.archived !== true && (Boolean(described?.title) || corroborated.has(threadId))
          );
        };
        const sectionStateOf = (
          threadId: string,
          native: HTMLElement | null,
        ): "running" | "pending" | "unread" | null => {
          const base = stateOf(threadId, native);
          if (base !== null) return base;
          const status = delegatedRowById
            .get(threadId)
            ?.querySelector("[data-group-status]")
            ?.getAttribute("data-group-status");
          if (status === "ongoing") return "running";
          if (status === "warning") return "pending";
          return null;
        };

        /**
         * Whether `threadId` is directly rendered in a 0.48 expanded group or reachable by
         * expanding a collapsed/paginated ancestor branch currently rendered in that group.
         */
        const isReachableInTreeGroup = (
          threadId: string,
          treeBranches: ReadonlyMap<string, TreeBranchInfo>,
        ): boolean => {
          if (treeBranches.has(threadId)) return true;
          const nodes: unknown = latestTree?.nodes;
          const node = isRecord(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : undefined;
          if (isRecord(node) && node.archived === true) return false;
          const seen = new Set<string>([threadId]);
          let current = parentOf(threadId);
          while (current !== undefined && !seen.has(current) && seen.size <= MAX_ANCESTRY) {
            seen.add(current);
            const anc = treeBranches.get(current);
            if (anc) {
              if (anc.row.getAttribute("aria-expanded") === "false") return true;
              if (
                [...anc.branch.querySelectorAll("[data-thread-children-more]")].some(
                  (btn) => !btn.closest(MOUNT_SELECTOR),
                )
              )
                return true;
              return false;
            }
            const ancNode =
              isRecord(nodes) && Object.hasOwn(nodes, current) ? nodes[current] : undefined;
            if (isRecord(ancNode) && ancNode.archived === true) return false;
            current = parentOf(current);
          }
          return false;
        };

        const containsActiveIncumbent = (branch: HTMLElement, roomId: string): boolean => {
          for (const desc of branch.querySelectorAll<HTMLElement>(BRANCH_SELECTOR)) {
            if (desc.closest(MOUNT_SELECTOR)) continue;
            const descId = threadOfBranch(desc);
            if (!descId) continue;
            const seats = parsed.seatsOfIncumbent.get(descId);
            if (seats?.some((seat) => seat.roomId === roomId)) return true;
          }
          return false;
        };

        const findIncumbentInList = (roomId: string, memberId: string): string | null => {
          if (isPinnedSection) return null;
          const incumbents = parsed.incumbentsBySeat.get(seatKeyOf(roomId, memberId)) ?? [];
          for (const inc of incumbents) {
            const slot = options.groupHandoffs?.slot(list, inc);
            if (slot && slot.kind === "member" && slot.roomId === roomId) return inc;
          }
          for (const inc of incumbents) {
            if (nestedNative.has(inc)) return inc;
          }
          for (const inc of incumbents) {
            if (branchOf.has(inc)) return inc;
          }
          return null;
        };
        const hasNativeSeatIncumbent = (roomId: string, memberId: string): boolean => {
          const nativeGroup = nativeRooms.get(roomId);
          if (!nativeGroup) return false;
          const incumbents = parsed.incumbentsBySeat.get(seatKeyOf(roomId, memberId)) ?? [];
          if (!nativeGroup.expanded || !nativeGroup.membersContainer?.isConnected) {
            return incumbents.length > 0;
          }
          if (nativeGroup.layout === "role-rows") {
            return nativeRoleRowBySeat.has(seatKeyOf(roomId, memberId));
          }
          if (nativeGroup.layout === "thread-tree") {
            const treeBranches = treeBranchesByRoom.get(roomId);
            if (!treeBranches) return false;
            return incumbents.some((inc) => isReachableInTreeGroup(inc, treeBranches));
          }
          return false;
        };
        const hasVisibleIncumbent = (roomId: string, memberId: string): boolean => {
          if (unknownNativeRooms.has(roomId)) return false;
          return nativeRooms.has(roomId)
            ? hasNativeSeatIncumbent(roomId, memberId)
            : findIncumbentInList(roomId, memberId) !== null;
        };

        // Standalone handoff chains whose newest Thread is neither an active member nor a former seat.
        const ownedByPlainChain = new Set<string>();
        if (!isPinnedSection) {
          for (const chain of allChains) {
            const [head, ...rest] = chain;
            if (!head || rest.length === 0) continue;
            if (parsed.activeMemberThreads.has(head) || parsed.formerRefsByThread.has(head))
              continue;
            const activeHere =
              parentOf(head) === undefined
                ? branchOf.has(head) ||
                  (!listedAnywhere.has(head) &&
                    describable(head) &&
                    rest.some((id) => branchOf.has(id)))
                : nestedNative.has(head) && rest.some((id) => nestedNative.has(id));
            if (activeHere) for (const id of rest) ownedByPlainChain.add(id);
          }
        }

        const consumed = new Set<string>();
        const placedConsumed = new Set<string>();
        const seatOlderByIncumbent = new Map<
          string,
          { roomId: string; memberId: string; entries: SeatOlderEntry[]; suppressedHeads: Set<string> }
        >();
        const nativeSeatOlderBySeat = new Map<
          string,
          {
            roomId: string;
            memberId: string;
            incumbent: string | null;
            entries: SeatOlderEntry[];
            suppressedHeads: Set<string>;
          }
        >();
        const orphanByRoom = new Map<string, SeatOlderEntry[]>();
        const nativeOrphanByRoom = new Map<string, SeatOlderEntry[]>();
        const nativeOrphanSuppressedByRoom = new Map<string, Set<string>>();

        const historyOrderFor = (threadId: string, fallbackOrder: number, roomId: string): number => {
          const refs = parsed.formerRefsByThread.get(threadId);
          const matching = refs?.find((ref) => ref.roomId === roomId);
          return matching?.historyOrder ?? refs?.[0]?.historyOrder ?? fallbackOrder;
        };

        for (const [threadId, refs] of parsed.formerRefsByThread) {
          if (consumed.has(threadId) || ownedByPlainChain.has(threadId)) continue;
          const memberChain = chainByMember.get(threadId);
          const memberChainHead = memberChain?.[0];
          if (memberChain && memberChainHead && memberChainHead !== threadId) {
            if (parsed.formerRefsByThread.has(memberChainHead)) continue;
            if (parsed.activeMemberThreads.has(memberChainHead)) {
              const resolved = resolveFormerSeatForList(
                refs,
                sectionRoomIds,
                hasVisibleIncumbent,
                groupContext.rememberedRoomOf(threadId),
              );
              if (!resolved) continue;
              const matchesHead = nativeRooms.has(resolved.roomId)
                ? (parsed.incumbentsBySeat
                    .get(seatKeyOf(resolved.roomId, resolved.memberId))
                    ?.includes(memberChainHead) ?? false)
                : findIncumbentInList(resolved.roomId, resolved.memberId) === memberChainHead;
              if (!matchesHead) continue;
            }
          }
          const target = resolveFormerSeatForList(
            refs,
            sectionRoomIds,
            hasVisibleIncumbent,
            groupContext.rememberedRoomOf(threadId),
          );
          if (!target || unknownNativeRooms.has(target.roomId)) continue;
          const chain = chainByHead.get(threadId);
          const rawPull = chain ?? [threadId];
          const candidates = rawPull.filter(
            (id) => !parsed.activeMemberThreads.has(id) && !consumed.has(id),
          );
          if (candidates.length === 0) continue;

          const nativeGroup = nativeRooms.get(target.roomId);
          if (nativeGroup) {
            const showable = candidates
              .map((id) => {
                const normal = copyOf(id) !== null || sectionDescribable(id);
                const placeholder =
                  !normal &&
                  parsed.formerRefsByThread.has(id) &&
                  sectionInfo(id)?.archived !== true;
                return normal || placeholder ? { id, placeholder } : null;
              })
              .filter((item): item is { id: string; placeholder: boolean } => item !== null);
            if (showable.length === 0) continue;
            if (hasNativeSeatIncumbent(target.roomId, target.memberId)) {
              const seatKey = seatKeyOf(target.roomId, target.memberId);
              let bucket = nativeSeatOlderBySeat.get(seatKey);
              if (!bucket) {
                const incumbent = parsed.incumbentsBySeat.get(seatKey)?.[0] ?? null;
                bucket = {
                  roomId: target.roomId,
                  memberId: target.memberId,
                  incumbent,
                  entries: [],
                  suppressedHeads: new Set(),
                };
                nativeSeatOlderBySeat.set(seatKey, bucket);
              }
              if (chain) bucket.suppressedHeads.add(threadId);
              showable.forEach(({ id, placeholder }, idx) => {
                consumed.add(id);
                bucket.entries.push({
                  threadId: id,
                  updatedAtMs: placeholder ? undefined : seatUpdatedAtOf(id),
                  historyOrder: historyOrderFor(id, target.historyOrder, target.roomId),
                  chainOrder: idx,
                  placeholder,
                });
              });
            } else {
              let listForRoom = nativeOrphanByRoom.get(target.roomId);
              if (!listForRoom) nativeOrphanByRoom.set(target.roomId, (listForRoom = []));
              if (chain) {
                let heads = nativeOrphanSuppressedByRoom.get(target.roomId);
                if (!heads) nativeOrphanSuppressedByRoom.set(target.roomId, (heads = new Set()));
                heads.add(threadId);
              }
              showable.forEach(({ id, placeholder }, idx) => {
                consumed.add(id);
                listForRoom.push({
                  threadId: id,
                  updatedAtMs: placeholder ? undefined : seatUpdatedAtOf(id),
                  historyOrder: historyOrderFor(id, target.historyOrder, target.roomId),
                  chainOrder: idx,
                  placeholder,
                });
              });
            }
            continue;
          }

          if (isPinnedSection) continue;
          const incumbent = findIncumbentInList(target.roomId, target.memberId);
          if (incumbent !== null) {
            const showable = candidates
              .map((id) => {
                const normal = copyOf(id) !== null || describable(id);
                const placeholder =
                  !normal && parsed.formerRefsByThread.has(id) && info(id)?.archived !== true;
                return normal || placeholder ? { id, placeholder } : null;
              })
              .filter((item): item is { id: string; placeholder: boolean } => item !== null);
            if (showable.length === 0) continue;
            let bucket = seatOlderByIncumbent.get(incumbent);
            if (!bucket) {
              bucket = {
                roomId: target.roomId,
                memberId: target.memberId,
                entries: [],
                suppressedHeads: new Set(),
              };
              seatOlderByIncumbent.set(incumbent, bucket);
            }
            if (chain) bucket.suppressedHeads.add(threadId);
            showable.forEach(({ id, placeholder }, idx) => {
              consumed.add(id);
              bucket.entries.push({
                threadId: id,
                updatedAtMs: placeholder ? undefined : seatUpdatedAtOf(id),
                historyOrder: historyOrderFor(id, target.historyOrder, target.roomId),
                chainOrder: idx,
                placeholder,
              });
            });
          } else {
            const roomState = foldingRooms.get(target.roomId);
            if (!roomState) continue;
            const hasAnyIncumbent =
              (parsed.incumbentsBySeat.get(seatKeyOf(target.roomId, target.memberId))?.length ?? 0) >
              0;
            const hasBranchInList = candidates.some(
              (id) => nativeInList(id) !== null || (adoptedByAncestor.get(id)?.length ?? 0) > 0,
            );
            if (!roomState.isRecent) {
              if (!hasBranchInList) continue;
              const headBranch = nativeInList(threadId);
              const headRowKey = headBranch
                ? (ownRowOfBranch(headBranch)?.getAttribute("data-row-key") ?? "")
                : "";
              if (headRowKey.startsWith("linked:")) continue;
            }
            if (hasAnyIncumbent && !hasBranchInList) continue;
            const showable = candidates
              .map((id) => {
                const normal = copyOf(id) !== null || describable(id);
                const placeholder =
                  !normal && parsed.formerRefsByThread.has(id) && info(id)?.archived !== true;
                return normal || placeholder ? { id, placeholder } : null;
              })
              .filter((item): item is { id: string; placeholder: boolean } => item !== null);
            if (showable.length === 0) continue;
            if (chain) addSuppressed(list, threadId);
            let listForRoom = orphanByRoom.get(target.roomId);
            if (!listForRoom) orphanByRoom.set(target.roomId, (listForRoom = []));
            showable.forEach(({ id, placeholder }, idx) => {
              consumed.add(id);
              placedConsumed.add(id);
              listForRoom.push({
                threadId: id,
                updatedAtMs: placeholder ? undefined : seatUpdatedAtOf(id),
                historyOrder: historyOrderFor(id, target.historyOrder, target.roomId),
                chainOrder: idx,
                placeholder,
              });
            });
          }
        }

        // Merge every native group seat's incumbent handoff chain (even when `formerMemberships` is empty).
        for (const [seatKey, incumbents] of parsed.incumbentsBySeat) {
          const sep = seatKey.indexOf("\u0000");
          if (sep <= 0) continue;
          const roomId = seatKey.slice(0, sep);
          const memberId = seatKey.slice(sep + 1);
          const nativeGroup = nativeRooms.get(roomId);
          if (!nativeGroup || !hasNativeSeatIncumbent(roomId, memberId)) continue;
          for (const incumbent of incumbents) {
            const ownChain = chainByHead.get(incumbent);
            if (!ownChain) continue;
            const ownOlder = ownChain
              .slice(1)
              .filter(
                (id) =>
                  !parsed.activeMemberThreads.has(id) &&
                  !consumed.has(id) &&
                  (copyOf(id) !== null || sectionDescribable(id)),
              );
            if (ownOlder.length === 0) {
              // Incumbent's older chain members may already be in `nativeSeatOlderBySeat` from
              // `formerMemberships`; record the incumbent head for suppression on that bucket.
              const existing = nativeSeatOlderBySeat.get(seatKey);
              if (existing) existing.suppressedHeads.add(incumbent);
              continue;
            }
            let bucket = nativeSeatOlderBySeat.get(seatKey);
            if (!bucket) {
              bucket = {
                roomId,
                memberId,
                incumbent,
                entries: [],
                suppressedHeads: new Set(),
              };
              nativeSeatOlderBySeat.set(seatKey, bucket);
            }
            bucket.suppressedHeads.add(incumbent);
            ownOlder.forEach((id, idx) => {
              consumed.add(id);
              bucket.entries.push({
                threadId: id,
                updatedAtMs: seatUpdatedAtOf(id),
                historyOrder: parsed.maxHistoryOrder + 1,
                chainOrder: idx,
              });
            });
          }
        }

        // Merge every matched plugin-fold incumbent's own handoff chain into its single
        // seat-history line (even when `formerMemberships` is empty, e.g. handoff-only history in
        // Activity view or project folders).
        if (!isPinnedSection) {
          for (const [seatKey, incumbents] of parsed.incumbentsBySeat) {
            const sep = seatKey.indexOf("\u0000");
            if (sep <= 0) continue;
            const roomId = seatKey.slice(0, sep);
            const memberId = seatKey.slice(sep + 1);
            if (nativeRooms.has(roomId) || unknownNativeRooms.has(roomId)) continue;
            if (!foldingRooms.has(roomId)) continue;
            const incumbent = findIncumbentInList(roomId, memberId);
            if (incumbent === null || !incumbents.includes(incumbent)) continue;
            const ownChain = chainByHead.get(incumbent);
            if (!ownChain) continue;
            const ownOlder = ownChain
              .slice(1)
              .filter(
                (id) =>
                  !parsed.activeMemberThreads.has(id) &&
                  !consumed.has(id) &&
                  (copyOf(id) !== null || describable(id)),
              );
            if (ownOlder.length === 0) {
              const existing = seatOlderByIncumbent.get(incumbent);
              if (existing) existing.suppressedHeads.add(incumbent);
              continue;
            }
            let bucket = seatOlderByIncumbent.get(incumbent);
            if (!bucket) {
              bucket = {
                roomId,
                memberId,
                entries: [],
                suppressedHeads: new Set(),
              };
              seatOlderByIncumbent.set(incumbent, bucket);
            }
            bucket.suppressedHeads.add(incumbent);
            ownOlder.forEach((id, idx) => {
              consumed.add(id);
              bucket.entries.push({
                threadId: id,
                updatedAtMs: seatUpdatedAtOf(id),
                historyOrder: parsed.maxHistoryOrder + 1,
                chainOrder: idx,
              });
            });
          }
        }
        // Also ensure any incumbent already in `seatOlderByIncumbent` suppresses its own chain head.
        for (const [incumbent, bucket] of seatOlderByIncumbent) {
          const ownChain = chainByHead.get(incumbent);
          if (!ownChain) continue;
          bucket.suppressedHeads.add(incumbent);
          const ownOlder = ownChain
            .slice(1)
            .filter(
              (id) =>
                !parsed.activeMemberThreads.has(id) &&
                !consumed.has(id) &&
                (copyOf(id) !== null || describable(id)),
            );
          ownOlder.forEach((id, idx) => {
            consumed.add(id);
            bucket.entries.push({
              threadId: id,
              updatedAtMs: seatUpdatedAtOf(id),
              historyOrder: parsed.maxHistoryOrder + 1,
              chainOrder: idx,
            });
          });
        }

        /** The older Threads of a seat that are active, or hold an active descendant, here. */
        const activeOlderIds = (
          older: readonly string[],
          placeholders: ReadonlySet<string>,
        ): string[] =>
          older.filter((id) => {
            if (placeholders.has(id)) return false;
            if (nativeInList(id) !== null) return true;
            if ((adoptedByAncestor.get(id)?.length ?? 0) > 0) return true;
            if (stateOf(id, copyOf(id)) !== null) return true;
            const sub = busyBelow([id]);
            return sub.running > 0 || sub.pending > 0;
          });

        /** Hides a Thread's own row in Activity view while a seat fold shows that Thread. */
        const hideStandalone = (threadId: string): void => {
          const top = branchOf.get(threadId);
          if (top && !groupHostBranches.has(top)) nextMarks.set(top, "hidden");
          const nested = nestedNative.get(threadId);
          if (nested) {
            nextMarks.set(nested.branch, "hidden");
            touchChildGroup(nested.parentGroup);
          }
        };

        const hideThreadInList = (threadId: string): void => {
          const top = branchOf.get(threadId);
          if (top && !groupHostBranches.has(top)) nextMarks.set(top, "hidden");
          const nested = nestedNative.get(threadId);
          if (nested) {
            nextMarks.set(nested.branch, "hidden");
            touchChildGroup(nested.parentGroup);
          }
          const mirroredEntry = mirroredNested.get(threadId);
          if (mirroredEntry) {
            nextMirrorHidden.add(mirroredEntry.branch);
            touchChildGroup(mirroredEntry.parentGroup);
          }
          holding.add(threadId);
        };

        // Render and hide seat history for codexhost 0.47 (role-rows) & 0.48 (thread-tree) native groups.
        // Safety rule: only hide a former session when its group expansion structure is recognized
        // AND its mount succeeds (or its host is currently collapsed inside a recognized group).
        for (const nativeGroup of nativeRooms.values()) {
          const { roomId, rowKey, isRecent, layout, expanded, membersContainer } = nativeGroup;
          const hiddenInGroup = new Set<string>();
          const commitSeatHide = (
            older: readonly string[],
            suppressedHeads: ReadonlySet<string>,
          ): void => {
            for (const threadId of older) {
              placedConsumed.add(threadId);
              hiddenInGroup.add(threadId);
              seatFolded.add(threadId);
              if (isRecent) hideThreadInList(threadId);
            }
            if (isRecent) {
              for (const head of suppressedHeads) addSuppressed(list, head);
            }
            if (membersContainer) {
              for (const head of suppressedHeads) addContainerSuppressed(membersContainer, head);
              for (const threadId of older) addContainerSuppressed(membersContainer, threadId);
            }
          };

          // Codexhost 0.50's Activity groups list a seat's earlier Threads as the Recent ones do, and
          // reveal a seat fold for this window while one of them is active, expanded or not.
          const inActivityGroup = rowKey.startsWith(ACTIVITY_GROUP_KEY);
          const revealActiveFormer = (
            chainKey: string,
            older: readonly string[],
            placeholders: ReadonlySet<string>,
          ): void => {
            if (!inActivityGroup) return;
            const activeIds = activeOlderIds(older, placeholders);
            revealActivity(chainKey, activeIds.length > 0 ? activeIds.join(",") : null);
          };

          if (!expanded || !membersContainer || !membersContainer.isConnected) {
            for (const bucket of nativeSeatOlderBySeat.values()) {
              if (bucket.roomId !== roomId) continue;
              const sorted = [...bucket.entries].sort(compareSeatOlder);
              const older = sorted.map((item) => item.threadId);
              if (older.length === 0) continue;
              const placeholders = new Set(
                sorted.filter((item) => item.placeholder === true).map((item) => item.threadId),
              );
              reveal(seatFoldKey(roomId, bucket.memberId), older);
              revealActiveFormer(seatFoldKey(roomId, bucket.memberId), older, placeholders);
              commitSeatHide(older, bucket.suppressedHeads);
            }
          } else if (layout === "role-rows") {
            // 0.47: mount one "N 个已转接会话" fold after each native role row (and its delegated block).
            for (const child of [...membersContainer.children]) {
              if (!(child instanceof view.HTMLElement) || child.matches(MOUNT_SELECTOR)) continue;
              const memberId = child.getAttribute(NATIVE_MEMBER_ID_ATTRIBUTE)?.trim();
              if (!memberId) continue;
              const bucket = nativeSeatOlderBySeat.get(seatKeyOf(roomId, memberId));
              if (!bucket || bucket.entries.length === 0) continue;
              const sorted = [...bucket.entries].sort(compareSeatOlder);
              const older = sorted.map((item) => item.threadId);
              const placeholders = new Set(
                sorted.filter((item) => item.placeholder === true).map((item) => item.threadId),
              );
              if (older.length === 0) continue;
              const chainKey = seatFoldKey(roomId, memberId);
              reveal(chainKey, older);
              let anchor: HTMLElement = child;
              for (let next = child.nextElementSibling; next; next = next.nextElementSibling) {
                if (next.matches(MOUNT_SELECTOR)) continue;
                if (next.hasAttribute(NATIVE_MEMBER_ID_ATTRIBUTE)) break;
                if (next instanceof view.HTMLElement) anchor = next;
              }
              const roleTitle =
                child.getAttribute("aria-label")?.trim() ||
                child.querySelector(":scope > span:nth-of-type(2)")?.textContent?.trim() ||
                null;
              const mounted = mountSeatFold(
                `native-member\u0000${rowKey}\u0000${memberId}`,
                membersContainer,
                "native-member",
                chainKey,
                bucket.incumbent ?? memberId,
                bucket.incumbent ? copyOf(bucket.incumbent) : null,
                older,
                copyOf,
                {
                  guides: false,
                  followed: false,
                  foldContainer: null,
                  indent: NATIVE_MEMBER_INDENT,
                  threadIndent: "0px",
                  stripGroupPrefix: true,
                  anchor,
                  memberRow: child,
                  titleOverride: roleTitle,
                  infoOverride: sectionInfo,
                  stateOverride: sectionStateOf,
                  placeholders,
                },
              );
              if (mounted) commitSeatHide(older, bucket.suppressedHeads);
            }
          } else if (layout === "thread-tree") {
            // 0.48: mount one "N 个已转接会话" fold after each seat incumbent's own content
            // (both depth-1 member rows and nested delegated seat rows).
            const treeBranches = treeBranchesByRoom.get(roomId) ?? new Map<string, TreeBranchInfo>();
            for (const bucket of nativeSeatOlderBySeat.values()) {
              if (bucket.roomId !== roomId) continue;
              const sorted = [...bucket.entries].sort(compareSeatOlder);
              const older = sorted.map((item) => item.threadId);
              const placeholders = new Set(
                sorted.filter((item) => item.placeholder === true).map((item) => item.threadId),
              );
              if (older.length === 0) continue;
              const chainKey = seatFoldKey(roomId, bucket.memberId);
              reveal(chainKey, older);
              revealActiveFormer(chainKey, older, placeholders);
              const incumbents = parsed.incumbentsBySeat.get(seatKeyOf(roomId, bucket.memberId)) ?? [];
              const matchedIncumbent = incumbents.find((id) => treeBranches.has(id)) ?? null;
              const hostEntry = matchedIncumbent ? treeBranches.get(matchedIncumbent) : undefined;
              if (hostEntry && matchedIncumbent) {
                const threadIndent =
                  hostEntry.row.style.getPropertyValue(THREAD_INDENT_PROPERTY).trim() || null;
                const mounted = mountSeatFold(
                  `native-tree\u0000${rowKey}\u0000${bucket.memberId}`,
                  hostEntry.branch,
                  "child",
                  chainKey,
                  matchedIncumbent,
                  hostEntry.branch,
                  older,
                  copyOf,
                  {
                    guides: false,
                    followed: false,
                    foldContainer: null,
                    indent: null,
                    threadIndent,
                    stripGroupPrefix: true,
                    infoOverride: sectionInfo,
                    stateOverride: sectionStateOf,
                    placeholders,
                    isActivity: inActivityGroup,
                  },
                );
                if (mounted) {
                  touchChildGroup(hostEntry.parentGroup, mounted);
                  addContainerSuppressed(membersContainer, matchedIncumbent);
                  commitSeatHide(older, bucket.suppressedHeads);
                  // Activity view also lists a shown seat's earlier Thread on its own. That row
                  // goes only while the group shows the Thread, so it never vanishes from the view.
                  if (inActivityGroup && mounted.fold.expanded) {
                    for (const threadId of older)
                      if (!placeholders.has(threadId)) hideStandalone(threadId);
                  }
                }
              } else if (incumbents.some((inc) => isReachableInTreeGroup(inc, treeBranches))) {
                // Incumbent sits under a currently collapsed or paginated ancestor inside this
                // expanded group: expanding that ancestor reveals the incumbent and its fold.
                commitSeatHide(older, bucket.suppressedHeads);
              }
            }
          }

          // Activity view lists a visible seat's current Thread on its own too, beside the group that
          // shows it. That row goes only while the expanded group shows the Thread (in its tree, or as
          // a seat the extension lifted beside a collapsed delegator), so it never vanishes from the
          // view. Only an expanded group of a recognized layout has `treeBranchesByRoom`.
          if (inActivityGroup) {
            for (const threadId of treeBranchesByRoom.get(roomId)?.keys() ?? []) {
              if (parsed.seatsOfIncumbent.get(threadId)?.some((seat) => seat.roomId === roomId))
                hideStandalone(threadId);
            }
          }

          // Orphan former seats -> group footer ("群里还有 N 个已转接会话"), gated by safety rule.
          const roomOrphans = nativeOrphanByRoom.get(roomId) ?? [];
          const footerFailed = groupContext.failedNativeFooters.has(rowKey);
          if (roomOrphans.length > 0 && !footerFailed) {
            const sorted = [...roomOrphans].sort(compareSeatOlder);
            const orphanSuppressed = nativeOrphanSuppressedByRoom.get(roomId) ?? new Set<string>();
            commitSeatHide(
              sorted.map((item) => item.threadId),
              orphanSuppressed,
            );
            const mapped: OrphanFormerEntry[] = sorted.map((item) => {
              const isPlaceholder = item.placeholder === true;
              const native = isPlaceholder ? null : copyOf(item.threadId);
              const state = isPlaceholder ? null : sectionStateOf(item.threadId, native);
              const status =
                state === "running"
                  ? "ongoing"
                  : state === "pending"
                    ? "warning"
                    : state === "unread"
                      ? "done"
                      : null;
              return {
                threadId: item.threadId,
                native,
                ownTopBranch: isRecent && !isPlaceholder ? (branchOf.get(item.threadId) ?? null) : null,
                status,
                drawn:
                  native === null
                    ? {
                        info: isPlaceholder ? {} : (sectionInfo(item.threadId) ?? {}),
                        busy: isPlaceholder
                          ? null
                          : (busyStateOf(item.threadId) ??
                            (state === "running" || state === "pending"
                              ? state === "running"
                                ? "running"
                                : "waiting"
                              : null)),
                        open: item.threadId === opened,
                        ...(isPlaceholder ? { placeholder: true } : {}),
                      }
                    : null,
              };
            });
            if (opened !== null && sorted.some((item) => openWay.has(item.threadId))) {
              if (!openInFolds.has(rowKey))
                openInFolds.set(rowKey, { threadId: opened, former: true });
            }
            let byRoom = nextOrphanFormer.get(list);
            if (!byRoom) nextOrphanFormer.set(list, (byRoom = new Map()));
            byRoom.set(roomId, mapped);
            if (layout === "thread-tree" && expanded && membersContainer?.isConnected) {
              nativeFooterContainers.add(membersContainer);
              touchChildGroup(membersContainer);
            }
          }

          if (!expanded || !membersContainer || !membersContainer.isConnected) continue;

          if (layout === "role-rows") {
            // 0.47: hide delegated rows inside `[data-group-members-of]` that were safely placed.
            const touchedGuides = new Set<HTMLElement>();
            for (const delegatedRow of membersContainer.querySelectorAll<HTMLElement>(
              `[${NATIVE_DELEGATED_ATTRIBUTE}]`,
            )) {
              if (delegatedRow.closest(MOUNT_SELECTOR)) continue;
              const threadId = delegatedRow.getAttribute(NATIVE_DELEGATED_ATTRIBUTE)?.trim();
              if (!threadId || !hiddenInGroup.has(threadId)) continue;
              const branch = delegatedRow.parentElement;
              const guide = branch?.parentElement;
              if (branch && guide && guide.hasAttribute(NATIVE_DELEGATED_GUIDE_ATTRIBUTE)) {
                nextMarks.set(branch, "hidden");
                touchedGuides.add(guide);
              } else {
                nextMarks.set(delegatedRow, "hidden");
              }
            }
            // Process nested guides before outer guides so empty nested guides hide cleanly first.
            const orderedGuides = [...touchedGuides].sort((a, b) => {
              const aNested = a.getAttribute(NATIVE_DELEGATED_GUIDE_ATTRIBUTE) === "nested" ? 0 : 1;
              const bNested = b.getAttribute(NATIVE_DELEGATED_GUIDE_ATTRIBUTE) === "nested" ? 0 : 1;
              return aNested - bNested;
            });
            for (const guide of orderedGuides) {
              const directBranches = [...guide.children].filter(
                (el): el is HTMLElement =>
                  el instanceof view.HTMLElement && !el.matches(MOUNT_SELECTOR),
              );
              const visibleBranches = directBranches.filter((b) => nextMarks.get(b) !== "hidden");
              if (visibleBranches.length === 0 && directBranches.length > 0) {
                nextMarks.set(guide, "hidden");
              } else if (visibleBranches.length > 0) {
                const lastVisible = visibleBranches.at(-1);
                if (lastVisible && lastVisible !== directBranches.at(-1))
                  nextGuideEnds.add(lastVisible);
              }
            }
          } else if (layout === "thread-tree") {
            // 0.48: hide former-seat branches rendered inside the group tree (e.g. under a base
            // member) once they are safely shown under their own seat or in the group footer.
            const treeBranches = treeBranchesByRoom.get(roomId) ?? new Map<string, TreeBranchInfo>();
            for (const threadId of hiddenInGroup) {
              const target = treeBranches.get(threadId);
              if (!target || containsActiveIncumbent(target.branch, roomId)) continue;
              nextMarks.set(target.branch, "hidden");
              touchChildGroup(target.parentGroup);
            }
          }
        }

        for (const [incumbent, bucket] of seatOlderByIncumbent) {
          const sorted = [...bucket.entries].sort(compareSeatOlder);
          const older = sorted.map((item) => item.threadId);
          const placeholders = new Set(
            sorted.filter((item) => item.placeholder === true).map((item) => item.threadId),
          );
          if (older.length === 0) continue;
          const chainKey = seatFoldKey(bucket.roomId, bucket.memberId);
          reveal(chainKey, older);
          const roomState = foldingRooms.get(bucket.roomId);
          const inActivity = roomState?.isActivity === true;
          if (inActivity) {
            const activeIds = activeOlderIds(older, placeholders);
            revealActivity(chainKey, activeIds.length > 0 ? activeIds.join(",") : null);
          }
          const commitPluginSeat = (): void => {
            for (const head of bucket.suppressedHeads) addSuppressed(list, head);
            for (const threadId of older) {
              placedConsumed.add(threadId);
              hideThreadInList(threadId);
            }
          };
          const slot = options.groupHandoffs?.slot(list, incumbent);
          if (slot && slot.kind === "member") {
            groupHostedHeads.add(incumbent);
            if (
              opened !== null &&
              (openWay.has(incumbent) || older.some((threadId) => openWay.has(threadId)))
            ) {
              if (!openInFolds.has(slot.foldKey))
                openInFolds.set(slot.foldKey, { threadId: opened, former: false });
            }
            if (slot.wrapper && slot.wrapper.isConnected) {
              const mounted = mountSeatFold(
                `group\u0000${listKey(list)}\u0000${slot.roomId}\u0000${incumbent}`,
                slot.wrapper,
                "group",
                chainKey,
                incumbent,
                copyOf(incumbent),
                older,
                copyOf,
                {
                  guides: true,
                  followed: slot.followed,
                  foldContainer: slot.foldContainer,
                  indent: slot.indent,
                  threadIndent: "0px",
                  stripGroupPrefix: true,
                  placeholders,
                  isActivity: inActivity,
                  adoptedByAncestor,
                },
              );
              if (mounted) commitPluginSeat();
            } else {
              commitPluginSeat();
            }
            continue;
          }
          const nested = nestedNative.get(incumbent);
          if (nested) {
            const ancestorSlot = options.groupHandoffs?.slot(list, nested.topAncestor);
            if (ancestorSlot && ancestorSlot.kind === "member") {
              if (
                opened !== null &&
                (openWay.has(incumbent) || older.some((threadId) => openWay.has(threadId)))
              ) {
                if (!openInFolds.has(ancestorSlot.foldKey))
                  openInFolds.set(ancestorSlot.foldKey, { threadId: opened, former: false });
              }
              const mirroredHost = mirroredNested.get(incumbent);
              if (mirroredHost && mirroredHost.branch.isConnected) {
                const headRow = ownRowOfAnyBranch(mirroredHost.branch);
                const threadIndent =
                  headRow?.style.getPropertyValue(THREAD_INDENT_PROPERTY).trim() || null;
                const group = mountSeatFold(
                  `seat-child\u0000${listKey(list)}\u0000${incumbent}`,
                  mirroredHost.branch,
                  "child",
                  chainKey,
                  incumbent,
                  nested.branch,
                  older,
                  copyOf,
                  {
                    guides: false,
                    followed: false,
                    foldContainer: null,
                    indent: null,
                    threadIndent,
                    stripGroupPrefix: true,
                    placeholders,
                  },
                );
                if (group) {
                  touchChildGroup(mirroredHost.parentGroup, group);
                  commitPluginSeat();
                }
              } else {
                commitPluginSeat();
              }
            } else if (nested.branch.isConnected) {
              const headRow = ownRowOfBranch(nested.branch);
              const threadIndent =
                headRow?.style.getPropertyValue(THREAD_INDENT_PROPERTY).trim() || null;
              const group = mountSeatFold(
                `seat-child\u0000${listKey(list)}\u0000${incumbent}`,
                nested.branch,
                "child",
                chainKey,
                incumbent,
                nested.branch,
                older,
                copyOf,
                {
                  guides: false,
                  followed: false,
                  foldContainer: null,
                  indent: null,
                  threadIndent,
                  placeholders,
                },
              );
              if (group) {
                touchChildGroup(nested.parentGroup, group);
                commitPluginSeat();
              }
            }
            continue;
          }
          const topBranch = branchOf.get(incumbent);
          if (topBranch && topBranch.isConnected) {
            const mounted = mountSeatFold(
              `seat-top\u0000${listKey(list)}\u0000${incumbent}`,
              topBranch,
              "top",
              chainKey,
              incumbent,
              topBranch,
              older,
              copyOf,
              {
                guides: false,
                followed: false,
                foldContainer: null,
                indent: null,
                threadIndent: "0px",
                placeholders,
              },
            );
            if (mounted) commitPluginSeat();
          }
        }

        for (const [roomId, entries] of orphanByRoom) {
          const roomState = foldingRooms.get(roomId);
          if (!roomState || entries.length === 0) continue;
          const sorted = [...entries].sort(compareSeatOlder);
          const mapped: OrphanFormerEntry[] = sorted.map((item) => {
            const isPlaceholder = item.placeholder === true;
            const native = isPlaceholder ? null : copyOf(item.threadId);
            const ownTopBranch = isPlaceholder ? null : (branchOf.get(item.threadId) ?? null);
            const nested = isPlaceholder ? undefined : nestedNative.get(item.threadId);
            if (nested) {
              nextMarks.set(nested.branch, "hidden");
              touchChildGroup(nested.parentGroup);
            }
            const mirroredEntry = isPlaceholder ? undefined : mirroredNested.get(item.threadId);
            if (mirroredEntry) {
              nextMirrorHidden.add(mirroredEntry.branch);
              touchChildGroup(mirroredEntry.parentGroup);
            }
            const state = isPlaceholder ? null : stateOf(item.threadId, native);
            const status =
              state === "running"
                ? "ongoing"
                : state === "pending"
                  ? "warning"
                  : state === "unread"
                    ? "done"
                    : null;
            return {
              threadId: item.threadId,
              native,
              ownTopBranch,
              status,
              drawn:
                native === null
                  ? {
                      info: isPlaceholder ? {} : (info(item.threadId) ?? {}),
                      busy: isPlaceholder ? null : (busyStateOf(item.threadId) ?? null),
                      open: item.threadId === opened,
                      ...(isPlaceholder ? { placeholder: true } : {}),
                    }
                  : null,
            };
          });
          if (opened !== null && sorted.some((item) => openWay.has(item.threadId))) {
            if (!openInFolds.has(roomState.foldKey))
              openInFolds.set(roomState.foldKey, { threadId: opened, former: true });
          }
          let byRoom = nextOrphanFormer.get(list);
          if (!byRoom) nextOrphanFormer.set(list, (byRoom = new Map()));
          byRoom.set(roomId, mapped);
        }

        if (!isPinnedSection) {
          for (const id of placedConsumed) addConsumed(list, id);
        }
      }
    }

    for (const chain of chains) {
      // The chain's Threads the sidebar can show, newest first: Web lists them, or they can be drawn.
      const shown = chain.filter(
        (threadId) => listedAnywhere.has(threadId) || describable(threadId),
      );
      const [newest] = shown;
      if (newest === undefined || shown.length < 2) continue;
      for (const { list, position, branchOf, inPinned } of listed) {
        if (
          suppressedChainsByList.get(list)?.has(chain[0] ?? "") ||
          consumedByList.get(list)?.has(newest)
        )
          continue;
        if (!shown.some((threadId) => branchOf.has(threadId))) continue;
        // A list shows the chain where it lists the newest Thread; when no list does, where it
        // lists an older one, the newest drawn. Pinned shows it only where it lists the newest
        // Thread: an older Thread pinned on its own stays as Web draws it there.
        if (!branchOf.has(newest) && (inPinned || listedAnywhere.has(newest))) continue;
        const copyOf = (threadId: string): HTMLElement | null =>
          branchOf.get(threadId) ?? branchElsewhere(threadId, list);
        const slot =
          !inPinned && branchOf.has(newest)
            ? options.groupHandoffs?.slot(list, newest)
            : undefined;
        if (slot) {
          // A Thread Web shows nowhere in the list is copied from another list or drawn from watchTree.
          const drawable = shown.filter(
            (threadId) => copyOf(threadId) !== null || describable(threadId),
          );
          placeGroupChain(list, slot, chain, drawable, branchOf, copyOf);
        } else {
          // A Thread Web does not list here is a copy of its row in another list, with Web's own
          // buttons, or, listed nowhere, drawn from what the Thread tree says of it.
          const drawable = shown.filter(
            (threadId) => copyOf(threadId) !== null || describable(threadId),
          );
          placeChain(listKey(list), "top", chain, drawable, branchOf, position, copyOf, inPinned);
        }
      }
    }

    // Chains among the children of one parent, in every group of children Web shows for it. Web
    // lists every child of an expanded parent, so only the Threads it shows there take part.
    const branchesOf = new Map<string, HTMLElement[]>();
    for (const branch of (root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root).querySelectorAll<HTMLElement>(
      BRANCH_SELECTOR,
    )) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      const threadId = threadOfBranch(branch);
      if (threadId === null) continue;
      let list = branchesOf.get(threadId);
      if (!list) branchesOf.set(threadId, (list = []));
      list.push(branch);
    }
    const ownerListOf = (branch: Element): Element | null => {
      for (const list of lists.keys()) if (list.contains(branch)) return list;
      return null;
    };
    for (const chain of childChains) {
      const parentId = parentOf(chain[0] ?? "");
      if (parentId === undefined) continue;
      for (const parentBranch of branchesOf.get(parentId) ?? []) {
        const chainHead = chain[0] ?? "";
        const ownerList = ownerListOf(parentBranch);
        if (
          ownerList &&
          (suppressedChainsByList.get(ownerList)?.has(chainHead) ||
            consumedByList.get(ownerList)?.has(chainHead))
        )
          continue;
        let suppressedInNativeGroup = false;
        for (const [container, suppressed] of seatSuppressedByContainer) {
          if (container.contains(parentBranch) && suppressed.has(chainHead)) {
            suppressedInNativeGroup = true;
            break;
          }
        }
        if (suppressedInNativeGroup) continue;
        const children = parentBranch.querySelector<HTMLElement>(':scope > [role="group"]');
        if (!children) continue;
        const position = new Map<string, number>();
        const branchOf = new Map<string, HTMLElement>();
        [...children.children].forEach((child, index) => {
          if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch")) return;
          const threadId = threadOfBranch(child);
          if (threadId === null || branchOf.has(threadId)) return;
          branchOf.set(threadId, child);
          position.set(threadId, index);
        });
        const drawable = chain.filter((threadId) => branchOf.has(threadId));
        const group = placeChain(
          `child\u0000${listKey(children)}`,
          "child",
          chain,
          drawable,
          branchOf,
          position,
        );
        if (!group) continue;
        touchChildGroup(children, group);
      }
    }
    // Where Web draws the parent's guides as web.css knows them, the guide ends at the last child
    // shown: at the host's elbow, the group drawing the rest beside its line and copies, and at the
    // last of Web's own children shown when hidden ones follow it.
    for (const [children, placed] of childGroups) {
      const isMirroredGroup = children.closest(MOUNT_SELECTOR) !== null;
      // group-web.ts hides a seat it lifts out of this tree under its own mark.
      const isChildHidden = (child: HTMLElement): boolean =>
        isMirroredGroup
          ? nextMirrorHidden.has(child)
          : nextMarks.get(child) === "hidden" || child.hasAttribute(GROUPED_MARK_ATTRIBUTE);
      const allChildren = [...children.children];
      // A seat group-web.ts lifted beside its delegator is a child shown like Web's own.
      const shown = allChildren.filter(
        (child): child is HTMLElement =>
          child instanceof view.HTMLElement &&
          (child.hasAttribute("data-thread-branch") || child.hasAttribute(RAISED_SEAT_ATTRIBUTE)) &&
          !isChildHidden(child),
      );
      if (
        shown.length === 0 &&
        allChildren.length > 0 &&
        allChildren.every(
          (child) =>
            child instanceof view.HTMLElement &&
            child.hasAttribute("data-thread-branch") &&
            isChildHidden(child),
        )
      ) {
        if (isMirroredGroup) nextMirrorHidden.add(children);
        else nextMarks.set(children, "hidden");
        continue;
      }
      const sample = shown[0];
      const guides =
        children.matches(GUIDE_SELECTOR) && sample !== undefined && repaintsGuide(sample, view);
      const last = shown.at(-1);
      const addGuideEnd = (element: Element) => {
        if (isMirroredGroup) nextMirrorGuideEnds.add(element);
        else nextGuideEnds.add(element);
      };
      if (guides && last && (last !== children.lastElementChild || nativeFooterContainers.has(children)))
        addGuideEnd(last);
      for (const group of placed) {
        group.guides = guides;
        group.followed = shown.indexOf(group.host) < shown.length - 1;
        if (guides) addGuideEnd(group.host);
      }
    }

    for (const key of [...activityRevealedFolds]) {
      if (!liveActivityFoldKeys.has(key)) activityRevealedFolds.delete(key);
    }
    for (const key of [...foldsRevealedForActivity.keys()]) {
      if (!liveActivityFoldKeys.has(key)) foldsRevealedForActivity.delete(key);
    }
    for (const key of [...groups.keys()]) if (!liveGroups.has(key)) disposeGroup(key);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    setGuideEnds(nextGuideEnds);
    setMirrorHidden(nextMirrorHidden);
    setMirrorGuideEnds(nextMirrorGuideEnds);
    mirrors.release(mirrored);
    for (const host of observedHosts) {
      if (hosts.has(host)) continue;
      resizeObserver?.unobserve(host);
      observedHosts.delete(host);
    }
    for (const host of hosts) {
      if (observedHosts.has(host)) continue;
      resizeObserver?.observe(host);
      observedHosts.add(host);
    }
    for (const group of groups.values()) measure(group);
    for (const head of groupHostedHeads) holding.delete(head);
    tellClaims(holding);
    options.groupHandoffs?.publishFolded(new Set([...holding, ...seatFolded]));
    options.groupHandoffs?.publishOpens(openInFolds);
    options.groupHandoffs?.publishOrphanFormer(nextOrphanFormer);
  };

  const scheduleApply = (): void => {
    if (disposed || applyScheduled) return;
    applyScheduled = true;
    if (typeof view.requestAnimationFrame === "function") {
      rafId = view.requestAnimationFrame(() => {
        rafId = undefined;
        apply();
      });
    } else {
      queueMicrotask(apply);
    }
  };

  /** Fallback relevance check used only before `[data-cx-region="sidebar"]` mounts. */
  const touchesSidebarFallback = (mutation: MutationRecord, target: Element): boolean =>
    target.closest(SIDEBAR_REGION_SELECTOR) !== null ||
    [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) =>
        node.nodeType === 1 &&
        ((node as Element).matches(SIDEBAR_REGION_SELECTOR) ||
          (node as Element).querySelector(`${SIDEBAR_REGION_SELECTOR}, ${BRANCH_SELECTOR}`) !==
            null),
    );

  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [
      "data-row-key",
      "data-thread-branch",
      "data-session-status",
      "aria-selected",
      "aria-current",
      "aria-expanded",
      NATIVE_MEMBERS_ATTRIBUTE,
      NATIVE_MEMBER_ID_ATTRIBUTE,
      NATIVE_DELEGATED_ATTRIBUTE,
      NATIVE_THREAD_BRANCH_ATTRIBUTE,
      "hidden",
      "data-thread-parent",
      "data-thread-depth",
      "data-thread-children-more",
      "data-role-badge",
      "data-cxh-seat-badge",
      "data-group-status",
    ],
    onMutations(mutations, attached) {
      if (disposed) return;
      for (const mutation of mutations) {
        const target =
          mutation.target.nodeType === 1
            ? (mutation.target as Element)
            : mutation.target.parentElement;
        if (!target || target.closest(MOUNT_SELECTOR)) continue;
        if (!attached && !touchesSidebarFallback(mutation, target)) continue;
        if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
          continue;
        if (
          mutation.type === "childList" &&
          [...mutation.addedNodes, ...mutation.removedNodes].every(
            (node) => node.nodeType === 1 && (node as Element).matches(MOUNT_SELECTOR),
          )
        )
          continue;
        scheduleApply();
        return;
      }
    },
    onSidebarChange() {
      if (!disposed) scheduleApply();
    },
  });

  // Watch `<html lang>` directly (non-subtree) so locale switches update localized fold/time labels
  // without observing the rest of the document tree.
  const langObserver = new view.MutationObserver(() => {
    if (!disposed) scheduleApply();
  });
  langObserver.observe(root.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
    subtree: false,
  });

  /** What waits or runs below each handoff Thread, as the lines last counted it. */
  let below = "[]";
  /** Digest of `latestTree` nodes and child counts for Threads referenced by `watchGroups`. */
  let seatTreeDigest = "";
  const computeSeatTreeDigest = (): string => {
    const ctx = options.groupHandoffs?.groupContext();
    if (!ctx?.hasWatchGroups || !ctx.enabled || !ctx.snapshot) return "";
    const ids = referencedSeatThreads(ctx.snapshot);
    if (ids.length === 0) return "";
    const nodes: unknown = latestTree?.nodes;
    return JSON.stringify(
      ids.map((id) => {
        const node = isRecord(nodes) && Object.hasOwn(nodes, id) ? nodes[id] : undefined;
        return [
          id,
          isRecord(node)
            ? [node.title, node.harnessId, node.status, node.archived, node.updatedAtMs]
            : null,
          busyBelow([id]),
        ];
      }),
    );
  };
  const syncHandoffs = (): void => {
    if (disposed) return;
    const next = mergeHandoffs(latestTree, externalLinks.values());
    const nextBusy = busyThreads(next);
    // A line counts what waits or runs below the Threads it folds, which a new tree can change
    // while the handoffs and their own Threads stay as they were.
    const nextBelow = JSON.stringify(
      [...new Set(next.links.flatMap(({ target, source }) => [target, source]))].map((threadId) =>
        busyBelow([threadId]),
      ),
    );
    const nextSeatTreeDigest = computeSeatTreeDigest();
    if (
      sameHandoffs(
        { links: next.links, threads: next.threads },
        { links: handoffs.links, threads: handoffs.threads },
      ) &&
      JSON.stringify(next.corroborated) === JSON.stringify(handoffs.corroborated) &&
      JSON.stringify([...nextBusy]) === JSON.stringify([...busy]) &&
      nextBelow === below &&
      nextSeatTreeDigest === seatTreeDigest
    )
      return;
    handoffs = next;
    busy = nextBusy;
    below = nextBelow;
    seatTreeDigest = nextSeatTreeDigest;
    options.groupHandoffs?.publishHandoffs(next);
    scheduleApply();
  };

  // codexhost pushes a new tree when a handoff starts a Thread, and whenever a Thread's title,
  // state or archiving changes; most of those leave the handoffs as they were.
  const stopWatching =
    typeof threads.watchTree === "function"
      ? threads.watchTree((tree) => {
          if (disposed) return;
          latestTree = tree;
          syncHandoffs();
        })
      : () => undefined;
  const stopThreadLinks = api.signal.aborted
    ? () => undefined
    : subscribeThreadLinks(root, (next) => {
        if (disposed) return;
        if (!applyThreadLinksSnapshot(externalLinks, next)) return;
        syncHandoffs();
      });
  // A drawn row of the open Thread shows it open, as Web's own row of it would.
  let stopSession: (() => void) | undefined;
  const session = (api as WebExtensionApi & WebActiveSessionApi).session;
  if (typeof session?.getActive === "function" && typeof session.onChange === "function") {
    try {
      activeThreadId = session.getActive()?.id ?? null;
      stopSession = session.onChange((active) => {
        const threadId = active?.id ?? null;
        if (disposed || threadId === activeThreadId) return;
        activeThreadId = threadId;
        scheduleApply();
      });
    } catch (error) {
      if (!api.signal.aborted) console.warn("codexhost did not tell the open Thread", error);
    }
  }
  const stopGroupSlots = options.groupHandoffs?.subscribeSlots(scheduleApply);
  const stopGroupContext = options.groupHandoffs?.subscribeContext(() => {
    seatTreeDigest = computeSeatTreeDigest();
    scheduleApply();
  });
  // Drawn rows show a relative time; a pass a minute keeps it current.
  const timer = view.setInterval(scheduleApply, 60_000);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stopGroupSlots?.();
    stopGroupContext?.();
    stopWatching();
    stopThreadLinks();
    stopSession?.();
    view.clearInterval(timer);
    if (rafId !== undefined) view.cancelAnimationFrame?.(rafId);
    sidebarObserver.stop();
    langObserver.disconnect();
    resizeObserver?.disconnect();
    mirrors.dispose();
    for (const key of [...groups.keys()]) disposeGroup(key);
    if (!api.signal.aborted) {
      for (const element of [...marks.keys()]) setMark(element, null);
      setGuideEnds(new Set());
    }
    setMirrorHidden(new Set());
    setMirrorGuideEnds(new Set());
    marks.clear();
    guideEnds.clear();
    tellClaims(new Set());
    options.groupHandoffs?.publishOpens(new Map());
    options.groupHandoffs?.publishOrphanFormer(new Map());
    options.groupHandoffs?.publishHandoffs(EMPTY_MERGED_HANDOFFS);
  };
  api.track(dispose);
  return dispose;
}
