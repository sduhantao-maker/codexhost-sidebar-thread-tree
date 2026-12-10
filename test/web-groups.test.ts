// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  desktopExtensionSettingFieldSchema,
  threadTreeSnapshotSchema,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import {
  FOLD_GROUP_MEMBERS_SETTING,
  GROUP_FOLDS_KEY,
  GROUP_SEATS_KEY,
  MAX_REMEMBERED_SEATS,
  SEAT_REFRESH_INTERVAL_MS,
  activateWebGroups,
  foldGroupMembersOf,
  formerGroupOf,
  type WebGroupOptions,
} from "../src/web/group-web.js";
import { createGroupSeatHistory } from "../src/web/group-seats.js";
import { WEB_HANDOFF_FOLDS_KEY } from "../src/web/handoff-web.js";
import { activate } from "../src/web/index.js";
import { THREAD_LINKS_EVENT, type ThreadLinksV1 } from "../src/thread-links.js";
import { afterFrames as settle } from "./after-frames.js";

/**
 * Group chats in codexhost Web's sidebar (group-web.ts): the member Threads of a group fold under
 * the group's row in Recent. The sidebar is built as codexhost 0.33.0 renders it
 * (WorkspaceBrowser.tsx, GroupSidebarRow.tsx, SessionGroupPrefix.tsx, Rows.tsx), with the build's
 * generated class names spelled plainly.
 */

const ID = "sidebar-thread-tree";
const MARK = `data-cx-ext-${ID}-`;
const MOUNT = "data-cx-web-ext-mount";
const cleanups: Array<() => void> = [];
const WEB_CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
  "utf8",
);
const FINE_POINTER = "@media (hover: hover) and (pointer: fine)";
const NO_FINE_POINTER = "@media not ((hover: hover) and (pointer: fine))";

/**
 * codexhost Web's own rules for a group's row (GroupSidebar.module.css) and the extension's, as on
 * a computer with a mouse or on a touch screen: jsdom matches no media feature, so the test answers
 * the ones the stylesheets ask.
 */
function useStyles(finePointer = true): void {
  const style = document.createElement("style");
  style.textContent = `
.groupRow {
  --dsh-row-surface: var(--dsw-specific-sidebar-fill);
  position: relative;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 0 8px;
}
.groupRow:hover {
  --dsh-row-surface: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, var(--dsw-specific-sidebar-fill));
  background: var(--dsh-row-surface);
}
.groupRow.selected {
  --dsh-row-surface: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, var(--dsw-specific-sidebar-fill));
  background: var(--dsh-row-surface);
}
.groupRow.selected:hover {
  --dsh-row-surface: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, var(--dsw-specific-sidebar-fill));
}
.avatarSlot { display: inline-flex; align-items: center; }
.stack { display: inline-flex; }
.groupTitle { flex: 1 1 auto; min-width: 0; }
${WEB_CSS}`
    .replaceAll(NO_FINE_POINTER, finePointer ? "@media not all" : "@media all")
    .replaceAll(FINE_POINTER, finePointer ? "@media all" : "@media not all")
    .replaceAll("@media (hover: hover)", finePointer ? "@media all" : "@media not all");
  document.head.append(style);
}

/** jsdom matches :hover from the latest mouse event, and keeps styles until the DOM changes. */
function pointAt(target: Element, type: "mouseover" | "mouseout" = "mouseover"): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  document.body.toggleAttribute("data-pointer-moved");
}

/** Focus as Tab moves it, which shows as :focus-visible. */
function tabTo(target: HTMLElement): void {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  target.focus();
  document.body.toggleAttribute("data-focus-moved");
}

function press(target: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  document.documentElement.lang = "zh-CN";
});

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.lang = "";
  localStorage.clear();
});

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** A Thread row of Web's: a group chat's member when `group` names the group. */
interface Thread {
  id: string;
  title?: string;
  group?: string;
  role?: string;
  /** `data-session-status` of the row's time cell: running, waiting for the user, or unread. */
  status?: "ongoing" | "warning" | "done";
  current?: boolean;
  /** A collapsed parent: its summary line (Detailed style) or the ring round its icon (Compact). */
  collapsed?: "summary" | "ring";
  /** From codexhost 0.34.0 on, the prefix also carries its group's id. */
  groupId?: string;
  /** Web's row key: `recent:`, `session:` (a folder, a section, Pinned) or `linked:<folder>:`. */
  rowKey?: string;
  /** The Threads this one delegated to, listed below it while its tree is expanded. */
  children?: readonly Thread[];
}

/** A group chat's row. */
interface Room {
  id: string;
  name: string;
  /** What the row's name carries as its title; a remote group's adds its Host. */
  title?: string;
}

/** A group's row in the Group chats or Pinned section: its member count, or a status mark. */
interface CountedRoom extends Room {
  count?: string;
  status?: { state: "ongoing" | "warning" | "done"; label: string };
}

type Entry = { thread: Thread } | { room: Room };

function element(html: string): HTMLElement {
  const template = document.createElement("template");
  template.innerHTML = html.trim();
  return template.content.firstElementChild as HTMLElement;
}

/** GroupSidebarRow.tsx: the avatars, the name, then the trailing cell and the menu button. */
function groupItem(key: string, room: Room, meta: string): HTMLElement {
  return element(`<div>
    <div data-slot="sidebar.workspaces.groups.row" style="display: contents;">
      <div role="treeitem" tabindex="-1" data-row-key="${key}:${room.id}" data-group-room-id="${room.id}" aria-selected="false" class="groupRow">
        <span class="avatarSlot"><span aria-hidden="true" class="stack"><span style="z-index: 2;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span><span style="z-index: 1;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span></span></span>
        <span class="groupTitle" title="${room.title ?? room.name}">${room.name}</span>
        <span class="trailing">${meta}<span><button type="button" class="menuTrigger" aria-label="群聊「${room.name}」的更多操作" aria-expanded="false"><svg></svg></button></span></span>
      </div>
    </div>
  </div>`);
}

function countMeta(room: CountedRoom): string {
  if (room.status)
    return `<span class="metaCluster statusCluster" data-group-status="${room.status.state}" title="${room.status.label}" aria-label="${room.status.label}"><span data-state="${room.status.state}"><svg></svg></span></span>`;
  return `<span class="metaCluster"><span class="memberCount">${room.count ?? ""}</span></span>`;
}

/**
 * Rows.tsx: a branch holds the row, inside Web's hover card; members carry the group prefix. A
 * pinned Thread is listed in Pinned, and a Thread of a project folder or a custom section in its
 * list, under a `session:` row key; Recent's rows are `recent:` (WorkspaceBrowser.tsx).
 */
function threadBranch(
  thread: Thread,
  section: "recent" | "pinned" | "folder" = "recent",
): HTMLElement {
  const key = section === "recent" ? "recent" : "session";
  const title = thread.title ?? thread.role ?? `Thread ${thread.id}`;
  const icon = thread.role
    ? `<span title="${thread.role} · Pi" role="img" aria-label="${thread.role} · Pi" data-role-avatar="" style="width: 22px; height: 22px;"><img alt=""></span>`
    : `<span data-harness-id="codex" role="img" aria-label="Codex"><svg></svg></span>`;
  const ring =
    thread.collapsed === "ring"
      ? '<span class="ring" data-thread-ring="idle" aria-hidden="true"><svg></svg></span>'
      : "";
  const prefix = thread.group
    ? `<span data-group-prefix=""${thread.groupId ? ` data-group-room-id="${thread.groupId}"` : ""} title="${thread.group}" class="prefix"><span class="prefixName">${thread.group}</span><span aria-hidden="true">/</span></span>`
    : "";
  const badge = thread.role
    ? `<span data-role-badge="" title="${thread.role}" class="roleBadge">${thread.role}</span>`
    : "";
  const summary =
    thread.collapsed === "summary"
      ? '<button type="button" data-thread-summary aria-expanded="false">2 个子会话</button>'
      : "";
  const children = thread.children?.length
    ? `<div role="group" data-thread-guide="" class="children">${thread.children
        .map((child) => threadBranch({ ...child, rowKey: child.rowKey ?? `${key}:${child.id}` }, section).outerHTML)
        .join("")}</div>`
    : "";
  return element(`<div class="branch" data-thread-branch="${thread.id}">
    <span class="hoverCard">
      <div data-row-key="${thread.rowKey ?? `${key}:${thread.id}`}" data-thread-depth="0" data-thread-sortable="false" data-thread-pinned="${String(section === "pinned")}" role="treeitem" aria-selected="${String(thread.current === true)}"${thread.current ? ' aria-current="page"' : ""} aria-level="1"${thread.collapsed ? ' aria-expanded="false"' : ""} tabindex="-1" draggable="true" style="--dsh-thread-indent: 0px;" class="sessionRow">
        <div class="sessionMain"><span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div>${ring}<span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span></span><div data-slot="sidebar.session.row.titlePrefix" style="display: contents;">${prefix}${badge}</div><span data-session-title="true" class="title"><span class="titleText">${title}</span></span><span class="trailing"><span class="time"${thread.status ? ` data-session-status="${thread.status}"` : ""}>5分钟</span><span data-row-actions="" class="rowActions"><span><button type="button" aria-label="会话“${title}”的操作" aria-haspopup="menu" aria-expanded="false"><svg></svg></button></span><span class="quickActions"><div data-slot="sidebar.workspaces.session.row.action" style="display: contents;"><button type="button" aria-label="归档会话"><svg></svg></button><button type="button" aria-label="置顶会话"><svg></svg></button></div></span></span></span></div>${summary}
      </div>
    </span>${children}
  </div>`);
}

/**
 * A project folder (`data-sidebar-group`, whose Thread list is indented by Web) or a custom section
 * (`data-sidebar-custom-section`, which lists its Threads in the section itself) and the Threads it
 * lists, Threads of any group's members included. WorkspaceBrowser.tsx, PinnedSection.tsx.
 */
interface Folder {
  key: string;
  name: string;
  threads: readonly Thread[];
  kind?: "project" | "section";
}

/**
 * codexhost Web's sidebar: Pinned and Group chats show each group's row with its member count;
 * Recent (WorkspaceBrowser.tsx) interleaves the group rows with the Threads, members included; a
 * project folder lists its Threads, and never a group's row.
 */
function webSidebar(options: {
  recent: readonly Entry[];
  section?: readonly CountedRoom[];
  pinned?: readonly CountedRoom[];
  /** Pinned Threads, members of a group included: codexhost shows them in Pinned. */
  pinnedThreads?: readonly Thread[];
  folders?: readonly Folder[];
}) {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const branches = new Map<string, HTMLElement>();
  if (options.pinned || options.pinnedThreads) {
    const pinned = element('<div role="group" aria-label="置顶" data-sidebar-pinned="true"></div>');
    for (const room of options.pinned ?? [])
      pinned.append(groupItem("pinned-group", room, countMeta(room)));
    for (const thread of options.pinnedThreads ?? []) {
      const branch = threadBranch(thread, "pinned");
      branches.set(thread.id, branch);
      pinned.append(branch);
    }
    region.append(pinned);
  }
  if (options.section) {
    const section = element(
      '<div data-slot="sidebar.workspaces.groups.section" style="display: contents;"><div role="group" aria-label="群聊" data-sidebar-group-chats=""><div role="treeitem" tabindex="-1" data-row-key="section:groups" aria-label="群聊" aria-expanded="true">群聊</div><div class="rows"></div></div></div>',
    );
    const rows = must(section.querySelector(".rows"), "section rows");
    for (const room of options.section) {
      const item = groupItem("group", room, countMeta(room));
      // The section lists its rows without a wrapper of their own.
      rows.append(must(item.querySelector("[data-group-room-id]"), "section row"));
    }
    region.append(section);
  }
  const folders = new Map<string, { list: HTMLElement; branches: Map<string, HTMLElement> }>();
  for (const folder of options.folders ?? []) {
    const holder =
      folder.kind === "section"
        ? element(
            `<div role="group" aria-label="${folder.name}" class="section" data-sidebar-custom-section="${folder.key}"><div role="treeitem" tabindex="-1" data-row-key="section:native-section:${folder.key}" aria-expanded="true">${folder.name}</div></div>`,
          )
        : element(
            `<div data-sidebar-group="${folder.key}" style="--dsh-workspace-indent: 0px;"><span class="projectHeader"><div role="treeitem" tabindex="-1" data-row-key="workspace:${folder.key}" aria-expanded="true"><span>${folder.name}</span></div></span><div role="group" style="--dsh-workspace-indent: 22px;" class="groupSessions"></div></div>`,
          );
    const list =
      folder.kind === "section"
        ? holder
        : must(holder.querySelector<HTMLElement>('[role="group"]'), "folder list");
    const own = new Map<string, HTMLElement>();
    for (const thread of folder.threads) {
      const branch = threadBranch(thread, "folder");
      own.set(thread.id, branch);
      list.append(branch);
    }
    if (folder.kind !== "section")
      list.append(
        element(`<button type="button" data-row-key="overflow:${folder.key}" tabindex="-1">展开显示</button>`),
      );
    folders.set(folder.key, { list, branches: own });
    region.append(holder);
  }
  const recent = element(
    '<div data-sidebar-group="" style="--dsh-workspace-indent: 0px;"><div role="group" style="--dsh-workspace-indent: 0px;" class="groupSessions"></div></div>',
  );
  const list = must(recent.querySelector<HTMLElement>('[role="group"]'), "Recent list");
  const items = new Map<string, HTMLElement>();
  for (const entry of options.recent) {
    if ("room" in entry) {
      const item = groupItem(
        "recent-group",
        entry.room,
        '<span class="metaCluster"><span class="memberCount">21 分钟前</span></span>',
      );
      items.set(entry.room.id, item);
      list.append(item);
    } else {
      const branch = threadBranch(entry.thread);
      branches.set(entry.thread.id, branch);
      list.append(branch);
    }
  }
  list.append(element('<button type="button" data-row-key="overflow:" tabindex="-1">展开显示</button>'));
  region.append(recent);
  document.body.append(region);
  const rowOf = (threadId: string) =>
    must(branches.get(threadId)?.querySelector<HTMLElement>("[data-row-key]"), `row ${threadId}`);
  const groupRowOf = (roomId: string) =>
    must(items.get(roomId)?.querySelector<HTMLElement>("[data-group-room-id]"), `group ${roomId}`);
  /** A folder's Thread list, and its Threads' branches and rows by Thread. */
  const folderOf = (key: string) => {
    const folder = must(folders.get(key), `folder ${key}`);
    const branchOf = (threadId: string) =>
      must(folder.branches.get(threadId), `branch ${threadId} in ${key}`);
    return {
      list: folder.list,
      branchOf,
      rowOf: (threadId: string) =>
        must(branchOf(threadId).querySelector<HTMLElement>("[data-row-key]"), `row ${threadId}`),
    };
  };
  /** A group's row in Group chats, Pinned or Recent, whichever the page shows first. */
  const sourceOf = (key: "group" | "pinned-group" | "recent-group", roomId: string) =>
    must(
      region.querySelector<HTMLElement>(`[data-row-key="${key}:${roomId}"]`),
      `${key} row of ${roomId}`,
    );
  return {
    region,
    list,
    branchOf: (threadId: string) => must(branches.get(threadId), `branch ${threadId}`),
    rowOf,
    itemOf: (roomId: string) => must(items.get(roomId), `item ${roomId}`),
    groupRowOf,
    folderOf,
    sourceOf,
  };
}

/**
 * codexhost Web's extension API, with `storage` when `settings` is given; `read` answers its
 * `storage.get` instead, as a slow or failing read of the settings would.
 */
function webApi(
  options: {
    settings?: Record<string, unknown>;
    read?: () => Promise<Record<string, unknown>>;
    groups?: WebGroupOptions;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  let values = { ...(options.settings ?? {}) };
  const storageListeners = new Set<(values: Record<string, unknown>) => void>();
  const api: WebExtensionApi = {
    id: ID,
    apiVersion: 1,
    signal: abort.signal,
    dom: {
      mount(target, position = "append") {
        if (typeof target === "string") return undefined;
        const container = document.createElement("div");
        container.setAttribute(MOUNT, ID);
        target[position](container);
        return { container, dispose: () => container.remove() };
      },
      mark: (target, name) => target.setAttribute(`${MARK}${name}`, ""),
      unmark: (target, name) => target.removeAttribute(`${MARK}${name}`),
    },
    track: (dispose) => {
      disposers.push(() => void dispose());
    },
  };
  if (options.settings !== undefined)
    Object.assign(api, {
      storage: {
        get: options.read ?? (async () => ({ ...values })),
        set: async (next: Record<string, unknown>) => (values = { ...values, ...next }),
        onChange(listener: (values: Record<string, unknown>) => void) {
          storageListeners.add(listener);
          return () => {
            storageListeners.delete(listener);
          };
        },
      },
    });
  const stop = activateWebGroups(api, options.groups);
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const dispose of disposers) dispose();
  });
  return {
    api,
    stop,
    abort: () => abort.abort(),
    /** codexhost reports values saved in the extension's settings form. */
    save(next: Record<string, unknown>) {
      values = { ...values, ...next };
      for (const listener of [...storageListeners]) listener({ ...values });
    },
  };
}

const folded = (branch: Element) => branch.hasAttribute(`${MARK}grouped`);
const summaryOf = (item: Element) => item.querySelector<HTMLElement>(".cxh-group-summary");
/** Everything the extension left on the page: its marks and its containers. */
function leftovers(): string[] {
  const found: string[] = [];
  for (const node of document.querySelectorAll("*"))
    for (const name of node.getAttributeNames())
      if (name.startsWith("data-cx-ext-") || name === MOUNT) found.push(name);
  return found;
}

/** Two groups, their members spread over Recent among other Threads, as in a busy sidebar. */
const DEV: Room = { id: "room-dev", name: "前端小组" };
const LAB: Room = { id: "room-lab", name: "论文小组" };
function twoGroups(
  overrides: {
    dev?: Record<string, Partial<Thread>>;
    section?: CountedRoom[];
    pinned?: CountedRoom[];
  } = {},
) {
  const member = (id: string, group: string, role: string): Thread => ({
    id,
    group,
    role,
    ...overrides.dev?.[id],
  });
  return webSidebar({
    recent: [
      { thread: { id: "plain-1", title: "整理文档", collapsed: "summary" } },
      { thread: member("lab-1", LAB.name, "评审员") },
      { room: DEV },
      { room: LAB },
      { thread: member("dev-1", DEV.name, "排版员") },
      { thread: member("dev-2", DEV.name, "配色员") },
      { thread: member("lab-2", LAB.name, "校对员") },
      { thread: member("dev-3", DEV.name, "记录员") },
      { thread: { id: "plain-2", title: "整理笔记" } },
    ],
    section: overrides.section ?? [
      { ...DEV, count: "3" },
      { ...LAB, count: "2" },
    ],
    ...(overrides.pinned ? { pinned: overrides.pinned } : {}),
  });
}

/**
 * The same two groups as codexhost 0.34.0 shows them: every member's prefix carries its group's id,
 * and Recent lists each group's members right after the group's row.
 */
function idGroups(overrides: { dev?: Record<string, Partial<Thread>>; lab?: Room } = {}) {
  const lab = overrides.lab ?? LAB;
  const member = (id: string, room: Room, role: string): Thread => ({
    id,
    group: room.name,
    groupId: room.id,
    role,
    ...overrides.dev?.[id],
  });
  return webSidebar({
    recent: [
      { thread: { id: "plain-1", title: "整理文档", collapsed: "summary" } },
      { room: DEV },
      { thread: member("dev-1", DEV, "排版员") },
      { thread: member("dev-2", DEV, "配色员") },
      { thread: member("dev-3", DEV, "记录员") },
      { room: lab },
      { thread: member("lab-1", lab, "评审员") },
      { thread: member("lab-2", lab, "校对员") },
      { thread: { id: "plain-2", title: "整理笔记" } },
    ],
    section: [
      { ...DEV, count: "3" },
      { ...lab, count: "2" },
    ],
  });
}

