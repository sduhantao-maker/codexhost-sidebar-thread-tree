import type { ThreadGroupsSnapshot, ThreadTreeSnapshot, WebExtensionApi } from "@codexhost/shared-contracts";
import { alignBranchThreadIndent, drawThreadBranch } from "./drawn-row.js";
import type { RememberedGroupAvatarItem } from "./group-avatars.js";
import { threadIdOfRow } from "./handoff-web.js";
import { MIRROR_KEY_ATTRIBUTE, MOUNT_SELECTOR, mirrorOf, openMenuAt, type MirrorWatch, type View } from "./mirror.js";
import { paintChildSummary } from "./nested-summary.js";

export interface NestedSeats {
  order: string[];
  reliableOrder: boolean;
  labels: Map<string, string>;
  nested: Set<string>;
  /** Threads shown on another Thread's line and hidden in their own tree: not counted below it. */
  hidden: ReadonlySet<string>;
  parents: Map<string, string>;
  children: Map<string, string[]>;
  branches: Map<string, HTMLElement>;
}

const nodeOf = (tree: ThreadTreeSnapshot | null, id: string) =>
  (tree?.nodes as Readonly<Record<string, ThreadTreeSnapshot["nodes"][keyof ThreadTreeSnapshot["nodes"]]>> | undefined)?.[id];

const rowSelector = '[role="treeitem"][data-row-key]';
const copySelector = `[${MIRROR_KEY_ATTRIBUTE}]`;

/** Index only host rows. Several lists can display the same thread with different expand states. */
export function indexSeatTree(scope: Element, tree: ThreadTreeSnapshot | null) {
  const parents = new Map<string, string>(Object.entries(tree?.parents ?? {}));
  const branches = new Map<string, HTMLElement[]>();
  const prefixLabels = new Map<string, Map<string, string>>();
  for (const row of scope.querySelectorAll<HTMLElement>(rowSelector)) {
    if (row.closest(MOUNT_SELECTOR)) continue;
    const branch = row.closest<HTMLElement>("[data-thread-branch]");
    if (!branch || row.closest('[role="group"], [data-thread-branch]') !== branch) continue;
    const id = threadIdOfRow(row, branch);
    if (!id) continue;
    const sources = branches.get(id) ?? [];
    sources.push(branch);
    branches.set(id, sources);
    if (!parents.has(id)) {
      const hint = row.getAttribute("data-thread-parent");
      const enclosing = branch.parentElement?.closest("[data-thread-branch]")?.getAttribute("data-thread-branch");
      const parent = enclosing || (hint && !/^(?:recent-group|pinned-group|group):/.test(hint) ? hint : null);
      if (parent && parent !== id) parents.set(id, parent);
    }
    const roomId = row.querySelector("[data-group-prefix]")?.getAttribute("data-group-room-id");
    if (roomId) {
      const members = prefixLabels.get(roomId) ?? new Map<string, string>();
      members.set(id, row.querySelector("[data-role-badge]")?.textContent?.trim() ?? "");
      prefixLabels.set(roomId, members);
    }
  }
  const children = new Map<string, string[]>();
  for (const [child, parent] of parents) {
    const siblings = children.get(parent) ?? [];
    siblings.push(child);
    children.set(parent, siblings);
  }
  return { parents, children, branches, prefixLabels };
}

