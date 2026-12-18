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
import { FOLD_GROUP_MEMBERS_SETTING } from "../src/web/group-web.js";
import { WEB_HANDOFF_FOLDS_KEY, threadIdOfRowKey } from "../src/web/handoff-web.js";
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

interface ThreadSpec {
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

interface Group048Spec {
  room: Room;
  layout?: "048" | "unknown-collapsed" | "unknown-expanded";
  expanded?: boolean;
  members?: readonly ThreadSpec[];
  count?: string;
}

type RecentEntry = { thread: ThreadSpec } | { room: Group048Spec };

const DESIGN: Room = { id: "room-design", name: "设计组" };
const STAR: Room = { id: "room-star", name: "星海组" };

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

function buildSessionBranch048(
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

function groupRow048(
  prefix: "recent-group" | "group" | "pinned-group",
  spec: Group048Spec,
  meta: string,
): HTMLElement {
  const { room } = spec;
  const rowKey = `${prefix}:${room.id}`;
  const expanded = Boolean(spec.expanded);
  return element(
    `<div role="treeitem" tabindex="-1" data-row-key="${rowKey}" data-group-room-id="${room.id}" aria-selected="false" aria-expanded="${String(expanded)}" class="groupRow"><span class="avatarSlot"><span aria-hidden="true" class="stack xs"><span style="z-index: 2;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="18" height="18"></span></span><span style="z-index: 1;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="18" height="18"></span></span></span></span><span class="groupTitle" title="${room.name}">${room.name}</span><span class="trailing"><button type="button" class="expandTrigger" data-group-expand="${room.id}" data-thread-icon-toggle="" tabindex="-1" aria-label="${expanded ? `收起「${room.name}」的成员` : `展开「${room.name}」的成员`}" aria-expanded="${String(expanded)}"><svg></svg></button><span class="trailingSlot"><span class="metaCluster">${meta}</span><button type="button" class="menuTrigger" aria-label="群聊「${room.name}」的更多操作" aria-expanded="false"><svg></svg></button></span></span></div>`,
  );
}

function sidebar048(options: {
  recent?: readonly RecentEntry[];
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
    prefix: "recent-group" | "group" | "pinned-group",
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
    region.append(pinnedHolder);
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
    region.append(section);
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
  region.append(recent);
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

const grouped = (el: Element) => el.hasAttribute(`${MARK}grouped`);
const hidden = (el: Element) => el.hasAttribute(`${MARK}hidden`);
const guideEnd = (el: Element) => el.hasAttribute(`${MARK}guide-end`);

function leftovers(): string[] {
  const found: string[] = [];
  for (const node of document.body.querySelectorAll("*")) {
    for (const name of node.getAttributeNames()) {
      if (
        name.startsWith("data-cx-ext-") ||
        name === MOUNT ||
        name === "data-cxh-hidden" ||
        name === "data-cxh-guide-end" ||
        name === "data-cxh-seat-badge"
      )
        found.push(name);
    }
  }
  return found;
}

describe("codexhost 0.49 sidebar order blocks", () => {
  it("preserves Recent member hiding, group summaries and Pinned handoff scope as blocks move", async () => {
    const room = { room: STAR, members: [{ id: "reed" }] };
    const page = sidebar048({
      pinned: { threads: [{ id: "reed" }, { id: "cedar" }, { id: "elm" }] },
      recent: [
        { room }, { thread: { id: "reed", group: STAR.name, groupId: STAR.id } },
        { thread: { id: "cedar" } }, { thread: { id: "elm" } },
        { thread: { id: "oak", expanded: true, children: [{ id: "acorn", current: true }] } },
      ],
      groupChats: [room],
    });
    const wrap = (child: Element, key: string) => {
      const block = document.createElement("div");
      block.setAttribute("data-sidebar-order-block", key);
      const heading = document.createElement("div");
      heading.setAttribute("data-sidebar-order-handle", "");
      child.before(block);
      block.append(heading, child);
      return block;
    };
    const groups = wrap(must(page.region.querySelector('[data-slot$="groups.section"]'), "groups"), "groups");
    const recent = wrap(must(page.recentList.parentElement, "recent"), "recents");
    fullWebApi(makeTree({ reed: {}, cedar: {}, elm: {}, oak: {}, acorn: {} }, {
      elm: { sourceThreadId: "cedar", createdAtMs: 100 },
    }, { acorn: "oak" }), { open: "acorn", settings: { pathColor: "accent" }, groups: makeGroups({
      groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
      memberships: { reed: [{ roomId: STAR.id, memberId: "seat-reed", displayName: "Reed", status: "active" }] },
    }) });
    for (const first of [recent, groups]) {
      const second = first === recent ? groups : recent;
      page.region.append(first, second);
      await settle();
      expect(grouped(page.branchOf("reed"))).toBe(true);
      expect(grouped(page.pinnedBranchOf("reed"))).toBe(false);
      expect(page.groupOf(`recent-group:${STAR.id}`).row.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话");
      expect(page.groupOf(`group:${STAR.id}`).row.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话");
      expect(page.pinnedBranchOf("elm").querySelector("[data-handoff-fold]")).toBeTruthy();
      expect(page.recentList.querySelectorAll('[data-handoff-fold="cedar"]')).toHaveLength(1);
      expect(page.branchOf("acorn").hasAttribute(`${MARK}path-turn`)).toBe(true);
    }
  });
});

describe("codexhost 0.48 GroupThreadTreeBranch support (0.6.8 / S4)", () => {
  it("Rule 1 (safety): never hides Recent member or former-seat rows when native group structure is unrecognized", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            layout: "unknown-collapsed",
            expanded: false,
            members: [{ id: "polish-cur", title: "校对现行" }],
          },
        },
        {
          room: {
            room: STAR,
            layout: "unknown-expanded",
            expanded: true,
            members: [{ id: "star-cur", title: "星海现行" }],
          },
        },
        {
          thread: {
            id: "polish-cur",
            group: DESIGN.name,
            groupId: DESIGN.id,
            title: "校对现行",
          },
        },
        { thread: { id: "polish-old", title: "校对旧会话" } },
        { thread: { id: "polish-prev", title: "校对交接前" } },
        { thread: { id: "star-old", title: "星海旧会话" } },
      ],
    });

    fullWebApi(
      makeTree(
        {
          "polish-cur": { title: "校对现行", updatedAtMs: 600 },
          "polish-prev": { title: "校对交接前", updatedAtMs: 500 },
          "polish-old": { title: "校对旧会话", updatedAtMs: 400 },
          "star-cur": { title: "星海现行", updatedAtMs: 350 },
          "star-old": { title: "星海旧会话", updatedAtMs: 250 },
        },
        { "polish-cur": { sourceThreadId: "polish-prev", createdAtMs: 550 } },
      ),
      {
        groups: makeGroups({
          groups: {
            [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name },
            [STAR.id]: { roomId: STAR.id, title: STAR.name },
          },
          memberships: {
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
            "star-cur": [{ roomId: STAR.id, memberId: "seat-star", displayName: "统筹", status: "active" }],
          },
          formerMemberships: {
            "polish-old": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
            "star-old": [{ roomId: STAR.id, memberId: "seat-star", displayName: "统筹" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Unrecognized collapsed & expanded groups must NOT hide Recent member rows or former seats.
    expect(grouped(page.branchOf("polish-cur"))).toBe(false);
    expect(hidden(page.branchOf("polish-old"))).toBe(false);
    expect(hidden(page.branchOf("star-old"))).toBe(false);
    // The normal top-level handoff chain for polish-cur stays intact rather than vanishing.
    expect(
      page.branchOf("polish-cur").querySelector(".cxh-handoff [data-handoff-fold]")?.textContent,
    ).toBe("1 个已转接会话");
  });

  it("Rule 1 (safety): leaves former seats visible when mount fails, and falls back to group footer if an expanded 0.48 seat has no reachable incumbent", async () => {
    // Part A: when api.dom.mount fails on the member branch, do NOT hide the former seat in Recent.
    const pageA = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: true,
            members: [{ id: "polish-cur", title: "校对现行" }],
          },
        },
        { thread: { id: "polish-old", title: "校对旧会话" } },
      ],
    });
    const hostA = fullWebApi(
      makeTree({
        "polish-cur": { title: "校对现行", updatedAtMs: 500 },
        "polish-old": { title: "校对旧会话", updatedAtMs: 300 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
          },
          formerMemberships: {
            "polish-old": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
          },
        }),
        failMount: (target) => target.getAttribute("data-thread-branch") === "polish-cur",
      },
    );
    await settle();
    await settle();

    expect(hidden(pageA.branchOf("polish-old"))).toBe(false);
    hostA.stop();
    document.body.replaceChildren();

    // Part B: incumbent is listed in watchGroups but omitted from expanded 0.48 DOM (no ancestor either)
    // -> its former seat lands in the group footer rather than vanishing.
    const pageB = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: true,
            members: [{ id: "base-cur", title: "底座会话" }],
          },
        },
        { thread: { id: "ghost-old", title: "失联座位旧会话" } },
      ],
    });
    fullWebApi(
      makeTree({
        "base-cur": { title: "底座会话", updatedAtMs: 600 },
        "ghost-cur": { title: "未渲染现任", updatedAtMs: 500 },
        "ghost-old": { title: "失联座位旧会话", updatedAtMs: 300 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
            "ghost-cur": [{ roomId: DESIGN.id, memberId: "seat-ghost", displayName: "核查", status: "active" }],
          },
          formerMemberships: {
            "ghost-old": [{ roomId: DESIGN.id, memberId: "seat-ghost", displayName: "核查" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    expect(hidden(pageB.branchOf("ghost-old"))).toBe(true);
    const membersGroup = must(pageB.groupOf(`recent-group:${DESIGN.id}`).membersGroup(), "members group");
    const footerBtn = must(
      membersGroup.querySelector<HTMLButtonElement>(".cxh-native-group-former .cxh-group-former-summary"),
      "footer summary",
    );
    expect(footerBtn.textContent).toBe("群里还有 1 个已转接会话");
    footerBtn.click();
    await settle();
    expect(
      membersGroup.querySelector('.cxh-group-former-row [data-cxh-row-key="recent:ghost-old"]'),
    ).not.toBeNull();
  });

  it("Rule 2: mounts one deduplicated 'N 个已转接会话' under a 0.48 top-level member (formerMemberships + own handoff + carried chain + drawn), with counts and window-only auto-expand", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: false,
            members: [
              { id: "base-cur", title: "底座会话" },
              { id: "polish-cur", title: "接力 1 · 校对", roleAvatar: true },
            ],
          },
        },
        {
          thread: {
            id: "base-cur",
            group: DESIGN.name,
            groupId: DESIGN.id,
            title: "底座会话",
          },
        },
        {
          thread: {
            id: "polish-cur",
            group: DESIGN.name,
            groupId: DESIGN.id,
            title: "接力 1 · 校对",
            roleAvatar: true,
          },
        },
        { thread: { id: "polish-handoff-old", title: "校对交接前", status: "ongoing" } },
        { thread: { id: "polish-old-b", title: "校对旧座二", status: "warning" } },
        { thread: { id: "polish-old-a", title: "校对旧座一", status: "done" } },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
    });

    const host = fullWebApi(
      makeTree(
        {
          "base-cur": { title: "底座会话", updatedAtMs: 900 },
          "polish-cur": { title: "接力 1 · 校对", updatedAtMs: 800 },
          "polish-handoff-old": { title: "校对交接前", status: "running", updatedAtMs: 700 },
          "polish-old-ext": { harnessId: "claude-code", title: "外部旧会话", updatedAtMs: 600 },
          "polish-old-b": { title: "校对旧座二", status: "waiting", updatedAtMs: 500 },
          "polish-old-a": { title: "校对旧座一", updatedAtMs: 400 },
          "plain-1": { title: "普通会话", updatedAtMs: 100 },
        },
        {
          "polish-cur": { sourceThreadId: "polish-handoff-old", createdAtMs: 750 },
          "polish-old-b": { sourceThreadId: "polish-old-a", createdAtMs: 450 },
        },
      ),
      {
        open: null,
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
          },
          formerMemberships: {
            // polish-handoff-old is in BOTH formerMemberships and polish-cur's handoff chain -> must appear ONCE.
            "polish-handoff-old": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
            "polish-old-b": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
            "polish-old-ext": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Collapsed 0.48 group: no plugin arrow, shows S6/S7 collapsed summary (including former seats' running/waiting); Recent member and former rows stay hidden outside the group.
    const groupCtrl = page.groupOf(`recent-group:${DESIGN.id}`);
    expect(groupCtrl.branchEl.querySelector(".cxh-group-toggle")).toBeNull();
    expect(groupCtrl.branchEl.querySelector(".cxh-group-summary")?.textContent).toBe(
      "2 个成员会话 · 1 运行中 · 1 待处理",
    );
    expect(grouped(page.branchOf("base-cur"))).toBe(true);
    expect(grouped(page.branchOf("polish-cur"))).toBe(true);
    expect(hidden(page.branchOf("polish-handoff-old"))).toBe(true);
    expect(hidden(page.branchOf("polish-old-b"))).toBe(true);
    expect(hidden(page.branchOf("polish-old-a"))).toBe(true);
    expect(hidden(page.branchOf("plain-1"))).toBe(false);

    // Expand the 0.48 group.
    groupCtrl.setExpanded(true);
    await settle();
    await settle();

    const membersGroup = must(groupCtrl.membersGroup(), "members group");
    expect(membersGroup.querySelector(".cxh-native-group-former")).toBeNull();
    const baseBranch = must(
      membersGroup.querySelector<HTMLElement>(':scope > [data-thread-branch="base-cur"]'),
      "base branch",
    );
    const polishBranch = must(
      membersGroup.querySelector<HTMLElement>(':scope > [data-thread-branch="polish-cur"]'),
      "polish branch",
    );
    expect(baseBranch.querySelector(".cxh-handoff")).toBeNull();
    const foldBtns = [...polishBranch.querySelectorAll<HTMLButtonElement>(".cxh-handoff [data-handoff-fold]")];
    expect(foldBtns).toHaveLength(1);
    const foldBtn = must(foldBtns[0], "polish fold button");
    expect(foldBtn.textContent).toBe("4 个已转接会话 · 1 运行中 · 1 待处理 · 1 未读");
    expect(foldBtn.getAttribute("aria-expanded")).toBe("false");

    // Opening one of the old sessions auto-expands the seat fold for this window only.
    host.open("polish-old-ext");
    await settle();
    expect(foldBtn.getAttribute("aria-expanded")).toBe("true");
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();

    const keys = [
      ...polishBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]"),
    ].map((row) => row.getAttribute("data-cxh-row-key"));
    expect(keys).toEqual([
      "recent:polish-handoff-old",
      "handoff:polish-old-ext",
      "recent:polish-old-b",
      "recent:polish-old-a",
    ]);

    // Depth-1 alignment: copied top-level old row aligns with depth-1 member row (24px).
    const copiedOldB = must(
      polishBranch.querySelector<HTMLElement>('[data-cxh-row-key="recent:polish-old-b"]'),
      "copied old-b",
    );
    expect(copiedOldB.style.getPropertyValue("--dsh-thread-indent")).toBe("24px");

    // Click forwarding on mirrored row & openThread on drawn row.
    const clicks: string[] = [];
    page.rowOf("polish-old-b").addEventListener("click", () => clicks.push("polish-old-b"));
    must(copiedOldB.querySelector<HTMLElement>(".titleText"), "old-b title").click();
    must(
      polishBranch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:polish-old-ext"] .titleText'),
      "ext title",
    ).click();
    expect(clicks).toEqual(["polish-old-b"]);
    expect(host.openThread).toHaveBeenCalledWith("polish-old-ext");
  });

  it("Rule 2: mounts folds under nested 0.48 seat rows, hides other seats' former rows in place, and moves unmatched former seats to the group footer (in Recent, Group Chats, and Pinned)", async () => {
    const membersFixture: ThreadSpec[] = [
      {
        id: "base-cur",
        title: "底座任务",
        expanded: false,
        children: [
          { id: "review-cur", title: "调研现行", roleAvatar: true },
          { id: "check-cur", title: "复核现行", roleAvatar: true },
          { id: "review-old-1", title: "调研旧一", roleAvatar: true },
          { id: "review-old-2", title: "调研旧二", roleAvatar: true },
        ],
      },
      { id: "polish-cur", title: "校对现行", roleAvatar: true },
    ];

    const page = sidebar048({
      pinned: {
        groups: [{ room: DESIGN, expanded: true, members: membersFixture }],
        threads: [{ id: "polish-cur", title: "置顶校对", group: DESIGN.name, groupId: DESIGN.id, pinned: true }],
      },
      groupChats: [
        {
          room: DESIGN,
          expanded: true,
          members: membersFixture.map((m) => (m.id === "base-cur" ? { ...m, expanded: true } : m)),
        },
      ],
      recent: [
        { room: { room: DESIGN, expanded: true, members: membersFixture } },
        { thread: { id: "check-old-top", title: "复核顶层旧会话" } },
        { thread: { id: "removed-1", title: "被移出成员", status: "warning" } },
      ],
    });

    fullWebApi(
      makeTree(
        {
          "base-cur": { title: "底座任务", updatedAtMs: 900 },
          "polish-cur": { title: "校对现行", updatedAtMs: 850 },
          "review-cur": { title: "调研现行", updatedAtMs: 800 },
          "check-cur": { title: "复核现行", updatedAtMs: 750 },
          "review-old-2": { title: "调研旧二", updatedAtMs: 600 },
          "review-old-1": { title: "调研旧一", updatedAtMs: 500 },
          "check-old-top": { title: "复核顶层旧会话", updatedAtMs: 400 },
          "removed-1": { title: "被移出成员", status: "waiting", updatedAtMs: 300 },
        },
        {},
        {
          "review-cur": "base-cur",
          "check-cur": "base-cur",
          "review-old-1": "base-cur",
          "review-old-2": "base-cur",
        },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "调研", status: "active" }],
            "check-cur": [{ roomId: DESIGN.id, memberId: "seat-check", displayName: "复核", status: "active" }],
            "removed-1": [{ roomId: DESIGN.id, memberId: "seat-gone", displayName: "排版", status: "removed" }],
          },
          formerMemberships: {
            "review-old-1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "调研" }],
            "review-old-2": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "调研" }],
            "check-old-top": [{ roomId: DESIGN.id, memberId: "seat-check", displayName: "复核" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Pinned thread row stays visible!
    expect(grouped(page.pinnedBranchOf("polish-cur"))).toBe(false);
    expect(hidden(page.pinnedBranchOf("polish-cur"))).toBe(false);

    // Recent: check-old-top is hidden (its seat incumbent check-cur is reachable under collapsed base-cur),
    // and removed-1 is hidden and placed in the group footer.
    expect(hidden(page.branchOf("check-old-top"))).toBe(true);
    expect(hidden(page.branchOf("removed-1"))).toBe(true);

    const recentCtrl = page.groupOf(`recent-group:${DESIGN.id}`);
    const recentMembers = must(recentCtrl.membersGroup(), "recent members");
    const footerBtn = must(
      recentMembers.querySelector<HTMLButtonElement>(".cxh-native-group-former .cxh-group-former-summary"),
      "recent footer",
    );
    expect(footerBtn.textContent).toBe("群里还有 1 个已转接会话 · 1 待处理");
    // S8: review-cur and check-cur, delegated by base-cur, are lifted beside the other members in
    // seat order; the last of them gets guide-end because the footer follows it.
    const raisedIn = (members: HTMLElement, id: string) =>
      must(members.querySelector<HTMLElement>(`:scope > [data-cxh-raised-seat="${id}"]`), `raised ${id}`);
    expect(
      [...recentMembers.children]
        .map((child) => child.getAttribute("data-cxh-raised-seat") ?? child.getAttribute("data-thread-branch"))
        .filter(Boolean),
    ).toEqual(["base-cur", "polish-cur", "review-cur", "check-cur"]);
    expect(guideEnd(raisedIn(recentMembers, "check-cur"))).toBe(true);
    expect(guideEnd(must(recentMembers.querySelector(':scope > [data-thread-branch="polish-cur"]'), "polish"))).toBe(false);
    expect(raisedIn(recentMembers, "check-cur").querySelector(".cxh-handoff [data-handoff-fold]")?.textContent).toBe(
      "1 个已转接会话",
    );
    // S8b: base-cur keeps nothing it would show once expanded (two seats lifted, two earlier
    // Threads under review-cur's line): no summary line, and its arrow is hidden.
    const baseRow = must(recentMembers.querySelector<HTMLElement>(':scope > [data-thread-branch="base-cur"] [data-row-key]'), "base row");
    expect(grouped(must(baseRow.querySelector(":scope > [data-thread-summary]"), "base summary"))).toBe(true);
    expect(baseRow.querySelector("[data-cxh-child-summary]")).toBeNull();
    expect(baseRow.querySelector("[data-thread-icon-toggle]")?.hasAttribute(`${MARK}childless`)).toBe(true);

    // Expand base-cur in Recent: Web's own rows of review-cur and check-cur under base-cur are hidden,
    // review-old-1 & review-old-2 hide in place under base-cur, and appear ONLY under lifted review-cur.
    recentCtrl.setMemberExpanded("base-cur", true);
    await settle();
    await settle();

    const baseChildren = must(
      recentMembers.querySelector<HTMLElement>(':scope > [data-thread-branch="base-cur"] > [role="group"]'),
      "base children",
    );
    expect(hidden(must(baseChildren.querySelector('[data-thread-branch="review-old-1"]'), "old1"))).toBe(true);
    expect(hidden(must(baseChildren.querySelector('[data-thread-branch="review-old-2"]'), "old2"))).toBe(true);
    expect(grouped(must(baseChildren.querySelector(':scope > [data-thread-branch="check-cur"]'), "check"))).toBe(true);
    expect(grouped(must(baseChildren.querySelector(':scope > [data-thread-branch="review-cur"]'), "review"))).toBe(true);
    // Every child of base-cur is lifted or folded under its seat: no empty group of children stays.
    expect(hidden(baseChildren)).toBe(true);
    expect(raisedIn(recentMembers, "check-cur").querySelector(".cxh-handoff [data-handoff-fold]")?.textContent).toBe(
      "1 个已转接会话",
    );

    const reviewBranch = raisedIn(recentMembers, "review-cur");
    const reviewFoldBtn = must(reviewBranch.querySelector<HTMLButtonElement>(".cxh-handoff [data-handoff-fold]"), "review fold");
    expect(reviewFoldBtn.textContent).toBe("2 个已转接会话");
    reviewFoldBtn.click();
    await settle();
    const reviewKeys = [
      ...reviewBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]"),
    ].map((r) => r.getAttribute("data-cxh-row-key"));
    expect(reviewKeys).toEqual([
      `recent-group:${DESIGN.id}:review-old-2`,
      `recent-group:${DESIGN.id}:review-old-1`,
    ]);
    // Aligned with the lifted seat's own depth-1 row (24px).
    expect(
      reviewBranch
        .querySelector<HTMLElement>(`[data-cxh-row-key="recent-group:${DESIGN.id}:review-old-2"]`)
        ?.style.getPropertyValue("--dsh-thread-indent"),
    ).toBe("24px");

    // Group Chats section (already expanded base-cur) also lifts the seats, hides old siblings, and shows footer.
    // Because seat-review was expanded above, Group Chats mirrors its expanded state with the 2 rows.
    const chatMembers = must(page.groupOf(`group:${DESIGN.id}`).membersGroup(), "group chats members");
    expect(
      hidden(
        must(
          chatMembers.querySelector(
            ':scope > [data-thread-branch="base-cur"] > [role="group"] > [data-thread-branch="review-old-1"]',
          ),
          "chat old1",
        ),
      ),
    ).toBe(true);
    expect(
      raisedIn(chatMembers, "review-cur").querySelector(".cxh-handoff [data-handoff-fold]")?.textContent,
    ).toBe("收起已转接会话");
    expect(raisedIn(chatMembers, "review-cur").querySelectorAll(".cxh-handoff-unit")).toHaveLength(2);
    expect(
      raisedIn(chatMembers, "check-cur").querySelector(".cxh-handoff [data-handoff-fold]")?.textContent,
    ).toBe("1 个已转接会话");
    expect(
      chatMembers.querySelector(".cxh-native-group-former .cxh-group-former-summary")?.textContent,
    ).toBe("群里还有 1 个已转接会话 · 1 待处理");
  });

  it("Rule 3: clicking the avatar stack toggles native [data-group-expand] without opening the group chat; clicking the title opens the group chat; keyboard stays untouched", async () => {
    const page = sidebar048({
      groupChats: [
        {
          room: DESIGN,
          expanded: false,
          members: [{ id: "base-cur", title: "底座任务" }],
        },
      ],
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: false,
            members: [{ id: "base-cur", title: "底座任务" }],
          },
        },
      ],
    });

    const host = fullWebApi(
      makeTree({ "base-cur": { title: "底座任务", updatedAtMs: 500 } }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
          },
        }),
        settings: { [FOLD_GROUP_MEMBERS_SETTING]: true },
      },
    );
    await settle();
    await settle();

    const recentCtrl = page.groupOf(`recent-group:${DESIGN.id}`);
    const avatarImg = must(recentCtrl.row.querySelector<HTMLElement>(".avatarSlot img"), "avatar img");
    const groupTitle = must(recentCtrl.row.querySelector<HTMLElement>(".groupTitle"), "group title");

    // Must not mount any button[aria-expanded] inside .avatarSlot (keeps codexhost keyboard & expand button intact).
    expect(recentCtrl.row.querySelector(".avatarSlot button[aria-expanded]")).toBeNull();

    // Clicking the avatar expands the group without opening the room.
    avatarImg.click();
    await settle();
    expect(recentCtrl.isExpanded()).toBe(true);
    expect(page.openRoomCalls).toEqual([]);

    // Clicking the avatar again collapses the group without opening the room.
    avatarImg.click();
    await settle();
    expect(recentCtrl.isExpanded()).toBe(false);
    expect(page.openRoomCalls).toEqual([]);

    // Clicking the group name opens the room and does NOT toggle expansion.
    groupTitle.click();
    await settle();
    expect(recentCtrl.isExpanded()).toBe(false);
    expect(page.openRoomCalls).toEqual([`recent-group:${DESIGN.id}`]);

    // Context menu on avatars still reaches the row.
    avatarImg.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(page.contextMenuCalls).toEqual([`recent-group:${DESIGN.id}`]);

    // Also works in Group Chats section.
    const chatCtrl = page.groupOf(`group:${DESIGN.id}`);
    must(chatCtrl.row.querySelector<HTMLElement>(".avatarSlot .stack"), "chat avatar stack").click();
    await settle();
    expect(chatCtrl.isExpanded()).toBe(true);
    expect(page.openRoomCalls).toEqual([`recent-group:${DESIGN.id}`]);

    // Turning foldGroupMembers off restores codexhost's default click (clicking avatar opens room).
    host.save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    await settle();
    avatarImg.click();
    await settle();
    expect(recentCtrl.isExpanded()).toBe(false);
    expect(page.openRoomCalls).toEqual([`recent-group:${DESIGN.id}`, `recent-group:${DESIGN.id}`]);
  });

  it("Rule 4: adds seat name badges before titles on 0.48 expanded seat rows without [data-role-badge], skips rows with [data-role-badge] and non-seats, and never adds outside group expansion", async () => {
    const page = sidebar048({
      pinned: {
        threads: [
          {
            id: "base-cur",
            title: "底座任务",
            group: DESIGN.name,
            groupId: DESIGN.id,
            pinned: true,
          },
        ],
      },
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: true,
            members: [
              {
                id: "base-cur",
                title: "底座任务",
                expanded: true,
                children: [
                  { id: "review-cur", title: "调研现行", roleAvatar: true, roleAccent: "#7a9e7e" },
                  {
                    id: "check-cur",
                    title: "复核现行",
                    roleAvatar: true,
                    roleBadge: "复核角色",
                  },
                  { id: "plain-sub", title: "普通委派子会话" },
                ],
              },
              {
                id: "polish-cur",
                title: "接力 1 · 校对",
                roleAvatar: true,
                roleAccent: "#6b8e9b",
              },
            ],
          },
        },
        { thread: { id: "plain-outside", title: "群外普通会话" } },
      ],
    });

    const host = fullWebApi(
      makeTree(
        {
          "base-cur": { title: "底座任务", updatedAtMs: 900 },
          "polish-cur": { title: "接力 1 · 校对", updatedAtMs: 850 },
          "review-cur": { title: "调研现行", updatedAtMs: 800 },
          "check-cur": { title: "复核现行", updatedAtMs: 750 },
          "plain-sub": { title: "普通委派子会话", updatedAtMs: 700 },
          "plain-outside": { title: "群外普通会话", updatedAtMs: 100 },
        },
        {},
        {
          "review-cur": "base-cur",
          "check-cur": "base-cur",
          "plain-sub": "base-cur",
        },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "调研", status: "active" }],
            "check-cur": [{ roomId: DESIGN.id, memberId: "seat-check", displayName: "复核", status: "active" }],
          },
        }),
        settings: { [FOLD_GROUP_MEMBERS_SETTING]: true },
      },
    );
    await settle();
    await settle();

    const members = must(page.groupOf(`recent-group:${DESIGN.id}`).membersGroup(), "members");
    const badgeOf = (threadId: string) =>
      members.querySelector<HTMLElement>(`[data-thread-branch="${threadId}"] > .hoverCard > [data-row-key] [data-cxh-seat-badge]`);

    // Top-level base-cur (harness icon, no role badge): gets "主笔" right before title; icon untouched.
    const baseBadge = must(badgeOf("base-cur"), "base seat badge");
    expect(baseBadge.textContent).toBe("主笔");
    expect(baseBadge.parentElement?.nextElementSibling?.hasAttribute("data-session-title")).toBe(true);
    expect(members.querySelector('[data-thread-branch="base-cur"] [data-harness-id="codex"]')).not.toBeNull();

    // Top-level polish-cur (role avatar, no role badge): gets "校对" inheriting --role-avatar-ring; avatar untouched.
    const polishBadge = must(badgeOf("polish-cur"), "polish seat badge");
    expect(polishBadge.textContent).toBe("校对");
    expect(polishBadge.style.getPropertyValue("--role-accent")).toBe("#6b8e9b");
    expect(members.querySelector('[data-thread-branch="polish-cur"] [data-role-avatar]')).not.toBeNull();

    // Nested review-cur (no role badge): gets "调研".
    const reviewBadge = must(badgeOf("review-cur"), "review seat badge");
    expect(reviewBadge.textContent).toBe("调研");
    expect(reviewBadge.style.getPropertyValue("--role-accent")).toBe("#7a9e7e");

    // Nested check-cur ALREADY has [data-role-badge]: must NOT add a seat badge.
    expect(badgeOf("check-cur")).toBeNull();

    // Ordinary delegated child (not an active seat incumbent): must NOT add a seat badge.
    expect(badgeOf("plain-sub")).toBeNull();

    // Outside group expansion (Pinned & Recent): must NOT add a seat badge.
    expect(page.pinnedBranchOf("base-cur").querySelector("[data-cxh-seat-badge]")).toBeNull();
    expect(page.branchOf("plain-outside").querySelector("[data-cxh-seat-badge]")).toBeNull();

    // Updating watchGroups displayName updates the badge text in place; turning off removes everything cleanly.
    host.pushGroups(
      makeGroups({
        groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
        memberships: {
          "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "总编", status: "active" }],
          "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
          "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "调研", status: "active" }],
          "check-cur": [{ roomId: DESIGN.id, memberId: "seat-check", displayName: "复核", status: "active" }],
        },
      }),
    );
    await settle();
    expect(badgeOf("base-cur")?.textContent).toBe("总编");

    host.save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    await settle();
    expect(leftovers()).toEqual([]);
  });

  it("survives codexhost 0.48 re-renders and leaves zero leftovers when disabled or disposed", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: true,
            members: [
              {
                id: "base-cur",
                title: "底座任务",
                expanded: true,
                children: [
                  { id: "review-cur", title: "调研现行" },
                  { id: "review-old-1", title: "调研旧一" },
                ],
              },
              { id: "polish-cur", title: "校对现行" },
            ],
          },
        },
        { thread: { id: "polish-old", title: "校对旧会话" } },
      ],
    });

    const host = fullWebApi(
      makeTree(
        {
          "base-cur": { title: "底座任务", updatedAtMs: 900 },
          "polish-cur": { title: "校对现行", updatedAtMs: 800 },
          "review-cur": { title: "调研现行", updatedAtMs: 700 },
          "review-old-1": { title: "调研旧一", updatedAtMs: 500 },
          "polish-old": { title: "校对旧会话", updatedAtMs: 400 },
        },
        {},
        { "review-cur": "base-cur", "review-old-1": "base-cur" },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "调研", status: "active" }],
          },
          formerMemberships: {
            "review-old-1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "调研" }],
            "polish-old": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
          },
        }),
        settings: { [FOLD_GROUP_MEMBERS_SETTING]: true },
      },
    );
    await settle();
    await settle();

    const ctrl = page.groupOf(`recent-group:${DESIGN.id}`);
    // Simulate codexhost re-rendering the expanded member tree (replacing member branch nodes).
    ctrl.rerender();
    await settle();
    await settle();

    const members = must(ctrl.membersGroup(), "members");
    expect(members.querySelectorAll('[data-thread-branch="polish-cur"] .cxh-handoff')).toHaveLength(1);
    // S8: review-cur's seat history follows it to its lifted row beside the other members.
    expect(members.querySelectorAll('[data-cxh-raised-seat="review-cur"] .cxh-handoff')).toHaveLength(1);
    expect(members.querySelectorAll('[data-thread-branch="base-cur"] > .hoverCard [data-cxh-seat-badge]')).toHaveLength(1);

    // Collapse then re-expand: everything cleans up on collapse and re-mounts cleanly on expand.
    ctrl.setExpanded(false);
    await settle();
    await settle();
    expect(ctrl.branchEl.querySelectorAll("[data-cxh-seat-badge]")).toHaveLength(0);
    expect(ctrl.branchEl.querySelectorAll(".cxh-handoff")).toHaveLength(0);

    ctrl.setExpanded(true);
    await settle();
    await settle();
    expect(members.querySelectorAll('[data-thread-branch="polish-cur"] .cxh-handoff')).toHaveLength(1);
    // S8: review-cur's seat history follows it to its lifted row beside the other members.
    expect(members.querySelectorAll('[data-cxh-raised-seat="review-cur"] .cxh-handoff')).toHaveLength(1);

    host.stop();
    expect(leftovers()).toEqual([]);
  });

  it("Rule 1 (safety) & row-key parsing: un-hides former seats if a 0.48-like shell expands into unknown DOM, and parses 0.48 group thread row keys without matching non-thread rows", async () => {
    expect(threadIdOfRowKey("recent-group:room-design:t-1")).toBe("t-1");
    expect(threadIdOfRowKey("group:room-design:t-2")).toBe("t-2");
    expect(threadIdOfRowKey("pinned-group:room-design:t-3")).toBe("t-3");
    expect(threadIdOfRowKey("recent-group:room-design")).toBeNull();
    expect(threadIdOfRowKey("group:room-design:member:seat-1")).toBeNull();
    expect(threadIdOfRowKey("group:room-design:more:seat-1")).toBeNull();
    expect(threadIdOfRowKey("group:room-design:delegated:t-1")).toBeNull();
    expect(threadIdOfRowKey("recent-group:room-design:overflow-children:t-1")).toBeNull();

    const page = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: false,
            members: [{ id: "polish-cur", title: "校对现行" }],
          },
        },
        { thread: { id: "polish-cur", group: DESIGN.name, groupId: DESIGN.id, title: "校对现行" } },
        { thread: { id: "polish-old", title: "校对旧会话" } },
      ],
    });

    fullWebApi(
      makeTree({
        "polish-cur": { title: "校对现行", updatedAtMs: 500 },
        "polish-old": { title: "校对旧会话", updatedAtMs: 300 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
          },
          formerMemberships: {
            "polish-old": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Collapsed 0.48 shell is recognized, so polish-old hides.
    expect(hidden(page.branchOf("polish-old"))).toBe(true);

    // Mutate the expanded container to simulate a future codexhost rendering unknown cards instead of [data-thread-branch].
    const ctrl = page.groupOf(`recent-group:${DESIGN.id}`);
    ctrl.row.setAttribute("aria-expanded", "true");
    const groupEl = must(ctrl.branchEl.querySelector<HTMLElement>(':scope > [role="group"]'), "group el");
    groupEl.removeAttribute("hidden");
    groupEl.replaceChildren(element('<div class="v49Card">校对现行</div>'));
    await settle();
    await settle();

    // Expanded structure is no longer recognized -> immediately un-hide polish-old and polish-cur!
    expect(hidden(page.branchOf("polish-old"))).toBe(false);
    expect(grouped(page.branchOf("polish-cur"))).toBe(false);
  });

  it("Placeholder row: shows a former seat missing from both page and watchTree at the end of 'N 个已转接会话', opens on click/Enter/Space, and upgrades once watchTree or page has it", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: true,
            members: [
              { id: "base-cur", title: "总控会话" },
              { id: "polish-cur", title: "Relay 1 · 校对" },
            ],
          },
        },
        { thread: { id: "polish-old-1", title: "校对第一轮", harnessId: "claude-code" } },
      ],
    });

    const host = fullWebApi(
      makeTree({
        "base-cur": { title: "总控会话", updatedAtMs: 500 },
        "polish-cur": { title: "Relay 1 · 校对", updatedAtMs: 600 },
        // Intentionally omit updatedAtMs on polish-old-1 to prove placeholders still sort LAST.
        "polish-old-1": { title: "校对第一轮", harnessId: "claude-code" },
        // Explicitly archived former seat must stay excluded (not become a placeholder).
        "polish-archived": { title: "已归档旧会话", archived: true, updatedAtMs: 200 },
        // polish-missing-tree and polish-missing-page are absent from both the page and watchTree.
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
          },
          formerMemberships: {
            // Listed in order: missing entries come AFTER polish-old-1 (higher historyOrder) yet must still sort LAST.
            "polish-old-1": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
            "polish-missing-tree": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
            "polish-archived": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const recentGroup = page.groupOf(`recent-group:${DESIGN.id}`);
    const polishBranch = must(
      recentGroup.branchEl.querySelector<HTMLElement>('[data-thread-branch="polish-cur"]'),
      "polish branch",
    );
    const foldBtn = must(
      polishBranch.querySelector<HTMLButtonElement>(".cxh-handoff-summary"),
      "polish handoff summary",
    );
    // 1 normal + 1 placeholder (archived excluded); no running/pending/unread counts from placeholder.
    expect(foldBtn.textContent).toBe("2 个已转接会话");
    expect(hidden(page.branchOf("polish-old-1"))).toBe(true);

    // Expand and verify ordering (normal first, placeholder last), text, generic icon, no time.
    foldBtn.click();
    await settle();
    const units = [...polishBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit")];
    expect(units).toHaveLength(2);
    const firstRow = must(units[0]?.querySelector<HTMLElement>("[data-cxh-row-key]"), "normal row");
    const placeholderRow = must(
      units[1]?.querySelector<HTMLElement>("[data-cxh-row-key]"),
      "placeholder row",
    );
    expect(firstRow.getAttribute("data-cxh-row-key")).toBe("recent:polish-old-1");
    expect(firstRow.hasAttribute("data-cxh-placeholder")).toBe(false);

    expect(placeholderRow.getAttribute("data-cxh-row-key")).toBe("handoff:polish-missing-tree");
    expect(placeholderRow.hasAttribute("data-cxh-placeholder")).toBe(true);
    expect(placeholderRow.querySelector("[data-session-title]")?.textContent).toBe(
      "一个旧会话（暂时拿不到标题）",
    );
    expect(placeholderRow.querySelector("[data-cxh-placeholder-icon] svg")).not.toBeNull();
    expect(placeholderRow.querySelector("[data-harness-id]")).toBeNull();
    expect(placeholderRow.querySelector("[data-cxh-time]")?.textContent?.trim() ?? "").toBe("");
    expect(placeholderRow.querySelector(".time")?.textContent?.trim() ?? "").toBe("");

    // Clicking, pressing Enter, and pressing Space on the placeholder row open the thread.
    placeholderRow.click();
    expect(host.openThread).toHaveBeenLastCalledWith("polish-missing-tree");

    placeholderRow.focus();
    placeholderRow.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(host.openThread).toHaveBeenCalledTimes(2);
    expect(host.openThread).toHaveBeenLastCalledWith("polish-missing-tree");

    placeholderRow.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    expect(host.openThread).toHaveBeenCalledTimes(3);
    expect(host.openThread).toHaveBeenLastCalledWith("polish-missing-tree");

    // Switching locale to English updates summary and placeholder text.
    document.documentElement.lang = "en";
    await settle();
    expect(polishBranch.querySelector(".cxh-handoff-summary")?.textContent).toBe(
      "Collapse handed-off sessions",
    );
    const enPlaceholder = must(
      polishBranch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:polish-missing-tree"]'),
      "en placeholder",
    );
    expect(enPlaceholder.querySelector("[data-session-title]")?.textContent).toBe(
      "An earlier session (title not available yet)",
    );
    document.documentElement.lang = "zh-CN";
    await settle();

    // Once watchTree delivers the missing session with a title and newer timestamp, it upgrades to a
    // normal drawn row and sorts ahead of the untimestamped polish-old-1.
    host.pushTree(
      makeTree({
        "base-cur": { title: "总控会话", updatedAtMs: 500 },
        "polish-cur": { title: "Relay 1 · 校对", updatedAtMs: 600 },
        "polish-old-1": { title: "校对第一轮", harnessId: "claude-code" },
        "polish-missing-tree": { title: "补回的旧会话", harnessId: "codex", updatedAtMs: 900 },
        "polish-archived": { title: "已归档旧会话", archived: true, updatedAtMs: 200 },
      }),
    );
    await settle();
    await settle();

    const upgradedUnits = [...polishBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit")];
    expect(upgradedUnits).toHaveLength(2);
    const upgradedFirst = must(
      upgradedUnits[0]?.querySelector<HTMLElement>("[data-cxh-row-key]"),
      "upgraded first row",
    );
    expect(upgradedFirst.getAttribute("data-cxh-row-key")).toBe("handoff:polish-missing-tree");
    expect(upgradedFirst.hasAttribute("data-cxh-placeholder")).toBe(false);
    expect(upgradedFirst.querySelector("[data-session-title]")?.textContent).toBe("补回的旧会话");
    expect(upgradedFirst.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe("codex");
    expect(upgradedFirst.querySelector("[data-cxh-time]")?.textContent?.trim()).not.toBe("");

    // A second former session missing from watchTree initially renders as a placeholder, then
    // upgrades to a mirrored copy as soon as its native row appears in Recent.
    host.pushGroups(
      makeGroups({
        groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
        memberships: {
          "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
          "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
        },
        formerMemberships: {
          "polish-old-1": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
          "polish-missing-tree": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
          "polish-late-row": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
        },
      }),
    );
    await settle();
    await settle();

    const withLatePlaceholder = [...polishBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit")];
    expect(withLatePlaceholder).toHaveLength(3);
    const latePlaceholderRow = must(
      withLatePlaceholder[2]?.querySelector<HTMLElement>("[data-cxh-row-key]"),
      "late placeholder row",
    );
    expect(latePlaceholderRow.getAttribute("data-cxh-row-key")).toBe("handoff:polish-late-row");
    expect(latePlaceholderRow.hasAttribute("data-cxh-placeholder")).toBe(true);

    // Now codexhost renders recent:polish-late-row on the page (still absent from watchTree).
    const lateBranch = buildSessionBranch048(
      { id: "polish-late-row", title: "后来出现的旧行", harnessId: "claude-code" },
      "recent",
      null,
      0,
      {},
    );
    page.recentList.append(lateBranch);
    await settle();
    await settle();

    expect(hidden(lateBranch)).toBe(true);
    const mirroredLate = must(
      polishBranch.querySelector<HTMLElement>('[data-cxh-row-key="recent:polish-late-row"]'),
      "mirrored late row",
    );
    expect(mirroredLate.hasAttribute("data-cxh-placeholder")).toBe(false);
    expect(mirroredLate.querySelector("[data-session-title]")?.textContent).toBe("后来出现的旧行");
  });

  it("Placeholder row: removed member missing from both page and watchTree shows as a placeholder in the group footer and opens on click/Enter/Space", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: true,
            members: [{ id: "base-cur", title: "总控会话" }],
          },
        },
      ],
    });

    const host = fullWebApi(
      makeTree({
        "base-cur": { title: "总控会话", updatedAtMs: 500 },
        "removed-known": { title: "已知移出成员", updatedAtMs: 300 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
            "removed-known": [{ roomId: DESIGN.id, memberId: "seat-a", displayName: "排版", status: "removed" }],
            "removed-unknown": [{ roomId: DESIGN.id, memberId: "seat-b", displayName: "配图", status: "removed" }],
          },
          formerMemberships: {},
        }),
      },
    );
    await settle();
    await settle();

    const recentGroup = page.groupOf(`recent-group:${DESIGN.id}`);
    const footerSummary = must(
      recentGroup.branchEl.querySelector<HTMLButtonElement>(".cxh-group-former-summary"),
      "footer summary",
    );
    expect(footerSummary.textContent).toBe("群里还有 2 个已转接会话");
    footerSummary.click();
    await settle();

    const footerRows = [...recentGroup.branchEl.querySelectorAll<HTMLElement>(".cxh-group-former-row")];
    expect(footerRows).toHaveLength(2);
    expect(footerRows[0]?.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key")).toBe(
      "handoff:removed-known",
    );
    const placeholderRow = must(
      footerRows[1]?.querySelector<HTMLElement>("[data-cxh-row-key]"),
      "footer placeholder",
    );
    expect(placeholderRow.getAttribute("data-cxh-row-key")).toBe("handoff:removed-unknown");
    expect(placeholderRow.hasAttribute("data-cxh-placeholder")).toBe(true);
    expect(placeholderRow.querySelector("[data-session-title]")?.textContent).toBe(
      "一个旧会话（暂时拿不到标题）",
    );
    expect(placeholderRow.querySelector("[data-cxh-placeholder-icon] svg")).not.toBeNull();

    placeholderRow.click();
    expect(host.openThread).toHaveBeenLastCalledWith("removed-unknown");
    placeholderRow.focus();
    placeholderRow.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(host.openThread).toHaveBeenCalledTimes(2);
    placeholderRow.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    expect(host.openThread).toHaveBeenCalledTimes(3);
  });
});

