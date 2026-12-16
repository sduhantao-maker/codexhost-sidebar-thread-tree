// @vitest-environment jsdom
/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  threadGroupsSnapshotSchema,
  threadTreeSnapshotSchema,
  type ThreadGroupsSnapshot,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import {
  FOLD_GROUP_MEMBERS_SETTING,
  GROUP_SEATS_KEY,
} from "../src/web/group-web.js";
import { WEB_HANDOFF_FOLDS_KEY } from "../src/web/handoff-web.js";
import { activate } from "../src/web/index.js";
import { afterFrames as settle } from "./after-frames.js";

const ID = "sidebar-thread-tree";
const MARK = `data-cx-ext-${ID}-`;
const MOUNT = "data-cx-web-ext-mount";
const cleanups: Array<() => void> = [];

interface Room {
  id: string;
  name: string;
}

interface DelegatedFixture {
  threadId: string;
  title: string;
  harnessId?: string;
  status?: "ongoing" | "warning" | "error";
  children?: readonly DelegatedFixture[];
}

interface NativeMemberFixture {
  memberId: string;
  displayName: string;
  threadId: string;
  status?: "ongoing" | "warning";
  delegated?: readonly DelegatedFixture[];
  moreCount?: number;
}

interface NativeRoomSpec {
  room: Room;
  nativeExpand?: boolean;
  expanded?: boolean;
  members?: readonly NativeMemberFixture[];
  count?: string;
}

interface Thread {
  id: string;
  title?: string;
  group?: string;
  groupId?: string;
  role?: string;
  status?: "ongoing" | "warning" | "done";
  current?: boolean;
  pinned?: boolean;
  rowKey?: string;
  children?: readonly Thread[];
}

interface Folder {
  key: string;
  name: string;
  threads: readonly Thread[];
}

type RecentEntry = { thread: Thread } | { room: NativeRoomSpec };

const DESIGN: Room = { id: "room-design", name: "设计组" };
const ENG: Room = { id: "room-eng", name: "研发组" };
const FOLDER = "codex-project:demo-app";

beforeEach(() => {
  document.documentElement.lang = "zh-CN";
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    if (pseudo === "::before" && element.matches("[data-thread-guide] > [data-thread-branch]")) {
      const guide: Readonly<Record<string, string>> = {
        content: '""',
        "mask-image":
          'linear-gradient(rgba(0, 0, 0, 0) 0px, rgb(0, 0, 0) 0px), url("data:image/svg+xml,<svg/>")',
        "mask-size": "1px calc(100% - 0px), 100% 8px",
      };
      return { getPropertyValue: (name: string) => guide[name] ?? "" } as CSSStyleDeclaration;
    }
    return computed(element, pseudo);
  });
  const style = document.createElement("style");
  style.textContent = "[data-thread-branch] { --dsh-thread-icon-center-y: calc(32px / 2); }";
  document.head.append(style);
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

function element(html: string): HTMLElement {
  const template = document.createElement("template");
  template.innerHTML = html.trim();
  return template.content.firstElementChild as HTMLElement;
}

function buildDelegatedChildren(
  rowKey: string,
  items: readonly DelegatedFixture[],
  level = 1,
): HTMLElement {
  const container = document.createElement("div");
  container.className = "sidebarDelegatedChildren";
  container.setAttribute("data-delegated-guide", level > 1 ? "nested" : "");
  for (const item of items) {
    const branch = document.createElement("div");
    branch.className = "sidebarDelegatedBranch";
    const statusHtml = item.status
      ? `<span class="sidebarMemberStatus" data-group-status="${item.status}"></span>`
      : "";
    const row = element(
      `<div role="treeitem" tabindex="-1" data-row-key="${rowKey}:delegated:${item.threadId}" aria-selected="false" aria-label="${item.title}" data-group-delegated-thread-id="${item.threadId}" data-depth="${String(level > 1 ? 2 : 1)}" class="sidebarDelegatedRow"><span data-harness-id="${item.harnessId ?? "codex"}" role="img" aria-label="Codex"><svg></svg></span><span class="sidebarDelegatedTitle">${item.title}</span>${statusHtml}</div>`,
    );
    branch.append(row);
    if (level < 2 && item.children && item.children.length > 0) {
      branch.append(buildDelegatedChildren(rowKey, item.children, level + 1));
    }
    container.append(branch);
  }
  return container;
}

function buildNativeMembersContainer(
  rowKey: string,
  room: Room,
  members: readonly NativeMemberFixture[],
): HTMLElement {
  const container = document.createElement("div");
  container.setAttribute("role", "group");
  container.className = "sidebarMembers webMembers";
  container.setAttribute("data-group-members-of", room.id);
  for (const member of members) {
    const statusHtml = member.status
      ? `<span class="sidebarMemberStatus" data-group-status="${member.status}"></span>`
      : "";
    const row = element(
      `<div role="treeitem" tabindex="-1" data-row-key="${rowKey}:member:${member.memberId}" aria-selected="false" aria-disabled="false" aria-label="${member.displayName}" data-group-member-id="${member.memberId}" class="sidebarMemberRow"><span class="sidebarMemberAvatar"><span data-role-avatar="" aria-hidden="true"><img alt="" width="16" height="16"></span></span><span class="sidebarMemberName">${member.displayName}</span>${statusHtml}</div>`,
    );
    container.append(row);
    if (member.delegated && member.delegated.length > 0) {
      container.append(buildDelegatedChildren(rowKey, member.delegated, 1));
    }
    if (member.moreCount && member.moreCount > 0) {
      const more = element(
        `<button type="button" class="sidebarDelegatedToggle" tabindex="-1" data-row-key="${rowKey}:more:${member.memberId}">还有 ${String(member.moreCount)} 个委派会话</button>`,
      );
      container.append(more);
    }
  }
  return container;
}

function groupRowEl(
  prefix: "recent-group" | "group" | "pinned-group",
  spec: NativeRoomSpec,
  meta: string,
): HTMLElement {
  const { room } = spec;
  const rowKey = `${prefix}:${room.id}`;
  const nativeExpand = spec.nativeExpand !== false;
  const expanded = Boolean(spec.expanded && nativeExpand);
  const expandBtn = nativeExpand
    ? `<button type="button" class="expandButton" data-group-expand="${room.id}" aria-label="${expanded ? `收起「${room.name}」的成员` : `展开「${room.name}」的成员`}" aria-expanded="${String(expanded)}"><svg></svg></button>`
    : "";
  return element(
    `<div role="treeitem" tabindex="-1" data-row-key="${rowKey}" data-group-room-id="${room.id}" aria-selected="false"${nativeExpand ? ` aria-expanded="${String(expanded)}"` : ""} class="groupRow">${expandBtn}<span class="avatarSlot"><span aria-hidden="true" class="stack"><span style="z-index: 2;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span><span style="z-index: 1;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span></span></span><span class="groupTitle" title="${room.name}">${room.name}</span><span class="trailing">${meta}<span><button type="button" class="menuTrigger" aria-label="群聊「${room.name}」的更多操作" aria-expanded="false"><svg></svg></button></span></span></div>`,
  );
}