/** The group's seats and the tree around them; null when the tree loops. `nested` may be empty. */
export function nestedSeatsIn(
  roomId: string, preferred: Element, groups: ThreadGroupsSnapshot | null, index: ReturnType<typeof indexSeatTree>,
  hidden: ReadonlySet<string> = new Set(),
): NestedSeats | null {
  const labels = new Map<string, string>();
  let reliableOrder = groups !== null;
  if (groups) {
    // The host iterates room.members. Shared keys first inserted for a different room
    // and integer object keys do not preserve this room's insertion order.
    for (const [id, entries] of Object.entries(groups.memberships)) {
      const seat = entries.find(entry => entry.roomId === roomId && entry.status !== "removed");
      if (!seat) continue;
      labels.set(id, seat.displayName.trim());
      if (entries[0]?.roomId !== roomId || (String(Number(id) >>> 0) === id && Number(id) < 0xffffffff))
        reliableOrder = false;
    }
  } else {
    for (const [id, label] of index.prefixLabels.get(roomId) ?? []) labels.set(id, label);
  }
  const nested = new Set<string>();
  for (const id of labels.keys()) {
    const seen = new Set([id]);
    for (let parent = index.parents.get(id); parent; parent = index.parents.get(parent)) {
      if (seen.has(parent)) return null;
      seen.add(parent);
      if (labels.has(parent)) nested.add(id);
    }
  }
  const branches = new Map<string, HTMLElement>();
  for (const [id, sources] of index.branches)
    branches.set(id, sources.find(branch => preferred.contains(branch)) ?? sources[0]!);
  return { parents: index.parents, children: index.children, branches, labels, nested, hidden, order: [...labels.keys()], reliableOrder };
}

/** Whether a promoted seat, or a Thread shown on another line, sits anywhere below `id`. */
export function movedFrom(id: string, model: NestedSeats): boolean {
  const seen = new Set([id]);
  const queue = [...(model.children.get(id) ?? [])];
  for (let i = 0; i < queue.length; i++) {
    const child = queue[i]!;
    if (seen.has(child)) continue;
    if (model.nested.has(child) || model.hidden.has(child)) return true;
    seen.add(child);
    queue.push(...(model.children.get(child) ?? []));
  }
  return false;
}

/** Lists the descendants still shown below `id`, stopping at promoted seats and hidden Threads. */
export function retainedDescendants(id: string, model: NestedSeats): string[] {
  const seen = new Set([id]);
  const result: string[] = [];
  const queue = [...(model.children.get(id) ?? [])];
  for (let i = 0; i < queue.length; i++) {
    const child = queue[i]!;
    if (seen.has(child) || model.nested.has(child) || model.hidden.has(child)) continue;
    seen.add(child);
    result.push(child);
    queue.push(...(model.children.get(child) ?? []));
  }
  return result;
}

export function descendantActivity(ids: readonly string[], model: NestedSeats, tree: ThreadTreeSnapshot | null) {
  let running = 0, waiting = 0, unread = 0;
  for (const id of ids) {
    const branch = model.branches.get(id);
    const state = branch?.querySelector(rowSelector)?.querySelector("[data-session-status]")?.getAttribute("data-session-status");
    const status = nodeOf(tree, id)?.status;
    if (status === "waiting" || state === "warning") waiting++;
    else if (status === "running" || state === "ongoing") running++;
    else if (state === "done") unread++;
  }
  return { running, waiting, unread };
}

export interface DrawContext {
  root: Document;
  view: View;
  api: WebExtensionApi;
  tree: ThreadTreeSnapshot | null;
  activeId: string | null;
  mirrors: MirrorWatch;
  mirrored: Set<HTMLElement>;
  remembered: Set<string>;
  onToggle: () => void;
  openThread: (id: string) => void;
  detailed: boolean;
  chinese: boolean;
  now: number;
  nativeDepth: boolean;
  /** The Role portrait remembered for the seat a Thread holds in this group, when one is to show. */
  portraitOf?: (threadId: string) => RememberedGroupAvatarItem | null;
}