describe("S8 native seat projection", () => {
  const child = (id: string): ThreadSpec => ({ id, title: id });
  const seats = (ids: string[]) => makeGroups({
    groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
    memberships: Object.fromEntries(ids.map(id => [id, [
      { roomId: STAR.id, memberId: "seat-" + id, displayName: "Seat " + id, status: "active" },
    ]])),
    formerMemberships: { previous: [{ roomId: STAR.id, memberId: "seat-ember", displayName: "Seat ember" }] },
  });
  const raisedSeat = (el: Element, id: string) =>
    must(el.querySelector<HTMLElement>(`:scope > [data-cxh-raised-seat="${id}"]`), "raised " + id);
  const raised = (el: Element, id: string) =>
    must(el.querySelector<HTMLElement>(`:scope > [data-cxh-raised-seat="${id}"]`), "raised " + id);
  const ids = (el: Element) =>
    [...el.children].map(branch =>
      branch.getAttribute("data-cxh-raised-seat") ?? branch.getAttribute("data-thread-branch")).filter(Boolean);

  for (const prefix of ["recent-group", "group", "pinned-group"]) {
    it(`lists lifted seats in roster order in ${prefix} and switches from drawn rows to live mirrors`, async () => {
      const base = { ...child("atlas"), expanded: false, children: [child("ember"), child("pearl")] };
      const spec = { room: STAR, expanded: true, members: [base, child("dune")] };
      const page = sidebar048(prefix === "recent-group" ? { recent: [{ room: spec }] } :
        prefix === "group" ? { groupChats: [spec] } : { pinned: { groups: [spec] } });
      const ctrl = page.groupOf(prefix + ":" + STAR.id);
      const host = fullWebApi(makeTree({ atlas: {}, dune: {}, ember: {}, pearl: {}, previous: {} },
        {}, { ember: "atlas", pearl: "atlas" }), { groups: seats(["ember", "atlas", "pearl", "dune"]) });
      await settle();
      await settle();
      const group = must(ctrl.membersGroup(), "members");
      expect(ids(group)).toEqual(["ember", "atlas", "pearl", "dune"]);
      const copy = raised(group, "ember");
      const row = must(copy.querySelector<HTMLElement>("[data-cxh-row-key]"), "drawn seat");
      expect(row.getAttribute("data-thread-depth")).toBe("1");
      expect(row.querySelector("[data-cxh-seat-badge]")?.textContent).toBe("Seat ember");
      row.click();
      expect(host.openThread).toHaveBeenCalledWith("ember");
      expect(copy.querySelector("[data-handoff-fold]")?.textContent).toBe("1 个已转接会话");
      const baseRow = must(group.querySelector('[data-row-key$=":atlas"]'), "atlas");
      expect(baseRow.querySelector('[data-thread-summary]')?.hasAttribute(MARK + "grouped")).toBe(true);
      expect(baseRow.querySelector('[data-cxh-child-summary]')).toBeNull();
      expect(baseRow.querySelector("[data-thread-icon-toggle]")?.hasAttribute(MARK + "childless")).toBe(true);
      ctrl.setMemberExpanded("atlas", true);
      await settle();
      await settle();
      expect(grouped(must(group.querySelector('[data-thread-branch="atlas"] > [role="group"]'), "atlas children"))).toBe(true);
      for (const id of ["ember", "pearl"]) {
        const source = must(group.querySelector<HTMLElement>(`[data-thread-branch="atlas"] [data-thread-branch="${id}"]`), "original branch");
        expect(grouped(source)).toBe(true);
        const originalRow = must(source.querySelector<HTMLElement>("[data-row-key]"), "original seat");
        const click = vi.fn(), menu = vi.fn();
        originalRow.addEventListener("click", click);
        originalRow.addEventListener("contextmenu", menu);
        const mirror = must(raised(group, id).querySelector<HTMLElement>("[data-cxh-row-key]"), "mirrored seat");
        mirror.click();
        mirror.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        expect(click).toHaveBeenCalledTimes(1);
        expect(menu).toHaveBeenCalledTimes(1);
      }
      expect(host.openThread).toHaveBeenCalledTimes(1);
    });
  }

  it("subtracts whole moved subtrees from a delegator summary and delegates the replacement's keyboard toggle", async () => {
    const base = { ...child("atlas"), expanded: false, children: [child("ordinary"), child("ember"), child("pearl")] };
    const page = sidebar048({ recent: [{ room: { room: STAR, expanded: true, members: [base] } }] });
    const group = must(page.groupOf("recent-group:" + STAR.id).membersGroup(), "members");
    const summary = must(group.querySelector<HTMLElement>("button[data-thread-summary]"), "native summary");
    summary.textContent = "4 个子会话 · 2 运行中 · 1 待批准";
    fullWebApi(makeTree({ atlas: {}, ordinary: {status:"running"}, ember: {status:"waiting"},
      pearl: {}, leaf: {status:"running"} }, {}, { ordinary: "atlas", ember: "atlas", pearl: "atlas", leaf: "ember" }),
      { groups: seats(["atlas","ember","pearl"]) });
    await settle();
    const replacement = must(group.querySelector<HTMLElement>('[data-row-key$=":atlas"] [data-cxh-child-summary]'), "filtered summary");
    expect(replacement.textContent).toBe("1 个子会话 · 1 运行中");
    expect(grouped(summary)).toBe(true);
    const emberRow = must(raisedSeat(group, "ember").querySelector<HTMLElement>("[data-cxh-row-key]"), "ember");
    const emberSummary = must(emberRow.querySelector<HTMLElement>("[data-thread-summary]"), "ember summary");
    expect(emberSummary.textContent).toBe("1 个子会话 · 1 运行中");
    emberSummary.click();
    await settle();
    expect(raisedSeat(group, "ember").querySelector('[data-thread-branch="leaf"] [data-cxh-row-key]')).not.toBeNull();
    must(raisedSeat(group, "ember").querySelector<HTMLElement>("button[data-cxh-nested-toggle]"), "ember toggle").click();
    await settle();
    expect(raisedSeat(group, "ember").querySelector('[data-thread-branch="leaf"]')).toBeNull();
    replacement.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles:true, cancelable:true }));
    await settle();
    expect(group.querySelector('[data-row-key$=":atlas"]')?.getAttribute("aria-expanded")).toBe("true");
    expect(group.querySelector('[data-thread-branch="ordinary"]')?.hasAttribute(MARK + "grouped")).toBe(false);
  });

  it("hides nothing for nested seats when the expanded group's structure is unrecognized", async () => {
    const page = sidebar048({ recent: [{ room: { room: STAR, expanded: true, layout: "unknown-expanded",
      members: [{ ...child("atlas"), children: [child("ember")] }] } }] });
    fullWebApi(makeTree({ atlas: {}, ember: {} }, {}, { ember: "atlas" }), { groups: seats(["ember", "atlas"]) });
    await settle();
    await settle();
    const branch = page.groupOf("recent-group:" + STAR.id).branchEl;
    expect(branch.querySelector("[data-cxh-raised-seat]")).toBeNull();
    expect(branch.querySelector(`[${MARK}grouped], [${MARK}childless]`)).toBeNull();
  });

  it("counts only the children a delegator still shows when another seat's earlier Thread sits under it", async () => {
    const base = { ...child("atlas"), expanded: false, children: [child("ordinary"), child("cinder")] };
    const page = sidebar048({ recent: [{ room: { room: STAR, expanded: true, members: [base, child("dune")] } }] });
    const group = must(page.groupOf("recent-group:" + STAR.id).membersGroup(), "members");
    const summary = must(group.querySelector<HTMLElement>("button[data-thread-summary]"), "native summary");
    summary.textContent = "2 个子会话 · 1 运行中";
    fullWebApi(makeTree({ atlas: {}, dune: {}, ordinary: {}, cinder: { status: "running" } }, {},
      { ordinary: "atlas", cinder: "atlas" }), { groups: makeGroups({
        groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
        memberships: Object.fromEntries(["atlas", "dune"].map(id => [id, [
          { roomId: STAR.id, memberId: "seat-" + id, displayName: "Seat " + id, status: "active" }]])),
        formerMemberships: { cinder: [{ roomId: STAR.id, memberId: "seat-dune", displayName: "Seat dune" }] },
      }) });
    await settle();
    await settle();
    expect(group.querySelector("[data-cxh-raised-seat]")).toBeNull();
    expect(grouped(summary)).toBe(true);
    expect(group.querySelector('[data-row-key$=":atlas"] [data-cxh-child-summary]')?.textContent).toBe("1 个子会话");
  });

  it("leaves a native group without nested seats alone", async () => {
    const base = { ...child("atlas"), expanded: false, children: [child("ordinary")] };
    const page = sidebar048({ recent: [{ room: { room: STAR, expanded: true, members: [base] } }] });
    const group = must(page.groupOf("recent-group:" + STAR.id).membersGroup(), "members");
    fullWebApi(makeTree({atlas:{}, ordinary:{}}, {}, {ordinary:"atlas"}), {groups:seats(["atlas"])});
    await settle();
    expect(group.querySelector("[data-cxh-raised-seat]")).toBeNull();
    expect(grouped(must(group.querySelector("[data-thread-summary]"), "native summary"))).toBe(false);
  });
});

