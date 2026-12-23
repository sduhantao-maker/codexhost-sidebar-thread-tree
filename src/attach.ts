import type { DesktopExtensionApiV1, DesktopSidebarRow } from "@codexhost/shared-contracts";
import { SIDEBAR_TREE_NODE_ATTRIBUTE, SIDEBAR_TREE_TITLE_CLASS } from "./dom.js";

/** Option/Alt reserves an explicit move gesture without taking over native reference drags. */
export function installThreadAttach(
  api: DesktopExtensionApiV1,
  doc: Document,
  rows: () => readonly DesktopSidebarRow[],
  parents: () => Readonly<Record<string, string>>,
  reveal: (id: string) => void,
  chinese: () => boolean,
): () => void {
  const attach = api.threads.attach;
  const view = doc.defaultView;
  if (!attach || !view) return () => {};
  const controller = new view.AbortController();
  const { signal } = controller;
  const options = { capture: true, signal };
  const status = doc.createElement("div");
  status.className = "cxh-tree-drop-status";
  status.setAttribute("role", "status");
  status.hidden = true;
  api.dom.mount(status, doc.body);
  let timer: number | undefined;
  let active: { id: string; pointer: number; x: number; y: number } | undefined;
  let marked: HTMLElement | undefined;
  let pending = false;

  const identify = (element: Element | null) => {
    const row = element?.closest<HTMLElement>(
      `[${SIDEBAR_TREE_NODE_ATTRIBUTE}], [data-app-action-sidebar-thread-row]`,
    );
    if (!row) return;
    const id =
      row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) ??
      rows().find((r) => r.element === row && r.isLocal && r.isConnected())?.threadId;
    if (id) return { row, id };
  };

  const target = (event: PointerEvent) => {
    if (!active || Math.hypot(event.clientX - active.x, event.clientY - active.y) < 6) return;
    const hit = identify(doc.elementFromPoint(event.clientX, event.clientY));
    if (!hit) return;
    const tree = parents();
    if (tree[active.id] === hit.id) return;
    const seen = new Set([active.id]);
    for (
      let id: string | undefined = hit.id;
      id;
      id = Object.hasOwn(tree, id) ? tree[id] : undefined
    ) {
      if (seen.has(id)) return;
      seen.add(id);
    }
    return hit;
  };

  const mark = (row?: HTMLElement) => {
    if (marked === row) return;
    if (marked && !api.signal.aborted) api.dom.unmark(marked, "drop-target");
    marked = row;
    if (row) api.dom.mark(row, "drop-target");
  };

  const cancel = () => {
    if (!active) return;
    const { pointer } = active;
    active = undefined;
    if (doc.body.hasPointerCapture(pointer)) doc.body.releasePointerCapture(pointer);
    mark();
    status.hidden = true;
  };

  const move = async (child: string, parent: string) => {
    pending = true;
    try {
      await attach(child, parent);
      // watchTree is authoritative, whether its notification precedes or follows this reply.
      if (!signal.aborted) reveal(parent);
    } catch {
      if (signal.aborted) return;
      status.textContent = chinese() ? "无法移动会话，请重试" : "Could not move thread. Try again.";
      status.hidden = false;
      timer = view.setTimeout(() => {
        status.hidden = true;
      }, 3000);
    } finally {
      pending = false;
    }
  };

  view.addEventListener(
    "pointerdown",
    (event) => {
      if (
        active ||
        pending ||
        !event.altKey ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.pointerType === "touch"
      )
        return;
      const el = event.target;
      if (
        !(el instanceof view.Element) ||
        el.closest("input, textarea, [contenteditable=true]") ||
        !el.closest(
          `[data-thread-title], [data-interactive-row-button], [data-interactive-row-link], .${SIDEBAR_TREE_TITLE_CLASS}`,
        )
      )
        return;
      const source = identify(el);
      if (!source) return;
      event.preventDefault();
      event.stopPropagation();
      view.clearTimeout(timer);
      doc.body.setPointerCapture(event.pointerId);
      active = { id: source.id, pointer: event.pointerId, x: event.clientX, y: event.clientY };
      status.textContent = chinese()
        ? "拖到父会话上 · Esc 取消"
        : "Drop on a parent · Esc to cancel";
      status.hidden = false;
    },
    options,
  );
  view.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId !== active?.pointer) return;
      if (!(event.buttons & 1)) return cancel();
      mark(target(event)?.row);
    },
    options,
  );
  view.addEventListener(
    "pointerup",
    (event) => {
      if (!active || event.pointerId !== active.pointer) return;
      const child = active.id;
      const hit = target(event);
      cancel();
      if (hit) void move(child, hit.id);
    },
    options,
  );
  view.addEventListener(
    "keydown",
    (event) => {
      if (active && event.key === "Escape") {
        event.stopPropagation();
        cancel();
      }
    },
    options,
  );
  view.addEventListener("blur", cancel, { signal });
  doc.body.addEventListener("lostpointercapture", cancel, { signal });
  view.addEventListener("pointercancel", cancel, options);
  return () => {
    controller.abort();
    cancel();
    view.clearTimeout(timer);
    status.remove();
  };
}
