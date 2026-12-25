// Page and host builders for the tests of codexhost 0.48+'s group chats in the sidebar, shared by
// web-native-groups-048.test.ts and web-group-path.test.ts. They stand apart from the tests so that
// importing them registers none.
/// <reference types="node" />
import { vi } from "vitest";
import {
  threadGroupsSnapshotSchema,
  threadTreeSnapshotSchema,
  type ThreadGroupsSnapshot,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import { activate } from "../src/web/index.js";

export const ID = "sidebar-thread-tree";
export const MARK = `data-cx-ext-${ID}-`;
export const MOUNT = "data-cx-web-ext-mount";
export const cleanups: Array<() => void> = [];

export interface Room {
  id: string;
  name: string;
}

export interface ThreadSpec {
  id: string;
  title?: string;
  group?: string;
  groupId?: string;
  role?: string;
  roleAvatar?: boolean;
  roleAccent?: string;
  roleBadge?: string;
  harnessId?: string;
  status?: "ongoing" | "warning" | "done";
  current?: boolean;
  pinned?: boolean;
  rowKey?: string;
  expanded?: boolean;
  children?: readonly ThreadSpec[];
  moreChildren?: number;
}

export interface Group048Spec {
  room: Room;
  layout?: "048" | "unknown-collapsed" | "unknown-expanded";
  expanded?: boolean;
  members?: readonly ThreadSpec[];
  count?: string;
  /** What the row's avatar slot holds, e.g. codexhost 0.51's mosaic; two stacked portraits by default. */
  avatar?: string;
}

const DEFAULT_AVATAR =
  '<span aria-hidden="true" class="stack xs"><span style="z-index: 2;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="18" height="18"></span></span><span style="z-index: 1;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="18" height="18"></span></span></span>';

export type RecentEntry = { thread: ThreadSpec } | { room: Group048Spec };

export const DESIGN: Room = { id: "room-design", name: "设计组" };
export const STAR: Room = { id: "room-star", name: "星海组" };

export function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

export function element(html: string): HTMLElement {
  const template = document.createElement("template");
  template.innerHTML = html.trim();
  return template.content.firstElementChild as HTMLElement;
}

export function buildSessionBranch048(
  thread: ThreadSpec,
  rowKeyPrefix: string,
  parentId: string | null,
  depth: number,
  options: { hideTitlePrefix?: boolean; pinned?: boolean } = {},
): HTMLElement {
  const title = thread.title ?? thread.role ?? `Thread ${thread.id}`;
  const hasRoleAvatar = thread.roleAvatar ?? Boolean(thread.role);
  const ringStyle = thread.roleAccent ? `--role-avatar-ring: ${thread.roleAccent}; ` : "";
  const icon = hasRoleAvatar
    ? `<span title="${thread.role ?? "角色"} · Codex" role="img" aria-label="${thread.role ?? "角色"} · Codex" data-role-avatar="" style="${ringStyle}width: 22px; height: 22px;"><img alt=""></span>`
    : `<span data-harness-id="${thread.harnessId ?? "codex"}" role="img" aria-label="Codex"><svg></svg></span>`;
  const prefix =
    !options.hideTitlePrefix && thread.group
      ? `<span data-group-prefix=""${thread.groupId ? ` data-group-room-id="${thread.groupId}"` : ""} title="${thread.group}" class="prefix"><span class="prefixName">${thread.group}</span><span aria-hidden="true">/</span></span>`
      : "";
  const badgeText = thread.roleBadge ?? (!options.hideTitlePrefix ? thread.role : undefined);
  const badge = badgeText
    ? `<span data-role-badge="" title="${badgeText}" class="roleBadge">${badgeText}</span>`
    : "";
  const hasChildren = Boolean(thread.children?.length || thread.moreChildren);
  const expanded = Boolean(hasChildren && thread.expanded !== false);
  const indentPx = Math.min(depth, 3) * 24;
  const rowKey = thread.rowKey ?? `${rowKeyPrefix}:${thread.id}`;

  const slotHtml = hasChildren
    ? `<button type="button" class="slot identityButton" data-thread-icon-toggle="true" aria-expanded="${String(expanded)}" aria-label="${expanded ? "收起子会话" : "展开子会话"}"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div><span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span><span class="foldChevron" aria-hidden="true"></span></button>`
    : `<span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div><span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span></span>`;
  const summaryHtml =
    hasChildren && !expanded
      ? `<button type="button" data-thread-summary="true" aria-expanded="false">${String(thread.children?.length ?? 0)} 个子会话</button>`
      : "";

  const branch = element(`<div class="branch" data-thread-branch="${thread.id}">
    <span class="hoverCard">
      <div data-row-key="${rowKey}"${parentId ? ` data-thread-parent="${parentId}"` : ""} data-thread-depth="${String(depth)}" data-thread-sortable="false" data-thread-pinned="${String(Boolean(thread.pinned || options.pinned))}" role="treeitem" aria-selected="${String(thread.current === true)}"${thread.current ? ' aria-current="page"' : ""} aria-level="${String(depth + 1)}"${hasChildren ? ` aria-expanded="${String(expanded)}"` : ""} tabindex="-1" draggable="true" style="--dsh-thread-indent: ${String(indentPx)}px;" class="sessionRow">
        <div class="sessionMain">${slotHtml}<span class="titleGroup">${prefix}${badge}<span data-session-title="true" class="title"><span class="titleText">${title}</span></span></span><span class="trailing"><span class="time"${thread.status ? ` data-session-status="${thread.status}"` : ""}>5分钟</span><span data-row-actions="" class="rowActions"><span><button type="button" aria-label="会话“${title}”的操作" aria-haspopup="menu" aria-expanded="false"><svg></svg></button></span></span></span></div>${summaryHtml}
      </div>
    </span>
  </div>`);

  if (hasChildren) {
    const groupEl = document.createElement("div");
    groupEl.setAttribute("role", "group");
    groupEl.className = "children";
    groupEl.style.setProperty("--dsh-thread-guide-indent", `${String(indentPx)}px`);
    if (expanded) {
      groupEl.setAttribute("data-thread-guide", "");
      for (const child of thread.children ?? []) {
        groupEl.append(
          buildSessionBranch048(child, rowKeyPrefix, thread.id, depth + 1, options),
        );
      }
      if (thread.moreChildren && thread.moreChildren > 0) {
        groupEl.append(
          element(
            `<button type="button" class="moreChildren" data-row-key="${rowKeyPrefix}:overflow-children:${thread.id}" data-thread-parent="${rowKey}" data-thread-children-more="${thread.id}" tabindex="-1">还有 ${String(thread.moreChildren)} 个子会话</button>`,
          ),
        );
      }
    } else {
      groupEl.setAttribute("hidden", "");
    }
    branch.append(groupEl);
  }
  return branch;
}

export function groupRow048(
  prefix: "recent-group" | "group" | "pinned-group" | "activity-group",
  spec: Group048Spec,
  meta: string,
): HTMLElement {
  const { room } = spec;
  const rowKey = `${prefix}:${room.id}`;
  const expanded = Boolean(spec.expanded);
  return element(
    `<div role="treeitem" tabindex="-1" data-row-key="${rowKey}" data-group-room-id="${room.id}" aria-selected="false" aria-expanded="${String(expanded)}" class="groupRow"><span class="avatarSlot">${spec.avatar ?? DEFAULT_AVATAR}</span><span class="groupTitle" title="${room.name}">${room.name}</span><span class="trailing"><button type="button" class="expandTrigger" data-group-expand="${room.id}" data-thread-icon-toggle="" tabindex="-1" aria-label="${expanded ? `收起「${room.name}」的成员` : `展开「${room.name}」的成员`}" aria-expanded="${String(expanded)}"><svg></svg></button><span class="trailingSlot"><span class="metaCluster">${meta}</span><button type="button" class="menuTrigger" aria-label="群聊「${room.name}」的更多操作" aria-expanded="false"><svg></svg></button></span></span></div>`,
  );
}

export function sidebar048(options: {
  recent?: readonly RecentEntry[];
  activity?: { groups: readonly Group048Spec[]; standalone?: readonly ThreadSpec[] };
  groupChats?: readonly Group048Spec[];
  pinned?: { groups?: readonly Group048Spec[]; threads?: readonly ThreadSpec[] };
}) {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const recentBranches = new Map<string, HTMLElement>();
  const pinnedBranches = new Map<string, HTMLElement>();
  const openRoomCalls: string[] = [];
  const contextMenuCalls: string[] = [];
  const groupControllers = new Map<
    string,
    {
      row: HTMLElement;
      branchEl: HTMLElement;
      setExpanded: (next: boolean) => void;
      isExpanded: () => boolean;
      membersGroup: () => HTMLElement | null;
      setMemberExpanded: (memberId: string, next: boolean) => void;
      rerender: () => void;
    }
  >();

  let recentList!: HTMLElement;
  const collapsedRecentMemberThreads = new Map<string, ThreadSpec[]>();

  const registerTree = (rootBranch: HTMLElement, target: Map<string, HTMLElement>) => {
    const id = rootBranch.getAttribute("data-thread-branch");
    if (id) target.set(id, rootBranch);
    for (const nested of rootBranch.querySelectorAll<HTMLElement>("[data-thread-branch]")) {
      const nestedId = nested.getAttribute("data-thread-branch");
      if (nestedId) target.set(nestedId, nested);
    }
  };

  const mountGroup048 = (
    prefix: "recent-group" | "group" | "pinned-group" | "activity-group",
    spec: Group048Spec,
    meta: string,
    wrapSlot: boolean,
  ): HTMLElement => {
    const rowKey = `${prefix}:${spec.room.id}`;
    const layout = spec.layout ?? "048";
    let expanded = Boolean(spec.expanded);
    const memberExpanded = new Map<string, boolean>();
    for (const member of spec.members ?? []) {
      if (member.expanded !== undefined) memberExpanded.set(member.id, member.expanded);
    }

    const row = groupRow048(prefix, spec, meta);
    row.addEventListener("click", () => {
      openRoomCalls.push(rowKey);
    });
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      contextMenuCalls.push(rowKey);
    });

    const branchEl = document.createElement("div");
    if (layout === "048") {
      branchEl.className = "branch";
      branchEl.setAttribute("data-group-thread-branch", rowKey);
    } else {
      branchEl.className = "unknownGroupWrapper";
    }

    if (wrapSlot) {
      const slot = element(
        '<div data-slot="sidebar.workspaces.groups.row" style="display: contents;"></div>',
      );
      slot.append(row);
      branchEl.append(slot);
    } else {
      branchEl.append(row);
    }

    let membersGroup: HTMLElement | null = null;
    if (layout === "048") {
      membersGroup = document.createElement("div");
      membersGroup.setAttribute("role", "group");
      membersGroup.className = "children";
      membersGroup.style.setProperty("--dsh-thread-guide-indent", "0px");
      membersGroup.style.setProperty("--dsh-thread-parent-icon-size", "18px");
      membersGroup.style.setProperty("--dsh-thread-guide-parent-gap", "11px");
      branchEl.append(membersGroup);
    } else if (layout === "unknown-expanded") {
      membersGroup = element(
        `<div class="futureMembers" data-v49-members="${spec.room.id}">${(spec.members ?? [])
          .map((m) => `<div class="futureCard">${m.title ?? m.id}</div>`)
          .join("")}</div>`,
      );
      branchEl.append(membersGroup);
    }

    const renderMembers = () => {
      row.setAttribute("aria-expanded", String(expanded));
      const btn = row.querySelector<HTMLButtonElement>("button[data-group-expand]");
      if (btn) {
        btn.setAttribute("aria-expanded", String(expanded));
        btn.setAttribute(
          "aria-label",
          expanded ? `收起「${spec.room.name}」的成员` : `展开「${spec.room.name}」的成员`,
        );
      }
      if (layout !== "048" || !membersGroup) return;
      const existingMounts = [...membersGroup.children].filter((c) => c.matches(`[${MOUNT}]`));
      if (expanded) {
        membersGroup.removeAttribute("hidden");
        membersGroup.setAttribute("data-thread-guide", "");
        const nodes = (spec.members ?? []).map((member) => {
          const isMemberOpen = memberExpanded.get(member.id) ?? member.expanded ?? false;
          const b = buildSessionBranch048(
            { ...member, expanded: isMemberOpen },
            rowKey,
            rowKey,
            1,
            { hideTitlePrefix: true },
          );
          const toggle = b.querySelector<HTMLButtonElement>(
            `:scope > .hoverCard > [data-row-key] [data-thread-icon-toggle]`,
          );
          toggle?.addEventListener("click", (event) => {
            event.stopPropagation();
            memberExpanded.set(member.id, !isMemberOpen);
            renderMembers();
          });
          return b;
        });
        membersGroup.replaceChildren(...nodes, ...existingMounts);
        if (prefix === "recent-group" && recentList) {
          const collectIds = (list: readonly ThreadSpec[], out: Set<string>) => {
            for (const m of list) {
              out.add(m.id);
              if (m.children) collectIds(m.children, out);
            }
          };
          const shownIds = new Set<string>();
          collectIds(spec.members ?? [], shownIds);
          for (const id of shownIds) {
            const b = recentBranches.get(id);
            if (b && b.parentElement === recentList) b.remove();
          }
        }
      } else {
        membersGroup.setAttribute("hidden", "");
        membersGroup.removeAttribute("data-thread-guide");
        membersGroup.replaceChildren(...existingMounts);
        if (prefix === "recent-group" && recentList) {
          const saved = collapsedRecentMemberThreads.get(spec.room.id) ?? [];
          const overflow = recentList.querySelector('button[data-row-key="overflow:"]');
          for (const thread of saved) {
            if (recentList.querySelector(`:scope > [data-thread-branch="${thread.id}"]`)) continue;
            const branch = buildSessionBranch048(thread, "recent", null, 0);
            registerTree(branch, recentBranches);
            if (overflow) overflow.before(branch);
            else recentList.append(branch);
          }
        }
      }
    };

    const expandBtn = row.querySelector<HTMLButtonElement>("button[data-group-expand]");
    expandBtn?.addEventListener("click", (event) => {
      event.stopPropagation();
      expanded = !expanded;
      renderMembers();
    });

    renderMembers();

    groupControllers.set(rowKey, {
      row,
      branchEl,
      setExpanded(next: boolean) {
        expanded = next;
        renderMembers();
      },
      isExpanded: () => expanded,
      membersGroup: () => (expanded ? membersGroup : null),
      setMemberExpanded(memberId: string, next: boolean) {
        memberExpanded.set(memberId, next);
        renderMembers();
      },
      rerender: renderMembers,
    });

    return branchEl;
  };

  if (options.activity) {
    const pane = element('<div><div role="region" aria-label="Activity"></div><div role="tree" aria-label="Activity"></div></div>');
    const list = must(pane.querySelector<HTMLElement>('[role="tree"]'), "Activity tree");
    for (const thread of options.activity.standalone ?? [])
      list.append(buildSessionBranch048(thread, "session", null, 0));
    for (const spec of options.activity.groups)
      list.append(mountGroup048("activity-group", spec, '<span class="memberCount">5分钟</span>', true));
    region.append(pane);
  }

  const sessionsTree = element('<div role="tree" aria-label="会话"></div>');
  if (options.pinned) {
    const pinnedHolder = element(
      '<div data-sidebar-pinned="true"><div role="group" aria-label="置顶" class="pinnedList"></div></div>',
    );
    const list = must(pinnedHolder.querySelector<HTMLElement>('[role="group"]'), "pinned list");
    for (const spec of options.pinned.groups ?? []) {
      list.append(
        mountGroup048(
          "pinned-group",
          spec,
          `<span class="memberCount">${spec.count ?? String(spec.members?.length ?? 0)}</span>`,
          true,
        ),
      );
    }
    for (const thread of options.pinned.threads ?? []) {
      const branch = buildSessionBranch048(thread, "session", null, 0, { pinned: true });
      registerTree(branch, pinnedBranches);
      list.append(branch);
    }
    sessionsTree.append(pinnedHolder);
  }

  if (options.groupChats) {
    const section = element(
      '<div data-slot="sidebar.workspaces.groups.section" style="display: contents;"><div role="group" aria-label="群聊" data-sidebar-group-chats=""><div role="treeitem" tabindex="-1" data-row-key="section:groups" aria-label="群聊" aria-expanded="true">群聊</div><div class="rows"></div></div></div>',
    );
    const rows = must(section.querySelector<HTMLElement>(".rows"), "group chats rows");
    for (const spec of options.groupChats) {
      rows.append(
        mountGroup048(
          "group",
          spec,
          `<span class="memberCount">${spec.count ?? String(spec.members?.length ?? 0)}</span>`,
          false,
        ),
      );
    }
    sessionsTree.append(section);
  }

  const recent = element(
    '<div data-sidebar-group="" style="--dsh-workspace-indent: 0px;"><div role="group" style="--dsh-workspace-indent: 0px;" class="groupSessions"></div></div>',
  );
  recentList = must(recent.querySelector<HTMLElement>('[role="group"]'), "Recent list");
  const recentSpecs = new Map<string, Group048Spec>();
  for (const entry of options.recent ?? []) {
    if ("room" in entry) recentSpecs.set(entry.room.room.id, entry.room);
  }
  for (const entry of options.recent ?? []) {
    if ("room" in entry) {
      recentList.append(
        mountGroup048("recent-group", entry.room, '<span class="memberCount">5分钟</span>', true),
      );
    } else {
      const spec = entry.thread.groupId ? recentSpecs.get(entry.thread.groupId) : undefined;
      if (spec) {
        let saved = collapsedRecentMemberThreads.get(spec.room.id);
        if (!saved) collapsedRecentMemberThreads.set(spec.room.id, (saved = []));
        saved.push(entry.thread);
        if (spec.expanded && (spec.layout ?? "048") === "048") continue;
      }
      const branch = buildSessionBranch048(entry.thread, "recent", null, 0);
      registerTree(branch, recentBranches);
      recentList.append(branch);
    }
  }
  recentList.append(
    element('<button type="button" data-row-key="overflow:" tabindex="-1">展开显示</button>'),
  );
  sessionsTree.append(recent);
  region.append(sessionsTree);
  document.body.append(region);

  return {
    region,
    recentList,
    openRoomCalls,
    contextMenuCalls,
    branchOf: (threadId: string) => must(recentBranches.get(threadId), `recent branch ${threadId}`),
    rowOf: (threadId: string) =>
      must(recentBranches.get(threadId)?.querySelector<HTMLElement>("[data-row-key]"), `row ${threadId}`),
    pinnedBranchOf: (threadId: string) =>
      must(pinnedBranches.get(threadId), `pinned branch ${threadId}`),
    groupOf: (rowKey: string) => must(groupControllers.get(rowKey), `group ${rowKey}`),
  };
}

export function makeTree(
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

export function makeGroups(snapshot: ThreadGroupsSnapshot): ThreadGroupsSnapshot {
  return threadGroupsSnapshotSchema.parse(snapshot);
}

export function fullWebApi(
  initialTree: ThreadTreeSnapshot,
  options: {
    groups?: ThreadGroupsSnapshot;
    open?: string | null;
    settings?: Record<string, unknown>;
    failMount?: (target: HTMLElement) => boolean;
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
        if (options.failMount?.(target)) return undefined;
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