describe("group chats in Recent on Web", () => {
  it("folds a group's members under the group's row, with one summary line", async () => {
    const page = twoGroups();
    const before = page.list.innerHTML;
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3", "lab-1", "lab-2"])
      expect(folded(page.branchOf(id)), id).toBe(true);
    for (const id of ["plain-1", "plain-2"]) expect(folded(page.branchOf(id)), id).toBe(false);
    // Web's rows stay where Web put them; only extension marks and containers were added.
    for (const id of ["dev-1", "plain-2"]) expect(page.branchOf(id).parentElement).toBe(page.list);
    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(summary.textContent).toBe("3 个成员会话");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(summary.getAttribute("aria-label")).toBe("前端小组，3 个成员会话，展开");
    // The summary line sits inside the group's own treeitem so Web highlights both lines as one.
    const mount = must(summary.closest(`[${MOUNT}]`), "container");
    expect(mount.parentElement).toBe(page.groupRowOf(DEV.id));
    expect(page.itemOf(DEV.id).firstElementChild?.contains(page.groupRowOf(DEV.id))).toBe(true);
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
    // Web's own markup is unchanged but for the extension's marks and containers.
    const clean = page.list.cloneNode(true) as HTMLElement;
    for (const mountElement of clean.querySelectorAll(`[${MOUNT}]`)) mountElement.remove();
    for (const node of clean.querySelectorAll("*"))
      for (const name of node.getAttributeNames())
        if (name.startsWith("data-cx-ext-")) node.removeAttribute(name);
    expect(clean.innerHTML).toBe(before);
  });

  it("wraps the group treeitem for the in-row summary and shares one highlight across hover, selected and wallpaper", async () => {
    useStyles();
    const page = twoGroups();
    webApi();
    await settle();

    const row = page.groupRowOf(DEV.id);
    const title = must(row.querySelector<HTMLElement>(".groupTitle"), "group title");
    const avatars = must(row.querySelector<HTMLElement>(".avatarSlot"), "avatars");
    const summary = must(summaryOf(row), "summary inside group treeitem");
    const summaryMount = must(summary.closest<HTMLElement>(`[${MOUNT}]`), "summary mount");
    const fold = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-fold"), "fold");

    expect(summaryMount.parentElement).toBe(row);
    expect(fold.childElementCount).toBe(0);
    expect(getComputedStyle(row).flexWrap).toBe("wrap");
    expect(getComputedStyle(row).rowGap).toBe("0px");
    expect(getComputedStyle(row).paddingTop).toBe("5px");
    expect(getComputedStyle(summaryMount).flexBasis).toBe("100%");
    expect(getComputedStyle(title).flexBasis).toBe("0%");
    expect(getComputedStyle(avatars).minHeight).toBe("24px");

    const norm = (value: string) => value.replace(/\s+/gu, " ").replace(/,\s+/gu, ",").trim();
    // Hovering the summary hovers the group treeitem itself, painting Web's single hover surface.
    pointAt(summary);
    expect(row.matches(":hover")).toBe(true);
    expect(norm(getComputedStyle(row).getPropertyValue("--dsh-row-surface"))).toBe(
      "color-mix(in srgb,var(--dsw-alias-label-primary) 4%,var(--dsw-specific-sidebar-fill))",
    );
    // Selected + hovering the summary uses Web's single selected+hover surface.
    row.classList.add("selected");
    row.setAttribute("aria-selected", "true");
    document.body.toggleAttribute("data-state-changed");
    expect(norm(getComputedStyle(row).getPropertyValue("--dsh-row-surface"))).toBe(
      "color-mix(in srgb,var(--dsw-alias-label-primary) 8%,var(--dsw-specific-sidebar-fill))",
    );
    // Wallpaper mode applies Web/extension translucent stops to the whole two-line row.
    document.body.setAttribute("data-codexhost-wallpaper", "");
    expect(norm(getComputedStyle(row).getPropertyValue("--dsh-row-surface"))).toBe(
      "color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)",
    );
    pointAt(document.body, "mouseout");
    expect(norm(getComputedStyle(row).getPropertyValue("--dsh-row-surface"))).toBe(
      "color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent)",
    );
    document.body.removeAttribute("data-codexhost-wallpaper");

    // Expanding removes the summary mount and returns the group row to single-line layout.
    summary.click();
    await settle();
    expect(summaryOf(row)).toBeNull();
    expect(row.querySelector(".cxh-group-summary-mount")).toBeNull();
    expect(getComputedStyle(row).flexWrap).toBe("nowrap");
    expect(page.itemOf(DEV.id).querySelectorAll(".cxh-group-member")).toHaveLength(3);
    expect(row.querySelector(".cxh-group-member")).toBeNull();

    // Collapsing again restores the in-row summary; replacing the row remounts it into the new treeitem.
    must(row.querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(summaryOf(row)).not.toBeNull();
    const replacement = element(
      `<div role="treeitem" tabindex="-1" data-row-key="recent-group:${DEV.id}" data-group-room-id="${DEV.id}" aria-selected="false" class="groupRow">` +
        `<span class="avatarSlot"><span aria-hidden="true" class="stack"><span style="z-index: 2;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span></span></span>` +
        `<span class="groupTitle" title="${DEV.name}">${DEV.name}</span>` +
        `<span class="trailing"><span class="metaCluster"><span class="memberCount">21 分钟前</span></span><span><button type="button" class="menuTrigger" aria-expanded="false"><svg></svg></button></span></span>` +
        `</div>`,
    );
    row.replaceWith(replacement);
    await settle();
    expect(summaryOf(replacement)?.closest(`[${MOUNT}]`)?.parentElement).toBe(replacement);
    expect(getComputedStyle(replacement).flexWrap).toBe("wrap");
  });

  it("toggles folding on summary press without firing the group row's click, while clicks elsewhere on the row open the group", async () => {
    const page = twoGroups({ dev: { "dev-1": { status: "ongoing" } } });
    webApi();
    await settle();

    const row = page.groupRowOf(DEV.id);
    const events: string[] = [];
    for (const type of ["pointerdown", "mousedown", "click", "dblclick"])
      row.addEventListener(type, () => events.push(type));
    row.addEventListener("keydown", (event) => events.push(`key:${event.key}`));

    const summary = must(summaryOf(row), "summary inside group treeitem");
    const activity = must(summary.querySelector<HTMLElement>('[data-cxh-activity="running"]'), "activity span");
    for (const type of ["pointerdown", "mousedown", "dblclick"])
      activity.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    activity.click();
    await settle();

    expect(events).toEqual([]);
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "true",
    );
    expect(page.itemOf(DEV.id).querySelectorAll(".cxh-group-member")).toHaveLength(3);

    // Collapse back via arrow, then expand from keyboard on summary: row keydown never fires.
    must(row.querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    const collapsedSummary = must(summaryOf(row), "collapsed summary");
    collapsedSummary.focus();
    expect(press(collapsedSummary, "Enter").defaultPrevented).toBe(true);
    await settle();
    expect(events).toEqual([]);
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "true",
    );

    // Collapse again; clicking the group title or the row outside the summary button opens the group.
    must(row.querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    must(row.querySelector<HTMLElement>(".groupTitle"), "group name").click();
    must(row.querySelector<HTMLElement>(".cxh-group-summary-mount"), "summary mount margin").click();
    await settle();
    expect(events).toEqual(["click", "click"]);
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "false",
    );
  });

  it("gives the group summary no separate hover background or upward negative margin", async () => {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/gu)].map(([, selector = "", body = ""]) => ({
      selector: selector.replace(/\s+/gu, " ").trim(),
      body: body.replace(/\s+/gu, " ").trim(),
    }));
    const summaryHoverBg = rules.filter(
      ({ selector, body }) =>
        selector.includes(".cxh-group-summary") &&
        selector.includes(":hover") &&
        /\bbackground(?:-color)?\s*:/u.test(body),
    );
    expect(summaryHoverBg).toEqual([]);

    useStyles();
    const page = twoGroups();
    webApi();
    await settle();

    const row = page.groupRowOf(DEV.id);
    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(getComputedStyle(summary).marginTop).toBe("0px");
    row.classList.add("selected");
    row.setAttribute("aria-selected", "true");
    pointAt(summary);
    expect(getComputedStyle(summary).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("restores the group treeitem with no leftover mounts, marks, classes or flex-wrap when group folding turns off", async () => {
    useStyles();
    const page = twoGroups();
    const before = page.region.innerHTML;
    const { save, stop } = webApi({ settings: { [FOLD_GROUP_MEMBERS_SETTING]: true } });
    await settle();

    const row = page.groupRowOf(DEV.id);
    expect(summaryOf(row)).not.toBeNull();
    expect(getComputedStyle(row).flexWrap).toBe("wrap");

    save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(leftovers()).toEqual([]);
    expect(row.querySelector(`[${MOUNT}]`)).toBeNull();
    expect(row.className).toBe("groupRow");
    expect(getComputedStyle(row).flexWrap).toBe("nowrap");
    expect(page.region.innerHTML).toBe(before);

    save({ [FOLD_GROUP_MEMBERS_SETTING]: true });
    await settle();
    expect(summaryOf(row)).not.toBeNull();
    expect(getComputedStyle(row).flexWrap).toBe("wrap");

    stop();
    expect(leftovers()).toEqual([]);
    expect(row.className).toBe("groupRow");
    expect(getComputedStyle(row).flexWrap).toBe("nowrap");
    expect(page.region.innerHTML).toBe(before);
  });

  it("counts the members where Web shows the group's size, and running and waiting ones from their rows", async () => {
    const page = twoGroups({
      dev: { "dev-1": { status: "ongoing" }, "dev-2": { status: "warning" }, "dev-3": { status: "ongoing" } },
      // Pinned shows the same count as Group chats.
      pinned: [{ ...DEV, count: "3" }],
    });
    webApi();
    await settle();

    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(summary.textContent).toBe("3 个成员会话 · 2 运行中 · 1 待处理");
    expect(summary.querySelector('[data-cxh-activity="running"]')?.textContent).toBe(" · 2 运行中");
    expect(summary.querySelector('[data-cxh-activity="waiting"]')?.textContent).toBe(" · 1 待处理");
    // An unread member is not counted: the line names running and waiting members only.
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
  });

  it("counts the members Recent shows once their rows carry the group's id, as codexhost 0.35.0 hides some", async () => {
    // codexhost 0.35.0 keeps new members out of the sidebar; Group chats still counts all eight.
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, groupId: DEV.id, role: "排版员" } },
        { thread: { id: "dev-2", group: DEV.name, groupId: DEV.id, role: "配色员" } },
        { thread: { id: "dev-3", group: DEV.name, groupId: DEV.id, role: "记录员" } },
      ],
      section: [{ ...DEV, count: "8" }],
    });
    webApi();
    await settle();

    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(summary.textContent).toBe("3 个成员会话");
    expect(summary.getAttribute("aria-label")).toBe("前端小组，3 个成员会话，展开");
    const arrow = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow");
    expect(arrow.getAttribute("aria-label")).toBe("展开 3 个成员会话");
    arrow.click();
    await settle();
    // Expanded, the copies are as many as the line said.
    expect(page.itemOf(DEV.id).querySelectorAll(".cxh-group-member")).toHaveLength(3);
    expect(arrow.getAttribute("aria-label")).toBe("收起 3 个成员会话");
  });

  it("still counts the group's size from Group chats or Pinned while members are matched by name (0.33.0)", async () => {
    // Before codexhost 0.34.0, Recent may list only some members; the group's row counts them all.
    const page = twoGroups({
      section: [
        { ...DEV, count: "8" },
        { ...LAB, count: "2" },
      ],
    });
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3"]) expect(folded(page.branchOf(id)), id).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("8 个成员会话");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
  });

  it("leaves a group with no member rows in Recent as Web shows it, with no summary line", async () => {
    // A group made on codexhost 0.35.0: its members are hidden, so Recent lists its row alone.
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, groupId: DEV.id, role: "排版员" } },
        { room: LAB },
        { thread: { id: "plain-1", title: "整理笔记" } },
      ],
      section: [
        { ...DEV, count: "1" },
        { ...LAB, count: "4" },
      ],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-1"))).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("1 个成员会话");
    const lab = page.itemOf(LAB.id);
    expect(lab.querySelector(`[${MOUNT}]`)).toBeNull();
    expect(
      [lab, ...lab.querySelectorAll("*")].flatMap((node) =>
        node.getAttributeNames().filter((name) => name.startsWith(MARK)),
      ),
    ).toEqual([]);
    expect(folded(page.branchOf("plain-1"))).toBe(false);
  });

  it("leaves a pinned member in Pinned, neither folded nor counted", async () => {
    // Pinned Threads always show, members of a group too, in Pinned and not in Recent.
    const page = webSidebar({
      pinnedThreads: [{ id: "dev-pin", group: DEV.name, groupId: DEV.id, role: "审稿员" }],
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, groupId: DEV.id, role: "排版员" } },
        { thread: { id: "dev-2", group: DEV.name, groupId: DEV.id, role: "配色员" } },
      ],
      section: [{ ...DEV, count: "3" }],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-pin"))).toBe(false);
    expect(page.branchOf("dev-pin").getAttributeNames().filter((name) => name.startsWith(MARK))).toEqual([]);
    for (const id of ["dev-1", "dev-2"]) expect(folded(page.branchOf(id)), id).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("2 个成员会话");
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:dev-1", "recent:dev-2"]);
  });

  it("speaks English where Web does", async () => {
    document.documentElement.lang = "en";
    const page = twoGroups({ dev: { "dev-1": { status: "ongoing" }, "dev-2": { status: "warning" } } });
    webApi();
    await settle();

    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(summary.textContent).toBe("3 member sessions · 1 running · 1 waiting");
    expect(summary.getAttribute("aria-label")).toBe(
      "前端小组, 3 member sessions · 1 running · 1 waiting, expand",
    );
  });

  it("leaves the count out where the page does not show one it can trust", async () => {
    // Running members: codexhost shows a status mark on the group's row instead of its size.
    let page = twoGroups({
      dev: { "dev-1": { status: "ongoing" }, "dev-2": { status: "ongoing" } },
      section: [
        { ...DEV, status: { state: "ongoing", label: "2 工作中" } },
        { ...LAB, count: "2" },
      ],
    });
    webApi();
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("成员会话 · 2 运行中");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // Pinned and Group chats disagree, or a count smaller than the members Recent shows.
    page = twoGroups({
      section: [
        { ...DEV, count: "3" },
        { ...LAB, count: "1" },
      ],
      pinned: [{ ...DEV, count: "4" }],
    });
    webApi();
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("成员会话");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("成员会话");
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // Neither section shows the group: the Group chats section is folded and it is not pinned.
    page = twoGroups({ section: [] });
    webApi();
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("成员会话");
  });

  it("shows no summary line in Web's compact tree style, as Web's tree does", async () => {
    const page = webSidebar({
      recent: [
        { thread: { id: "parent", collapsed: "ring" } },
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, role: "排版员", status: "ongoing" } },
      ],
      section: [{ ...DEV, count: "1" }],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-1"))).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))).toBeNull();
    expect(page.itemOf(DEV.id).querySelector(`[${MOUNT}].cxh-group-fold`)).not.toBeNull();
  });

  it("expands into copies of the members' rows under the group's row, one level in", async () => {
    const page = twoGroups();
    webApi();
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "summary line").click();
    await settle();

    const fold = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-fold"), "fold");
    expect(fold.getAttribute("data-expanded")).toBe("true");
    expect(summaryOf(page.itemOf(DEV.id))).toBeNull();
    const list = must(fold.querySelector<HTMLElement>('.cxh-group-members[role="group"]'), "members");
    const copies = [...list.querySelectorAll<HTMLElement>(":scope > .cxh-group-member")];
    // In the order Web lists them in Recent.
    expect(copies.map((copy) => copy.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"))).toEqual(
      ["recent:dev-1", "recent:dev-2", "recent:dev-3"],
    );
    // Web's keyboard and motion code never take a copy for one of its rows.
    expect(fold.querySelector("[data-row-key]")).toBeNull();
    for (const copy of copies) {
      // The group's name before the title is left out; the role and the title stay.
      expect(copy.querySelector("[data-group-prefix]")).toBeNull();
      expect(copy.querySelector("[data-role-badge]")).not.toBeNull();
      expect(copy.querySelector("[data-session-title]")?.textContent).not.toBe("");
      // One level in, the way Web indents its rows and their guides.
      const branch = must(copy.querySelector<HTMLElement>("[data-thread-branch]"), "copied branch");
      expect(branch.style.getPropertyValue("--dsh-workspace-indent")).toBe("calc(0px + 24px)");
    }
    // Web's own rows stay hidden; the other group stays collapsed.
    for (const id of ["dev-1", "dev-2", "dev-3"]) expect(folded(page.branchOf(id))).toBe(true);
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
  });

  it("hands presses on a member's copy to Web's own row", async () => {
    const page = twoGroups();
    webApi();
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "summary line").click();
    await settle();

    const presses: string[] = [];
    const native = page.rowOf("dev-2");
    native.addEventListener("click", () => presses.push("row"));
    native.addEventListener("contextmenu", (event) =>
      presses.push(`menu@${String(event.clientX)},${String(event.clientY)}`),
    );
    native
      .querySelector('[aria-label="归档会话"]')
      ?.addEventListener("click", () => presses.push("archive"));
    page.groupRowOf(DEV.id).addEventListener("click", () => presses.push("group"));

    const copy = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>('[data-cxh-row-key="recent:dev-2"]'),
      "copy",
    );
    must(copy.querySelector<HTMLElement>(".titleText"), "title").click();
    must(copy.querySelector<HTMLElement>('[aria-label="归档会话"]'), "archive").click();
    copy.querySelector(".titleText")?.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }),
    );
    must(copy.querySelector<HTMLElement>('[aria-haspopup="menu"]'), "menu button").click();
    // The archive button's press bubbles to Web's row, as a press on Web's own button does.
    expect(presses).toEqual(["row", "archive", "row", "menu@40,50", "menu@0,0"]);
  });

  it("rebuilds a member's copy when Web changes its row", async () => {
    const page = twoGroups();
    webApi();
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "summary line").click();
    await settle();

    must(page.rowOf("dev-3").querySelector(".titleText"), "title").textContent = "改名后的成员";
    page.rowOf("dev-3").querySelector(".time")?.setAttribute("data-session-status", "ongoing");
    await settle();
    const copy = must(
      page.itemOf(DEV.id).querySelector('[data-cxh-row-key="recent:dev-3"]'),
      "copy",
    );
    expect(copy.querySelector(".titleText")?.textContent).toBe("改名后的成员");
    expect(copy.querySelector("[data-session-status]")?.getAttribute("data-session-status")).toBe(
      "ongoing",
    );
  });

  it("turns the group's avatars into an arrow under the pointer, on its row or its summary line", async () => {
    useStyles();
    const page = twoGroups();
    webApi();
    await settle();
    const arrow = () => must(page.itemOf(DEV.id).querySelector(".cxh-group-chevron"), "arrow");
    const avatars = () =>
      must(page.groupRowOf(DEV.id).querySelector('.avatarSlot > [aria-hidden="true"]'), "avatars");
    const shown = (): "avatars" | "arrow" => {
      const arrowShown = getComputedStyle(arrow()).display !== "none";
      expect(getComputedStyle(avatars()).visibility === "hidden", "the avatars give way").toBe(
        arrowShown,
      );
      return arrowShown ? "arrow" : "avatars";
    };
    // The arrow lies over the avatars, in a container of the extension's inside Web's row.
    expect(arrow().closest(`[${MOUNT}]`)?.parentElement).toBe(
      page.groupRowOf(DEV.id).querySelector(".avatarSlot"),
    );
    expect(shown()).toBe("avatars");
    for (const target of [
      must(page.groupRowOf(DEV.id).querySelector(".groupTitle"), "name"),
      must(summaryOf(page.itemOf(DEV.id)), "summary line"),
    ]) {
      pointAt(target);
      expect(shown()).toBe("arrow");
      pointAt(document.body, "mouseout");
      expect(shown()).toBe("avatars");
    }
    // Another group's row does not show this group's arrow.
    pointAt(page.groupRowOf(LAB.id));
    expect(shown()).toBe("avatars");
    // Over a member's copy, the group's arrow stays away, as over a child in Web's tree.
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "toggle").click();
    await settle();
    pointAt(must(page.itemOf(DEV.id).querySelector(".cxh-group-member .titleText"), "copy title"));
    expect(shown()).toBe("avatars");
  });

  it("expands and collapses from the arrow, while the rest of the group's row opens the group", async () => {
    const page = twoGroups();
    webApi();
    await settle();
    const opened: string[] = [];
    page.groupRowOf(DEV.id).addEventListener("click", () => opened.push("group"));
    const fold = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-fold"), "fold");
    const toggle = must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>("button.cxh-group-toggle"),
      "arrow button",
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("展开 3 个成员会话");

    toggle.click();
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("收起 3 个成员会话");
    toggle.click();
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("false");
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    expect(opened).toEqual([]);

    must(page.groupRowOf(DEV.id).querySelector<HTMLElement>(".groupTitle"), "name").click();
    await settle();
    expect(opened).toEqual(["group"]);
    expect(fold.getAttribute("data-expanded")).toBe("false");
  });

  it("works the arrow and the summary line from the keyboard", async () => {
    useStyles();
    const page = twoGroups();
    webApi();
    await settle();
    const keys: string[] = [];
    page.groupRowOf(DEV.id).addEventListener("keydown", (event) => keys.push(event.key));
    const toggle = must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>("button.cxh-group-toggle"),
      "arrow button",
    );
    const arrow = must(toggle.querySelector(".cxh-group-chevron"), "arrow");

    tabTo(toggle);
    expect(toggle.matches(":focus-visible")).toBe(true);
    expect(getComputedStyle(arrow).display).not.toBe("none");
    expect(press(toggle, "Enter").defaultPrevented).toBe(true);
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    press(toggle, " ");
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    // Web's row never takes the keys for its own: Enter there would open the group.
    expect(keys).toEqual([]);

    // The summary line leaves once the members show; focus moves to the arrow, as on Web's tree.
    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    summary.focus();
    press(summary, "Enter");
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle);
  });

  it("shows an expanded group's arrow on screens without a fine pointer", async () => {
    useStyles(false);
    const page = twoGroups();
    webApi();
    await settle();
    const toggle = must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>("button.cxh-group-toggle"),
      "arrow button",
    );
    const arrow = must(toggle.querySelector(".cxh-group-chevron"), "arrow");
    expect(getComputedStyle(arrow).display).toBe("none");
    toggle.click();
    await settle();
    expect(getComputedStyle(arrow).display).not.toBe("none");
  });

  it("lets a press on the group's avatars reach the arrow, also on a touch screen at rest", async () => {
    useStyles(false);
    const page = twoGroups();
    webApi();
    await settle();
    const avatars = must(
      page.groupRowOf(DEV.id).querySelector<HTMLElement>('.avatarSlot > [aria-hidden="true"]'),
      "avatars",
    );
    // codexhost stacks the avatars with z-indexes of their own; they take no presses, so a press
    // there finds the arrow, which covers them, as a press on a parent's icon in Web's tree folds it.
    expect(getComputedStyle(avatars).pointerEvents).toBe("none");
    const mount = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle-mount"),
      "arrow container",
    );
    expect(mount.parentElement?.contains(avatars)).toBe(true);
    expect(getComputedStyle(mount).position).toBe("absolute");
    // Without the fold, Web's avatars are as Web draws them.
    const plain = must(
      page.groupRowOf(LAB.id).closest("[data-cx-region]")?.querySelector<HTMLElement>(
        '[data-row-key^="group:"] .avatarSlot > [aria-hidden="true"]',
      ),
      "avatars in Group chats",
    );
    expect(getComputedStyle(plain).pointerEvents).not.toBe("none");
  });

  it("turns the arrow on the tree's curve, and not at all under Reduce Motion", () => {
    useStyles();
    const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]);
    const style = (selector: string, within: CSSRule[]) =>
      within
        .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
        .find((rule) => rule.selectorText === selector)?.style;
    const turn = style(".cxh-group-chevron::before", rules);
    expect(turn?.getPropertyValue("transition")).toBe(
      "transform 300ms cubic-bezier(0.19, 1, 0.22, 1)",
    );
    const reduced = rules
      .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule)
      .filter((rule) => rule.conditionText.includes("prefers-reduced-motion: reduce"))
      .flatMap((rule) => [...rule.cssRules]);
    expect(style(".cxh-group-chevron::before", reduced)?.getPropertyValue("transition")).toBe(
      "none",
    );
  });

  it("names only the extension's own classes in its stylesheet: Web's are hooked by data and ARIA", () => {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/url\([^)]*\)/gu, "url()");
    const classes = [...css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/gu)].map(([, name]) => name);
    expect(classes.length).toBeGreaterThan(0);
    for (const name of classes) expect(name, name).toMatch(/^cxh-/u);
  });

  it("remembers on this device the groups expanded by hand, by their id", async () => {
    let page = twoGroups();
    webApi();
    await settle();
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "null")).toEqual([DEV.id]);

    // Web opens again: the group shows its members from the start, the other stays collapsed.
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    page = twoGroups();
    webApi();
    await settle();
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "true",
    );
    expect(summaryOf(page.itemOf(LAB.id))).not.toBeNull();
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "null")).toEqual([]);
  });

  it("expands the group of the open member for this window only", async () => {
    const page = twoGroups({ dev: { "dev-2": { current: true } } });
    webApi();
    await settle();
    const state = () =>
      page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded");
    expect(state()).toBe("true");
    expect(localStorage.getItem(GROUP_FOLDS_KEY)).toBeNull();

    // Collapsed by hand, it stays collapsed while the same member is open.
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    page.rowOf("dev-1").querySelector(".time")?.setAttribute("data-session-status", "ongoing");
    await settle();
    expect(state()).toBe("false");
    expect(JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "null")).toEqual([]);

    // Opening another member expands the group again; Web moves the open mark there.
    const move = (from: string, to: string) => {
      page.rowOf(from).removeAttribute("aria-current");
      page.rowOf(from).setAttribute("aria-selected", "false");
      page.rowOf(to).setAttribute("aria-current", "page");
      page.rowOf(to).setAttribute("aria-selected", "true");
    };
    move("dev-2", "dev-3");
    await settle();
    expect(state()).toBe("true");
    // It stays expanded when a Thread outside the group opens, so rows do not move under the pointer.
    move("dev-3", "plain-2");
    await settle();
    expect(state()).toBe("true");
    // Expanded for the open member, never saved.
    expect(JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "[]")).toEqual([]);
  });

  it("leaves a member to its handoff group: the handoff decides where it shows", async () => {
    // `dev-2` continues `old`, a Thread it took over by a context handoff; Web lists `dev-2` first.
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, role: "排版员" } },
        { thread: { id: "dev-2", group: DEV.name, role: "配色员", status: "ongoing" } },
        { thread: { id: "old", title: "页面初稿" } },
        { thread: { id: "dev-3", group: DEV.name, role: "记录员" } },
      ],
      section: [{ ...DEV, count: "3" }],
    });
    const tree: ThreadTreeSnapshot = threadTreeSnapshotSchema.parse({
      revision: 1,
      parents: {},
      handoffs: { "dev-2": { sourceThreadId: "old", createdAtMs: 5 } },
      nodes: Object.fromEntries(
        ["dev-1", "dev-2", "old", "dev-3"].map((id) => [
          id,
          { harnessId: "codex", status: "idle", archived: false },
        ]),
      ),
      truncated: false,
    });
    const abort = new AbortController();
    const api: WebExtensionApi = {
      id: ID,
      apiVersion: 1,
      signal: abort.signal,
      dom: {
        mount(target, position = "append") {
          if (typeof target === "string") return undefined;
          const container = document.createElement("div");
          container.setAttribute(MOUNT, ID);
          target[position](container);
          return { container, dispose: () => container.remove() };
        },
        mark: (target, name) => target.setAttribute(`${MARK}${name}`, ""),
        unmark: (target, name) => target.removeAttribute(`${MARK}${name}`),
      },
      track: () => undefined,
      threads: {
        watchTree(callback) {
          setTimeout(() => callback(tree), 0);
          return () => undefined;
        },
      },
      navigate: { openThread: async () => undefined },
      harnesses: { describe: () => undefined },
    };
    const stop = activate(api);
    cleanups.push(() => {
      stop();
      abort.abort();
    });
    await settle();

    // The handoff keeps `dev-2` where Web lists it, with the Thread it continues.
    expect(folded(page.branchOf("dev-2"))).toBe(false);
    expect(page.branchOf("dev-2").querySelector(".cxh-handoff")).not.toBeNull();
    expect(page.branchOf("old").hasAttribute(`${MARK}hidden`)).toBe(true);
    // The group's other members fold; the summary still counts every member Web shows.
    expect(folded(page.branchOf("dev-1"))).toBe(true);
    expect(folded(page.branchOf("dev-3"))).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话 · 1 运行中");
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:dev-1", "recent:dev-3"]);

    stop();
    expect(leftovers()).toEqual([]);
  });

  it("measures a fold again when its group's row or the fold changes size", async () => {
    let resize: () => void = () => undefined;
    const observed = new Set<Element>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe(target: Element) {
          observed.add(target);
        }
        unobserve(target: Element) {
          observed.delete(target);
        }
        disconnect() {
          observed.clear();
        }
      },
    );
    // jsdom lays nothing out: every element sits in the body, `data-x` pixels from its left.
    const layout = {
      offsetParent: {
        get(this: HTMLElement) {
          return this === document.body ? null : document.body;
        },
      },
      offsetLeft: {
        get(this: HTMLElement) {
          return Number(this.getAttribute("data-x") ?? 0);
        },
      },
      offsetTop: { get: () => 0 },
      offsetWidth: { get: () => 20 },
      offsetHeight: { get: () => 20 },
    };
    const saved = Object.fromEntries(
      Object.keys(layout).map((name) => [
        name,
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, name),
      ]),
    );
    for (const [name, descriptor] of Object.entries(layout))
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor });
    cleanups.push(() => {
      vi.unstubAllGlobals();
      for (const [name, descriptor] of Object.entries(saved))
        if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    });
    const page = twoGroups();
    const avatar = must(
      page.groupRowOf(DEV.id).querySelector<HTMLElement>('.stack > :first-child'),
      "first avatar",
    );
    avatar.setAttribute("data-x", "30");
    webApi();
    await settle();
    const arrowSlot = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle-mount"),
      "arrow container",
    );
    expect(arrowSlot.style.getPropertyValue("--cxh-chevron-x")).toBe("30px");

    // Web's layout moves the avatar without changing the page; the row's size change tells.
    avatar.setAttribute("data-x", "42");
    await settle();
    expect(arrowSlot.style.getPropertyValue("--cxh-chevron-x")).toBe("30px");
    resize();
    await settle();
    expect(arrowSlot.style.getPropertyValue("--cxh-chevron-x")).toBe("42px");
  });

  it("does not take a member's prefix for a group row once it carries the group's id (0.34.0)", async () => {
    const page = idGroups();
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3", "lab-1", "lab-2"])
      expect(folded(page.branchOf(id)), id).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
    // A prefix carries no fold of its own.
    expect(page.rowOf("dev-1").querySelector(`[${MOUNT}]`)).toBeNull();
  });

  it("matches a member to its group by the id on its prefix (0.34.0)", async () => {
    // As if the group were renamed and a member's prefix still named it the old way.
    const page = idGroups({ dev: { "dev-2": { group: "旧名小组" } } });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-2"))).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:dev-1", "recent:dev-2", "recent:dev-3"]);
  });

  it("matches members by their group's name when the prefixes carry no id (before 0.34.0)", async () => {
    const page = twoGroups();
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3"]) expect(folded(page.branchOf(id)), id).toBe(true);
    for (const id of ["lab-1", "lab-2"]) expect(folded(page.branchOf(id)), id).toBe(true);
    must(page.itemOf(LAB.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(LAB.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:lab-1", "recent:lab-2"]);
  });

  it("folds two groups of the same name when their members carry the groups' ids", async () => {
    const twin: Room = { id: "room-twin", name: DEV.name };
    const page = idGroups({ lab: twin });
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3", "lab-1", "lab-2"])
      expect(folded(page.branchOf(id)), id).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    expect(summaryOf(page.itemOf(twin.id))?.textContent).toBe("2 个成员会话");
    must(page.itemOf(twin.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(twin.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:lab-1", "recent:lab-2"]);
  });

  it("with only some prefixes carrying ids, folds the members it can place and leaves the rest", async () => {
    // Two groups share a name; a member without an id could be either's and stays where Web shows it.
    const twin: Room = { id: "room-twin", name: DEV.name };
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, groupId: DEV.id, role: "排版员" } },
        { thread: { id: "dev-2", group: DEV.name, role: "配色员" } },
        { thread: { id: "dev-3", group: DEV.name, groupId: DEV.id, role: "记录员" } },
        { room: twin },
        { thread: { id: "twin-1", group: twin.name, groupId: twin.id, role: "评审员" } },
        { room: LAB },
        // A name only one group has still places a member without an id.
        { thread: { id: "lab-1", group: LAB.name, role: "校对员" } },
        { thread: { id: "lab-2", group: LAB.name, groupId: LAB.id, role: "评审员" } },
      ],
      section: [
        { ...DEV, count: "3" },
        { ...twin, count: "1" },
        { ...LAB, count: "2" },
      ],
    });
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-3", "twin-1", "lab-1", "lab-2"])
      expect(folded(page.branchOf(id)), id).toBe(true);
    expect(folded(page.branchOf("dev-2"))).toBe(false);
    // Placed by id, the line counts the members it folds, not the 3 of Group chats: dev-2, which
    // could be either group's, stays where Web shows it.
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("2 个成员会话");
    expect(summaryOf(page.itemOf(twin.id))?.textContent).toBe("1 个成员会话");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:dev-1", "recent:dev-3"]);
  });

  it("hears nothing of changes outside the sidebar, such as a reply streaming in (issue #6)", async () => {
    const page = idGroups();
    // The conversation next to the sidebar, where a reply streams in.
    const conversation = element(
      '<div data-cx-region="conversation"><div class="messages"><p>Hello</p></div></div>',
    );
    document.body.append(conversation);
    const messages = must(conversation.querySelector(".messages"), "messages");
    const heard: MutationRecord[] = [];
    const Native = window.MutationObserver;
    vi.stubGlobal(
      "MutationObserver",
      class extends Native {
        constructor(callback: MutationCallback) {
          super((records, observer) => {
            heard.push(...records.filter((record) => !page.region.contains(record.target)));
            callback(records, observer);
          });
        }
      },
    );
    cleanups.push(() => vi.unstubAllGlobals());
    webApi();
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);

    const frames = vi.spyOn(window, "requestAnimationFrame");
    for (let index = 0; index < 40; index += 1) {
      const paragraph = document.createElement("p");
      paragraph.innerHTML = `<span>token ${String(index)}</span><code data-row-key="x">x</code>`;
      messages.append(paragraph);
      const text = paragraph.querySelector("span")?.firstChild;
      if (text) text.textContent = `token ${String(index)} more`;
      paragraph.setAttribute("aria-current", "page");
    }
    await settle();
    expect(heard).toEqual([]);
    expect(frames).not.toHaveBeenCalled();

    // A change in the sidebar is heard as before.
    page.rowOf("dev-1").querySelector(".time")?.setAttribute("data-session-status", "ongoing");
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话 · 1 运行中");
  });

  it("starts once Web adds its sidebar, and follows a sidebar Web puts in its place", async () => {
    webApi();
    await settle();
    const page = idGroups();
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);

    // Web puts in a new sidebar, as when it switches between its sidebar column and phone drawer.
    page.region.remove();
    await settle();
    const again = idGroups();
    await settle();
    expect(folded(again.branchOf("dev-1"))).toBe(true);
    expect(summaryOf(again.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
  });

  it("leaves two groups of the same name as Web shows them when their members carry no id", async () => {
    const twin: Room = { id: "room-twin", name: DEV.name };
    const page = webSidebar({
      recent: [
        { room: DEV },
        { room: twin },
        { room: LAB },
        { thread: { id: "dev-1", group: DEV.name, role: "排版员" } },
        { thread: { id: "lab-1", group: LAB.name, role: "评审员" } },
      ],
      section: [
        { ...DEV, count: "1" },
        { ...twin, count: "1" },
        { ...LAB, count: "1" },
      ],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-1"))).toBe(false);
    expect(page.itemOf(DEV.id).querySelector(`[${MOUNT}]`)).toBeNull();
    expect(page.itemOf(twin.id).querySelector(`[${MOUNT}]`)).toBeNull();
    // Another group still folds.
    expect(folded(page.branchOf("lab-1"))).toBe(true);
  });

  it("leaves Web's sidebar as it is when its structure is not the one it knows", async () => {
    const variants: Array<[string, (page: ReturnType<typeof twoGroups>) => void]> = [
      ["a member prefix without the group's name", (page) => {
        page.rowOf("dev-2").querySelector("[data-group-prefix]")?.removeAttribute("title");
      }],
      ["a group row without its name", (page) => {
        page.groupRowOf(LAB.id).querySelector(".groupTitle")?.removeAttribute("title");
      }],
      ["a member row outside a Thread branch", (page) => {
        page.branchOf("dev-1").removeAttribute("data-thread-branch");
      }],
      ["a group row that is not a tree item", (page) => {
        page.groupRowOf(DEV.id).removeAttribute("role");
      }],
    ];
    for (const [variant, change] of variants) {
      const page = twoGroups();
      change(page);
      webApi();
      await settle();
      expect(leftovers(), variant).toEqual([]);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });
});

const manifest = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../manifest.json"), "utf8"),
) as { settingsSchema?: unknown };

describe("the setting that folds group chat members", () => {
  it("is a switch in the extension's settings, on unless turned off", () => {
    const fields = z.array(desktopExtensionSettingFieldSchema).max(32).parse(manifest.settingsSchema);
    expect(new Set(fields.map(({ key }) => key)).size).toBe(fields.length);
    const field = fields.find(({ key }) => key === FOLD_GROUP_MEMBERS_SETTING);
    expect(field?.type).toBe("boolean");
    expect(field?.default).toBe(true);
    expect(field?.label).toEqual({ en: "Fold group chat members", "zh-CN": "群聊成员会话收进群聊" });
    expect(foldGroupMembersOf({})).toBe(true);
    expect(foldGroupMembersOf({ [FOLD_GROUP_MEMBERS_SETTING]: false })).toBe(false);
    expect(foldGroupMembersOf({ [FOLD_GROUP_MEMBERS_SETTING]: "off" })).toBe(true);
    expect(foldGroupMembersOf(null)).toBe(true);
  });

  it("leaves Web's sidebar exactly as it is while off, and restores it when turned off", async () => {
    const page = twoGroups({ dev: { "dev-1": { status: "ongoing" } } });
    const before = page.region.innerHTML;
    const { save } = webApi({ settings: { [FOLD_GROUP_MEMBERS_SETTING]: false } });
    await settle();
    expect(leftovers()).toEqual([]);

    save({ [FOLD_GROUP_MEMBERS_SETTING]: true });
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-member")).not.toBeNull();

    save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);
  });

  it("folds only once the settings are read, and as on when they cannot be", async () => {
    let answer: (values: Record<string, unknown>) => void = () => undefined;
    let page = twoGroups();
    webApi({ settings: {}, read: () => new Promise((resolve) => (answer = resolve)) });
    await settle();
    expect(leftovers()).toEqual([]);
    answer({});
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    page = twoGroups();
    webApi({ settings: {}, read: () => Promise.reject(new Error("settings unavailable")) });
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);
  });

  it("leaves nothing of its own behind when the extension stops", async () => {
    const page = twoGroups();
    const before = page.region.innerHTML;
    const { stop } = webApi();
    await settle();
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(leftovers().length).toBeGreaterThan(0);
    stop();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);

    // Once codexhost has unloaded the extension, it takes the marks away itself.
    const again = webApi();
    await settle();
    again.abort();
    expect(() => again.stop()).not.toThrow();
  });
});