function threadBranch(
  thread: Thread,
  section: "recent" | "folder" | "pinned" = "recent",
  depth = 0,
): HTMLElement {
  const key = section === "recent" ? "recent" : "session";
  const title = thread.title ?? thread.role ?? `Thread ${thread.id}`;
  const icon = thread.role
    ? `<span title="${thread.role} · Codex" role="img" aria-label="${thread.role} · Codex" data-role-avatar="" style="width: 22px; height: 22px;"><img alt=""></span>`
    : `<span data-harness-id="codex" role="img" aria-label="Codex"><svg></svg></span>`;
  const prefix = thread.group
    ? `<span data-group-prefix=""${thread.groupId ? ` data-group-room-id="${thread.groupId}"` : ""} title="${thread.group}" class="prefix"><span class="prefixName">${thread.group}</span><span aria-hidden="true">/</span></span>`
    : "";
  const badge = thread.role
    ? `<span data-role-badge="" title="${thread.role}" class="roleBadge">${thread.role}</span>`
    : "";
  const children = thread.children?.length
    ? `<div role="group" data-thread-guide="" class="children">${thread.children
        .map(
          (child) =>
            threadBranch(
              { ...child, rowKey: child.rowKey ?? `${key}:${child.id}` },
              section,
              depth + 1,
            ).outerHTML,
        )
        .join("")}</div>`
    : "";
  const indentPx = depth * 24;
  return element(`<div class="branch" data-thread-branch="${thread.id}">
    <span class="hoverCard">
      <div data-row-key="${thread.rowKey ?? `${key}:${thread.id}`}" data-thread-depth="${String(depth)}" data-thread-sortable="false" data-thread-pinned="${String(Boolean(thread.pinned || section === "pinned"))}" role="treeitem" aria-selected="${String(thread.current === true)}"${thread.current ? ' aria-current="page"' : ""} aria-level="${String(depth + 1)}"${thread.children?.length ? ' aria-expanded="true"' : ""} tabindex="-1" draggable="true" style="--dsh-thread-indent: ${String(indentPx)}px;" class="sessionRow">
        <div class="sessionMain"><span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div><span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span></span><div data-slot="sidebar.session.row.titlePrefix" style="display: contents;">${prefix}${badge}</div><span data-session-title="true" class="title"><span class="titleText">${title}</span></span><span class="trailing"><span class="time"${thread.status ? ` data-session-status="${thread.status}"` : ""}>5分钟</span><span data-row-actions="" class="rowActions"><span><button type="button" aria-label="会话“${title}”的操作" aria-haspopup="menu" aria-expanded="false"><svg></svg></button></span></span></span></div>
      </div>
    </span>${children}
  </div>`);
}