describe("copied former seats keep their child guides under their own row (F1)", () => {
  const guideIndentOf = (branch: Element) =>
    must(
      branch.querySelector<HTMLElement>(':scope > [role="group"][data-thread-guide]'),
      "copied guide container",
    ).style.getPropertyValue("--dsh-thread-guide-indent");

  it("a seat's handed-off fold: an old session copied with its two expanded children moves its guide with its row", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: true,
            members: [{ id: "polish-cur", title: "校对现行" }],
          },
        },
        {
          thread: {
            id: "polish-old",
            title: "校对旧座",
            children: [
              { id: "polish-old-kid-a", title: "旧座子会话甲" },
              { id: "polish-old-kid-b", title: "旧座子会话乙" },
            ],
          },
        },
      ],
    });
    fullWebApi(
      makeTree(
        {
          "polish-cur": { title: "校对现行", updatedAtMs: 900 },
          "polish-old": { title: "校对旧座", updatedAtMs: 500 },
          "polish-old-kid-a": { title: "旧座子会话甲", updatedAtMs: 400 },
          "polish-old-kid-b": { title: "旧座子会话乙", updatedAtMs: 300 },
        },
        {},
        { "polish-old-kid-a": "polish-old", "polish-old-kid-b": "polish-old" },
      ),
      {
        open: null,
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "polish-cur": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对", status: "active" }],
          },
          formerMemberships: {
            "polish-old": [{ roomId: DESIGN.id, memberId: "seat-polish", displayName: "校对" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const membersGroup = must(page.groupOf(`recent-group:${DESIGN.id}`).membersGroup(), "members group");
    const polishBranch = must(
      membersGroup.querySelector<HTMLElement>(':scope > [data-thread-branch="polish-cur"]'),
      "polish branch",
    );
    must(polishBranch.querySelector<HTMLButtonElement>(".cxh-handoff [data-handoff-fold]"), "fold").click();
    await settle();

    const copiedRow = must(
      polishBranch.querySelector<HTMLElement>('.cxh-handoff-unit [data-cxh-row-key="recent:polish-old"]'),
      "copied old row",
    );
    const rowIndent = copiedRow.style.getPropertyValue("--dsh-thread-indent");
    expect(rowIndent).toBe("24px");
    const copiedBranch = must(copiedRow.closest<HTMLElement>('[data-thread-branch="polish-old"]'), "copy");
    expect(guideIndentOf(copiedBranch)).toBe(rowIndent);
    expect(
      must(
        copiedBranch.querySelector<HTMLElement>('[data-cxh-row-key="recent:polish-old-kid-a"]'),
        "copied child",
      ).style.getPropertyValue("--dsh-thread-indent"),
    ).toBe("48px");
    // Web's own branch keeps its own guide.
    expect(guideIndentOf(page.branchOf("polish-old"))).toBe("0px");
  });

  it("the 0.48 thread-tree group footer: a removed member copied with its expanded children moves its guide with its row", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: DESIGN,
            expanded: true,
            members: [{ id: "base-cur", title: "总控会话" }],
          },
        },
        {
          thread: {
            id: "removed-old",
            title: "已移出旧会话",
            children: [
              { id: "removed-kid-a", title: "移出子会话甲" },
              { id: "removed-kid-b", title: "移出子会话乙" },
            ],
          },
        },
      ],
    });
    fullWebApi(
      makeTree(
        {
          "base-cur": { title: "总控会话", updatedAtMs: 900 },
          "removed-old": { title: "已移出旧会话", updatedAtMs: 500 },
          "removed-kid-a": { title: "移出子会话甲", updatedAtMs: 400 },
          "removed-kid-b": { title: "移出子会话乙", updatedAtMs: 300 },
        },
        {},
        { "removed-kid-a": "removed-old", "removed-kid-b": "removed-old" },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "base-cur": [{ roomId: DESIGN.id, memberId: "seat-base", displayName: "主笔", status: "active" }],
            "removed-old": [{ roomId: DESIGN.id, memberId: "seat-a", displayName: "排版", status: "removed" }],
          },
          formerMemberships: {},
        }),
      },
    );
    await settle();
    await settle();

    const recentGroup = page.groupOf(`recent-group:${DESIGN.id}`);
    must(
      recentGroup.branchEl.querySelector<HTMLButtonElement>(".cxh-group-former-summary"),
      "footer summary",
    ).click();
    await settle();

    const copiedRow = must(
      recentGroup.branchEl.querySelector<HTMLElement>(
        '.cxh-group-former-row [data-cxh-row-key="recent:removed-old"]',
      ),
      "copied footer row",
    );
    const rowIndent = copiedRow.style.getPropertyValue("--dsh-thread-indent");
    expect(rowIndent).toBe("24px");
    const copiedBranch = must(copiedRow.closest<HTMLElement>('[data-thread-branch="removed-old"]'), "copy");
    expect(guideIndentOf(copiedBranch)).toBe(rowIndent);
    expect(guideIndentOf(page.branchOf("removed-old"))).toBe("0px");
  });
});