/** codexhost Web's extension API with every part of the extension on it, and the Thread tree it reports. */
function fullWebApi(
  initial: ThreadTreeSnapshot,
  options: {
    settings?: Record<string, unknown>;
    read?: () => Promise<Record<string, unknown>>;
    open?: string | null;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const treeListeners = new Set<(tree: ThreadTreeSnapshot) => void>();
  const sessionListeners = new Set<(session: { id: string } | null) => void>();
  const storageListeners = new Set<(values: Record<string, unknown>) => void>();
  let values = { ...(options.settings ?? {}) };
  let active = options.open ?? null;
  const openThread = vi.fn(async (_threadId: string): Promise<void> => undefined);
  const api: WebExtensionApi = {
    id: ID,
    apiVersion: 1,
    signal: abort.signal,
    dom: {
      mount(target, position = "append") {
        if (typeof target === "string") return undefined;
        const container = document.createElement("div");
        container.setAttribute(MOUNT, ID);
        target[position](container);
        return { container, dispose: () => container.remove() };
      },
      mark: (target, name) => target.setAttribute(`${MARK}${name}`, ""),
      unmark: (target, name) => target.removeAttribute(`${MARK}${name}`),
    },
    track: (dispose) => {
      disposers.push(() => void dispose());
    },
    threads: {
      watchTree(callback) {
        treeListeners.add(callback);
        setTimeout(() => callback(initial), 0);
        return () => {
          treeListeners.delete(callback);
        };
      },
    },
    navigate: { openThread },
    harnesses: { describe: () => undefined },
  };
  if (options.open !== undefined) {
    Object.assign(api, {
      session: {
        getActive: () => (active === null ? null : { id: active, title: "", running: false }),
        onChange(listener: (session: { id: string } | null) => void) {
          sessionListeners.add(listener);
          return () => {
            sessionListeners.delete(listener);
          };
        },
      },
    });
  }
  if (options.settings !== undefined) {
    Object.assign(api, {
      storage: {
        get: options.read ?? (async () => ({ ...values })),
        set: async (next: Record<string, unknown>) => (values = { ...values, ...next }),
        onChange(listener: (values: Record<string, unknown>) => void) {
          storageListeners.add(listener);
          return () => {
            storageListeners.delete(listener);
          };
        },
      },
    });
  }
  const stop = activate(api);
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const dispose of disposers) dispose();
  });
  return {
    api,
    stop,
    openThread,
    push(next: ThreadTreeSnapshot) {
      for (const listener of [...treeListeners]) listener(next);
    },
    open(threadId: string | null) {
      active = threadId;
      for (const listener of [...sessionListeners])
        listener(threadId === null ? null : { id: threadId });
    },
    save(next: Record<string, unknown>) {
      values = { ...values, ...next };
      for (const listener of [...storageListeners]) listener({ ...values });
    },
  };
}

function makeTree(
  nodes: Record<
    string,
    {
      harnessId?: string;
      title?: string;
      status?: "running" | "waiting" | "idle" | "unknown";
      archived?: boolean;
      updatedAtMs?: number;
    }
  >,
  handoffs: Record<string, { sourceThreadId: string; createdAtMs: number }>,
  parents: Record<string, string> = {},
): ThreadTreeSnapshot {
  return threadTreeSnapshotSchema.parse({
    revision: 1,
    parents,
    handoffs,
    nodes: Object.fromEntries(
      Object.entries(nodes).map(([id, node]) => [
        id,
        { harnessId: "codex", status: "idle", archived: false, ...node },
      ]),
    ),
    truncated: false,
  });
}