function nativeSidebar(options: {
  recent?: readonly RecentEntry[];
  groupChats?: readonly NativeRoomSpec[];
  pinned?: { groups?: readonly NativeRoomSpec[]; threads?: readonly Thread[] };
  folders?: readonly Folder[];
}) {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const recentBranches = new Map<string, HTMLElement>();
  const pinnedBranches = new Map<string, HTMLElement>();
  const folders = new Map<string, { list: HTMLElement; branches: Map<string, HTMLElement> }>();
  const groupControllers = new Map<
    string,
    {
      row: HTMLElement;
      slot: HTMLElement;
      spec: NativeRoomSpec;
      setExpanded: (next: boolean) => void;
      isExpanded: () => boolean;
      membersContainer: () => HTMLElement | null;
      rerenderMembers: (nextMembers: readonly NativeMemberFixture[]) => void;
    }
  >();

  const registerTree = (rootBranch: HTMLElement, target: Map<string, HTMLElement>) => {
    const id = rootBranch.getAttribute("data-thread-branch");
    if (id) target.set(id, rootBranch);
    for (const nested of rootBranch.querySelectorAll<HTMLElement>("[data-thread-branch]")) {
      const nestedId = nested.getAttribute("data-thread-branch");
      if (nestedId) target.set(nestedId, nested);
    }
  };

  let recentList!: HTMLElement;
  /** Remembered collapsed member thread branches for `recent-group:` toggle simulation. */
  const collapsedRecentMemberThreads = new Map<string, Thread[]>();

  const mountNativeController = (
    prefix: "recent-group" | "group" | "pinned-group",
    slot: HTMLElement,
    row: HTMLElement,
    spec: NativeRoomSpec,
  ) => {
    const rowKey = `${prefix}:${spec.room.id}`;
    let expanded = Boolean(spec.expanded && spec.nativeExpand !== false);
    let currentMembers = [...(spec.members ?? [])];
    let membersEl: HTMLElement | null = null;

    const syncExpanded = (next: boolean) => {
      expanded = next;
      row.setAttribute("aria-expanded", String(expanded));
      const btn = row.querySelector<HTMLButtonElement>("button[data-group-expand]");
      if (btn) {
        btn.setAttribute("aria-expanded", String(expanded));
        btn.setAttribute(
          "aria-label",
          expanded ? `收起「${spec.room.name}」的成员` : `展开「${spec.room.name}」的成员`,
        );
      }
      if (expanded) {
        if (!membersEl || !membersEl.isConnected) {
          membersEl = buildNativeMembersContainer(rowKey, spec.room, currentMembers);
          row.after(membersEl);
        }
        // Mirror codexhost 0.47.1 WorkspaceBrowser: expanding recent-group unmounts recent:<member> rows.
        if (prefix === "recent-group") {
          const memberThreadIds = new Set(currentMembers.map((m) => m.threadId));
          for (const tid of memberThreadIds) {
            const branch = recentBranches.get(tid);
            if (branch && branch.parentElement === recentList) {
              branch.remove();
            }
          }
        }
      } else {
        membersEl?.remove();
        membersEl = null;
        // Mirror codexhost 0.47.1: collapsing recent-group re-mounts recent:<member> rows.
        if (prefix === "recent-group") {
          const saved = collapsedRecentMemberThreads.get(spec.room.id) ?? [];
          const overflow = recentList.querySelector('button[data-row-key="overflow:"]');
          for (const thread of saved) {
            if (recentList.querySelector(`[data-thread-branch="${thread.id}"]`)) continue;
            const branch = threadBranch(thread, "recent");
            registerTree(branch, recentBranches);
            if (overflow) overflow.before(branch);
            else recentList.append(branch);
          }
        }
      }
    };

    const btn = row.querySelector<HTMLButtonElement>("button[data-group-expand]");
    btn?.addEventListener("click", (event) => {
      event.stopPropagation();
      syncExpanded(!expanded);
    });

    const controller = {
      row,
      slot,
      spec,
      setExpanded: syncExpanded,
      isExpanded: () => expanded,
      membersContainer: () => membersEl,
      rerenderMembers(nextMembers: readonly NativeMemberFixture[]) {
        currentMembers = [...nextMembers];
        if (!expanded || !membersEl) return;
        // Simulate React in-place reconciliation inside `membersEl` (preserving extension mounts).
        const fresh = buildNativeMembersContainer(rowKey, spec.room, currentMembers);
        const existingMounts = [...membersEl.children].filter((child) => child.matches(MOUNT));
        membersEl.replaceChildren(...fresh.children, ...existingMounts);
      },
    };
    groupControllers.set(rowKey, controller);
    if (expanded) {
      membersEl = buildNativeMembersContainer(rowKey, spec.room, currentMembers);
      row.after(membersEl);
    }
  };

  if (options.pinned) {
    const pinnedHolder = element(
      '<div data-sidebar-pinned="true"><div role="group" aria-label="置顶" class="pinnedList"></div></div>',
    );
    const list = must(pinnedHolder.querySelector<HTMLElement>('[role="group"]'), "pinned list");
    for (const spec of options.pinned.groups ?? []) {
      const wrapper = document.createElement("div");
      const slot = element(
        '<div data-slot="sidebar.workspaces.groups.row" style="display: contents;"></div>',
      );
      const row = groupRowEl(
        "pinned-group",
        spec,
        `<span class="metaCluster"><span class="memberCount">${spec.count ?? String(spec.members?.length ?? 0)}</span></span>`,
      );
      slot.append(row);
      wrapper.append(slot);
      list.append(wrapper);
      mountNativeController("pinned-group", slot, row, spec);
    }
    for (const thread of options.pinned.threads ?? []) {
      const branch = threadBranch(thread, "pinned");
      registerTree(branch, pinnedBranches);
      list.append(branch);
    }
    region.append(pinnedHolder);
  }

  if (options.groupChats) {
    const section = element(
      '<div data-slot="sidebar.workspaces.groups.section" style="display: contents;"><div role="group" aria-label="群聊" data-sidebar-group-chats=""><div role="treeitem" tabindex="-1" data-row-key="section:groups" aria-label="群聊" aria-expanded="true">群聊</div><div class="rows"></div></div></div>',
    );
    const rows = must(section.querySelector<HTMLElement>(".rows"), "group chats rows");
    for (const spec of options.groupChats) {
      const row = groupRowEl(
        "group",
        spec,
        `<span class="metaCluster"><span class="memberCount">${spec.count ?? String(spec.members?.length ?? 0)}</span></span>`,
      );
      rows.append(row);
      mountNativeController("group", rows, row, spec);
    }
    region.append(section);
  }

  for (const folder of options.folders ?? []) {
    const holder = element(
      `<div data-sidebar-group="${folder.key}" style="--dsh-workspace-indent: 0px;"><span class="projectHeader"><div role="treeitem" tabindex="-1" data-row-key="workspace:${folder.key}" aria-expanded="true"><span>${folder.name}</span></div></span><div role="group" style="--dsh-workspace-indent: 22px;" class="groupSessions"></div></div>`,
    );
    const list = must(holder.querySelector<HTMLElement>('[role="group"]'), "folder list");
    const own = new Map<string, HTMLElement>();
    for (const thread of folder.threads) {
      const branch = threadBranch(thread, "folder");
      registerTree(branch, own);
      list.append(branch);
    }
    list.append(
      element(`<button type="button" data-row-key="overflow:${folder.key}" tabindex="-1">展开显示</button>`),
    );
    folders.set(folder.key, { list, branches: own });
    region.append(holder);
  }

  const recent = element(
    '<div data-sidebar-group="" style="--dsh-workspace-indent: 0px;"><div role="group" style="--dsh-workspace-indent: 0px;" class="groupSessions"></div></div>',
  );
  recentList = must(recent.querySelector<HTMLElement>('[role="group"]'), "Recent list");
  const recentItems = new Map<string, HTMLElement>();
  const recentSpecs = new Map<string, NativeRoomSpec>();
  for (const entry of options.recent ?? []) {
    if ("room" in entry) recentSpecs.set(entry.room.room.id, entry.room);
  }
  for (const entry of options.recent ?? []) {
    if ("room" in entry) {
      const item = document.createElement("div");
      const slot = element(
        '<div data-slot="sidebar.workspaces.groups.row" style="display: contents;"></div>',
      );
      const row = groupRowEl(
        "recent-group",
        entry.room,
        '<span class="metaCluster"><span class="memberCount">10 分钟前</span></span>',
      );
      slot.append(row);
      item.append(slot);
      recentItems.set(entry.room.room.id, item);
      recentList.append(item);
      mountNativeController("recent-group", slot, row, entry.room);
    } else {
      const spec = entry.thread.groupId ? recentSpecs.get(entry.thread.groupId) : undefined;
      if (spec) {
        let saved = collapsedRecentMemberThreads.get(spec.room.id);
        if (!saved) collapsedRecentMemberThreads.set(spec.room.id, (saved = []));
        saved.push(entry.thread);
        if (spec.expanded && spec.nativeExpand !== false) continue;
      }
      const branch = threadBranch(entry.thread, "recent");
      registerTree(branch, recentBranches);
      recentList.append(branch);
    }
  }
  recentList.append(
    element('<button type="button" data-row-key="overflow:" tabindex="-1">展开显示</button>'),
  );
  region.append(recent);
  document.body.append(region);

  const ctrl = (rowKey: string) => must(groupControllers.get(rowKey), `group controller ${rowKey}`);
  return {
    region,
    recentList,
    branchOf: (threadId: string) => must(recentBranches.get(threadId), `recent branch ${threadId}`),
    rowOf: (threadId: string) =>
      must(recentBranches.get(threadId)?.querySelector<HTMLElement>("[data-row-key]"), `row ${threadId}`),
    pinnedBranchOf: (threadId: string) =>
      must(pinnedBranches.get(threadId), `pinned branch ${threadId}`),
    recentItemOf: (roomId: string) => must(recentItems.get(roomId), `recent item ${roomId}`),
    groupOf: ctrl,
    folderOf: (key: string) => {
      const folder = must(folders.get(key), `folder ${key}`);
      return {
        list: folder.list,
        branchOf: (threadId: string) =>
          must(folder.branches.get(threadId), `folder branch ${threadId}`),
      };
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
  handoffs: Record<string, { sourceThreadId: string; createdAtMs: number }> = {},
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

function makeGroups(snapshot: ThreadGroupsSnapshot): ThreadGroupsSnapshot {
  return threadGroupsSnapshotSchema.parse(snapshot);
}

function fullWebApi(
  initialTree: ThreadTreeSnapshot,
  options: {
    groups?: ThreadGroupsSnapshot;
    open?: string | null;
    settings?: Record<string, unknown>;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const treeListeners = new Set<(tree: ThreadTreeSnapshot) => void>();
  const groupListeners = new Set<(groups: ThreadGroupsSnapshot) => void>();
  const sessionListeners = new Set<(session: { id: string } | null) => void>();
  const storageListeners = new Set<(values: Record<string, unknown>) => void>();
  let active = options.open ?? null;
  let values = { ...(options.settings ?? {}) };
  const openThread = vi.fn(async (_threadId: string): Promise<void> => undefined);
  const threadsApi: NonNullable<WebExtensionApi["threads"]> = {
    watchTree(callback) {
      treeListeners.add(callback);
      setTimeout(() => callback(initialTree), 0);
      return () => {
        treeListeners.delete(callback);
      };
    },
    ...(options.groups !== undefined
      ? {
          watchGroups(callback: (groups: ThreadGroupsSnapshot) => void) {
            groupListeners.add(callback);
            const snap = options.groups!;
            setTimeout(() => callback(snap), 0);
            return () => {
              groupListeners.delete(callback);
            };
          },
        }
      : {}),
  };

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
    threads: threadsApi,
    navigate: { openThread },
    harnesses: {
      describe: (id) =>
        id === "claude-code" ? { name: "Claude Code" } : id === "codex" ? { name: "Codex" } : undefined,
    },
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
        get: async () => ({ ...values }),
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
    pushTree(next: ThreadTreeSnapshot) {
      for (const listener of [...treeListeners]) listener(next);
    },
    pushGroups(next: ThreadGroupsSnapshot) {
      for (const listener of [...groupListeners]) listener(next);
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

const memberOf = (room: Room, id: string, role: string, extra: Partial<Thread> = {}): Thread => ({
  id,
  group: room.name,
  groupId: room.id,
  role,
  ...extra,
});
const grouped = (el: Element) => el.hasAttribute(`${MARK}grouped`);
const hidden = (el: Element) => el.hasAttribute(`${MARK}hidden`);
const guideEnd = (el: Element) => el.hasAttribute(`${MARK}guide-end`);

/** Finds the `.cxh-handoff` container mounted directly for a native role row `[data-group-member-id]`. */
function handoffAfterRole(membersContainer: HTMLElement, memberId: string): HTMLElement | null {
  const roleRow = membersContainer.querySelector<HTMLElement>(
    `:scope > [data-group-member-id="${memberId}"]`,
  );
  if (!roleRow) return null;
  for (let next = roleRow.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.hasAttribute("data-group-member-id")) return null;
    if (next.classList.contains("cxh-handoff")) return next as HTMLElement;
  }
  return null;
}

function leftovers(): string[] {
  const found: string[] = [];
  for (const node of document.body.querySelectorAll("*")) {
    for (const name of node.getAttributeNames()) {
      if (
        name.startsWith("data-cx-ext-") ||
        name === MOUNT ||
        name === "data-cxh-hidden" ||
        name === "data-cxh-guide-end"
      )
        found.push(name);
    }
  }
  return found;
}

describe("cooperating with codexhost 0.47 native group expansion (S2)", () => {
  it("Rule 1: adds no plugin expand arrow or member copies on native-expandable group rows, and shows S6 summary only while collapsed", async () => {
    const page = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: false,
            members: [
              { memberId: "seat-lead", displayName: "主程", threadId: "lead-cur" },
              { memberId: "seat-review", displayName: "审校", threadId: "review-cur" },
            ],
          },
        },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "整体方案" }) },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
    });

    fullWebApi(
      makeTree({
        "lead-cur": { title: "整体方案", updatedAtMs: 500 },
        "review-cur": { title: "审校现行", updatedAtMs: 400 },
        "plain-1": { title: "普通会话", updatedAtMs: 100 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const item = page.recentItemOf(DESIGN.id);
    // Only codexhost's single expand button exists; no plugin toggle or plugin fold, while collapsed Detailed row shows S6 summary.
    expect(item.querySelectorAll("button[data-group-expand]")).toHaveLength(1);
    expect(item.querySelector(".cxh-group-toggle")).toBeNull();
    expect(item.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话");
    expect(item.querySelector(".cxh-group-fold")).toBeNull();
    expect(item.hasAttribute(`${MARK}group`)).toBe(false);

    // Expanding via codexhost's native arrow renders codexhost's role rows without plugin copies.
    must(item.querySelector<HTMLButtonElement>("button[data-group-expand]"), "native expand").click();
    await settle();
    await settle();

    expect(item.querySelector(".cxh-group-toggle")).toBeNull();
    expect(item.querySelector(".cxh-group-summary")).toBeNull();
    expect(item.querySelector(".cxh-group-members")).toBeNull();
    expect(
      must(page.groupOf(`recent-group:${DESIGN.id}`).membersContainer(), "members").querySelectorAll(
        "[data-group-member-id]",
      ),
    ).toHaveLength(2);
  });

  it("Rule 2: attaches one merged 'N 个已转接会话' under each native role row (former seats + carried chain + incumbent handoff), sorted newest-first with counts", async () => {
    const page = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: true,
            members: [
              { memberId: "seat-lead", displayName: "主程", threadId: "lead-cur" },
              { memberId: "seat-review", displayName: "审校", threadId: "review-cur" },
            ],
          },
        },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "整体方案" }) },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
        { thread: { id: "review-handoff-old", title: "审校交接前", status: "ongoing" } },
        { thread: { id: "review-old-b", title: "审校旧座二", status: "warning" } },
        { thread: { id: "review-old-a", title: "审校旧座一", status: "done" } },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
    });

    const host = fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "整体方案", updatedAtMs: 900 },
          "review-cur": { title: "审校现行", updatedAtMs: 800 },
          "review-handoff-old": { title: "审校交接前", status: "running", updatedAtMs: 700 },
          "review-old-ext": { harnessId: "claude-code", title: "外部客户端旧会话", updatedAtMs: 600 },
          "review-old-b": { title: "审校旧座二", status: "waiting", updatedAtMs: 500 },
          "review-old-a": { title: "审校旧座一", updatedAtMs: 400 },
          "plain-1": { title: "普通会话", updatedAtMs: 100 },
        },
        {
          "review-cur": { sourceThreadId: "review-handoff-old", createdAtMs: 750 },
          "review-old-b": { sourceThreadId: "review-old-a", createdAtMs: 450 },
        },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            "review-old-b": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-ext": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Outside the group: former seats and incumbent's handoff predecessor are hidden; no stray handoff.
    expect(hidden(page.branchOf("review-handoff-old"))).toBe(true);
    expect(hidden(page.branchOf("review-old-b"))).toBe(true);
    expect(hidden(page.branchOf("review-old-a"))).toBe(true);
    expect(page.recentList.querySelector(":scope > [data-thread-branch] > .cxh-handoff")).toBeNull();

    const members = must(page.groupOf(`recent-group:${DESIGN.id}`).membersContainer(), "members");
    expect(handoffAfterRole(members, "seat-lead")).toBeNull();
    const reviewFold = must(handoffAfterRole(members, "seat-review"), "review seat fold");
    const buttons = [...reviewFold.querySelectorAll<HTMLButtonElement>("[data-handoff-fold]")];
    expect(buttons).toHaveLength(1);
    const foldButton = must(buttons[0], "fold button");
    expect(foldButton.textContent).toBe("4 个已转接会话 · 1 运行中 · 1 待处理 · 1 未读");
    expect(foldButton.getAttribute("aria-expanded")).toBe("false");

    // Expand: 4 sessions sorted by updatedAtMs desc; native copies forward clicks, drawn calls openThread.
    foldButton.click();
    await settle();
    expect(foldButton.textContent).toBe("收起已转接会话");
    const keys = [
      ...reviewFold.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]"),
    ].map((row) => row.getAttribute("data-cxh-row-key"));
    expect(keys).toEqual([
      "recent:review-handoff-old",
      "handoff:review-old-ext",
      "recent:review-old-b",
      "recent:review-old-a",
    ]);

    const clicks: string[] = [];
    page.rowOf("review-old-b").addEventListener("click", () => clicks.push("review-old-b"));
    must(
      reviewFold.querySelector<HTMLElement>('[data-cxh-row-key="recent:review-old-b"] .titleText'),
      "copied old-b title",
    ).click();
    must(
      reviewFold.querySelector<HTMLElement>('[data-cxh-row-key="handoff:review-old-ext"] .titleText'),
      "drawn ext title",
    ).click();
    expect(clicks).toEqual(["review-old-b"]);
    expect(host.openThread).toHaveBeenCalledWith("review-old-ext");
  });

  it("Rule 2 (incumbent-only handoff, absent-row drawing without template, window-only auto-expand)", async () => {
    // Sidebar has ZERO plain [data-thread-branch] rows — only an expanded native group!
    const page = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: true,
            members: [
              { memberId: "seat-lead", displayName: "主程", threadId: "lead-cur" },
            ],
          },
        },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "主程现行" }) },
      ],
    });

    const host = fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "主程现行", updatedAtMs: 500 },
          "lead-prev": { title: "主程上一棒", updatedAtMs: 300 },
        },
        { "lead-cur": { sourceThreadId: "lead-prev", createdAtMs: 400 } },
      ),
      {
        open: null,
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
          },
          // Empty formerMemberships: lead-prev comes solely from incumbent's own handoff chain.
          formerMemberships: {},
        }),
      },
    );
    await settle();
    await settle();

    const members = must(page.groupOf(`recent-group:${DESIGN.id}`).membersContainer(), "members");
    const leadFold = must(handoffAfterRole(members, "seat-lead"), "lead fold");
    const foldButton = must(leadFold.querySelector<HTMLButtonElement>("[data-handoff-fold]"), "fold");
    expect(foldButton.textContent).toBe("1 个已转接会话");
    expect(foldButton.getAttribute("aria-expanded")).toBe("false");

    // Opening lead-prev auto-expands the seat fold for this window only (not persisted to localStorage).
    host.open("lead-prev");
    await settle();
    expect(foldButton.getAttribute("aria-expanded")).toBe("true");
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();

    // Drawn row renders cleanly even with zero plain [data-thread-branch] templates in the sidebar.
    const drawnRow = must(
      leadFold.querySelector<HTMLElement>('[data-cxh-row-key="handoff:lead-prev"]'),
      "drawn fallback row",
    );
    expect(drawnRow.textContent).toContain("主程上一棒");
    expect(drawnRow.getAttribute("aria-current")).toBe("page");
    drawnRow.click();
    expect(host.openThread).toHaveBeenCalledWith("lead-prev");
  });

  it("Rule 2 (dedup): former seat across two native groups appears once; active incumbent never duplicates under another seat", async () => {
    localStorage.setItem(
      GROUP_SEATS_KEY,
      JSON.stringify({ "shared-old": { roomId: ENG.id, seenAt: 999 } }),
    );
    const page = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: true,
            members: [
              { memberId: "seat-review", displayName: "审校", threadId: "review-cur" },
              { memberId: "seat-qa", displayName: "测试", threadId: "qa-cur" },
            ],
          },
        },
        {
          room: {
            room: ENG,
            nativeExpand: true,
            expanded: true,
            members: [
              { memberId: "seat-eng-qa", displayName: "测试", threadId: "eng-qa-cur" },
            ],
          },
        },
        { thread: { id: "shared-old", title: "跨群旧会话" } },
      ],
    });

    fullWebApi(
      makeTree({
        "review-cur": { title: "审校现行", updatedAtMs: 500 },
        "qa-cur": { title: "测试现行", updatedAtMs: 400 },
        "eng-qa-cur": { title: "研发测试现行", updatedAtMs: 450 },
        "shared-old": { title: "跨群旧会话", updatedAtMs: 200 },
      }),
      {
        groups: makeGroups({
          groups: {
            [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name },
            [ENG.id]: { roomId: ENG.id, title: ENG.name },
          },
          memberships: {
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
            "qa-cur": [{ roomId: DESIGN.id, memberId: "seat-qa", displayName: "测试", status: "active" }],
            "eng-qa-cur": [{ roomId: ENG.id, memberId: "seat-eng-qa", displayName: "测试", status: "active" }],
          },
          formerMemberships: {
            // shared-old sat in both DESIGN and ENG; local history remembers ENG.
            "shared-old": [
              { roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" },
              { roomId: ENG.id, memberId: "seat-eng-qa", displayName: "测试" },
            ],
            // qa-cur is currently active in seat-qa, previously sat in seat-review -> must NOT fold under seat-review.
            "qa-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const designMembers = must(page.groupOf(`recent-group:${DESIGN.id}`).membersContainer(), "design members");
    const engMembers = must(page.groupOf(`recent-group:${ENG.id}`).membersContainer(), "eng members");
    expect(handoffAfterRole(designMembers, "seat-review")).toBeNull();
    expect(handoffAfterRole(designMembers, "seat-qa")).toBeNull();
    const engQaFold = must(handoffAfterRole(engMembers, "seat-eng-qa"), "eng qa fold");
    expect(engQaFold.querySelector("[data-handoff-fold]")?.textContent).toBe("1 个已转接会话");
    expect(hidden(page.branchOf("shared-old"))).toBe(true);
  });

  it("Rule 3: hides delegated former seats under delegating member, fixes guide-end / empty guide, and survives React re-renders", async () => {
    const page = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: true,
            members: [
              {
                memberId: "seat-lead",
                displayName: "主程",
                threadId: "lead-cur",
                delegated: [
                  { threadId: "plain-sub", title: "主程普通委派" },
                  { threadId: "review-old-d1", title: "审校委派旧一" },
                  { threadId: "review-old-d2", title: "审校委派旧二" },
                ],
                moreCount: 2,
              },
              {
                memberId: "seat-qa",
                displayName: "测试",
                threadId: "qa-cur",
                delegated: [{ threadId: "review-old-d3", title: "测试委派旧审校" }],
              },
              {
                memberId: "seat-review",
                displayName: "审校",
                threadId: "review-cur",
              },
            ],
          },
        },
        { thread: { id: "review-old-top", title: "审校顶层旧会话" } },
      ],
    });

    fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "主程现行", updatedAtMs: 900 },
          "qa-cur": { title: "测试现行", updatedAtMs: 850 },
          "review-cur": { title: "审校现行", updatedAtMs: 800 },
          "plain-sub": { title: "主程普通委派", updatedAtMs: 700 },
          "review-old-d2": { title: "审校委派旧二", updatedAtMs: 600 },
          "review-old-top": { title: "审校顶层旧会话", updatedAtMs: 500 },
          "review-old-d1": { title: "审校委派旧一", updatedAtMs: 400 },
          "review-old-d3": { title: "测试委派旧审校", updatedAtMs: 300 },
        },
        {},
        {
          "plain-sub": "lead-cur",
          "review-old-d1": "lead-cur",
          "review-old-d2": "lead-cur",
          "review-old-d3": "qa-cur",
        },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "qa-cur": [{ roomId: DESIGN.id, memberId: "seat-qa", displayName: "测试", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            "review-old-d1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-d2": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-d3": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-top": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const members = must(page.groupOf(`recent-group:${DESIGN.id}`).membersContainer(), "members");

    // Under 主程: plain-sub remains visible with guide-end; review-old-d1 & review-old-d2 branches are hidden.
    const plainSubBranch = must(
      members.querySelector('[data-group-delegated-thread-id="plain-sub"]')?.parentElement,
      "plain-sub branch",
    );
    const d1Branch = must(
      members.querySelector('[data-group-delegated-thread-id="review-old-d1"]')?.parentElement,
      "d1 branch",
    );
    const d2Branch = must(
      members.querySelector('[data-group-delegated-thread-id="review-old-d2"]')?.parentElement,
      "d2 branch",
    );
    expect(hidden(plainSubBranch)).toBe(false);
    expect(guideEnd(plainSubBranch)).toBe(true);
    expect(hidden(d1Branch)).toBe(true);
    expect(hidden(d2Branch)).toBe(true);

    // Under 测试: its only delegated child was a former seat, so the entire [data-delegated-guide] hides.
    const qaGuide = must(
      members.querySelector('[data-group-delegated-thread-id="review-old-d3"]')?.closest("[data-delegated-guide]"),
      "qa delegated guide",
    );
    expect(hidden(qaGuide)).toBe(true);

    // Under 审校: one line "4 个已转接会话", no group footer, top-level old seat hidden.
    expect(hidden(page.branchOf("review-old-top"))).toBe(true);
    expect(members.querySelector(".cxh-group-former")).toBeNull();
    const reviewFold = must(handoffAfterRole(members, "seat-review"), "review fold");
    const foldButton = must(reviewFold.querySelector<HTMLButtonElement>("[data-handoff-fold]"), "fold button");
    expect(foldButton.textContent).toBe("4 个已转接会话");
    foldButton.click();
    await settle();
    expect(
      [...reviewFold.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map((r) =>
        r.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual([
      "handoff:review-old-d2",
      "recent:review-old-top",
      "handoff:review-old-d1",
      "handoff:review-old-d3",
    ]);

    // Simulate React re-rendering membersContainer (adding a new delegated row under 审校):
    // 审校's .cxh-handoff repositions cleanly AFTER 审校's new delegated block without duplicating.
    page.groupOf(`recent-group:${DESIGN.id}`).rerenderMembers([
      {
        memberId: "seat-lead",
        displayName: "主程",
        threadId: "lead-cur",
        delegated: [
          { threadId: "plain-sub", title: "主程普通委派" },
          { threadId: "review-old-d1", title: "审校委派旧一" },
        ],
      },
      {
        memberId: "seat-review",
        displayName: "审校",
        threadId: "review-cur",
        delegated: [{ threadId: "review-sub", title: "审校新委派" }],
      },
    ]);
    await settle();
    await settle();

    expect(members.querySelectorAll(".cxh-handoff")).toHaveLength(1);
    const reviewRole = must(members.querySelector('[data-group-member-id="seat-review"]'), "review role");
    const reviewGuide = must(reviewRole.nextElementSibling, "review delegated guide");
    expect(reviewGuide.hasAttribute("data-delegated-guide")).toBe(true);
    expect(reviewGuide.nextElementSibling).toBe(handoffAfterRole(members, "seat-review"));
  });

  it("Rule 4: renders unmatched former seats in a group footer after the last role row, and hides it when all match", async () => {
    const page = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: true,
            members: [
              { memberId: "seat-lead", displayName: "主程", threadId: "lead-cur" },
            ],
          },
        },
        { thread: { id: "removed-1", role: "排版", title: "被移出排版", status: "warning" } },
        { thread: { id: "empty-1", role: "动效", title: "空位动效" } },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
    });

    const host = fullWebApi(
      makeTree({
        "lead-cur": { title: "主程现行", updatedAtMs: 500 },
        "removed-1": { title: "被移出排版", status: "waiting", updatedAtMs: 400 },
        "empty-1": { title: "空位动效", updatedAtMs: 300 },
        "plain-1": { title: "普通会话", updatedAtMs: 100 },
      }),
      {
        open: null,
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "removed-1": [{ roomId: DESIGN.id, memberId: "seat-layout", displayName: "排版", status: "removed" }],
          },
          formerMemberships: {
            "empty-1": [{ roomId: DESIGN.id, memberId: "seat-motion", displayName: "动效" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Unmatched former seats are hidden in Recent and placed in footer at end of membersContainer.
    expect(hidden(page.branchOf("removed-1"))).toBe(true);
    expect(hidden(page.branchOf("empty-1"))).toBe(true);
    expect(hidden(page.branchOf("plain-1"))).toBe(false);

    const members = must(page.groupOf(`recent-group:${DESIGN.id}`).membersContainer(), "members");
    const footerMount = must(members.lastElementChild, "footer mount");
    expect(footerMount.classList.contains("cxh-native-group-former")).toBe(true);
    const footerButton = must(
      footerMount.querySelector<HTMLButtonElement>(".cxh-group-former-summary"),
      "footer summary",
    );
    expect(footerButton.textContent).toBe("群里还有 2 个已转接会话 · 1 待处理");
    expect(footerButton.getAttribute("aria-expanded")).toBe("false");

    // Expand footer and verify order & click forwarding.
    footerButton.click();
    await settle();
    expect(footerButton.textContent).toBe("收起已转接会话");
    const keys = [
      ...footerMount.querySelectorAll<HTMLElement>(".cxh-group-former-row [data-cxh-row-key]"),
    ].map((row) => row.getAttribute("data-cxh-row-key"));
    expect(keys).toEqual(["recent:removed-1", "recent:empty-1"]);

    // Once all former seats disappear from watchGroups, the footer disappears cleanly.
    host.pushGroups(
      makeGroups({
        groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
        memberships: {
          "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
        },
        formerMemberships: {},
      }),
    );
    await settle();
    await settle();
    expect(members.querySelector(".cxh-native-group-former")).toBeNull();
  });

  it("Rule 5: hides Recent member rows and suppresses their handoff chains outside the group whether collapsed or expanded", async () => {
    const page = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: false,
            members: [
              { memberId: "seat-lead", displayName: "主程", threadId: "lead-cur" },
              { memberId: "seat-review", displayName: "审校", threadId: "review-cur" },
            ],
          },
        },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "主程现行" }) },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
        { thread: { id: "review-prev", title: "审校上一棒" } },
        { thread: { id: "plain-new", title: "普通新会话" } },
        { thread: { id: "plain-old", title: "普通旧会话" } },
      ],
    });

    fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "主程现行", updatedAtMs: 600 },
          "review-cur": { title: "审校现行", updatedAtMs: 500 },
          "review-prev": { title: "审校上一棒", updatedAtMs: 400 },
          "plain-new": { title: "普通新会话", updatedAtMs: 300 },
          "plain-old": { title: "普通旧会话", updatedAtMs: 200 },
        },
        {
          "review-cur": { sourceThreadId: "review-prev", createdAtMs: 450 },
          "plain-new": { sourceThreadId: "plain-old", createdAtMs: 250 },
        },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {},
        }),
      },
    );
    await settle();
    await settle();

    // Collapsed: member rows AND review-prev are hidden; no member handoff chain outside the group!
    expect(grouped(page.branchOf("lead-cur"))).toBe(true);
    expect(grouped(page.branchOf("review-cur"))).toBe(true);
    expect(hidden(page.branchOf("review-prev"))).toBe(true);
    // Plain non-member handoff chain still works normally outside the group.
    expect(page.branchOf("plain-new").querySelector(".cxh-handoff [data-handoff-fold]")?.textContent).toBe(
      "1 个已转接会话",
    );
    expect(page.branchOf("review-cur").querySelector(".cxh-handoff")).toBeNull();
    expect(page.branchOf("review-prev").querySelector(".cxh-handoff")).toBeNull();

    // Expand native group: codexhost unmounts lead-cur & review-cur; still NO virtual handoff on review-prev!
    page.groupOf(`recent-group:${DESIGN.id}`).setExpanded(true);
    await settle();
    await settle();

    expect(hidden(page.branchOf("review-prev"))).toBe(true);
    expect(page.branchOf("review-prev").querySelector(".cxh-handoff")).toBeNull();
    expect(page.branchOf("review-prev").hasAttribute(`${MARK}anchor`)).toBe(false);
    // Instead, review-prev sits neatly under 审校's role row inside the group!
    const members = must(page.groupOf(`recent-group:${DESIGN.id}`).membersContainer(), "members");
    expect(
      handoffAfterRole(members, "seat-review")?.querySelector("[data-handoff-fold]")?.textContent,
    ).toBe("1 个已转接会话");

    // Collapse native group again: re-mounted recent:<member> rows are immediately hidden again.
    page.groupOf(`recent-group:${DESIGN.id}`).setExpanded(false);
    await settle();
    await settle();

    expect(grouped(page.branchOf("lead-cur"))).toBe(true);
    expect(grouped(page.branchOf("review-cur"))).toBe(true);
    expect(hidden(page.branchOf("review-prev"))).toBe(true);
    expect(page.branchOf("review-prev").querySelector(".cxh-handoff")).toBeNull();
  });

  it("Rules 2, 3, 4 in Group Chats (group:) and Pinned (pinned-group:) sections without hiding pinned threads", async () => {
    const page = nativeSidebar({
      pinned: {
        groups: [
          {
            room: DESIGN,
            nativeExpand: true,
            expanded: true,
            members: [
              { memberId: "seat-review", displayName: "审校", threadId: "review-cur" },
            ],
          },
        ],
        threads: [
          memberOf(DESIGN, "review-cur", "审校", { title: "置顶审校", pinned: true }),
        ],
      },
      groupChats: [
        {
          room: DESIGN,
          nativeExpand: true,
          expanded: true,
          members: [
            {
              memberId: "seat-lead",
              displayName: "主程",
              threadId: "lead-cur",
              delegated: [{ threadId: "review-old-1", title: "审校旧委派" }],
            },
            { memberId: "seat-review", displayName: "审校", threadId: "review-cur" },
          ],
        },
      ],
      recent: [],
    });

    fullWebApi(
      makeTree({
        "lead-cur": { title: "主程现行", updatedAtMs: 500 },
        "review-cur": { title: "审校现行", updatedAtMs: 400 },
        "review-old-1": { title: "审校旧委派", updatedAtMs: 300 },
        "removed-1": { title: "被移出成员", updatedAtMs: 200 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
            "removed-1": [{ roomId: DESIGN.id, memberId: "seat-gone", displayName: "排版", status: "removed" }],
          },
          formerMemberships: {
            "review-old-1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Pinned thread stays visible in Pinned!
    expect(grouped(page.pinnedBranchOf("review-cur"))).toBe(false);
    expect(hidden(page.pinnedBranchOf("review-cur"))).toBe(false);

    // Group Chats expanded native group gets role-row handed-off, hides delegated former seat, and shows footer.
    const sectionMembers = must(page.groupOf(`group:${DESIGN.id}`).membersContainer(), "group chats members");
    expect(
      hidden(
        must(
          sectionMembers.querySelector('[data-group-delegated-thread-id="review-old-1"]')?.parentElement,
          "delegated branch in group chats",
        ),
      ),
    ).toBe(true);
    expect(
      handoffAfterRole(sectionMembers, "seat-review")?.querySelector("[data-handoff-fold]")?.textContent,
    ).toBe("1 个已转接会话");
    expect(
      sectionMembers.querySelector(".cxh-native-group-former .cxh-group-former-summary")?.textContent,
    ).toBe("群里还有 1 个已转接会话");

    // Pinned expanded native group also gets its own role-row handed-off and footer.
    const pinnedMembers = must(
      page.groupOf(`pinned-group:${DESIGN.id}`).membersContainer(),
      "pinned group members",
    );
    expect(
      handoffAfterRole(pinnedMembers, "seat-review")?.querySelector("[data-handoff-fold]")?.textContent,
    ).toBe("1 个已转接会话");
    expect(
      pinnedMembers.querySelector(".cxh-native-group-former .cxh-group-former-summary")?.textContent,
    ).toBe("群里还有 1 个已转接会话");
  });

  it("Rule 6: Project Folders keep S1 plugin group row and seat folding even while Recent uses native expand", async () => {
    const page = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: false,
            members: [
              { memberId: "seat-review", displayName: "审校", threadId: "review-cur" },
            ],
          },
        },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
      ],
      folders: [
        {
          key: FOLDER,
          name: "demo-app",
          threads: [
            memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }),
            { id: "review-old-1", title: "审校旧会话" },
          ],
        },
      ],
    });

    fullWebApi(
      makeTree({
        "review-cur": { title: "审校现行", updatedAtMs: 500 },
        "review-old-1": { title: "审校旧会话", updatedAtMs: 300 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            "review-old-1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Recent uses native expand (no plugin arrow; S6 collapsed summary counts the seat).
    expect(page.recentItemOf(DESIGN.id).querySelector(".cxh-group-toggle")).toBeNull();
    expect(page.recentItemOf(DESIGN.id).querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话");

    // Project Folder still uses plugin group row + plugin summary + S1 seat folding!
    const folder = page.folderOf(FOLDER);
    const seatRow = must(folder.list.querySelector<HTMLElement>("[data-cxh-group-row]"), "folder group row");
    expect(seatRow.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话");
    expect(hidden(folder.branchOf("review-old-1"))).toBe(true);

    // Expand the folder's plugin group row: review-cur has "1 个已转接会话".
    must(seatRow.querySelector<HTMLButtonElement>(".cxh-group-summary"), "folder summary").click();
    await settle();
    await settle();
    const memberWrapper = must(
      folder.list.querySelector<HTMLElement>('.cxh-group-member[data-thread="review-cur"]'),
      "folder member wrapper",
    );
    expect(memberWrapper.querySelector("[data-handoff-fold]")?.textContent).toBe("1 个已转接会话");
  });

  it("Rule 7: group row without native expand button keeps 0.6.7 fallback when watchGroups is absent; turning foldGroupMembers off leaves sidebar untouched", async () => {
    // Part A: pre-0.47 group row (no button[data-group-expand]) and no watchGroups -> 0.6.7 behavior.
    const legacy = nativeSidebar({
      recent: [
        { room: { room: DESIGN, nativeExpand: false } },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "主程现行" }) },
        { thread: { id: "old-marked", title: "旧成员" } },
      ],
    });
    const marker = element(
      `<span hidden aria-hidden="true" data-former-group-room-id="${DESIGN.id}" data-former-group-member-id="seat-old"></span>`,
    );
    must(
      legacy.rowOf("old-marked").querySelector('[data-slot="sidebar.session.row.titlePrefix"]'),
      "prefix slot",
    ).append(marker);

    const legacyHost = fullWebApi(
      makeTree({
        "lead-cur": { title: "主程现行", updatedAtMs: 500 },
        "old-marked": { title: "旧成员", updatedAtMs: 200 },
      }),
      // No watchGroups!
      { settings: { [FOLD_GROUP_MEMBERS_SETTING]: true } },
    );
    await settle();
    await settle();

    expect(legacy.recentItemOf(DESIGN.id).querySelector(".cxh-group-summary")?.textContent).toBe(
      "1 个成员会话",
    );
    expect(grouped(legacy.branchOf("old-marked"))).toBe(true);
    legacyHost.stop();
    document.body.replaceChildren();

    // Part B: 0.47 native-expandable group row with foldGroupMembers: false leaves sidebar 100% untouched.
    const modern = nativeSidebar({
      recent: [
        {
          room: {
            room: DESIGN,
            nativeExpand: true,
            expanded: true,
            members: [
              {
                memberId: "seat-lead",
                displayName: "主程",
                threadId: "lead-cur",
                delegated: [{ threadId: "review-old-d1", title: "审校旧委派" }],
              },
              { memberId: "seat-review", displayName: "审校", threadId: "review-cur" },
            ],
          },
        },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "主程现行" }) },
        { thread: { id: "review-old-top", title: "审校顶层旧会话" } },
        { thread: { id: "removed-1", title: "被移出成员" } },
      ],
    });

    const modernHost = fullWebApi(
      makeTree({
        "lead-cur": { title: "主程现行", updatedAtMs: 500 },
        "review-cur": { title: "审校现行", updatedAtMs: 400 },
        "review-old-d1": { title: "审校旧委派", updatedAtMs: 300 },
        "review-old-top": { title: "审校顶层旧会话", updatedAtMs: 200 },
        "removed-1": { title: "被移出成员", updatedAtMs: 100 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
            "removed-1": [{ roomId: DESIGN.id, memberId: "seat-gone", displayName: "排版", status: "removed" }],
          },
          formerMemberships: {
            "review-old-d1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-top": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
        settings: { [FOLD_GROUP_MEMBERS_SETTING]: true },
      },
    );
    await settle();
    await settle();

    // Verify active while enabled, then turn foldGroupMembers off.
    const members = must(modern.groupOf(`recent-group:${DESIGN.id}`).membersContainer(), "members");
    expect(handoffAfterRole(members, "seat-review")).not.toBeNull();
    expect(members.querySelector(".cxh-native-group-former")).not.toBeNull();

    modernHost.save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    await settle();

    expect(leftovers()).toEqual([]);
    expect(members.querySelector(".cxh-handoff")).toBeNull();
    expect(members.querySelector(".cxh-native-group-former")).toBeNull();
    expect(hidden(modern.branchOf("review-old-top"))).toBe(false);
    expect(hidden(modern.branchOf("removed-1"))).toBe(false);
  });
});