/** Keep the wrapper stable for an independently mounted handoff chain underneath the seat. */
export function drawNestedBranch(
  wrapper: HTMLElement, id: string, model: NestedSeats, foldKey: string, depth: number, ctx: DrawContext,
) {
  const { root, tree, mirrored, mirrors, chinese } = ctx;
  const key = JSON.stringify(["nested-seat", foldKey, id]);
  const expanded = ctx.remembered.has(key);
  const native = model.branches.get(id);
  const node = nodeOf(tree, id);
  const label = model.labels.get(id);
  const children = (model.children.get(id) ?? []).filter(child => !model.nested.has(child) && !model.hidden.has(child));
  const retained = retainedDescendants(id, model);
  const activity = descendantActivity(retained, model, tree);
  const indent = Math.min(ctx.nativeDepth ? depth : depth - 1, 3) * 24;
  const portrait = native ? null : (ctx.portraitOf?.(id) ?? null);
  const sig = JSON.stringify([id, label, depth, native ? mirrors.signature(native) : node, ctx.activeId === id,
    expanded, retained.length, activity, ctx.detailed, chinese, !native && Math.floor(ctx.now / 60_000), portrait]);
  if (native) mirrored.add(native);
  let branch = wrapper.querySelector<HTMLElement>(":scope > [data-thread-branch]");
  if (!branch || wrapper.dataset.signature !== sig) {
    const source = native?.querySelector<HTMLElement>(rowSelector);
    const copy = native ? mirrorOf(native) : drawThreadBranch(root, ctx.api, ctx.now, chinese, id, {
      ...(node?.title || label ? { title: node?.title || label! } : {}),
      ...(node?.harnessId ? { agent: node.harnessId } : {}),
      ...(node?.updatedAtMs !== undefined ? { updatedAt: node.updatedAtMs } : {}),
    }, { portrait });
    const row = copy?.querySelector<HTMLElement>(copySelector);
    if (!copy || !row) return;
    for (const child of [...copy.children]) if (!child.contains(row)) child.remove();
    // Map the actual controls before changing the copy's summary, icon or seat label.
    const sourceButtons = [...source?.querySelectorAll<HTMLElement>("button") ?? []].filter(b => !b.closest(MOUNT_SELECTOR));
    const originals = new Map([...row.querySelectorAll<HTMLElement>("button")].map((b, i) => [b, sourceButtons[i]]));
    const summary = row.querySelector<HTMLElement>("[data-thread-summary]");
    const summaryClass = summary?.className;
    // codexhost 0.50 keeps a collapsed parent's Role label in its summary line, not before the
    // title. Shown expanded here, the row gets the label where codexhost puts an expanded
    // parent's, in the title group ahead of the title, and the collapsed line's Role text goes.
    const roleLabel = expanded && children.length > 0 ? summary?.querySelector("[data-role-badge]") : null;
    if (roleLabel) row.querySelector("[data-session-title]")?.before(roleLabel);
    summary?.remove();
    row.querySelector("[data-thread-ring]")?.remove();
    for (const prefix of row.querySelectorAll<HTMLElement>("[data-group-prefix]")) {
      prefix.removeAttribute("data-group-prefix");
      prefix.setAttribute("data-cxh-group-prefix", "");
      prefix.hidden = true;
    }
    alignBranchThreadIndent(copy, indent + "px");
    row.setAttribute("data-thread-depth", String(depth));
    row.setAttribute("aria-level", String(depth + 1));
    row.tabIndex = 0;
    if (!native) {
      if (node?.status === "running" || node?.status === "waiting") row.dataset.cxhThreadStatus = node.status;
      if (ctx.activeId === id) {
        row.setAttribute("aria-current", "page");
        row.setAttribute("aria-selected", "true");
      }
    }
    if (label && !row.querySelector("[data-role-badge]")) {
      const badge = root.createElement("span");
      badge.className = "cxh-seat-badge";
      badge.dataset.cxhSeatBadge = "";
      badge.textContent = label;
      badge.title = label;
      const accent = row.querySelector<HTMLElement>("[data-role-avatar]")?.style.getPropertyValue("--role-avatar-ring");
      if (accent) badge.style.setProperty("--role-accent", accent);
      row.querySelector("[data-session-title]")?.before(badge);
    }
    const oldToggle = row.querySelector<HTMLButtonElement>("button[data-thread-icon-toggle]");
    if (children.length) {
      row.setAttribute("aria-expanded", String(expanded));
      const toggle = oldToggle ?? root.createElement("button");
      if (!oldToggle) {
        const icon = row.querySelector<HTMLElement>('[data-role-avatar], [data-harness-id]');
        if (icon) {
          icon.replaceWith(toggle);
          toggle.append(icon);
        } else row.prepend(toggle);
        toggle.className = "cxh-nested-toggle";
        toggle.type = "button";
      }
      toggle.setAttribute("data-thread-icon-toggle", "true");
      toggle.dataset.cxhNestedToggle = "";
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.tabIndex = 0;
      toggle.setAttribute("aria-label", chinese
        ? `${expanded ? "收起" : "展开"} ${retained.length} 个子会话`
        : `${expanded ? "Collapse" : "Expand"} ${retained.length} child sessions`);
      if (ctx.detailed && !expanded) {
        const line = root.createElement("button");
        line.type = "button";
        line.className = summaryClass || "cxh-nested-summary";
        line.dataset.cxhNestedToggle = "";
        line.setAttribute("data-thread-summary", "");
        line.setAttribute("aria-expanded", "false");
        paintChildSummary(line, retained.length, activity.running, activity.waiting, activity.unread, chinese);
        row.append(line);
      }
    } else {
      row.removeAttribute("aria-expanded");
      if (oldToggle) {
        const identity = root.createElement("span");
        identity.className = oldToggle.className;
        identity.append(...oldToggle.childNodes);
        identity.lastElementChild?.matches('[aria-hidden="true"]') && identity.lastElementChild.remove();
        oldToggle.replaceWith(identity);
      }
    }
    const toggleOrOpen = (event: Event) => {
      const target = event.target as Element;
      const button = target.closest<HTMLElement>("button");
      if (button?.hasAttribute("data-cxh-nested-toggle")) {
        if (expanded) ctx.remembered.delete(key);
        else ctx.remembered.add(key);
        ctx.onToggle();
      } else if (source) {
        if (button?.getAttribute("aria-haspopup") === "menu") {
          const rect = button.getBoundingClientRect();
          openMenuAt(ctx.view, source, rect.left, rect.bottom);
        } else (button && originals.get(button) || source).click();
      } else ctx.openThread(id);
    };
    row.addEventListener("click", event => {
      event.preventDefault(); event.stopPropagation(); toggleOrOpen(event);
    });
    row.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) toggleOrOpen(event);
    });
    row.addEventListener("contextmenu", event => {
      event.preventDefault(); event.stopPropagation();
      if (source) openMenuAt(ctx.view, source, event.clientX, event.clientY);
    });
    if (branch) branch.replaceWith(copy);
    else wrapper.prepend(copy);
    branch = copy;
    wrapper.dataset.signature = sig;
  }
  if (!expanded || !children.length) return;
  let group = branch.querySelector<HTMLElement>(":scope > [data-cxh-nested-children]");
  if (!group) {
    group = root.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("data-cxh-nested-children", "");
    group.className = root.querySelector('[data-thread-guide]')?.className ?? "";
    if (depth < 3) group.setAttribute("data-thread-guide", "");
    group.style.setProperty("--dsh-thread-guide-indent", indent + "px");
    branch.append(group);
  }
  const previous = new Map([...group.children].map(el => [(el as HTMLElement).dataset.thread, el as HTMLElement]));
  const items = children.map(child => {
    const item = previous.get(child) ?? root.createElement("div");
    item.dataset.thread = child;
    item.className = branch.className;
    drawNestedBranch(item, child, model, foldKey, depth + 1, ctx);
    return item;
  });
  if (items.length !== group.children.length || items.some((item, i) => group.children[i] !== item))
    group.replaceChildren(...items);
}