describe("group seat handoffs on Web", () => {
  /** The selector of web.css's rule that dims an older handed-off Thread's title. */
  function olderTitleSelector(): string {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(
      ([, selector = "", body = ""]) =>
        selector.includes("[data-cxh-handed-off]") && body.includes("--dsw-alias-label-tertiary"),
    );
    expect(rules).toHaveLength(1);
    return must(rules[0]?.[1], "older title rule").replace(/\s+/gu, " ").trim();
  }

  /** The selector of web.css's rule that dims an older handed-off Thread's icon. */
  function olderIconSelector(): string {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(
      ([, selector = "", body = ""]) =>
        selector.includes("[data-cxh-handed-off]") && /opacity:\s*0\.45/u.test(body),
    );
    expect(rules).toHaveLength(1);
    return must(rules[0]?.[1], "older icon rule").replace(/\s+/gu, " ").trim();
  }

  /**
   * Recent in codexhost 0.38.0 structure: group row `recent-group:<roomId>`, members carrying
   * `[data-group-prefix][data-group-room-id]` and `[data-role-badge]`, plus plain replaced Threads.
   */
  function seatSidebar(
    overrides: {
      replaced?: readonly Thread[];
      members?: readonly Thread[];
      includeRoom?: boolean;
      extraRecent?: readonly Entry[];
    } = {},
  ) {
    const members = overrides.members ?? [
      { id: "m-1", group: DEV.name, groupId: DEV.id, role: "排版员", title: "梳理布局" },
      { id: "m-2", group: DEV.name, groupId: DEV.id, role: "配色员", title: "核对配色（接续）" },
      { id: "m-3", group: DEV.name, groupId: DEV.id, role: "记录员", title: "整理记录" },
    ];
    const replaced = overrides.replaced ?? [{ id: "old-a", title: "核对配色" }];
    const recent: Entry[] = [
      ...(overrides.includeRoom === false ? [] : [{ room: DEV }]),
      ...members.map((thread) => ({ thread })),
      ...replaced.map((thread) => ({ thread })),
      ...(overrides.extraRecent ?? [{ thread: { id: "plain-1", title: "日常任务" } }]),
    ];
    return webSidebar({
      recent,
      section: [{ ...DEV, count: String(members.length) }],
    });
  }

  it("folds a handed-off member into its group and hides the replaced Thread while collapsed", async () => {
    const page = seatSidebar();
    fullWebApi(
      makeTree(
        {
          "m-1": { title: "梳理布局" },
          "m-2": { title: "核对配色（接续）" },
          "m-3": { title: "整理记录" },
          "old-a": { title: "核对配色", status: "running" },
          "plain-1": { title: "日常任务" },
        },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
    );
    await settle();

    // No top-level handoff group; the new member folds into the group and the replaced Thread hides.
    expect(page.branchOf("m-2").querySelector(".cxh-handoff")).toBeNull();
    expect(page.branchOf("old-a").querySelector(".cxh-handoff")).toBeNull();
    expect(page.list.querySelector(":scope > [data-thread-branch] > .cxh-handoff")).toBeNull();
    expect(folded(page.branchOf("m-2"))).toBe(true);
    expect(page.branchOf("old-a").hasAttribute(`${MARK}hidden`)).toBe(true);
    // Group summary counts only active members (m-1, m-2, m-3), never the replaced Thread or its state.
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    expect(page.itemOf(DEV.id).querySelector("[data-handoff-fold]")).toBeNull();
  });

  it("places the handed-off line after the member copy on group expand, and dims the replaced copy without a role badge", async () => {
    const page = seatSidebar();
    fullWebApi(
      makeTree(
        {
          "m-1": { title: "梳理布局" },
          "m-2": { title: "核对配色（接续）" },
          "m-3": { title: "整理记录" },
          "old-a": { title: "核对配色" },
          "old-child": { title: "子检查", status: "running" },
          "plain-1": { title: "日常任务" },
        },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
        { "old-child": "old-a" },
      ),
    );
    await settle();

    // Expand the group chat.
    must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
    await settle();

    const members = [...page.itemOf(DEV.id).querySelectorAll<HTMLElement>(".cxh-group-member")];
    expect(members.map((item) => item.dataset.thread)).toEqual(["m-1", "m-2", "m-3"]);
    const m2Wrapper = must(members[1], "m-2 wrapper");
    // Member B stays in place with its role badge, followed by the handed-off summary line.
    const m2Copy = must(
      m2Wrapper.querySelector<HTMLElement>('[data-cxh-row-key="recent:m-2"]'),
      "m-2 copy",
    );
    expect(m2Copy.querySelector("[data-role-badge]")?.textContent).toBe("配色员");
    expect(m2Copy.querySelector("[data-group-prefix]")).toBeNull();

    const foldButton = must(
      m2Wrapper.querySelector<HTMLButtonElement>('[data-handoff-fold="old-a"]'),
      "handed-off line",
    );
    expect(foldButton.getAttribute("aria-expanded")).toBe("false");
    expect(foldButton.textContent).toBe("1 个已转接会话 · 子会话 1 运行中");
    expect(foldButton.getAttribute("aria-label")).toBe(
      "核对配色（接续），1 个已转接会话 · 子会话 1 运行中，展开",
    );
    expect(m2Wrapper.querySelector('[data-cxh-row-key="recent:old-a"]')).toBeNull();

    // Expand the handed-off line: replaced Thread A shows dimmed below, with no role badge.
    foldButton.click();
    await settle();
    expect(foldButton.getAttribute("aria-expanded")).toBe("true");
    expect(foldButton.textContent).toBe("收起已转接会话");
    expect(JSON.parse(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "null")).toEqual(["old-a"]);

    const oldCopy = must(
      m2Wrapper.querySelector<HTMLElement>('[data-cxh-row-key="recent:old-a"]'),
      "old-a copy",
    );
    expect(oldCopy.querySelector("[data-role-badge]")).toBeNull();
    expect(oldCopy.hasAttribute("data-cxh-handed-off")).toBe(true);
    expect(
      must(oldCopy.querySelector("[data-session-title]"), "old-a title").matches(
        olderTitleSelector(),
      ),
    ).toBe(true);
    expect(
      must(oldCopy.querySelector("[data-harness-id]"), "old-a icon").matches(olderIconSelector()),
    ).toBe(true);
    // Indented to match the group members.
    const oldBranch = must(oldCopy.closest<HTMLElement>("[data-thread-branch]"), "old-a branch");
    expect(oldBranch.style.getPropertyValue("--dsh-workspace-indent")).toBe("calc(0px + 24px)");

    // Hovering old-a brings it back from dimmed.
    pointAt(must(oldCopy.querySelector("[data-session-title]"), "old-a title"));
    expect(
      must(oldCopy.querySelector("[data-session-title]"), "old-a title").matches(
        olderTitleSelector(),
      ),
    ).toBe(false);
    pointAt(document.body, "mouseout");

    // Clicking old-a forwards to old-a's native row, never to m-2 or the group row.
    const clicks: string[] = [];
    page.rowOf("old-a").addEventListener("click", () => clicks.push("old-a"));
    page.rowOf("m-2").addEventListener("click", () => clicks.push("m-2"));
    page.groupRowOf(DEV.id).addEventListener("click", () => clicks.push("group"));
    must(oldCopy.querySelector<HTMLElement>(".titleText"), "old-a titleText").click();
    expect(clicks).toEqual(["old-a"]);
  });

  it("handles a longer chain [C, B, A] where C is the current member: '2 个已转接会话'", async () => {
    const page = seatSidebar({
      members: [
        { id: "m-1", group: DEV.name, groupId: DEV.id, role: "排版员", title: "梳理布局" },
        { id: "seat-c", group: DEV.name, groupId: DEV.id, role: "配色员", title: "核对配色（三）" },
      ],
      replaced: [
        { id: "seat-b", title: "核对配色（二）" },
        { id: "seat-a", title: "核对配色（一）" },
      ],
    });
    fullWebApi(
      makeTree(
        {
          "m-1": { title: "梳理布局" },
          "seat-c": { title: "核对配色（三）" },
          "seat-b": { title: "核对配色（二）" },
          "seat-a": { title: "核对配色（一）" },
          "plain-1": { title: "日常任务" },
        },
        {
          "seat-c": { sourceThreadId: "seat-b", createdAtMs: 20 },
          "seat-b": { sourceThreadId: "seat-a", createdAtMs: 10 },
        },
      ),
    );
    await settle();

    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("2 个成员会话");
    expect(folded(page.branchOf("seat-c"))).toBe(true);
    expect(page.branchOf("seat-b").hasAttribute(`${MARK}hidden`)).toBe(true);
    expect(page.branchOf("seat-a").hasAttribute(`${MARK}hidden`)).toBe(true);

    must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
    await settle();
    const foldButton = must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>('[data-handoff-fold="seat-a"]'),
      "fold button",
    );
    expect(foldButton.textContent).toBe("2 个已转接会话");
    foldButton.click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-handoff-unit [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:seat-b", "recent:seat-a"]);
  });

  it("also folds chains reported through codexhost:thread-links into the member's group", async () => {
    const page = seatSidebar();
    fullWebApi(
      makeTree(
        {
          "m-1": { title: "梳理布局" },
          "m-2": { title: "核对配色（接续）" },
          "m-3": { title: "整理记录" },
          "old-a": { title: "核对配色" },
          "plain-1": { title: "日常任务" },
        },
        {},
      ),
    );
    await settle();

    const snapshot: ThreadLinksV1 = {
      version: 1,
      provider: "example-plugin",
      kind: "handoff",
      links: [{ source: "old-a", target: "m-2", createdAtMs: 100 }],
      endpoints: {
        "old-a": { status: "idle", harnessId: "codex", title: "核对配色" },
        "m-2": { status: "idle", harnessId: "claude-code", title: "核对配色（接续）" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();

    expect(folded(page.branchOf("m-2"))).toBe(true);
    expect(page.branchOf("old-a").hasAttribute(`${MARK}hidden`)).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");

    must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
    await settle();
    expect(
      page.itemOf(DEV.id).querySelector('[data-handoff-fold="old-a"]')?.textContent,
    ).toBe("1 个已转接会话");
  });

  it("keeps 0.6.2 top-level behavior when newest is not a member, group folding is off, prefix lacks room id, or room has no row", async () => {
    // 1. Newest is not a member (plain-new continues plain-old).
    let page = seatSidebar({
      extraRecent: [
        { thread: { id: "plain-new", title: "新会话" } },
        { thread: { id: "plain-old", title: "旧会话" } },
      ],
    });
    fullWebApi(
      makeTree(
        {
          "m-1": {},
          "m-2": {},
          "m-3": {},
          "old-a": {},
          "plain-new": { title: "新会话" },
          "plain-old": { title: "旧会话" },
        },
        { "plain-new": { sourceThreadId: "plain-old", createdAtMs: 10 } },
      ),
    );
    await settle();
    expect(page.branchOf("plain-new").querySelector('[data-handoff-fold="plain-old"]')).not.toBeNull();
    expect(page.branchOf("plain-old").hasAttribute(`${MARK}hidden`)).toBe(true);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // 2. Group folding is turned off.
    page = seatSidebar();
    fullWebApi(
      makeTree(
        { "m-1": {}, "m-2": {}, "m-3": {}, "old-a": {}, "plain-1": {} },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
      { settings: { [FOLD_GROUP_MEMBERS_SETTING]: false } },
    );
    await settle();
    expect(page.branchOf("m-2").querySelector('[data-handoff-fold="old-a"]')).not.toBeNull();
    expect(folded(page.branchOf("m-2"))).toBe(false);
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")).toBeNull();
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // 3. Older codexhost without data-group-room-id on the member's prefix.
    page = seatSidebar({
      members: [
        { id: "m-1", group: DEV.name, role: "排版员" },
        { id: "m-2", group: DEV.name, role: "配色员" },
      ],
    });
    fullWebApi(
      makeTree(
        { "m-1": {}, "m-2": {}, "old-a": {}, "plain-1": {} },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
    );
    await settle();
    expect(page.branchOf("m-2").querySelector('[data-handoff-fold="old-a"]')).not.toBeNull();
    expect(folded(page.branchOf("m-2"))).toBe(false);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // 4. Group row does not exist in the same list.
    page = seatSidebar({ includeRoom: false });
    fullWebApi(
      makeTree(
        { "m-1": {}, "m-2": {}, "m-3": {}, "old-a": {}, "plain-1": {} },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
    );
    await settle();
    expect(page.branchOf("m-2").querySelector('[data-handoff-fold="old-a"]')).not.toBeNull();
    expect(folded(page.branchOf("m-2"))).toBe(false);
  });

  it("keeps 0.6.2 behavior for hidden-member groups where the newest member is listed in no list", async () => {
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "old-a", title: "核对配色" } },
        { thread: { id: "plain-1", title: "日常任务" } },
      ],
      section: [{ ...DEV, count: "3" }],
    });
    fullWebApi(
      makeTree(
        {
          "hidden-b": { harnessId: "codex", title: "核对配色（接续）" },
          "old-a": { harnessId: "codex", title: "核对配色" },
          "plain-1": { title: "日常任务" },
        },
        { "hidden-b": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
    );
    await settle();

    // Drawn at old-a's position in Recent, with no group fold on the room row.
    expect(page.branchOf("old-a").hasAttribute(`${MARK}anchor`)).toBe(true);
    expect(
      page.branchOf("old-a").querySelector('[data-cxh-row-key="handoff:hidden-b"]'),
    ).not.toBeNull();
    expect(
      page.branchOf("old-a").querySelector('[data-handoff-fold="old-a"]')?.textContent,
    ).toBe("1 个已转接会话");
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")).toBeNull();
  });

  it("auto-expands both the group and the handoff chain for the current window when opening A", async () => {
    const page = seatSidebar();
    const host = fullWebApi(
      makeTree(
        {
          "m-1": { title: "梳理布局" },
          "m-2": { title: "核对配色（接续）" },
          "m-3": { title: "整理记录" },
          "old-a": { title: "核对配色" },
          "plain-1": { title: "日常任务" },
        },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
      { open: null },
    );
    await settle();

    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "false",
    );

    // Open replaced Thread A (both session API and Web's aria-current mark).
    page.rowOf("old-a").setAttribute("aria-current", "page");
    page.rowOf("old-a").setAttribute("aria-selected", "true");
    host.open("old-a");
    await settle();

    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "true",
    );
    const foldButton = must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>('[data-handoff-fold="old-a"]'),
      "fold button",
    );
    expect(foldButton.getAttribute("aria-expanded")).toBe("true");
    const oldCopy = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>('[data-cxh-row-key="recent:old-a"]'),
      "old-a copy",
    );
    expect(oldCopy.getAttribute("aria-current")).toBe("page");
    // Open Thread is not dimmed.
    expect(
      must(oldCopy.querySelector("[data-session-title]"), "old-a title").matches(
        olderTitleSelector(),
      ),
    ).toBe(false);
    // Auto-reveal is for this window only: nothing written to localStorage.
    expect(localStorage.getItem(GROUP_FOLDS_KEY)).toBeNull();
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();
  });

  it("restores 0.6.2 top-level handoff with no leftover group marks or mounts when foldGroupMembers is turned off", async () => {
    const page = seatSidebar();
    const { save, stop } = fullWebApi(
      makeTree(
        {
          "m-1": { title: "梳理布局" },
          "m-2": { title: "核对配色（接续）" },
          "m-3": { title: "整理记录" },
          "old-a": { title: "核对配色" },
          "plain-1": { title: "日常任务" },
        },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
      { settings: { [FOLD_GROUP_MEMBERS_SETTING]: true } },
    );
    await settle();

    // Expand both the group and the handoff line inside it.
    must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
    await settle();
    must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>('[data-handoff-fold="old-a"]'),
      "fold button",
    ).click();
    await settle();
    expect(
      page.itemOf(DEV.id).querySelector('[data-cxh-row-key="recent:old-a"]'),
    ).not.toBeNull();

    // Turn foldGroupMembers off: restores 0.6.2 top-level handoff with zero group marks or mounts.
    save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();

    expect(page.itemOf(DEV.id).querySelector(`[${MOUNT}]`)).toBeNull();
    expect(
      [...page.region.querySelectorAll("*")].flatMap((node) =>
        node
          .getAttributeNames()
          .filter(
            (name) =>
              name === `${MARK}group` ||
              name === `${MARK}group-avatars` ||
              name === `${MARK}grouped`,
          ),
      ),
    ).toEqual([]);
    // Handoff group returns to top level on m-2's branch, still expanded via shared chainKey.
    expect(page.branchOf("m-2").querySelector('[data-handoff-fold="old-a"]')).not.toBeNull();
    expect(
      page.branchOf("m-2").querySelector('[data-cxh-row-key="recent:old-a"]'),
    ).not.toBeNull();
    expect(page.branchOf("old-a").hasAttribute(`${MARK}hidden`)).toBe(true);

    // Stopping the plugin removes everything completely.
    stop();
    expect(leftovers()).toEqual([]);
  });

  it("folds a single-member group without deadlock even when settings resolve asynchronously", async () => {
    const answers: Array<(values: Record<string, unknown>) => void> = [];
    const page = seatSidebar({
      members: [{ id: "m-only", group: DEV.name, groupId: DEV.id, role: "配色员", title: "唯一成员" }],
      replaced: [{ id: "old-a", title: "旧成员" }],
    });
    fullWebApi(
      makeTree(
        { "m-only": { title: "唯一成员" }, "old-a": { title: "旧成员" }, "plain-1": {} },
        { "m-only": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
      {
        settings: {},
        read: () =>
          new Promise((resolve) => {
            answers.push(resolve);
          }),
      },
    );
    await settle();
    // Before settings resolve, handoff starts at top level.
    expect(page.branchOf("m-only").querySelector('[data-handoff-fold="old-a"]')).not.toBeNull();

    // Once settings resolve with foldGroupMembers enabled, m-only moves into the group cleanly.
    for (const resolve of answers) resolve({ [FOLD_GROUP_MEMBERS_SETTING]: true });
    // The group can fold its only member after the handoff releases its claim in a later frame.
    await vi.waitFor(() => expect(folded(page.branchOf("m-only"))).toBe(true));
    expect(page.branchOf("m-only").querySelector(".cxh-handoff")).toBeNull();
    expect(page.branchOf("old-a").hasAttribute(`${MARK}hidden`)).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("1 个成员会话");
  });

  it("keeps the handoff attached when Web updates the member's native row while expanded", async () => {
    const page = seatSidebar();
    fullWebApi(
      makeTree(
        {
          "m-1": { title: "梳理布局" },
          "m-2": { title: "核对配色（接续）" },
          "m-3": { title: "整理记录" },
          "old-a": { title: "核对配色" },
          "plain-1": { title: "日常任务" },
        },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
    );
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
    await settle();

    const foldBefore = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-handoff"),
      "handoff container",
    );
    must(page.rowOf("m-2").querySelector(".titleText"), "m-2 title").textContent = "核对配色（已更新）";
    await settle();

    const foldAfter = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-handoff"),
      "handoff container after update",
    );
    expect(foldAfter).toBe(foldBefore);
    expect(
      page.itemOf(DEV.id).querySelector('[data-cxh-row-key="recent:m-2"] .titleText')?.textContent,
    ).toBe("核对配色（已更新）");
    expect(
      foldAfter.querySelector('[data-handoff-fold="old-a"]')?.getAttribute("aria-label"),
    ).toBe("核对配色（已更新），1 个已转接会话，展开");
  });

  it("measures the group guide beside the handed-off line and older copies for middle and last members", async () => {
    const layoutFor = (list: HTMLElement) => {
      type Box = { top: number; left: number; width: number; height: number; parent: HTMLElement | null };
      const box = (el: HTMLElement): Box => {
        const parent = el.parentElement;
        if (el === list) return { top: 100, left: 12, width: 260, height: 800, parent: null };
        if (!list.contains(el)) return { top: 0, left: 0, width: 0, height: 0, parent: null };
        if (el.classList.contains("groupTitle")) return { top: 6, left: 48, width: 120, height: 20, parent };
        if (el.parentElement?.classList.contains("stack"))
          return { top: 6, left: 8, width: 20, height: 20, parent };
        if (el.classList.contains("avatarSlot")) return { top: 0, left: 0, width: 40, height: 32, parent };
        if (el.classList.contains("cxh-group-fold")) return { top: 34, left: 0, width: 260, height: 200, parent };
        if (el.classList.contains("cxh-group-member")) {
          const index = parent ? [...parent.children].indexOf(el) : 0;
          return { top: 34 * index, left: 0, width: 260, height: 32, parent };
        }
        if (el.classList.contains("cxh-handoff")) {
          const units = el.querySelectorAll(".cxh-handoff-unit").length;
          return { top: 34, left: 0, width: 260, height: 24 + 34 * units, parent };
        }
        if (el.classList.contains("cxh-handoff-fold")) return { top: 0, left: 0, width: 260, height: 24, parent };
        if (el.classList.contains("cxh-handoff-unit")) {
          const index = [...(parent?.querySelectorAll(".cxh-handoff-unit") ?? [])].indexOf(el);
          return { top: 26 + 34 * index, left: 0, width: 260, height: 32, parent };
        }
        if (el.hasAttribute("data-role-avatar")) return { top: 5, left: 28, width: 22, height: 22, parent };
        if (el.hasAttribute("data-role-badge")) return { top: 8, left: 54, width: 48, height: 16, parent };
        if (el.hasAttribute("data-harness-id")) return { top: 9, left: 32, width: 14, height: 14, parent };
        if (el.hasAttribute("data-session-title")) return { top: 6, left: 54, width: 100, height: 20, parent };
        if (el.getAttribute("role") === "treeitem") return { top: 0, left: 0, width: 260, height: 32, parent };
        return { top: 0, left: 0, width: 0, height: 0, parent };
      };
      const spies = [
        vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
          return box(this).top;
        }),
        vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
          return box(this).left;
        }),
        vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
          return box(this).width;
        }),
        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
          return box(this).height;
        }),
        vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
          return box(this).parent;
        }),
      ];
      cleanups.push(() => {
        for (const spy of spies) spy.mockRestore();
      });
    };

    for (const [targetId, followed] of [
      ["m-2", true],
      ["m-3", false],
    ] as const) {
      const page = seatSidebar();
      layoutFor(page.list);
      fullWebApi(
        makeTree(
          {
            "m-1": { title: "梳理布局" },
            "m-2": { title: "核对配色（接续）" },
            "m-3": { title: "整理记录" },
            "old-a": { title: "核对配色" },
            "plain-1": { title: "日常任务" },
          },
          { [targetId]: { sourceThreadId: "old-a", createdAtMs: 10 } },
        ),
      );
      await settle();
      must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
      await settle();

      const wrapper = must(
        page.itemOf(DEV.id).querySelector<HTMLElement>(`.cxh-group-member[data-thread="${targetId}"]`),
        `${targetId} wrapper`,
      );
      const group = must(wrapper.querySelector<HTMLElement>(":scope > .cxh-handoff"), "handoff group");
      expect(group.getAttribute("data-cxh-level"), targetId).toBe("group");
      expect(group.hasAttribute("data-cxh-guides"), targetId).toBe(true);
      // Summary aligns under the member's role badge (left=54).
      expect(group.style.getPropertyValue("--cxh-title-x"), targetId).toBe("54px");
      // Guide axis matches the group's first avatar center (8 + 20/2 + 0.5 = 18.5px).
      expect(group.style.getPropertyValue("--cxh-guide-x"), targetId).toBe("18.5px");
      // The vertical stem stays inside `.cxh-group-member::before`, never split with `data-cxh-lead`.
      expect(group.hasAttribute("data-cxh-lead"), targetId).toBe(false);
      expect(wrapper.style.getPropertyValue("--cxh-stem-end"), targetId).toBe("");

      // Expanded: older copy draws its elbow at the exact same guide axis; for the last member,
      // the member's own stem extends seamlessly to the top of old-a's 8px elbow (34 + 26 + 16 - 8 = 68px).
      must(group.querySelector<HTMLElement>('[data-handoff-fold="old-a"]'), "fold").click();
      await settle();
      expect(group.hasAttribute("data-cxh-lead"), targetId).toBe(false);
      expect(wrapper.style.getPropertyValue("--cxh-stem-end"), targetId).toBe(
        followed ? "" : "68px",
      );
      const unit = must(group.querySelector<HTMLElement>(".cxh-handoff-unit"), "old-a unit");
      expect(unit.getAttribute("data-cxh-sibling"), targetId).toBe("older");
      expect(unit.style.getPropertyValue("--cxh-icon-cy"), targetId).toBe("16px");
      expect(unit.style.getPropertyValue("--cxh-elbow-w"), targetId).toBe("10.5px");
      expect(unit.getAttribute("data-cxh-guide"), targetId).toBe(followed ? null : "end");

      // Collapsing the handoff clears `--cxh-stem-end` so the last member returns to ending at its own elbow.
      must(group.querySelector<HTMLElement>('[data-handoff-fold="old-a"]'), "fold").click();
      await settle();
      expect(wrapper.style.getPropertyValue("--cxh-stem-end"), targetId).toBe("");

      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
      localStorage.clear();
    }
  });

  it("keeps a middle handed-off member on the continuous stem rule instead of the last-child ending rule", () => {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector = "", body = ""]) => ({
      selector: selector.replace(/\s+/gu, " ").trim(),
      body: body.replace(/\s+/gu, " ").trim(),
    }));
    // No CSS rule may cut off a non-last `.cxh-group-member::before` just because it hosts `.cxh-handoff`.
    const cutOffMiddle = rules.filter(
      ({ selector, body }) =>
        selector.includes(".cxh-group-member") &&
        selector.includes(".cxh-handoff") &&
        !selector.includes(":last-child") &&
        body.includes("calc(100% - var(--cxh-icon-cy"),
    );
    expect(cutOffMiddle).toEqual([]);
    // Last-child elbow sits flush at the bottom of its shortened `::before` (`0 100%`), not 8px too high.
    const lastChildRule = must(
      rules.find(({ selector }) => selector === ".cxh-group-member:last-child::before"),
      "last-child member guide rule",
    );
    expect(lastChildRule.body).toContain("0 100% / 100% 8px no-repeat");
    expect(lastChildRule.body).not.toContain("0 calc(100% - 8px)");
    // Expanded last-child member extends its single stem to `--cxh-stem-end`, aligned with its own axis.
    const expandedLastRule = must(
      rules.find(
        ({ selector }) =>
          selector.includes(".cxh-group-member:last-child") &&
          selector.includes(".cxh-handoff") &&
          selector.endsWith("::before"),
      ),
      "expanded last-child member guide rule",
    );
    expect(expandedLastRule.body).toContain("calc(100% - var(--cxh-stem-end");
  });

  it("measures guides from the Role badge when Role avatars are hidden (hideRoleAvatars)", async () => {
    const page = seatSidebar();
    const list = page.list;
    type Box = { top: number; left: number; width: number; height: number; parent: HTMLElement | null };
    const box = (el: HTMLElement): Box => {
      const parent = el.parentElement;
      if (el === list) return { top: 100, left: 12, width: 260, height: 800, parent: null };
      if (!list.contains(el)) return { top: 0, left: 0, width: 0, height: 0, parent: null };
      if (el.classList.contains("groupTitle")) return { top: 6, left: 48, width: 120, height: 20, parent };
      if (el.parentElement?.classList.contains("stack"))
        return { top: 6, left: 8, width: 20, height: 20, parent };
      if (el.classList.contains("avatarSlot")) return { top: 0, left: 0, width: 40, height: 32, parent };
      if (el.classList.contains("cxh-group-fold")) return { top: 34, left: 0, width: 260, height: 200, parent };
      if (el.classList.contains("cxh-group-member")) {
        const index = parent ? [...parent.children].indexOf(el) : 0;
        return { top: 34 * index, left: 0, width: 260, height: 32, parent };
      }
      if (el.classList.contains("cxh-handoff")) {
        const units = el.querySelectorAll(".cxh-handoff-unit").length;
        return { top: 34, left: 0, width: 260, height: 24 + 34 * units, parent };
      }
      if (el.classList.contains("cxh-handoff-fold")) return { top: 0, left: 0, width: 260, height: 24, parent };
      if (el.classList.contains("cxh-handoff-unit")) {
        const index = [...(parent?.querySelectorAll(".cxh-handoff-unit") ?? [])].indexOf(el);
        return { top: 26 + 34 * index, left: 0, width: 260, height: 32, parent };
      }
      // Hidden Role avatar (display: none -> zero size, null offsetParent).
      if (el.hasAttribute("data-role-avatar")) return { top: 0, left: 0, width: 0, height: 0, parent: null };
      if (el.hasAttribute("data-role-badge")) return { top: 8, left: 32, width: 48, height: 16, parent };
      if (el.hasAttribute("data-harness-id")) return { top: 9, left: 32, width: 14, height: 14, parent };
      if (el.hasAttribute("data-session-title")) return { top: 6, left: 84, width: 100, height: 20, parent };
      if (el.getAttribute("role") === "treeitem") return { top: 0, left: 0, width: 260, height: 32, parent };
      return { top: 0, left: 0, width: 0, height: 0, parent };
    };
    const spies = [
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).top;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).left;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).width;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).height;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).parent;
      }),
    ];
    cleanups.push(() => {
      for (const spy of spies) spy.mockRestore();
    });
    fullWebApi(
      makeTree(
        {
          "m-1": { title: "梳理布局" },
          "m-2": { title: "核对配色（接续）" },
          "m-3": { title: "整理记录" },
          "old-a": { title: "核对配色" },
          "plain-1": { title: "日常任务" },
        },
        { "m-2": { sourceThreadId: "old-a", createdAtMs: 10 } },
      ),
    );
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
    await settle();

    const wrapper = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>('.cxh-group-member[data-thread="m-2"]'),
      "m-2 wrapper",
    );
    // Skips the hidden Role avatar and measures from the visible Role badge (top=8, height=16 -> cy=16px, left=32 -> elbow=10.5px).
    expect(wrapper.style.getPropertyValue("--cxh-icon-cy")).toBe("16px");
    expect(wrapper.style.getPropertyValue("--cxh-elbow-w")).toBe("10.5px");
    const group = must(wrapper.querySelector<HTMLElement>(":scope > .cxh-handoff"), "handoff group");
    expect(group.style.getPropertyValue("--cxh-guide-x")).toBe("18.5px");
    expect(group.hasAttribute("data-cxh-lead")).toBe(false);
  });
});

