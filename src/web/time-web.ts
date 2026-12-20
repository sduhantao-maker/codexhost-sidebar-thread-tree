import type { WebExtensionApi } from "@codexhost/shared-contracts";
import { MOUNT_SELECTOR } from "./mirror.js";
import { SIDEBAR_REGION_SELECTOR, createSidebarObserver } from "./sidebar-observer.js";

/**
 * The time of a row the extension draws, at rest.
 *
 * From codexhost 0.50, Web's rows show no time at rest: the time cell collapses until the row is
 * under the pointer, has focus within or has its menu open, and only a cell with a state of its own
 * (a state dot) stays (`.timeStatus`). Earlier versions show the time at rest. A row the extension
 * draws (`[data-cxh-time]`, drawn-row.ts) is a copy of one of Web's rows, whichever the page offers
 * first, so its cell carries that row's classes, the state's too when that row had a state, and
 * then Web's rule leaves it showing at rest. Which row it copied would decide whether the drawn
 * row shows a time.
 *
 * So the drawn cell does not take Web's rule from its classes. This reads from Web's own plain
 * time cells at rest (a row's cell with a time in it and no state of its own) whether they collapse,
 * as their layout says, not as a version does, and marks the document while they do; web.css then
 * collapses drawn cells at rest the same way and shows them under the pointer or focus. What was
 * read stays when no plain cell is on the page, as in the Activity view, where every row has a
 * state. Web's own cells and the state dots are left as they are.
 */
export const TIME_HIDDEN_AT_REST_MARK = "time-hidden-at-rest";

/** How many of Web's plain time cells one reading looks at. */
const SAMPLE_SIZE = 6;
const ROW_ACTIONS_SELECTOR = "[data-row-actions]";

type View = Window & typeof globalThis;

/** Web's own plain time cells in `scope`, of rows that are neither under the pointer nor focused. */
function plainTimeCells(scope: ParentNode): HTMLElement[] {
  const cells: HTMLElement[] = [];
  for (const actions of scope.querySelectorAll(`[data-row-key] ${ROW_ACTIONS_SELECTOR}`)) {
    const row = actions.closest("[data-row-key]");
    if (!row || row.closest(MOUNT_SELECTOR) || !row.hasAttribute("data-thread-depth")) continue;
    // The cell before the row's buttons: a time, or a state's dot.
    const cell = actions.parentElement?.firstElementChild;
    if (!cell || cell === actions || cell.nodeType !== 1) continue;
    if (cell.hasAttribute("data-session-status") || !cell.textContent?.trim()) continue;
    if (row.matches(":hover, :focus-within")) continue;
    cells.push(cell as HTMLElement);
    if (cells.length >= SAMPLE_SIZE) break;
  }
  return cells;
}

/**
 * Whether Web's plain time cells are collapsed or transparent at rest, or null when the page shows
 * none. One collapsed cell is enough: a cell that is only on its way to collapse after the pointer
 * left does not make the rest of them show.
 */
function collapsedAtRest(scope: ParentNode, view: View): boolean | null {
  const cells = plainTimeCells(scope);
  if (cells.length === 0) return null;
  return cells.some((cell) => {
    const style = view.getComputedStyle(cell);
    return Number.parseFloat(style.maxWidth) === 0 || Number(style.opacity) === 0;
  });
}

/** Marks the document while Web's own rows show no time at rest (see the header). */
export function activateWebRowTimes(api: WebExtensionApi): () => void {
  const root = document;
  const view = (root.defaultView ?? window) as View;
  let disposed = false;
  let marked = false;
  let scheduled = false;
  let rafId: number | undefined;

  const read = (): void => {
    scheduled = false;
    rafId = undefined;
    if (disposed || api.signal.aborted) return;
    const collapsed = collapsedAtRest(root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root, view);
    if (collapsed === null || collapsed === marked) return;
    marked = collapsed;
    if (marked) api.dom.mark(root.documentElement, TIME_HIDDEN_AT_REST_MARK);
    else api.dom.unmark(root.documentElement, TIME_HIDDEN_AT_REST_MARK);
  };

  const schedule = (): void => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function") rafId = view.requestAnimationFrame(read);
    else queueMicrotask(read);
  };

  /** What the extension itself changes in the sidebar says nothing of Web's rows. */
  const isOwnMutation = (mutation: MutationRecord): boolean => {
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx")) return true;
    const target =
      mutation.target.nodeType === 1 ? (mutation.target as Element) : mutation.target.parentElement;
    if (target?.closest(MOUNT_SELECTOR)) return true;
    return (
      mutation.type === "childList" &&
      [...mutation.addedNodes, ...mutation.removedNodes].every(
        (node) => node.nodeType === 1 && (node as Element).matches(MOUNT_SELECTOR),
      )
    );
  };

  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: ["data-row-key", "data-row-actions", "data-session-status", "data-thread-depth"],
    onMutations(mutations) {
      if (mutations.some((mutation) => !isOwnMutation(mutation))) schedule();
    },
    onSidebarChange() {
      schedule();
    },
  });
  schedule();

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    sidebarObserver.stop();
    if (rafId !== undefined) view.cancelAnimationFrame?.(rafId);
    // After an abort, the host takes its marks away itself.
    if (!api.signal.aborted && marked) api.dom.unmark(root.documentElement, TIME_HIDDEN_AT_REST_MARK);
    marked = false;
  };
  api.track(dispose);
  return dispose;
}
