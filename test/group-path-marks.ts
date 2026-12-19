// Reading what path-web.ts marks for the way and the tone, by the names of what it marks.
export const MARK = "data-cx-ext-sidebar-thread-tree-";

/** What the page marks, read the way the extension writes it: a host mark, or its own attribute. */
export function placeOf(el: Element): string | null {
  const places = [
    el.hasAttribute(`${MARK}path`) && "group",
    el.hasAttribute(`${MARK}path-pass`) && "pass",
    el.hasAttribute(`${MARK}path-turn`) && "turn",
  ].filter(Boolean);
  const own = el.getAttribute("data-cxh-path");
  if (own !== null) places.push(own);
  return places.length > 0 ? places.join("+") : null;
}

export function toneOf(el: Element): string | null {
  if (el.hasAttribute(`${MARK}tone-full`)) return "full";
  if (el.hasAttribute(`${MARK}tone-dim`)) return "dim";
  return el.getAttribute("data-cxh-tone");
}

export const HIDDEN = `[${MARK}grouped], [${MARK}hidden], [data-cxh-hidden]`;

/** A short, readable name for what an element is on the page. */
export function nameOf(el: Element): string {
  const hidden = el.closest(HIDDEN) ? " (hidden)" : "";
  if (el.hasAttribute("data-group-thread-branch")) return "group";
  const thread = el.getAttribute("data-thread-branch");
  if (thread) return thread + hidden;
  const raised = el.getAttribute("data-cxh-raised-seat");
  if (raised) return `raised ${raised}`;
  const item = el.getAttribute("data-thread");
  if (item) {
    const kind = el.classList.contains("cxh-group-former-row")
      ? "row"
      : el.classList.contains("cxh-group-member")
        ? "member"
        : "item";
    return `${kind} ${item}`;
  }
  if (el.hasAttribute("data-cxh-sibling"))
    return `unit ${el.querySelector("[data-thread-branch]")?.getAttribute("data-thread-branch") ?? "?"}`;
  if (el.hasAttribute("data-cxh-level"))
    return `fold of ${el.parentElement ? nameOf(el.parentElement) : "?"}`;
  if (el.classList.contains("cxh-group-former-fold")) return "former line";
  if (el.classList.contains("cxh-group-fold")) return "fold";
  if (el.getAttribute("role") === "group") {
    const parent = el.parentElement;
    if (parent?.hasAttribute("data-group-thread-branch")) return "trunk";
    return `${parent ? nameOf(parent) : "?"}'s children${hidden}`;
  }
  return el.tagName.toLowerCase();
}

/** Every element on the way inside `scope`, in document order, hidden ones too. */
export function way(scope: Element): string[] {
  const found: string[] = [];
  for (const el of scope.querySelectorAll("*")) {
    const place = placeOf(el);
    if (place !== null) found.push(`${place} ${nameOf(el)}`);
  }
  return found;
}

/**
 * The tone of every shown group of guides inside `scope`, and of the container of a group the
 * extension draws, where it has one.
 */
export function tones(scope: Element): Record<string, string> {
  const found: Record<string, string> = {};
  for (const el of scope.querySelectorAll('[role="group"][data-thread-guide], .cxh-group-fold')) {
    if (el.closest(HIDDEN)) continue;
    const tone = toneOf(el);
    if (el.classList.contains("cxh-group-fold") && tone === null) continue;
    found[nameOf(el)] = tone ?? "-";
  }
  return found;
}

/** Everything the extension marked under `scope` for the way or the tone, hidden ones too. */
export const marked = (scope: Element): number =>
  [...scope.querySelectorAll("*")].filter((el) => placeOf(el) !== null || toneOf(el) !== null)
    .length;