/**
 * Group chats in project folders and custom sections (group-web.ts). codexhost draws a group's row
 * in Recent, Group chats and Pinned only, so a folder lists the group's members one by one. The
 * extension draws a copy of one of those rows where the folder's first member stands, and folds the
 * folder's members under it as it does in Recent.
 */
describe("group chats in project folders on Web", () => {
  const FOLDER = "codex-project:folder-a";
  const OTHER = "codex-project:folder-b";
  const SECTION = "section-a";

  const dev = (id: string, extra: Partial<Thread> = {}): Thread => ({
    id,
    group: DEV.name,
    groupId: DEV.id,
    role: "排版员",
    ...extra,
  });

  /**
   * Two members of the group among other Threads, and an old seat: a Role's badge like a member's
   * has, with no group's name before its title.
   */
  function threadsOfFolder(): Thread[] {
    return [
      { id: "f-plain", title: "整理文档" },
      dev("f-dev-1", { title: "梳理布局" }),
      { id: "f-note", title: "整理笔记" },
      dev("f-dev-2", { role: "配色员", title: "核对配色", status: "ongoing", collapsed: "summary" }),
      { id: "f-old", role: "配色员", title: "核对配色（旧）" },
      { id: "f-tail", title: "收尾" },
    ];
  }

  function folderPage(
    options: {
      threads?: readonly Thread[];
      /** Group chats' rows; none while Web's section is folded away. */
      section?: readonly CountedRoom[] | null;
      recent?: readonly Entry[];
      pinned?: readonly CountedRoom[];
      folders?: readonly Folder[];
    } = {},
  ) {
    return webSidebar({
      recent: options.recent ?? [],
      ...(options.section === null ? {} : { section: options.section ?? [{ ...DEV, count: "3" }] }),
      ...(options.pinned ? { pinned: options.pinned } : {}),
      folders: [
        { key: FOLDER, name: "示例项目", threads: options.threads ?? threadsOfFolder() },
        ...(options.folders ?? []),
      ],
    });
  }

  /** The extension's container of the group's row, in the branch of the folder's first member. */
  const seatOf = (branch: Element) => branch.querySelector<HTMLElement>(":scope > .cxh-group-seat");
  const seatIn = (branch: Element) => must(seatOf(branch), "container of the group's row");
  const copyOf = (seat: Element) =>
    must(
      seat.querySelector<HTMLElement>(':scope > [role="treeitem"][data-group-room-id]'),
      "copy of the group's row",
    );
  const foldOf = (seat: Element) =>
    must(seat.querySelector<HTMLElement>(":scope > .cxh-group-fold"), "fold");
  const arrowOf = (seat: Element) =>
    must(seat.querySelector<HTMLButtonElement>("button.cxh-group-toggle"), "arrow button");
  const rowKeysOf = (fold: Element) =>
    [...fold.querySelectorAll<HTMLElement>(":scope > .cxh-group-members > .cxh-group-member")].map(
      (member) => member.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"),
    );
  const marksOf = (node: Element) => node.getAttributeNames().filter((name) => name.startsWith("data-cx-ext-"));
  const restart = () => {
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
  };

  /** jsdom lays nothing out: every element sits in the body, `data-x` pixels from its left, 20 by 20. */
  function useFlatLayout(): void {
    const spies = [
      vi
        .spyOn(HTMLElement.prototype, "offsetParent", "get")
        .mockImplementation(function (this: HTMLElement) {
          return this === document.body ? null : document.body;
        }),
      vi
        .spyOn(HTMLElement.prototype, "offsetLeft", "get")
        .mockImplementation(function (this: HTMLElement) {
          return Number(this.getAttribute("data-x") ?? 0);
        }),
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(0),
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(20),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(20),
    ];
    cleanups.push(() => {
      for (const spy of spies) spy.mockRestore();
    });
  }

  it("draws the group's row where the folder's first member stands, and folds the folder's members under it", async () => {
    useStyles();
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    const order = [...folder.list.children];
    const before = folder.list.innerHTML;
    webApi();
    await settle();

    // Web's branches keep their places; the group's row stands in the branch of the first member.
    expect([...folder.list.children]).toEqual(order);
    const host = folder.branchOf("f-dev-1");
    expect(host.hasAttribute(`${MARK}group-host`)).toBe(true);
    const seat = seatIn(host);
    expect(seat.hasAttribute(MOUNT)).toBe(true);
    const copy = copyOf(seat);
    // A copy of the row Group chats shows (the page has no other), which Web's own keyboard and
    // motion code never take for one of its rows.
    expect(copy.getAttribute("data-cxh-row-key")).toBe(`group:${DEV.id}`);
    expect(copy.hasAttribute("data-row-key")).toBe(false);
    expect(copy.getAttribute("data-group-room-id")).toBe(DEV.id);
    expect(copy.querySelectorAll(".stack [data-role-avatar]")).toHaveLength(2);
    expect(copy.querySelector(".groupTitle")?.textContent).toBe("前端小组");
    // The first member's own row gives way to it, and the other member's branch is hidden.
    expect(getComputedStyle(must(host.querySelector(":scope > .hoverCard"), "own row")).display).toBe("none");
    expect(getComputedStyle(seat).display).not.toBe("none");
    expect(folded(folder.branchOf("f-dev-2"))).toBe(true);
    expect(folded(host)).toBe(false);
    // The line counts this folder's members only, and the running ones as their rows show them.
    const summary = must(summaryOf(seat), "summary line");
    expect(summary.textContent).toBe("2 个成员会话 · 1 运行中");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(summary.getAttribute("aria-label")).toBe("前端小组，2 个成员会话 · 1 运行中，展开");
    // Inside the copy of the row, so Web's hover, selection and wallpaper surfaces paint both as one.
    expect(summary.closest(`[${MOUNT}]`)?.parentElement).toBe(copy);
    // Web's other Threads are as Web shows them: the old seat is no member of the group.
    for (const id of ["f-plain", "f-note", "f-old", "f-tail"]) {
      expect(marksOf(folder.branchOf(id)), id).toEqual([]);
      expect(folder.branchOf(id).querySelector(`[${MOUNT}]`), id).toBeNull();
    }
    // Web's own markup is unchanged but for the extension's marks and containers.
    const clean = folder.list.cloneNode(true) as HTMLElement;
    for (const mount of clean.querySelectorAll(`[${MOUNT}]`)) mount.remove();
    for (const node of clean.querySelectorAll("*")) for (const name of marksOf(node)) node.removeAttribute(name);
    expect(clean.innerHTML).toBe(before);
    // The group's own rows are as Web draws them, with no mount of the extension's.
    expect(page.sourceOf("group", DEV.id).querySelector(`[${MOUNT}]`)).toBeNull();
  });

  it("expands: the members hang under the row one level in, without the group's name before their titles", async () => {
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();
    const seat = seatIn(folder.branchOf("f-dev-1"));
    must(summaryOf(seat), "summary line").click();
    await settle();

    const fold = foldOf(seat);
    expect(fold.getAttribute("data-expanded")).toBe("true");
    expect(summaryOf(seat)).toBeNull();
    expect(arrowOf(seat).getAttribute("aria-expanded")).toBe("true");
    expect(arrowOf(seat).getAttribute("aria-label")).toBe("收起 2 个成员会话");
    // In the order Web lists them in the folder, as copies Web's keyboard and motion code skip.
    expect(rowKeysOf(fold)).toEqual(["session:f-dev-1", "session:f-dev-2"]);
    expect(fold.querySelector("[data-row-key]")).toBeNull();
    const copies = [...fold.querySelectorAll<HTMLElement>(".cxh-group-member")];
    for (const copy of copies) {
      expect(copy.querySelector("[data-group-prefix]")).toBeNull();
      expect(copy.querySelector("[data-role-badge]")).not.toBeNull();
      // One level in from the folder's own indent, the way Web indents its rows and their guides.
      const branch = must(copy.querySelector<HTMLElement>("[data-thread-branch]"), "copied branch");
      expect(branch.style.getPropertyValue("--dsh-workspace-indent")).toBe("calc(22px + 24px)");
    }
    // A member keeps what hangs from it: the line of its delegated Threads is in its copy.
    expect(copies[1]?.querySelector("[data-thread-summary]")?.textContent).toBe("2 个子会话");
    // Web's own rows stay hidden, and the old seat stays where Web shows it.
    expect(folded(folder.branchOf("f-dev-2"))).toBe(true);
    expect(folded(folder.branchOf("f-old"))).toBe(false);

    // Collapsing brings the line back.
    arrowOf(seat).click();
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("false");
    expect(summaryOf(seat)?.textContent).toBe("2 个成员会话 · 1 运行中");
  });

  it("draws the guides from the group's first avatar to each member's icon", async () => {
    useFlatLayout();
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    // The first avatar of the group's row, and the Role avatar of each member's row.
    must(page.sourceOf("group", DEV.id).querySelector(".stack > :first-child"), "avatar").setAttribute("data-x", "30");
    for (const id of ["f-dev-1", "f-dev-2"])
      must(folder.rowOf(id).querySelector("[data-role-avatar]"), "role avatar").setAttribute("data-x", "70");
    webApi();
    await settle();
    const seat = seatIn(folder.branchOf("f-dev-1"));
    must(summaryOf(seat), "summary line").click();
    await settle();

    const fold = foldOf(seat);
    // The stem runs down the middle of the first avatar (30 + 20 / 2 + 0.5), and each member's
    // elbow turns into its icon: 70 - 40.5 - 3 wide, 10px down to the middle of the icon.
    expect(fold.style.getPropertyValue("--cxh-group-axis")).toBe("40.5px");
    const [first, second] = [...fold.querySelectorAll<HTMLElement>(".cxh-group-member")];
    for (const member of [first, second]) {
      expect(member?.style.getPropertyValue("--cxh-elbow-w")).toBe("26.5px");
      expect(member?.style.getPropertyValue("--cxh-icon-cy")).toBe("10px");
    }
    // It starts below the avatars (20 + 10), and the next member's stem runs on from it.
    expect(first?.style.getPropertyValue("--cxh-stem-start")).toBe("30px");
    expect(second?.style.getPropertyValue("--cxh-stem-start")).toBe("0px");
  });

  it("hands a press on the row to the original row, while the arrow and the summary line only expand and collapse", async () => {
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    const source = page.sourceOf("group", DEV.id);
    const presses: string[] = [];
    source.addEventListener("click", () => presses.push("open"));
    source.addEventListener("contextmenu", (event) =>
      presses.push(`menu@${String(event.clientX)},${String(event.clientY)}`),
    );
    source.querySelector(".menuTrigger")?.addEventListener("click", () => presses.push("more"));
    // Web's own handlers sit above the folder's rows: none of them hears a press meant for the row.
    const heard: string[] = [];
    for (const type of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu", "keydown"])
      folder.list.addEventListener(type, () => heard.push(type));
    webApi();
    await settle();
    const seat = seatIn(folder.branchOf("f-dev-1"));
    const copy = copyOf(seat);
    const fold = foldOf(seat);
    const name = must(copy.querySelector<HTMLElement>(".groupTitle"), "name");

    // The rest of the row opens the group chat, as the original row does.
    for (const type of ["pointerdown", "mousedown", "dblclick"])
      name.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    name.click();
    expect(presses).toEqual(["open"]);
    expect(fold.getAttribute("data-expanded")).toBe("false");
    // Its button and its menu are Web's: the press goes to the same place of the original row.
    must(copy.querySelector<HTMLElement>(".menuTrigger"), "menu button").click();
    name.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }),
    );
    expect(presses).toEqual(["open", "more", "open", "menu@40,50"]);
    // The margin of the summary line is the row's, as in Recent: a press or a menu there is the row's.
    presses.length = 0;
    const margin = must(copy.querySelector<HTMLElement>(".cxh-group-summary-mount"), "summary line's margin");
    margin.click();
    margin.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 7, clientY: 9 }),
    );
    expect(presses).toEqual(["open", "menu@7,9"]);
    // Enter and Space on the row open the group chat, as Web's row does for its own keys.
    presses.length = 0;
    expect(copy.getAttribute("tabindex")).toBe("0");
    copy.focus();
    expect(press(copy, "Enter").defaultPrevented).toBe(true);
    expect(press(copy, " ").defaultPrevented).toBe(true);
    expect(presses).toEqual(["open", "open"]);

    // The arrow and the summary line only expand and collapse.
    presses.length = 0;
    arrowOf(seat).click();
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("true");
    arrowOf(seat).click();
    await settle();
    const summary = must(summaryOf(seat), "summary line");
    for (const type of ["pointerdown", "mousedown", "dblclick"])
      summary.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    summary.click();
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("true");
    expect(press(arrowOf(seat), "Enter").defaultPrevented).toBe(true);
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("false");
    expect(presses).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("hands a press on a member's copy to Web's own row, and keeps the member's own tree and handoff chain", async () => {
    const page = folderPage({
      threads: [
        { id: "f-plain", title: "整理文档" },
        dev("f-dev-1", { title: "梳理布局" }),
        dev("f-dev-2", { role: "配色员", title: "核对配色（接续）" }),
        { id: "f-old", title: "核对配色" },
      ],
    });
    const folder = page.folderOf(FOLDER);
    fullWebApi(
      makeTree(
        { "f-plain": {}, "f-dev-1": {}, "f-dev-2": {}, "f-old": {} },
        { "f-dev-2": { sourceThreadId: "f-old", createdAtMs: 10 } },
      ),
    );
    await settle();

    // The chain follows its newest Thread into the folder's group: the replaced Thread hides in the
    // folder and no handoff line stands among the folder's own rows.
    expect(folded(folder.branchOf("f-dev-2"))).toBe(true);
    expect(folder.branchOf("f-old").hasAttribute(`${MARK}hidden`)).toBe(true);
    expect(folder.list.querySelector(":scope > [data-thread-branch] > .cxh-handoff")).toBeNull();
    const seat = seatIn(folder.branchOf("f-dev-1"));
    // The group's line counts the members, and not the Thread the member replaced.
    expect(summaryOf(seat)?.textContent).toBe("2 个成员会话");

    must(summaryOf(seat), "summary line").click();
    await settle();
    const wrapper = must(
      foldOf(seat).querySelector<HTMLElement>('.cxh-group-member[data-thread="f-dev-2"]'),
      "copy of the member",
    );
    const line = must(wrapper.querySelector<HTMLElement>('[data-handoff-fold="f-old"]'), "handoff line");
    expect(line.textContent).toBe("1 个已转接会话");
    line.click();
    await settle();
    const older = must(wrapper.querySelector('[data-cxh-row-key="session:f-old"]'), "older Thread");
    expect(older.hasAttribute("data-cxh-handed-off")).toBe(true);

    // A press on a member's copy goes to Web's own row of it.
    const presses: string[] = [];
    folder.rowOf("f-dev-1").addEventListener("click", () => presses.push("row"));
    const copy = must(
      foldOf(seat).querySelector<HTMLElement>('[data-cxh-row-key="session:f-dev-1"]'),
      "copy of a member's row",
    );
    must(copy.querySelector<HTMLElement>(".titleText"), "title").click();
    expect(presses).toEqual(["row"]);
  });

  it("leaves the folder as Web shows it while the page shows no row of the group", async () => {
    const page = folderPage({ section: null });
    const folder = page.folderOf(FOLDER);
    const before = page.region.innerHTML;
    webApi();
    await settle();

    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);
    for (const id of ["f-dev-1", "f-dev-2"]) expect(folded(folder.branchOf(id)), id).toBe(false);
  });

  it("takes the row away when the page stops showing any row of the group, and draws it again with one", async () => {
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    const before = folder.list.innerHTML;
    webApi();
    await settle();
    expect(folded(folder.branchOf("f-dev-2"))).toBe(true);

    // Group chats is folded away, and Recent has no row of the group either.
    const row = page.sourceOf("group", DEV.id);
    const rows = must(row.parentElement, "Group chats' rows");
    row.remove();
    await settle();
    expect(leftovers()).toEqual([]);
    expect(folder.list.innerHTML).toBe(before);

    rows.append(row);
    await settle();
    expect(folded(folder.branchOf("f-dev-2"))).toBe(true);
    expect(seatOf(folder.branchOf("f-dev-1"))).not.toBeNull();
  });

  it("folds only the Threads whose prefix carries the group's id: a replaced seat is no member, and no Role name guesses one", async () => {
    const page = folderPage({
      threads: [
        dev("f-dev-1", { role: "配色员", title: "核对配色" }),
        // The seat a reset replaced: the same Role's badge, no group's name, and no handoff record.
        { id: "f-old", role: "配色员", title: "核对配色（旧）" },
        // Before codexhost 0.34.0 a prefix names its group but carries no id.
        { id: "f-named", group: DEV.name, role: "记录员", title: "整理记录" },
        { id: "f-tail", title: "收尾" },
      ],
    });
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();

    const seat = seatIn(folder.branchOf("f-dev-1"));
    expect(summaryOf(seat)?.textContent).toBe("1 个成员会话");
    for (const id of ["f-old", "f-named", "f-tail"]) {
      expect(folded(folder.branchOf(id)), id).toBe(false);
      expect(marksOf(folder.branchOf(id)), id).toEqual([]);
    }
  });

  it("draws no row for members it cannot place at the top of the folder's own list: pinned, linked or below another Thread", async () => {
    // Pinned keeps its members, as Web lists them there.
    let page = webSidebar({
      recent: [],
      section: [{ ...DEV, count: "3" }],
      pinnedThreads: [dev("p-dev-1"), dev("p-dev-2", { role: "配色员" })],
    });
    webApi();
    await settle();
    expect(leftovers()).toEqual([]);
    restart();

    // A tree Web shows through another project (`linked:`), and a member below another Thread.
    page = folderPage({
      threads: [
        { id: "f-plain", title: "整理文档", children: [dev("f-child", { title: "子任务" })] },
        dev("f-linked", { rowKey: `linked:${FOLDER}:f-linked`, title: "其他项目的树" }),
        { id: "f-tail", title: "收尾" },
      ],
    });
    webApi();
    await settle();
    expect(leftovers()).toEqual([]);
    restart();

    // Next to a member Web lists in the folder itself, they stay as Web shows them.
    page = folderPage({
      threads: [
        dev("f-dev-1", { title: "梳理布局" }),
        dev("f-linked", { rowKey: `linked:${FOLDER}:f-linked`, role: "配色员", title: "其他项目的树" }),
        { id: "f-plain", title: "整理文档", children: [dev("f-child", { role: "记录员", title: "子任务" })] },
      ],
    });
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();
    expect(summaryOf(seatIn(folder.branchOf("f-dev-1")))?.textContent).toBe("1 个成员会话");
    expect(folded(folder.branchOf("f-linked"))).toBe(false);
    expect(folder.list.querySelectorAll(".cxh-group-seat")).toHaveLength(1);
    expect(marksOf(folder.branchOf("f-linked"))).toEqual([]);
    expect(marksOf(folder.branchOf("f-plain"))).toEqual([]);
  });

  it("sets the row in from the left as Web sets the folder's own rows", () => {
    // Web indents a session row by its list's indent through the row's own padding, which the
    // group's row, made for Recent, has no use for.
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/gu)].map(([, selector = "", body = ""]) => ({
      selector: selector.replace(/\s+/gu, " ").trim(),
      body: body.replace(/\s+/gu, " ").trim(),
    }));
    const indent = rules.filter(
      ({ selector, body }) =>
        selector.includes(".cxh-group-seat") && /padding-inline-start:\s*calc\(8px \+ var\(--dsh-workspace-indent, 0px\)\)/u.test(body),
    );
    expect(indent).toHaveLength(1);
    expect(indent[0]?.selector).toContain('[data-group-room-id]');
  });

  it("draws the row in a custom section's list too, where the section lists its Threads itself", async () => {
    const page = webSidebar({
      recent: [],
      section: [{ ...DEV, count: "3" }],
      folders: [
        { key: SECTION, name: "自定义分区", kind: "section", threads: threadsOfFolder() },
        { key: FOLDER, name: "示例项目", threads: [dev("g-dev-1"), { id: "g-plain", title: "整理文档" }] },
      ],
    });
    webApi();
    await settle();

    const section = page.folderOf(SECTION);
    const seat = seatIn(section.branchOf("f-dev-1"));
    expect(summaryOf(seat)?.textContent).toBe("2 个成员会话 · 1 运行中");
    expect(folded(section.branchOf("f-dev-2"))).toBe(true);
    // Each list has a row of its own, counting its own members.
    const project = page.folderOf(FOLDER);
    expect(summaryOf(seatIn(project.branchOf("g-dev-1")))?.textContent).toBe("1 个成员会话");
    expect(document.querySelectorAll(".cxh-group-seat")).toHaveLength(2);
  });

  it("copies Recent's row when the page shows it, else Group chats' row, else Pinned's", async () => {
    // Recent's row says when the group last had news, as the group's row there does.
    let page = folderPage({ recent: [{ room: DEV }], pinned: [{ ...DEV, count: "3" }] });
    webApi();
    await settle();
    let copy = copyOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1")));
    expect(copy.getAttribute("data-cxh-row-key")).toBe(`recent-group:${DEV.id}`);
    expect(copy.querySelector(".memberCount")?.textContent).toBe("21 分钟前");
    restart();

    page = folderPage({ pinned: [{ ...DEV, count: "3" }] });
    webApi();
    await settle();
    copy = copyOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1")));
    expect(copy.getAttribute("data-cxh-row-key")).toBe(`group:${DEV.id}`);
    restart();

    page = folderPage({ section: null, pinned: [{ ...DEV, count: "3" }] });
    webApi();
    await settle();
    copy = copyOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1")));
    expect(copy.getAttribute("data-cxh-row-key")).toBe(`pinned-group:${DEV.id}`);
  });

  it("follows the original row: the group chat opened, a new name, a new state", async () => {
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();
    const seat = seatIn(folder.branchOf("f-dev-1"));
    expect(copyOf(seat).getAttribute("aria-selected")).toBe("false");

    // Web marks the row of the open group chat as selected, in each list that shows it.
    const source = page.sourceOf("group", DEV.id);
    source.classList.add("selected");
    source.setAttribute("aria-selected", "true");
    const title = must(source.querySelector(".groupTitle"), "name");
    title.setAttribute("title", "前端小组二期");
    title.textContent = "前端小组二期";
    await settle();

    const copy = copyOf(seat);
    expect(copy.getAttribute("aria-selected")).toBe("true");
    expect(copy.classList.contains("selected")).toBe(true);
    expect(copy.querySelector(".groupTitle")?.textContent).toBe("前端小组二期");
    // The line and the arrow are still there, and still work.
    expect(summaryOf(seat)?.getAttribute("aria-label")).toBe("前端小组二期，2 个成员会话 · 1 运行中，展开");
    must(summaryOf(seat), "summary line").click();
    await settle();
    expect(foldOf(seat).getAttribute("data-expanded")).toBe("true");
    expect(rowKeysOf(foldOf(seat))).toEqual(["session:f-dev-1", "session:f-dev-2"]);
  });

  it("paints the row and its line as one: hover, selection and wallpaper, as in Recent", async () => {
    useStyles();
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();
    const seat = seatIn(folder.branchOf("f-dev-1"));
    const copy = copyOf(seat);
    const summary = must(summaryOf(seat), "summary line");
    const mount = must(summary.closest<HTMLElement>(`[${MOUNT}]`), "summary container");

    expect(getComputedStyle(copy).flexWrap).toBe("wrap");
    expect(getComputedStyle(mount).flexBasis).toBe("100%");
    expect(getComputedStyle(copy).paddingTop).toBe("5px");
    const norm = (value: string) => value.replace(/\s+/gu, " ").replace(/,\s+/gu, ",").trim();
    const surface = () => norm(getComputedStyle(copy).getPropertyValue("--dsh-row-surface"));
    pointAt(summary);
    expect(copy.matches(":hover")).toBe(true);
    expect(surface()).toBe("color-mix(in srgb,var(--dsw-alias-label-primary) 4%,var(--dsw-specific-sidebar-fill))");
    copy.classList.add("selected");
    copy.setAttribute("aria-selected", "true");
    document.body.toggleAttribute("data-state-changed");
    expect(surface()).toBe("color-mix(in srgb,var(--dsw-alias-label-primary) 8%,var(--dsw-specific-sidebar-fill))");
    document.body.setAttribute("data-codexhost-wallpaper", "");
    expect(surface()).toBe("color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)");
    pointAt(document.body, "mouseout");
    expect(surface()).toBe("color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent)");
    document.body.removeAttribute("data-codexhost-wallpaper");
    // The line has no hover surface of its own.
    expect(getComputedStyle(summary).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("turns the group's avatars into an arrow under the pointer, and shows no summary line in Web's compact tree style", async () => {
    useStyles();
    const page = folderPage({
      threads: [dev("f-dev-1", { title: "梳理布局", collapsed: "ring" }), dev("f-dev-2", { role: "配色员" })],
    });
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();
    const seat = seatIn(folder.branchOf("f-dev-1"));
    // Web's compact tree shows a ring round a parent's icon and no summary line; so does the group.
    expect(summaryOf(seat)).toBeNull();
    const arrow = must(seat.querySelector(".cxh-group-chevron"), "arrow");
    const avatars = must(copyOf(seat).querySelector('.avatarSlot > [aria-hidden="true"]'), "avatars");
    expect(getComputedStyle(arrow).display).toBe("none");
    pointAt(must(copyOf(seat).querySelector(".groupTitle"), "name"));
    expect(getComputedStyle(arrow).display).not.toBe("none");
    expect(getComputedStyle(avatars).visibility).toBe("hidden");
    expect(arrowOf(seat).getAttribute("aria-label")).toBe("展开 2 个成员会话");
    pointAt(document.body, "mouseout");
    // Expanding works without the line.
    arrowOf(seat).click();
    await settle();
    expect(rowKeysOf(foldOf(seat))).toEqual(["session:f-dev-1", "session:f-dev-2"]);
  });

  it("remembers what the user expands apart from Recent's, and expands for the open member for this window only", async () => {
    const dev3 = (id: string) => ({ thread: dev(id, { title: `最近 ${id}` }) });
    const recent: Entry[] = [{ room: DEV }, dev3("dev-1"), dev3("dev-2"), dev3("dev-3")];
    let page = folderPage({ recent });
    webApi();
    await settle();
    const recentFold = () => page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded");
    const folderFold = () => foldOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1"))).getAttribute("data-expanded");
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    expect(summaryOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1")))?.textContent).toBe("2 个成员会话 · 1 运行中");
    expect([recentFold(), folderFold()]).toEqual(["false", "false"]);

    // Expanding in the folder leaves Recent as it is: it lists all the members, the folder its own.
    arrowOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1"))).click();
    await settle();
    expect([recentFold(), folderFold()]).toEqual(["false", "true"]);
    const saved = (): string[] => JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "[]") as string[];
    expect(saved()).toHaveLength(1);
    expect(saved()[0]).toContain(FOLDER);
    expect(saved()[0]).toContain(DEV.id);
    expect(saved()[0]).not.toBe(DEV.id);

    // And the other way round: each place keeps its own choice.
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "Recent's arrow").click();
    await settle();
    expect(saved()).toHaveLength(2);
    expect(saved()).toContain(DEV.id);
    arrowOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1"))).click();
    await settle();
    expect([recentFold(), folderFold()]).toEqual(["true", "false"]);
    expect(saved()).toEqual([DEV.id]);

    // Web opens again: Recent's group shows its members from the start, the folder's stays folded.
    arrowOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1"))).click();
    await settle();
    restart();
    page = folderPage({ recent });
    webApi();
    await settle();
    expect([recentFold(), folderFold()]).toEqual(["true", "true"]);
    arrowOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1"))).click();
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "Recent's arrow").click();
    await settle();
    expect(saved()).toEqual([]);
    restart();

    // The open member expands its group for this window only, where the member is listed.
    page = folderPage({
      threads: [dev("f-dev-1", { title: "梳理布局" }), dev("f-dev-2", { role: "配色员", current: true })],
    });
    webApi();
    await settle();
    expect(folderFold()).toBe("true");
    expect(saved()).toEqual([]);
    arrowOf(seatIn(page.folderOf(FOLDER).branchOf("f-dev-1"))).click();
    await settle();
    expect(folderFold()).toBe("false");
    expect(saved()).toEqual([]);
  });

  it("gives each folder its own row and its own count for a group whose members are in both", async () => {
    const page = folderPage({
      folders: [
        {
          key: OTHER,
          name: "另一个项目",
          threads: [{ id: "o-plain", title: "整理文档" }, dev("o-dev-1", { role: "记录员", status: "warning" })],
        },
      ],
    });
    webApi();
    await settle();

    const first = seatIn(page.folderOf(FOLDER).branchOf("f-dev-1"));
    const second = seatIn(page.folderOf(OTHER).branchOf("o-dev-1"));
    expect(summaryOf(first)?.textContent).toBe("2 个成员会话 · 1 运行中");
    expect(summaryOf(second)?.textContent).toBe("1 个成员会话 · 1 待处理");
    arrowOf(second).click();
    await settle();
    expect(foldOf(second).getAttribute("data-expanded")).toBe("true");
    expect(foldOf(first).getAttribute("data-expanded")).toBe("false");
    expect(rowKeysOf(foldOf(second))).toEqual(["session:o-dev-1"]);
  });

  it("draws a row for each group a folder lists members of, each where its first member stands", async () => {
    const lab = (id: string, extra: Partial<Thread> = {}): Thread => ({
      id,
      group: LAB.name,
      groupId: LAB.id,
      role: "评审员",
      ...extra,
    });
    const page = folderPage({
      section: [
        { ...DEV, count: "3" },
        { ...LAB, count: "2" },
      ],
      threads: [
        dev("f-dev-1"),
        lab("f-lab-1", { status: "warning" }),
        { id: "f-plain", title: "整理文档" },
        dev("f-dev-2", { role: "配色员" }),
        lab("f-lab-2", { role: "校对员" }),
      ],
    });
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();

    const first = seatIn(folder.branchOf("f-dev-1"));
    const second = seatIn(folder.branchOf("f-lab-1"));
    expect(copyOf(first).querySelector(".groupTitle")?.textContent).toBe("前端小组");
    expect(copyOf(second).querySelector(".groupTitle")?.textContent).toBe("论文小组");
    expect(summaryOf(first)?.textContent).toBe("2 个成员会话");
    expect(summaryOf(second)?.textContent).toBe("2 个成员会话 · 1 待处理");
    for (const id of ["f-dev-2", "f-lab-2"]) expect(folded(folder.branchOf(id)), id).toBe(true);
    expect(folded(folder.branchOf("f-plain"))).toBe(false);
    // Expanding one leaves the other as it is.
    arrowOf(second).click();
    await settle();
    expect(rowKeysOf(foldOf(second))).toEqual(["session:f-lab-1", "session:f-lab-2"]);
    expect(foldOf(first).getAttribute("data-expanded")).toBe("false");
  });

  it("keeps the row and its choice through the copied row being replaced and the folder being closed", async () => {
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();
    arrowOf(seatIn(folder.branchOf("f-dev-1"))).click();
    await settle();

    // Web draws the original row again as a new element.
    const source = page.sourceOf("group", DEV.id);
    const fresh = source.cloneNode(true) as HTMLElement;
    fresh.setAttribute("aria-selected", "true");
    source.replaceWith(fresh);
    await settle();
    let seat = seatIn(folder.branchOf("f-dev-1"));
    expect(copyOf(seat).getAttribute("aria-selected")).toBe("true");
    expect(foldOf(seat).getAttribute("data-expanded")).toBe("true");
    expect(rowKeysOf(foldOf(seat))).toEqual(["session:f-dev-1", "session:f-dev-2"]);
    // Presses go to the new element.
    const presses: string[] = [];
    fresh.addEventListener("click", () => presses.push("open"));
    must(copyOf(seat).querySelector<HTMLElement>(".groupTitle"), "name").click();
    expect(presses).toEqual(["open"]);

    // The user closes the folder: Web takes its list away, and the extension leaves nothing of it.
    const holder = must(folder.list.parentElement, "folder");
    folder.list.remove();
    await settle();
    expect(document.querySelectorAll(".cxh-group-seat")).toHaveLength(0);
    // It opens again: the row is back, and expanded as the user left it.
    holder.append(folder.list);
    await settle();
    seat = seatIn(folder.branchOf("f-dev-1"));
    expect(foldOf(seat).getAttribute("data-expanded")).toBe("true");
    expect(rowKeysOf(foldOf(seat))).toEqual(["session:f-dev-1", "session:f-dev-2"]);
  });

  it("moves the row to the next member when Web takes the first one away", async () => {
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();
    expect(seatOf(folder.branchOf("f-dev-1"))).not.toBeNull();

    folder.branchOf("f-dev-1").remove();
    await settle();
    expect(seatOf(folder.branchOf("f-dev-2"))).not.toBeNull();
    expect(folder.branchOf("f-dev-2").hasAttribute(`${MARK}group-host`)).toBe(true);
    expect(folded(folder.branchOf("f-dev-2"))).toBe(false);
    expect(summaryOf(seatIn(folder.branchOf("f-dev-2")))?.textContent).toBe("1 个成员会话 · 1 运行中");
    expect(folder.list.querySelectorAll(".cxh-group-seat")).toHaveLength(1);
  });

  it("leaves a row the list already has to Web, and never draws a second one", async () => {
    // Should codexhost one day draw a group's row in a folder itself, as it does in Recent.
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    folder.list.prepend(groupItem("recent-group", DEV, '<span class="metaCluster"><span class="memberCount">21 分钟前</span></span>'));
    webApi();
    await settle();

    expect(folder.list.querySelector(".cxh-group-seat")).toBeNull();
    expect(folder.list.querySelectorAll("[data-group-room-id]:not([data-group-prefix])")).toHaveLength(1);
    // Its members fold under it, as they do in Recent.
    expect(folded(folder.branchOf("f-dev-1"))).toBe(true);
    expect(folded(folder.branchOf("f-dev-2"))).toBe(true);
    expect(summaryOf(folder.list)?.textContent).toBe("2 个成员会话 · 1 运行中");
  });

  it("does not draw a row in Recent, which has the group's row itself, or in a list with no row of it", async () => {
    // Recent lists members without the group's row; Group chats shows it, but Recent stays as Web shows it.
    const page = webSidebar({
      recent: [{ thread: dev("r-dev-1", { title: "梳理布局" }) }, { thread: { id: "r-plain", title: "整理文档" } }],
      section: [{ ...DEV, count: "3" }],
    });
    webApi();
    await settle();
    expect(leftovers()).toEqual([]);
    expect(folded(page.branchOf("r-dev-1"))).toBe(false);
  });

  it("leaves nothing behind while the setting is off, and when the extension stops", async () => {
    useStyles();
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    const before = page.region.innerHTML;
    const { save, stop } = webApi({ settings: { [FOLD_GROUP_MEMBERS_SETTING]: true } });
    await settle();
    expect(seatOf(folder.branchOf("f-dev-1"))).not.toBeNull();

    save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);
    expect(folded(folder.branchOf("f-dev-2"))).toBe(false);
    expect(getComputedStyle(must(folder.branchOf("f-dev-1").querySelector(":scope > .hoverCard"), "own row")).display).not.toBe("none");

    save({ [FOLD_GROUP_MEMBERS_SETTING]: true });
    await settle();
    expect(seatOf(folder.branchOf("f-dev-1"))).not.toBeNull();
    arrowOf(seatIn(folder.branchOf("f-dev-1"))).click();
    await settle();
    expect(foldOf(seatIn(folder.branchOf("f-dev-1"))).childElementCount).toBe(1);

    stop();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);
  });

  it("starts folded off: with the setting off from the start, nothing of the folder changes", async () => {
    const page = folderPage();
    const before = page.region.innerHTML;
    webApi({ settings: { [FOLD_GROUP_MEMBERS_SETTING]: false } });
    await settle();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);
  });

  it("wakes for no change of its own: neither folded nor expanded does the row make the extension draw again", async () => {
    const page = folderPage();
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();
    const frames = vi.spyOn(window, "requestAnimationFrame");
    await settle();
    expect(frames).not.toHaveBeenCalled();

    arrowOf(seatIn(folder.branchOf("f-dev-1"))).click();
    await settle();
    frames.mockClear();
    await settle();
    expect(frames).not.toHaveBeenCalled();
  });
});

/**
 * Former group seats on Web (group-web.ts / group-seats.ts): when a member's seat is reset to a
 * new Thread, the old Thread loses its group prefix and sits at the top of Recent and project
 * folders with its Role badge. Host markers, or this browser's record of observed members, place
 * former seats under their group's "N replaced sessions" line.
 */
describe("former group seats on Web", () => {
  const SEATS_KEY = GROUP_SEATS_KEY;
  const FOLDER = "codex-project:folder-a";
  const SECTION = "section-a";

  const memberOf = (room: Room, id: string, extra: Partial<Thread> = {}): Thread => ({
    id,
    group: room.name,
    groupId: room.id,
    role: "配色员",
    ...extra,
  });

  const formerFoldOf = (scope: Element) =>
    scope.querySelector<HTMLButtonElement>(".cxh-group-former-summary");

  const formerRowsOf = (scope: Element) =>
    [...scope.querySelectorAll<HTMLElement>(".cxh-group-former-row")];

  const addMarker = (row: Element, roomId: string, seatId = "seat-a") => {
    const marker = element(`<span hidden aria-hidden="true"
      data-former-group-room-id="${roomId}" data-former-group-member-id="${seatId}"></span>`);
    const slot = must(row.querySelector('[data-slot="sidebar.session.row.titlePrefix"]'), "title prefix");
    slot.append(marker);
    return marker;
  };

  it.each([
    { label: "marker alone", markers: [LAB.id], stored: null, expected: LAB.id },
    { label: "marker over history", markers: [LAB.id], stored: DEV.id, expected: LAB.id },
    {
      label: "matching history among eligible markers", markers: [LAB.id, DEV.id],
      stored: DEV.id, expected: DEV.id,
    },
    {
      label: "first eligible marker in DOM order", markers: ["absent", LAB.id, DEV.id],
      stored: null, expected: LAB.id,
    },
    { label: "several seats in one room", markers: [LAB.id, LAB.id], stored: null, expected: LAB.id },
    { label: "no eligible marked room", markers: ["absent"], stored: DEV.id, expected: null },
  ])("assigns a former seat once using $label", async ({ markers, stored, expected }) => {
    const page = idGroups();
    if (stored)
      localStorage.setItem(SEATS_KEY, JSON.stringify({ "plain-1": { roomId: stored, seenAt: 1 } }));
    markers.forEach((roomId, index) => addMarker(page.rowOf("plain-1"), roomId, `seat-${index}`));
    webApi();
    await settle();

    expect(folded(page.branchOf("plain-1"))).toBe(expected !== null);
    expect(createGroupSeatHistory(localStorage).roomOf("plain-1")).toBe(stored);
    for (const room of [DEV, LAB]) must(summaryOf(page.itemOf(room.id)), "group summary").click();
    await settle();
    for (const room of [DEV, LAB])
      expect(formerFoldOf(page.itemOf(room.id))?.textContent, room.id).toBe(
        room.id === expected ? "1 个换下的会话" : undefined,
      );
  });

  it("selects the only eligible marker in a folder even when Recent and history favor another room", async () => {
    const thread = { id: "previous" };
    localStorage.setItem(SEATS_KEY, JSON.stringify({ previous: { roomId: LAB.id, seenAt: 1 } }));
    const page = webSidebar({
      recent: [{ room: LAB }, { thread: memberOf(LAB, "lab-a") }, { thread }],
      section: [DEV, LAB],
      folders: [{ key: FOLDER, name: "示例项目", threads: [memberOf(DEV, "dev-a"), thread] }],
    });
    const folder = page.folderOf(FOLDER);
    for (const row of [page.rowOf(thread.id), folder.rowOf(thread.id)]) {
      addMarker(row, LAB.id);
      addMarker(row, DEV.id);
    }
    webApi();
    await settle();

    const copy = must(folder.list.querySelector(".cxh-group-seat"), "group copy");
    must(summaryOf(copy), "folder group summary").click();
    must(summaryOf(page.itemOf(LAB.id)), "recent group summary").click();
    await settle();
    expect(formerFoldOf(copy)?.textContent).toBe("1 个换下的会话");
    expect(formerFoldOf(page.itemOf(LAB.id))?.textContent).toBe("1 个换下的会话");
  });

  it("keeps a marked current member and ignores a former marker found only inside a mounted copy", async () => {
    const page = idGroups();
    addMarker(page.rowOf("dev-1"), LAB.id);
    const mount = element(`<div ${MOUNT}="${ID}">
      <div data-cxh-row-key="recent:plain-1"><span data-slot="sidebar.session.row.titlePrefix"></span></div>
    </div>`);
    addMarker(mount, LAB.id);
    page.rowOf("plain-1").append(mount);
    webApi();
    await settle();

    for (const room of [DEV, LAB]) must(summaryOf(page.itemOf(room.id)), "group summary").click();
    await settle();
    const dev = page.itemOf(DEV.id);
    expect(dev.querySelector('.cxh-group-member[data-thread="dev-1"]')).not.toBeNull();
    expect(folded(page.branchOf("plain-1"))).toBe(false);
    expect(formerFoldOf(page.region)).toBeNull();
  });

  it("tracks native marker attribute changes and restores the marked row when folding is disabled", async () => {
    const page = idGroups();
    const marker = addMarker(page.rowOf("plain-1"), LAB.id);
    marker.removeAttribute("data-former-group-member-id");
    const { save, stop } = webApi({ settings: { [FOLD_GROUP_MEMBERS_SETTING]: true } });
    await settle();
    expect(folded(page.branchOf("plain-1"))).toBe(false);

    marker.dataset.formerGroupMemberId = "seat-a";
    await settle();
    expect(folded(page.branchOf("plain-1"))).toBe(true);
    marker.dataset.formerGroupRoomId = "absent";
    await settle();
    expect(folded(page.branchOf("plain-1"))).toBe(false);
    marker.dataset.formerGroupRoomId = DEV.id;
    await settle();
    expect(folded(page.branchOf("plain-1"))).toBe(true);
    marker.removeAttribute("data-former-group-room-id");
    await settle();
    expect(folded(page.branchOf("plain-1"))).toBe(false);
    marker.dataset.formerGroupRoomId = LAB.id;
    await settle();
    expect(folded(page.branchOf("plain-1"))).toBe(true);

    save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(folded(page.branchOf("plain-1"))).toBe(false);
    expect(page.rowOf("plain-1").contains(marker)).toBe(true);
    expect(marker.dataset.formerGroupRoomId).toBe(LAB.id);
    expect(marker.dataset.formerGroupMemberId).toBe("seat-a");
    expect(leftovers()).toEqual([]);
    stop();
    expect(leftovers()).toEqual([]);
  });

  const formerTitleSelector = (): string => {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(
      ([, selector = "", body = ""]) =>
        selector.includes("[data-cxh-former-seat]") && body.includes("--dsw-alias-label-tertiary"),
    );
    expect(rules).toHaveLength(1);
    return must(rules[0]?.[1], "former title dimming rule").replace(/\s+/gu, " ").trim();
  };

  const formerIconSelector = (): string => {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(
      ([, selector = "", body = ""]) =>
        selector.includes("[data-cxh-former-seat]") && /opacity:\s*0\.45/u.test(body),
    );
    expect(rules).toHaveLength(1);
    return must(rules[0]?.[1], "former icon dimming rule").replace(/\s+/gu, " ").trim();
  };

  const restart = () => {
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
  };

  it("records Thread -> roomId whenever a member row with data-group-room-id appears, caps history, and updates on room change", async () => {
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "t-recent", { title: "成员甲" }) },
        // Prefix without data-group-room-id (0.33.0) must not be recorded.
        { thread: { id: "t-name-only", group: DEV.name, role: "记录员", title: "无编号成员" } },
        // Role-only Thread without a group prefix must not be recorded.
        { thread: { id: "t-role-only", role: "配色员", title: "仅角色" } },
      ],
      section: [
        { ...DEV, count: "2" },
        { ...LAB, count: "1" },
      ],
      folders: [
        { key: FOLDER, name: "示例项目", threads: [memberOf(DEV, "t-folder", { title: "文件夹成员" })] },
        { key: SECTION, name: "自定义分区", kind: "section", threads: [memberOf(LAB, "t-section", { title: "分区成员" })] },
      ],
    });
    webApi();
    await settle();

    const raw = localStorage.getItem(SEATS_KEY);
    expect(raw).not.toBeNull();
    const saved = JSON.parse(raw ?? "{}") as Record<string, { roomId: string; seenAt: number }>;
    expect(saved["t-recent"]?.roomId).toBe(DEV.id);
    expect(saved["t-folder"]?.roomId).toBe(DEV.id);
    expect(saved["t-section"]?.roomId).toBe(LAB.id);
    expect(saved["t-name-only"]).toBeUndefined();
    expect(saved["t-role-only"]).toBeUndefined();

    // Moving t-recent into LAB updates its recorded room to LAB.
    const prefix = must(page.rowOf("t-recent").querySelector("[data-group-prefix]"), "prefix");
    prefix.setAttribute("data-group-room-id", LAB.id);
    prefix.setAttribute("title", LAB.name);
    await settle();
    const moved = JSON.parse(localStorage.getItem(SEATS_KEY) ?? "{}") as Record<
      string,
      { roomId: string; seenAt: number }
    >;
    expect(moved["t-recent"]?.roomId).toBe(LAB.id);

    // History stays within the 500-entry cap, evicting the oldest seen entries first.
    restart();
    const seeded: Record<string, { roomId: string; seenAt: number }> = {};
    for (let index = 0; index < 500; index += 1) {
      seeded[`old-${String(index)}`] = { roomId: DEV.id, seenAt: 1000 + index };
    }
    localStorage.setItem(SEATS_KEY, JSON.stringify(seeded));
    webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "fresh-1") },
        { thread: memberOf(DEV, "fresh-2") },
      ],
      section: [{ ...DEV, count: "2" }],
    });
    webApi();
    await settle();
    const capped = JSON.parse(localStorage.getItem(SEATS_KEY) ?? "{}") as Record<
      string,
      { roomId: string; seenAt: number }
    >;
    expect(Object.keys(capped)).toHaveLength(500);
    expect(capped["fresh-1"]?.roomId).toBe(DEV.id);
    expect(capped["fresh-2"]?.roomId).toBe(DEV.id);
    expect(capped["old-0"]).toBeUndefined();
    expect(capped["old-1"]).toBeUndefined();
    expect(capped["old-2"]?.roomId).toBe(DEV.id);
  });

  it("folds a former seat whose prefix disappeared under '1 个换下的会话', dims its copy, and forwards clicks to the native row", async () => {
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "m-keep", { role: "排版员", title: "现任成员" }) },
        { thread: memberOf(DEV, "m-reset", { role: "配色员", title: "即将换下" }) },
      ],
      section: [{ ...DEV, count: "2" }],
    });
    webApi();
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("2 个成员会话");

    // Seat reset: m-reset loses its group prefix but keeps its Role badge at top level.
    must(page.rowOf("m-reset").querySelector("[data-group-prefix]"), "prefix").remove();
    await settle();

    // Group collapsed: summary counts only active members, while m-reset is hidden.
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("1 个成员会话");
    expect(folded(page.branchOf("m-keep"))).toBe(true);
    expect(folded(page.branchOf("m-reset"))).toBe(true);
    expect(formerFoldOf(page.itemOf(DEV.id))).toBeNull();

    // Expand group: active member shows, followed by collapsed "1 个换下的会话".
    must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
    await settle();
    expect(page.itemOf(DEV.id).querySelectorAll(".cxh-group-member")).toHaveLength(1);
    const formerButton = must(formerFoldOf(page.itemOf(DEV.id)), "former summary button");
    expect(formerButton.textContent).toBe("1 个换下的会话");
    expect(formerButton.getAttribute("aria-expanded")).toBe("false");
    expect(formerButton.getAttribute("aria-label")).toBe("前端小组，1 个换下的会话，展开");
    expect(formerRowsOf(page.itemOf(DEV.id))).toHaveLength(0);

    // Expand former seats: copy renders dimmed and forwards clicks and right-clicks to the native row.
    formerButton.click();
    await settle();
    expect(formerButton.getAttribute("aria-expanded")).toBe("true");
    expect(formerButton.textContent).toBe("收起换下的会话");
    expect(formerButton.getAttribute("aria-label")).toBe("前端小组，1 个换下的会话，收起");
    const rows = formerRowsOf(page.itemOf(DEV.id));
    expect(rows).toHaveLength(1);
    const copyRow = must(
      rows[0]?.querySelector<HTMLElement>('[data-cxh-row-key="recent:m-reset"]'),
      "former copy row",
    );
    expect(copyRow.hasAttribute("data-cxh-former-seat")).toBe(true);
    expect(copyRow.querySelector("[data-role-badge]")?.textContent).toBe("配色员");
    expect(
      must(copyRow.querySelector("[data-session-title]"), "former title").matches(
        formerTitleSelector(),
      ),
    ).toBe(true);
    expect(formerIconSelector()).toContain("[data-cxh-former-seat]");

    const events: string[] = [];
    page.rowOf("m-reset").addEventListener("click", () => events.push("click"));
    page.rowOf("m-reset").addEventListener("contextmenu", (event) =>
      events.push(`menu@${String(event.clientX)},${String(event.clientY)}`),
    );
    must(copyRow.querySelector<HTMLElement>(".titleText"), "copy title").click();
    copyRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 12, clientY: 34 }),
    );
    expect(events).toEqual(["click", "menu@12,34"]);

    // Collapse former seats back via Enter key.
    formerButton.focus();
    expect(press(formerButton, "Enter").defaultPrevented).toBe(true);
    await settle();
    expect(formerButton.getAttribute("aria-expanded")).toBe("false");
    expect(formerRowsOf(page.itemOf(DEV.id))).toHaveLength(0);
    expect(document.activeElement).toBe(formerButton);
  });

  it("keeps former seats separated by recorded group even when two groups share the same Role", async () => {
    localStorage.setItem(
      SEATS_KEY,
      JSON.stringify({
        "old-dev": { roomId: DEV.id, seenAt: 100 },
        "old-lab": { roomId: LAB.id, seenAt: 200 },
      }),
    );
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "dev-active", { role: "配色员", title: "前端现任" }) },
        { room: LAB },
        { thread: memberOf(LAB, "lab-active", { role: "配色员", title: "论文现任" }) },
        { thread: { id: "old-dev", role: "配色员", title: "前端旧座" } },
        { thread: { id: "old-lab", role: "配色员", title: "论文旧座" } },
      ],
      section: [
        { ...DEV, count: "1" },
        { ...LAB, count: "1" },
      ],
    });
    webApi();
    await settle();

    // Expand both groups and their former-seat sections.
    must(summaryOf(page.itemOf(DEV.id)), "DEV summary").click();
    must(summaryOf(page.itemOf(LAB.id)), "LAB summary").click();
    await settle();
    must(formerFoldOf(page.itemOf(DEV.id)), "DEV former").click();
    must(formerFoldOf(page.itemOf(LAB.id)), "LAB former").click();
    await settle();

    expect(
      formerRowsOf(page.itemOf(DEV.id)).map((el) =>
        el.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:old-dev"]);
    expect(
      formerRowsOf(page.itemOf(LAB.id)).map((el) =>
        el.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:old-lab"]);
  });

  it("never folds an unrecorded Role session, never guessing by Role, title or avatar", async () => {
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "dev-1", { role: "配色员", title: "核对配色" }) },
        { thread: { id: "stranger", role: "配色员", title: "核对配色（旧）" } },
      ],
      section: [{ ...DEV, count: "1" }],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("stranger"))).toBe(false);
    must(summaryOf(page.itemOf(DEV.id)), "DEV summary").click();
    await settle();
    expect(formerFoldOf(page.itemOf(DEV.id))).toBeNull();
  });

  it("skips pinned, handoff-claimed, and non-top-level former seats", async () => {
    localStorage.setItem(
      SEATS_KEY,
      JSON.stringify({
        "pin-in-pinned": { roomId: DEV.id, seenAt: 100 },
        "pin-in-recent": { roomId: DEV.id, seenAt: 101 },
        "handoff-old": { roomId: DEV.id, seenAt: 102 },
        "seat-handoff-old": { roomId: DEV.id, seenAt: 103 },
        "child-old": { roomId: DEV.id, seenAt: 104 },
        "valid-old": { roomId: DEV.id, seenAt: 105 },
      }),
    );
    const page = webSidebar({
      pinnedThreads: [{ id: "pin-in-pinned", role: "配色员", title: "置顶旧座" }],
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "dev-1", { role: "排版员", title: "现任一" }) },
        { thread: memberOf(DEV, "dev-2", { role: "配色员", title: "现任二" }) },
        { thread: { id: "pin-in-recent", role: "配色员", title: "最近里的置顶旧座" } },
        { thread: { id: "handoff-head", title: "顶层交接新会话" } },
        { thread: { id: "handoff-old", role: "配色员", title: "顶层交接旧座" } },
        { thread: { id: "seat-handoff-old", role: "配色员", title: "群交接旧座" } },
        {
          thread: {
            id: "parent-1",
            title: "父会话",
            children: [{ id: "child-old", role: "配色员", title: "子级旧座" }],
          },
        },
        { thread: { id: "valid-old", role: "配色员", title: "真正换下的旧座" } },
      ],
      section: [{ ...DEV, count: "2" }],
    });
    page.rowOf("pin-in-recent").setAttribute("data-thread-pinned", "true");
    fullWebApi(
      makeTree(
        {
          "dev-1": {},
          "dev-2": {},
          "handoff-head": {},
          "handoff-old": {},
          "seat-handoff-old": {},
          "parent-1": {},
          "child-old": {},
          "valid-old": {},
        },
        {
          "handoff-head": { sourceThreadId: "handoff-old", createdAtMs: 10 },
          "dev-2": { sourceThreadId: "seat-handoff-old", createdAtMs: 20 },
        },
        { "child-old": "parent-1" },
      ),
    );
    await settle();

    // Pinned stays unhidden; top-level handoff keeps handoff-old; group handoff keeps seat-handoff-old;
    // child stays under parent-1; only valid-old is folded as a former seat.
    expect(folded(page.branchOf("pin-in-pinned"))).toBe(false);
    expect(folded(page.branchOf("pin-in-recent"))).toBe(false);
    expect(folded(page.branchOf("handoff-old"))).toBe(false);
    expect(page.branchOf("handoff-old").hasAttribute(`${MARK}hidden`)).toBe(true);
    expect(folded(page.branchOf("seat-handoff-old"))).toBe(false);
    expect(page.branchOf("seat-handoff-old").hasAttribute(`${MARK}hidden`)).toBe(true);
    expect(folded(must(page.list.querySelector('[data-thread-branch="child-old"]'), "child"))).toBe(
      false,
    );
    expect(folded(page.branchOf("valid-old"))).toBe(true);

    must(summaryOf(page.itemOf(DEV.id)), "DEV summary").click();
    await settle();
    const formerButton = must(formerFoldOf(page.itemOf(DEV.id)), "former button");
    expect(formerButton.textContent).toBe("1 个换下的会话");
    formerButton.click();
    await settle();
    expect(
      formerRowsOf(page.itemOf(DEV.id)).map((el) =>
        el.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:valid-old"]);
  });

  it("counts only active members on the collapsed group summary, while the former summary shows running, waiting and unread counts", async () => {
    localStorage.setItem(
      SEATS_KEY,
      JSON.stringify({
        "old-run": { roomId: DEV.id, seenAt: 100 },
        "old-wait": { roomId: DEV.id, seenAt: 101 },
        "old-unread": { roomId: DEV.id, seenAt: 102 },
      }),
    );
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "dev-1", { role: "排版员", title: "成员一" }) },
        { thread: { id: "old-run", role: "配色员", status: "ongoing", title: "旧运行" } },
        { thread: { id: "old-wait", role: "记录员", status: "warning", title: "旧待处理" } },
        { thread: { id: "old-unread", role: "校对员", status: "done", title: "旧未读" } },
      ],
      section: [{ ...DEV, count: "1" }],
    });
    webApi();
    await settle();

    // Collapsed group summary counts active members only, ignoring former seats and their statuses.
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("1 个成员会话");

    // Expanded group shows former summary with running, waiting, unread counts.
    must(summaryOf(page.itemOf(DEV.id)), "DEV summary").click();
    await settle();
    const formerButton = must(formerFoldOf(page.itemOf(DEV.id)), "former button");
    expect(formerButton.textContent).toBe("3 个换下的会话 · 1 运行中 · 1 待处理 · 1 未读");
    expect(formerButton.querySelector('[data-cxh-activity="running"]')?.textContent).toBe(
      " · 1 运行中",
    );
    expect(formerButton.querySelector('[data-cxh-activity="pending"]')?.textContent).toBe(
      " · 1 待处理",
    );
    expect(formerButton.querySelector('[data-cxh-activity="unread"]')?.textContent).toBe(
      " · 1 未读",
    );

    // English wording follows src/handoff.ts style.
    document.documentElement.lang = "en";
    await settle();
    expect(formerButton.textContent).toBe(
      "3 replaced sessions · 1 running · 1 waiting · 1 unread",
    );
    formerButton.click();
    await settle();
    expect(formerButton.textContent).toBe("Collapse replaced sessions");
  });

  it("folds former seats under the extension's group row copy inside a project folder and skips linked rows", async () => {
    localStorage.setItem(
      SEATS_KEY,
      JSON.stringify({
        "f-old-1": { roomId: DEV.id, seenAt: 100 },
        "f-linked-old": { roomId: DEV.id, seenAt: 101 },
      }),
    );
    const page = webSidebar({
      recent: [],
      section: [{ ...DEV, count: "2" }],
      folders: [
        {
          key: FOLDER,
          name: "示例项目",
          threads: [
            memberOf(DEV, "f-dev-1", { role: "排版员", title: "项目现任" }),
            { id: "f-old-1", role: "配色员", title: "项目旧座" },
            { id: "f-linked-old", role: "配色员", rowKey: `linked:${FOLDER}:f-linked-old`, title: "跨项目旧座" },
            { id: "f-unseen", role: "配色员", title: "无记录角色会话" },
          ],
        },
      ],
    });
    const folder = page.folderOf(FOLDER);
    webApi();
    await settle();

    const seat = must(folder.branchOf("f-dev-1").querySelector<HTMLElement>(":scope > .cxh-group-seat"), "seat");
    expect(summaryOf(seat)?.textContent).toBe("1 个成员会话");
    expect(folded(folder.branchOf("f-old-1"))).toBe(true);
    expect(folded(folder.branchOf("f-linked-old"))).toBe(false);
    expect(folded(folder.branchOf("f-unseen"))).toBe(false);

    must(summaryOf(seat), "folder group summary").click();
    await settle();
    const formerButton = must(formerFoldOf(seat), "folder former button");
    expect(formerButton.textContent).toBe("1 个换下的会话");
    formerButton.click();
    await settle();
    const rows = formerRowsOf(seat);
    expect(rows).toHaveLength(1);
    const copyRow = must(
      rows[0]?.querySelector<HTMLElement>('[data-cxh-row-key="session:f-old-1"]'),
      "folder former copy",
    );
    expect(copyRow.hasAttribute("data-cxh-former-seat")).toBe(true);
    const copyBranch = must(rows[0]?.querySelector<HTMLElement>("[data-thread-branch]"), "branch");
    expect(copyBranch.style.getPropertyValue("--dsh-workspace-indent")).toBe("calc(22px + 24px)");
  });

  it("auto-expands the group and former-seats line for the current window only when opening a former seat", async () => {
    localStorage.setItem(
      SEATS_KEY,
      JSON.stringify({ "m-old": { roomId: DEV.id, seenAt: 100 } }),
    );
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "m-1", { role: "排版员", title: "现任" }) },
        { thread: { id: "m-old", role: "配色员", title: "旧座" } },
      ],
      section: [{ ...DEV, count: "1" }],
    });
    webApi();
    await settle();

    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "false",
    );
    // Open the former seat.
    page.rowOf("m-old").setAttribute("aria-current", "page");
    page.rowOf("m-old").setAttribute("aria-selected", "true");
    await settle();

    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "true",
    );
    const formerButton = must(formerFoldOf(page.itemOf(DEV.id)), "former button");
    expect(formerButton.getAttribute("aria-expanded")).toBe("true");
    const copyRow = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>('[data-cxh-row-key="recent:m-old"]'),
      "open former copy",
    );
    // Open former seat is not dimmed, and nothing was written to GROUP_FOLDS_KEY.
    expect(
      must(copyRow.querySelector("[data-session-title]"), "title").matches(formerTitleSelector()),
    ).toBe(false);
    expect(localStorage.getItem(GROUP_FOLDS_KEY)).toBeNull();
  });

  it("restores the sidebar cleanly when foldGroupMembers turns off, keeping local seat history intact", async () => {
    localStorage.setItem(
      SEATS_KEY,
      JSON.stringify({ "m-old": { roomId: DEV.id, seenAt: 100 } }),
    );
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "m-1", { role: "排版员", title: "现任" }) },
        { thread: { id: "m-old", role: "配色员", title: "旧座" } },
      ],
      section: [{ ...DEV, count: "1" }],
    });
    const before = page.region.innerHTML;
    const { save, stop } = webApi({ settings: { [FOLD_GROUP_MEMBERS_SETTING]: true } });
    await settle();
    expect(folded(page.branchOf("m-old"))).toBe(true);

    must(summaryOf(page.itemOf(DEV.id)), "summary").click();
    await settle();
    must(formerFoldOf(page.itemOf(DEV.id)), "former").click();
    await settle();
    expect(formerRowsOf(page.itemOf(DEV.id))).toHaveLength(1);

    save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);
    expect(folded(page.branchOf("m-old"))).toBe(false);
    // Local seat history stays saved so re-enabling still recognizes the former seat.
    expect(localStorage.getItem(SEATS_KEY)).not.toBeNull();

    save({ [FOLD_GROUP_MEMBERS_SETTING]: true });
    await settle();
    expect(folded(page.branchOf("m-old"))).toBe(true);

    stop();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);
  });

  it("reads former group membership through formerGroupOf and silently ignores storage errors", async () => {
    const history = createGroupSeatHistory(localStorage, 3);
    history.record(new Map([["t-1", DEV.id]]), 10);
    history.record(new Map([["t-2", LAB.id]]), 20);
    history.record(new Map([["t-3", DEV.id]]), 30);
    expect(formerGroupOf("t-1", history)).toBe(DEV.id);
    expect(formerGroupOf("t-2", history)).toBe(LAB.id);
    expect(formerGroupOf("unknown", history)).toBeNull();
    // Refresh t-1 after the refresh interval so t-2 becomes the oldest, then add t-4 to evict t-2.
    history.record(new Map([["t-1", DEV.id]]), 10 + SEAT_REFRESH_INTERVAL_MS);
    history.record(new Map([["t-4", LAB.id]]), 20 + SEAT_REFRESH_INTERVAL_MS);
    expect(formerGroupOf("t-2", history)).toBeNull();
    expect(formerGroupOf("t-1", history)).toBe(DEV.id);
    expect(formerGroupOf("t-4", history)).toBe(LAB.id);
    expect(MAX_REMEMBERED_SEATS).toBe(500);

    // Corrupted JSON or throwing storage never breaks normal group folding.
    localStorage.setItem(SEATS_KEY, "{not-valid-json");
    const broken = createGroupSeatHistory(localStorage);
    expect(formerGroupOf("t-1", broken)).toBeNull();

    const getSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "m-1", { role: "排版员", title: "现任" }) },
      ],
      section: [{ ...DEV, count: "1" }],
    });
    expect(() => webApi()).not.toThrow();
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("1 个成员会话");
    expect(folded(page.branchOf("m-1"))).toBe(true);
    getSpy.mockRestore();
    setSpy.mockRestore();
  });

  it("folds former seats in a custom section and reloads seat history on cross-tab storage events", async () => {
    const page = webSidebar({
      recent: [],
      section: [{ ...DEV, count: "1" }],
      folders: [
        {
          key: SECTION,
          name: "自定义分区",
          kind: "section",
          threads: [
            memberOf(DEV, "s-dev-1", { role: "排版员", title: "分区现任" }),
            { id: "s-old-1", role: "配色员", title: "分区旧座" },
          ],
        },
      ],
    });
    const customSection = page.folderOf(SECTION);
    webApi();
    await settle();
    expect(folded(customSection.branchOf("s-old-1"))).toBe(false);

    // Another tab records s-old-1 and notifies via StorageEvent.
    localStorage.setItem(
      SEATS_KEY,
      JSON.stringify({ "s-old-1": { roomId: DEV.id, seenAt: 500 } }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: SEATS_KEY }));
    await settle();

    expect(folded(customSection.branchOf("s-old-1"))).toBe(true);
    const seat = must(
      customSection.branchOf("s-dev-1").querySelector<HTMLElement>(":scope > .cxh-group-seat"),
      "section seat",
    );
    must(summaryOf(seat), "section summary").click();
    await settle();
    expect(formerFoldOf(seat)?.textContent).toBe("1 个换下的会话");
  });

  it("measures guides, stand-in icons, and continuous stem alongside a last-member handoff without looping", async () => {
    localStorage.setItem(
      SEATS_KEY,
      JSON.stringify({ "old-seat": { roomId: DEV.id, seenAt: 100 } }),
    );
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "m-1", { role: "排版员", title: "成员一" }) },
        { thread: memberOf(DEV, "m-2", { role: "配色员", title: "成员二（接续）" }) },
        { thread: { id: "ho-old", title: "交接旧会话" } },
        { thread: { id: "old-seat", role: "记录员", title: "换下旧座" } },
      ],
      section: [{ ...DEV, count: "2" }],
    });
    const list = page.list;
    type Box = { top: number; left: number; width: number; height: number; parent: HTMLElement | null };
    const box = (el: HTMLElement): Box => {
      const parent = el.parentElement;
      if (el === list) return { top: 100, left: 12, width: 260, height: 800, parent: null };
      if (!list.contains(el)) return { top: 0, left: 0, width: 0, height: 0, parent: null };
      if (el.classList.contains("groupTitle")) return { top: 6, left: 48, width: 120, height: 20, parent };
      if (el.parentElement?.classList.contains("stack"))
        return { top: 6, left: 8, width: 20, height: 20, parent };
      if (el.classList.contains("avatarSlot")) return { top: 0, left: 0, width: 40, height: 32, parent };
      if (el.classList.contains("cxh-group-fold")) return { top: 34, left: 0, width: 260, height: 240, parent };
      if (el.classList.contains("cxh-group-members")) return { top: 0, left: 0, width: 260, height: 120, parent };
      if (el.classList.contains("cxh-group-member")) {
        const index = parent ? [...parent.children].indexOf(el) : 0;
        return { top: 34 * index, left: 0, width: 260, height: 32, parent };
      }
      if (el.classList.contains("cxh-group-former")) return { top: 120, left: 0, width: 260, height: 80, parent };
      if (el.classList.contains("cxh-group-former-fold")) return { top: 0, left: 0, width: 260, height: 24, parent };
      if (el.classList.contains("cxh-group-former-row")) return { top: 26, left: 0, width: 260, height: 32, parent };
      if (el.classList.contains("cxh-handoff")) return { top: 34, left: 0, width: 260, height: 58, parent };
      if (el.classList.contains("cxh-handoff-fold")) return { top: 0, left: 0, width: 260, height: 24, parent };
      if (el.classList.contains("cxh-handoff-unit")) return { top: 26, left: 0, width: 260, height: 32, parent };
      if (el.hasAttribute("data-role-avatar")) return { top: 5, left: 28, width: 22, height: 22, parent };
      if (el.hasAttribute("data-role-badge")) return { top: 8, left: 54, width: 48, height: 16, parent };
      if (el.hasAttribute("data-harness-id")) return { top: 9, left: 32, width: 14, height: 14, parent };
      if (el.hasAttribute("data-session-title")) return { top: 6, left: 54, width: 100, height: 20, parent };
      if (el.getAttribute("role") === "treeitem") return { top: 0, left: 0, width: 260, height: 32, parent };
      return { top: 0, left: 0, width: 0, height: 0, parent };
    };
    const spies = [
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).top;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).left;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).width;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).height;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
        return box(this).parent;
      }),
    ];
    cleanups.push(() => {
      for (const spy of spies) spy.mockRestore();
    });
    fullWebApi(
      makeTree(
        { "m-1": {}, "m-2": {}, "ho-old": {}, "old-seat": {} },
        { "m-2": { sourceThreadId: "ho-old", createdAtMs: 10 } },
      ),
    );
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "group summary").click();
    await settle();
    must(page.itemOf(DEV.id).querySelector<HTMLElement>('[data-handoff-fold="ho-old"]'), "handoff").click();
    await settle();

    // While former seats are collapsed, m-2's handoff unit ends the guide and .cxh-group-members is not followed.
    const membersList = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-members"), "members");
    const formerSection = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-former"), "former");
    expect(membersList.hasAttribute("data-followed")).toBe(false);
    expect(formerSection.style.getPropertyValue("--cxh-former-title-x")).toBe("54px");
    expect(
      page.itemOf(DEV.id).querySelector(".cxh-handoff-unit")?.getAttribute("data-cxh-guide"),
    ).toBe("end");

    // Expanding former seats marks .cxh-group-members as followed, removes guide="end" from m-2's
    // handoff unit so the stem stays unbroken, and marks the former seat's Role avatar as stand-in icon.
    must(formerFoldOf(page.itemOf(DEV.id)), "former fold").click();
    await settle();
    expect(membersList.getAttribute("data-followed")).toBe("true");
    expect(
      page.itemOf(DEV.id).querySelector(".cxh-handoff-unit")?.getAttribute("data-cxh-guide"),
    ).toBeNull();
    const formerRow = must(formerRowsOf(page.itemOf(DEV.id))[0], "former row");
    expect(formerRow.style.getPropertyValue("--cxh-icon-cy")).toBe("16px");
    expect(formerRow.style.getPropertyValue("--cxh-elbow-w")).toBe("6.5px");
    const roleAvatar = must(formerRow.querySelector("[data-role-avatar]"), "former role avatar");
    expect(roleAvatar.hasAttribute("data-cxh-icon")).toBe(true);
    expect(roleAvatar.matches(formerIconSelector())).toBe(true);

    // No self-triggering MutationObserver loop once settled.
    const frames = vi.spyOn(window, "requestAnimationFrame");
    await settle();
    expect(frames).not.toHaveBeenCalled();
  });

  it("does not rewrite localStorage across repeated plan() passes when seat membership is unchanged", async () => {
    let clock = 1_000_000;
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "m-1", { role: "排版员", title: "现任一" }) },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
      section: [{ ...DEV, count: "1" }],
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const seatWrites = () => setItem.mock.calls.filter(([key]) => key === SEATS_KEY).length;

    webApi({ groups: { now: () => (clock += 1000) } });
    await settle();
    expect(seatWrites()).toBe(1);

    // Trigger several plan() passes while time advances (under 1 day) and group membership stays identical.
    const statusCell = must(page.rowOf("plain-1").querySelector(".time"), "plain status");
    statusCell.setAttribute("data-session-status", "ongoing");
    await settle();
    statusCell.setAttribute("data-session-status", "done");
    await settle();
    statusCell.removeAttribute("data-session-status");
    await settle();
    expect(seatWrites()).toBe(1);
  });

  it("stops writing and scheduling across two windows sharing storage and cross-dispatching storage events", async () => {
    const DAY_MS = SEAT_REFRESH_INTERVAL_MS;
    webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "m-1", { role: "排版员", title: "现任一" }) },
      ],
      section: [{ ...DEV, count: "1" }],
    });

    const tabEvents = { a: new EventTarget(), b: new EventTarget() };
    let writes = 0;
    let clock = 10_000_000;
    const MAX_GUARD = 12;

    const makeTabDoc = (tab: "a" | "b"): Document => {
      const other = tab === "a" ? tabEvents.b : tabEvents.a;
      const own = tabEvents[tab];
      const storage = new Proxy(localStorage, {
        get(target, prop) {
          if (prop === "setItem") {
            return (key: string, value: string) => {
              target.setItem(key, value);
              if (key === SEATS_KEY) {
                writes += 1;
                if (writes < MAX_GUARD) {
                  queueMicrotask(() => {
                    other.dispatchEvent(new StorageEvent("storage", { key }));
                  });
                }
              }
            };
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
      const tabView = new Proxy(window, {
        get(target, prop) {
          if (prop === "localStorage") return storage;
          if (prop === "addEventListener" || prop === "removeEventListener" || prop === "dispatchEvent")
            return Reflect.get(own, prop, own).bind(own);
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
      return new Proxy(document, {
        get(target, prop) {
          if (prop === "defaultView") return tabView;
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    };

    const docA = makeTabDoc("a");
    const docB = makeTabDoc("b");
    webApi({ groups: { root: docA, now: () => (clock += 1000) } });
    webApi({ groups: { root: docB, now: () => (clock += 1000) } });
    await settle();
    await settle();

    // Must settle after at most 2 initial writes instead of ping-ponging to MAX_GUARD.
    expect(writes).toBeLessThanOrEqual(2);

    // Receiving a storage event whose threadId -> roomId mapping did not change (only seenAt changed)
    // must not schedule a redraw.
    const frames = vi.spyOn(window, "requestAnimationFrame");
    const current = JSON.parse(localStorage.getItem(SEATS_KEY) ?? "{}") as Record<
      string,
      { roomId: string; seenAt: number }
    >;
    if (current["m-1"]) current["m-1"].seenAt += DAY_MS;
    localStorage.setItem(SEATS_KEY, JSON.stringify(current));
    tabEvents.a.dispatchEvent(new StorageEvent("storage", { key: SEATS_KEY }));
    tabEvents.b.dispatchEvent(new StorageEvent("storage", { key: SEATS_KEY }));
    await settle();
    expect(frames).not.toHaveBeenCalled();
  });

  it("writes immediately for new threads and room changes, and refreshes seenAt only after the refresh interval", async () => {
    const DAY_MS = SEAT_REFRESH_INTERVAL_MS;
    let clock = 5_000_000;
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: memberOf(DEV, "m-1", { role: "排版员", title: "现任一" }) },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
      section: [
        { ...DEV, count: "1" },
        { ...LAB, count: "1" },
      ],
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const seatWrites = () => setItem.mock.calls.filter(([key]) => key === SEATS_KEY).length;
    const saved = () =>
      JSON.parse(localStorage.getItem(SEATS_KEY) ?? "{}") as Record<
        string,
        { roomId: string; seenAt: number }
      >;

    webApi({ groups: { now: () => clock } });
    await settle();
    expect(seatWrites()).toBe(1);
    expect(saved()["m-1"]).toEqual({ roomId: DEV.id, seenAt: 5_000_000 });

    // Within the refresh interval (e.g. +1 hour), unchanged membership does not write or bump seenAt.
    clock += 3_600_000;
    const statusCell = must(page.rowOf("plain-1").querySelector(".time"), "plain status");
    statusCell.setAttribute("data-session-status", "ongoing");
    await settle();
    expect(seatWrites()).toBe(1);
    expect(saved()["m-1"]?.seenAt).toBe(5_000_000);

    // Adding a new member writes immediately while keeping m-1's seenAt unchanged.
    clock += 1000;
    const added = threadBranch(memberOf(DEV, "m-2", { role: "配色员", title: "新成员" }));
    page.list.append(added);
    await settle();
    expect(seatWrites()).toBe(2);
    expect(saved()["m-2"]).toEqual({ roomId: DEV.id, seenAt: clock });
    expect(saved()["m-1"]?.seenAt).toBe(5_000_000);

    // Moving m-2 to another group writes immediately with the new roomId and timestamp.
    clock += 1000;
    const prefix = must(added.querySelector("[data-group-prefix]"), "m-2 prefix");
    prefix.setAttribute("data-group-room-id", LAB.id);
    prefix.setAttribute("title", LAB.name);
    await settle();
    expect(seatWrites()).toBe(3);
    expect(saved()["m-2"]).toEqual({ roomId: LAB.id, seenAt: clock });

    // Once past the refresh interval (1 day), seenAt refreshes and persists.
    clock = 5_000_000 + DAY_MS;
    statusCell.removeAttribute("data-session-status");
    await settle();
    expect(seatWrites()).toBe(4);
    expect(saved()["m-1"]?.seenAt).toBe(5_000_000 + DAY_MS);
  });
});
