// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  threadGroupsSnapshotSchema,
  threadTreeSnapshotSchema,
  type ThreadGroupsSnapshot,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import { FOLD_GROUP_MEMBERS_SETTING } from "../src/web/group-web.js";
import { activate } from "../src/web/index.js";
import { afterFrames as settle } from "./after-frames.js";

const ID = "sidebar-thread-tree";
const MARK = `data-cx-ext-${ID}-`;
const MOUNT = "data-cx-web-ext-mount";
const WEB_PREFERENCES_KEY = "codexhost.web.preferences.v1:ui-workspace";
const GROUP_AVATARS_KEY = "codexhost.sidebar-thread-tree.web-group-avatars.v1";
const WEB_CSS_PATH = join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css");

const cleanups: Array<() => void> = [];

interface Room {
  id: string;
  name: string;
}

interface AvatarSpec {
  kind: "role" | "harness";
  src?: string;
  accent?: string;
  vector?: { viewBox: string; fill?: string; paths: ReadonlyArray<{ d: string; fill?: string }> };
}

interface ThreadSpec {
  id: string;
  title?: string;
  group?: string;
  groupId?: string;
  role?: string;
  roleAvatar?: boolean;
  roleAvatarSrc?: string;
  roleAccent?: string;
  harnessId?: string;
  status?: "ongoing" | "warning" | "done";
  current?: boolean;
  pinned?: boolean;
  expanded?: boolean;
  collapsed?: "summary" | "ring";
  children?: readonly ThreadSpec[];
}

interface Group048Spec {
  room: Room;
  expanded?: boolean;
  members?: readonly ThreadSpec[];
  avatars?: readonly AvatarSpec[];
  statusDot?: { state: "ongoing" | "warning" | "done"; title: string };
}

interface FolderSpec {
  key: string;
  name: string;
  kind?: "folder" | "section";
  threads: readonly ThreadSpec[];
}

const STUDIO: Room = { id: "room-studio", name: "编研组" };
const HARBOR: Room = { id: "room-harbor", name: "港湾组" };
const FOREST: Room = { id: "room-forest", name: "林间组" };

const OTTER_AVATARS: readonly AvatarSpec[] = [
  { kind: "role", src: "role-avatars/builtin/alpha-otter.webp?v=2", accent: "#8e8a84" },
  { kind: "role", src: "role-avatars/builtin/beta-otter.webp?v=2", accent: "#8a9aae" },
  { kind: "role", src: "role-avatars/builtin/gamma-otter.webp?v=2", accent: "#b48a8a" },
];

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
});

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  vi.restoreAllMocks();
  document.body.removeAttribute("data-codexhost-wallpaper");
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

function press(target: HTMLElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function renderAvatarStackHtml(avatars: readonly AvatarSpec[]): string {
  const list = avatars.length > 0 ? avatars : OTTER_AVATARS.slice(0, 2);
  const items = list
    .map((avatar, index) => {
      const z = list.length - index;
      const accentStyle = avatar.accent ? ` --group-accent: ${avatar.accent};` : "";
      if (avatar.kind === "role") {
        const ringStyle = avatar.accent ? `--role-avatar-ring: ${avatar.accent}; ` : "";
        return (
          `<span class="avatarItem" style="z-index: ${String(z)};${accentStyle}">` +
          `<span class="roleAvatar" aria-hidden="true" data-role-avatar="" style="${ringStyle}width: 18px; height: 18px;">` +
          `<img src="${avatar.src ?? ""}" alt="" width="18" height="18" draggable="false">` +
          `</span></span>`
        );
      }
      if (avatar.vector) {
        const paths = avatar.vector.paths
          .map(
            (p) =>
              `<path d="${p.d}"${p.fill ? ` fill="${p.fill}"` : ""}></path>`,
          )
          .join("");
        return (
          `<span class="avatarItem" style="z-index: ${String(z)};${accentStyle}">` +
          `<span class="harnessAvatar" style="width: 18px; height: 18px;${accentStyle}" aria-hidden="true">` +
          `<svg viewBox="${avatar.vector.viewBox}" width="11" height="11" aria-hidden="true"${
            avatar.vector.fill ? ` style="fill: ${avatar.vector.fill};"` : ""
          }>${paths}</svg>` +
          `</span></span>`
        );
      }
      return (
        `<span class="avatarItem" style="z-index: ${String(z)};${accentStyle}">` +
        `<span class="harnessAvatar" style="width: 18px; height: 18px;${accentStyle}" aria-hidden="true">` +
        `<img src="${avatar.src ?? ""}" width="11" height="11" alt="" aria-hidden="true" draggable="false">` +
        `</span></span>`
      );
    })
    .join("");
  return `<span aria-hidden="true" class="stack xs">${items}</span>`;
}

function buildSessionBranch(
  thread: ThreadSpec,
  rowKeyPrefix: string,
  parentId: string | null,
  depth: number,
  options: { hideTitlePrefix?: boolean } = {},
): HTMLElement {
  const title = thread.title ?? thread.role ?? `Thread ${thread.id}`;
  const hasRoleAvatar = thread.roleAvatar ?? Boolean(thread.role);
  const ringStyle = thread.roleAccent ? `--role-avatar-ring: ${thread.roleAccent}; ` : "";
  const icon = hasRoleAvatar
    ? `<span title="${thread.role ?? "角色"} · Codex" role="img" aria-label="${thread.role ?? "角色"} · Codex" data-role-avatar="" style="${ringStyle}width: 22px; height: 22px;"><img src="${thread.roleAvatarSrc ?? "role-avatars/builtin/member-role.webp?v=2"}" alt=""></span>`
    : `<span data-harness-id="${thread.harnessId ?? "claude-code"}" role="img" aria-label="Claude Code"><svg viewBox="0 0 16 16"><path d="M2 2h12v12H2z"></path></svg></span>`;
  const prefix =
    !options.hideTitlePrefix && thread.group
      ? `<span data-group-prefix=""${thread.groupId ? ` data-group-room-id="${thread.groupId}"` : ""} title="${thread.group}" class="prefix"><span class="prefixName">${thread.group}</span><span aria-hidden="true">/</span></span>`
      : "";
  const hasChildren = Boolean(thread.children?.length || thread.collapsed);
  const expanded = Boolean(hasChildren && thread.expanded === true && !thread.collapsed);
  const indentPx = Math.min(depth, 3) * 24;
  const rowKey = `${rowKeyPrefix}:${thread.id}`;
  const ringHtml =
    thread.collapsed === "ring"
      ? '<span class="ring" data-thread-ring="idle" aria-hidden="true"><svg></svg></span>'
      : "";
  const summaryHtml =
    thread.collapsed === "summary" || (hasChildren && !expanded && thread.collapsed !== "ring")
      ? `<button type="button" data-thread-summary="true" aria-expanded="false">${String(thread.children?.length ?? 1)} 个子会话</button>`
      : "";

  const slotHtml = hasChildren
    ? `<button type="button" class="slot identityButton" data-thread-icon-toggle="true" aria-expanded="${String(expanded)}"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div>${ringHtml}</button>`
    : `<span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div></span>`;

  const branch = element(`<div class="branch" data-thread-branch="${thread.id}">
    <span class="hoverCard">
      <div data-row-key="${rowKey}"${parentId ? ` data-thread-parent="${parentId}"` : ""} data-thread-depth="${String(depth)}" data-thread-pinned="${String(Boolean(thread.pinned))}" role="treeitem" aria-selected="${String(thread.current === true)}"${thread.current ? ' aria-current="page"' : ""} aria-level="${String(depth + 1)}"${hasChildren ? ` aria-expanded="${String(expanded)}"` : ""} tabindex="-1" style="--dsh-thread-indent: ${String(indentPx)}px;" class="sessionRow">
        <div class="sessionMain">${slotHtml}<span class="titleGroup">${prefix}<span data-session-title="true" class="title"><span class="titleText">${title}</span></span></span><span class="trailing"><span class="time"${thread.status ? ` data-session-status="${thread.status}"` : ""}>5分钟</span></span></div>${summaryHtml}
      </div>
    </span>
  </div>`);

  if (thread.children?.length) {
    const groupEl = document.createElement("div");
    groupEl.setAttribute("role", "group");
    groupEl.className = "children";
    if (expanded) {
      groupEl.setAttribute("data-thread-guide", "");
      for (const child of thread.children) {
        groupEl.append(buildSessionBranch(child, rowKeyPrefix, thread.id, depth + 1, options));
      }
    } else {
      groupEl.setAttribute("hidden", "");
    }
    branch.append(groupEl);
  }
  return branch;
}

function buildGroupRow048(
  prefix: "recent-group" | "group" | "pinned-group",
  spec: Group048Spec,
): HTMLElement {
  const { room } = spec;
  const rowKey = `${prefix}:${room.id}`;
  const expanded = Boolean(spec.expanded);
  const meta = spec.statusDot
    ? `<span class="metaCluster statusCluster" data-group-status="${spec.statusDot.state}" title="${spec.statusDot.title}" aria-label="${spec.statusDot.title}"><span data-state="${spec.statusDot.state}"></span></span>`
    : `<span class="metaCluster"><span class="memberCount">${prefix === "recent-group" ? "5分钟" : String(spec.members?.length ?? 2)}</span></span>`;
  return element(
    `<div role="treeitem" tabindex="-1" data-row-key="${rowKey}" data-group-room-id="${room.id}" aria-selected="false" aria-expanded="${String(expanded)}" class="groupRow">` +
      `<span class="avatarSlot">${renderAvatarStackHtml(spec.avatars ?? OTTER_AVATARS)}</span>` +
      `<span class="groupTitle" title="${room.name}">${room.name}</span>` +
      `<span class="trailing">` +
      `<button type="button" class="expandTrigger" data-group-expand="${room.id}" data-thread-icon-toggle="" tabindex="-1" aria-label="${expanded ? `收起「${room.name}」的成员` : `展开「${room.name}」的成员`}" aria-expanded="${String(expanded)}"><svg></svg></button>` +
      `<span class="trailingSlot">${meta}<button type="button" class="menuTrigger" aria-label="群聊「${room.name}」的更多操作" aria-expanded="false"><svg></svg></button></span>` +
      `</span></div>`,
  );
}

function sidebar048(options: {
  recent?: ReadonlyArray<{ thread: ThreadSpec } | { room: Group048Spec }>;
  groupChats?: readonly Group048Spec[];
  pinnedGroups?: readonly Group048Spec[];
  folders?: readonly FolderSpec[];
  activity?: readonly ThreadSpec[];
}) {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const openRoomCalls: string[] = [];
  const expandClicks: string[] = [];
  const groupControllers = new Map<
    string,
    {
      row: HTMLElement;
      branchEl: HTMLElement;
      setExpanded: (next: boolean) => void;
      isExpanded: () => boolean;
      setAvatars: (avatars: readonly AvatarSpec[]) => void;
    }
  >();
  const folderLists = new Map<string, HTMLElement>();
  let activityList: HTMLElement | null = null;

  const mountGroup = (
    prefix: "recent-group" | "group" | "pinned-group",
    spec: Group048Spec,
    wrapSlot: boolean,
  ): HTMLElement => {
    const rowKey = `${prefix}:${spec.room.id}`;
    let expanded = Boolean(spec.expanded);
    const row = buildGroupRow048(prefix, spec);
    row.addEventListener("click", () => {
      openRoomCalls.push(rowKey);
    });

    const branchEl = document.createElement("div");
    branchEl.className = "branch";
    branchEl.setAttribute("data-group-thread-branch", rowKey);
    if (wrapSlot) {
      const slot = element(
        '<div data-slot="sidebar.workspaces.groups.row" style="display: contents;"></div>',
      );
      slot.append(row);
      branchEl.append(slot);
    } else {
      branchEl.append(row);
    }

    const membersGroup = document.createElement("div");
    membersGroup.setAttribute("role", "group");
    membersGroup.className = "children";
    branchEl.append(membersGroup);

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
      const existingMounts = [...membersGroup.children].filter((c) => c.matches(`[${MOUNT}]`));
      if (expanded) {
        membersGroup.removeAttribute("hidden");
        membersGroup.setAttribute("data-thread-guide", "");
        const nodes = (spec.members ?? []).map((member) =>
          buildSessionBranch(member, rowKey, rowKey, 1, { hideTitlePrefix: true }),
        );
        membersGroup.replaceChildren(...nodes, ...existingMounts);
      } else {
        membersGroup.setAttribute("hidden", "");
        membersGroup.removeAttribute("data-thread-guide");
        membersGroup.replaceChildren(...existingMounts);
      }
    };

    const expandBtn = must(row.querySelector<HTMLButtonElement>("button[data-group-expand]"), "expand button");
    expandBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      expandClicks.push(rowKey);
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
      setAvatars(avatars: readonly AvatarSpec[]) {
        const slot = must(row.querySelector<HTMLElement>(".avatarSlot"), "avatar slot");
        slot.replaceChildren(element(renderAvatarStackHtml(avatars)));
      },
    });
    return branchEl;
  };

  if (options.activity) {
    const activityWrap = document.createElement("div");
    const toolbar = element('<div role="region" aria-label="活动"></div>');
    activityList = element('<div role="tree" aria-label="活动"></div>');
    for (const thread of options.activity) {
      activityList.append(buildSessionBranch(thread, "session", null, 0));
    }
    activityWrap.append(toolbar, activityList);
    region.append(activityWrap);
  }

  if (options.pinnedGroups?.length) {
    const pinnedSection = element('<div data-sidebar-pinned="true"><div role="group"></div></div>');
    const pinnedList = must(pinnedSection.querySelector<HTMLElement>('[role="group"]'), "pinned list");
    for (const group of options.pinnedGroups) {
      pinnedList.append(mountGroup("pinned-group", group, true));
    }
    region.append(pinnedSection);
  }

  if (options.groupChats?.length) {
    const section = element('<div class="groupChatsSection"><div role="group" class="rows"></div></div>');
    const list = must(section.querySelector<HTMLElement>('[role="group"]'), "group chats list");
    for (const group of options.groupChats) {
      list.append(mountGroup("group", group, false));
    }
    region.append(section);
  }

  if (options.recent) {
    const recentSection = element('<div class="recentSection"><div role="group" class="rows"></div></div>');
    const recentList = must(recentSection.querySelector<HTMLElement>('[role="group"]'), "recent list");
    for (const entry of options.recent) {
      if ("room" in entry) recentList.append(mountGroup("recent-group", entry.room, true));
      else recentList.append(buildSessionBranch(entry.thread, "recent", null, 0));
    }
    region.append(recentSection);
  }

  if (options.folders) {
    for (const folder of options.folders) {
      const attr =
        folder.kind === "section"
          ? `data-sidebar-custom-section="${folder.key}"`
          : `data-sidebar-group="${folder.key}"`;
      const wrapper = element(`<div ${attr}><div role="group" aria-label="${folder.name}"></div></div>`);
      const list = must(wrapper.querySelector<HTMLElement>('[role="group"]'), "folder list");
      for (const thread of folder.threads) {
        list.append(buildSessionBranch(thread, "session", null, 0));
      }
      folderLists.set(folder.key, list);
      region.append(wrapper);
    }
  }

  document.body.append(region);

  return {
    region,
    openRoomCalls,
    expandClicks,
    groupOf: (rowKey: string) => must(groupControllers.get(rowKey), `group ${rowKey}`),
    folderOf: (key: string) => must(folderLists.get(key), `folder ${key}`),
    activityList: () => must(activityList, "activity list"),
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
  parents: Record<string, string> = {},
): ThreadTreeSnapshot {
  return threadTreeSnapshotSchema.parse({
    revision: 1,
    parents,
    handoffs: {},
    nodes: Object.fromEntries(
      Object.entries(nodes).map(([id, info]) => [
        id,
        {
          harnessId: info.harnessId ?? "codex",
          ...(info.title !== undefined ? { title: info.title } : {}),
          status: info.status ?? "idle",
          archived: info.archived ?? false,
          ...(info.updatedAtMs !== undefined ? { updatedAtMs: info.updatedAtMs } : {}),
        },
      ]),
    ),
    truncated: false,
  });
}

function makeGroups(snapshot: ThreadGroupsSnapshot): ThreadGroupsSnapshot {
  return threadGroupsSnapshotSchema.parse(snapshot);
}

function startPlugin(
  initialTree: ThreadTreeSnapshot,
  options: {
    groups?: ThreadGroupsSnapshot;
    settings?: Record<string, unknown>;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const treeListeners = new Set<(tree: ThreadTreeSnapshot) => void>();
  const groupListeners = new Set<(groups: ThreadGroupsSnapshot) => void>();
  const storageListeners = new Set<(values: Record<string, unknown>) => void>();
  let values = { ...(options.settings ?? {}) };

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
        setTimeout(() => callback(initialTree), 0);
        return () => {
          treeListeners.delete(callback);
        };
      },
      ...(options.groups !== undefined
        ? {
            watchGroups(callback) {
              groupListeners.add(callback);
              const snap = options.groups!;
              setTimeout(() => callback(snap), 0);
              return () => {
                groupListeners.delete(callback);
              };
            },
          }
        : {}),
    },
    navigate: { openThread: vi.fn(async () => undefined) },
    harnesses: {
      describe: (id) =>
        id === "claude-code" ? { name: "Claude Code" } : id === "codex" ? { name: "Codex" } : undefined,
    },
  };
  Object.assign(api, {
    storage: {
      get: async () => ({ ...values }),
      onChange(listener: (next: Record<string, unknown>) => void) {
        storageListeners.add(listener);
        return () => {
          storageListeners.delete(listener);
        };
      },
    },
  });

  const stop = activate(api);
  const cleanup = () => {
    abort.abort();
    stop();
    for (const dispose of disposers.splice(0)) dispose();
  };
  cleanups.push(cleanup);

  return {
    stop: cleanup,
    emitTree(next: ThreadTreeSnapshot) {
      for (const listener of [...treeListeners]) listener(next);
    },
    emitGroups(next: ThreadGroupsSnapshot) {
      for (const listener of [...groupListeners]) listener(next);
    },
    saveSettings(next: Record<string, unknown>) {
      values = { ...values, ...next };
      for (const listener of [...storageListeners]) listener({ ...values });
    },
  };
}

describe("S6: collapsed native group summary line and remembered drawn group avatars", () => {
  it("shows summary line on collapsed 0.48 native group row in Detailed style, hides when expanded, Compact style, or foldGroupMembers off", async () => {
    const styleEl = document.createElement("style");
    styleEl.textContent = `.groupRow { display: flex; flex-wrap: nowrap; }\n${readFileSync(WEB_CSS_PATH, "utf8")}`;
    document.head.append(styleEl);

    const page = sidebar048({
      recent: [
        {
          room: {
            room: STUDIO,
            expanded: false,
            statusDot: { state: "ongoing", title: "1 工作中" },
            members: [
              { id: "m-1", title: "成员一", status: "ongoing" },
              { id: "m-2", title: "成员二" },
              { id: "m-3", title: "成员三" },
              { id: "m-4", title: "成员四" },
            ],
          },
        },
        { thread: { id: "m-1", group: STUDIO.name, groupId: STUDIO.id, title: "成员一", status: "ongoing" } },
        { thread: { id: "m-2", group: STUDIO.name, groupId: STUDIO.id, title: "成员二" } },
        { thread: { id: "m-3", group: STUDIO.name, groupId: STUDIO.id, title: "成员三" } },
        { thread: { id: "m-4", group: STUDIO.name, groupId: STUDIO.id, title: "成员四" } },
        { thread: { id: "plain-1", title: "普通父会话", collapsed: "summary" } },
      ],
    });

    const host = startPlugin(
      makeTree({
        "m-1": { title: "成员一", status: "running" },
        "m-2": { title: "成员二", status: "idle" },
        "m-3": { title: "成员三", status: "idle" },
        "m-4": { title: "成员四", status: "idle" },
        "m-removed": { title: "已移除", status: "running" },
      }),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "m-1": [{ roomId: STUDIO.id, memberId: "seat-1", displayName: "统筹", status: "active" }],
            "m-2": [{ roomId: STUDIO.id, memberId: "seat-2", displayName: "起草", status: "active" }],
            "m-3": [{ roomId: STUDIO.id, memberId: "seat-3", displayName: "审读", status: "active" }],
            "m-4": [{ roomId: STUDIO.id, memberId: "seat-4", displayName: "核查", status: "muted" }],
            "m-removed": [{ roomId: STUDIO.id, memberId: "seat-5", displayName: "旧座", status: "removed" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const groupCtrl = page.groupOf(`recent-group:${STUDIO.id}`);
    // Plugin still adds no arrow of its own.
    expect(groupCtrl.row.querySelector(".cxh-group-toggle")).toBeNull();
    // Collapsed + Detailed: member count excludes removed seats (4), and so does running: a removed
    // member's session no longer counts in the group's summary (codexhost 0.50), so only m-1 runs.
    const summary = must(groupCtrl.row.querySelector<HTMLButtonElement>(".cxh-group-summary"), "native group summary");
    expect(summary.textContent).toBe("4 个成员会话 · 1 运行中");
    expect(summary.getAttribute("aria-label")).toBe("展开 4 个成员会话");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(groupCtrl.row.lastElementChild).toBe(summary.closest(`[${MOUNT}]`));
    expect(getComputedStyle(groupCtrl.row).flexWrap).toBe("wrap");

    // English locale rewords cleanly with existing groupFoldLabels.
    document.documentElement.lang = "en";
    await settle();
    expect(summary.textContent).toBe("4 member sessions · 1 running");
    expect(summary.getAttribute("aria-label")).toBe("Expand 4 member sessions");
    document.documentElement.lang = "zh-CN";
    await settle();

    // Expanded: summary disappears and row returns to single-line layout.
    groupCtrl.setExpanded(true);
    await settle();
    expect(groupCtrl.row.querySelector(".cxh-group-summary")).toBeNull();
    expect(getComputedStyle(groupCtrl.row).flexWrap).toBe("nowrap");

    // Collapse back -> summary returns.
    groupCtrl.setExpanded(false);
    await settle();
    expect(groupCtrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("4 个成员会话 · 1 运行中");

    // Compact style ("简洁"): summary disappears.
    localStorage.setItem(WEB_PREFERENCES_KEY, JSON.stringify({ user: { threadTreeCollapseStyle: "ring" } }));
    const plainSummary = page.region.querySelector("[data-thread-summary]");
    plainSummary?.replaceWith(element('<span data-thread-ring="idle" aria-hidden="true"></span>'));
    await settle();
    expect(groupCtrl.row.querySelector(".cxh-group-summary")).toBeNull();

    // Switch back to Detailed style -> summary returns.
    localStorage.setItem(WEB_PREFERENCES_KEY, JSON.stringify({ user: { threadTreeCollapseStyle: "summary" } }));
    page.region.querySelector("[data-thread-ring]")?.replaceWith(
      element('<button type="button" data-thread-summary="true" aria-expanded="false">1 个子会话</button>'),
    );
    await settle();
    expect(groupCtrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("4 个成员会话 · 1 运行中");

    // Turning foldGroupMembers off removes the summary cleanly.
    host.saveSettings({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(groupCtrl.row.querySelector(".cxh-group-summary")).toBeNull();
    expect(groupCtrl.row.querySelector(`[${MOUNT}]`)).toBeNull();
  });

  it("counts running and waiting across seats and delegated descendant sessions matching deriveRoomActivity()", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: STUDIO,
            expanded: false,
            statusDot: { state: "ongoing", title: "1 工作中" },
            members: [
              { id: "seat-a", title: "主笔" },
              { id: "seat-b", title: "核查" },
              { id: "seat-c", title: "润色" },
            ],
          },
        },
        // All direct seat rows are idle on the page; only a delegated grandchild is running in watchTree.
        { thread: { id: "seat-a", group: STUDIO.name, groupId: STUDIO.id, title: "主笔" } },
        { thread: { id: "seat-b", group: STUDIO.name, groupId: STUDIO.id, title: "核查" } },
        { thread: { id: "seat-c", group: STUDIO.name, groupId: STUDIO.id, title: "润色" } },
      ],
    });

    const host = startPlugin(
      makeTree(
        {
          "seat-a": { title: "主笔", status: "idle" },
          "seat-b": { title: "核查", status: "idle" },
          "seat-c": { title: "润色", status: "running" }, // muted seat itself must NOT be counted
          "del-1": { title: "委派任务", status: "idle" },
          "del-2": { title: "二级委派", status: "running" },
        },
        {
          // seat-b was delegated by seat-a (nested seat); must not be double-counted.
          "seat-b": "seat-a",
          "del-1": "seat-a",
          "del-2": "del-1",
        },
      ),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "seat-a": [{ roomId: STUDIO.id, memberId: "m-a", displayName: "主笔", status: "active" }],
            "seat-b": [{ roomId: STUDIO.id, memberId: "m-b", displayName: "核查", status: "active" }],
            "seat-c": [{ roomId: STUDIO.id, memberId: "m-c", displayName: "润色", status: "muted" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const row = page.groupOf(`recent-group:${STUDIO.id}`).row;
    expect(row.querySelector(".cxh-group-summary")?.textContent).toBe("3 个成员会话 · 1 运行中");

    // Seat waiting + delegated child running (and nested seat-b running must be counted once, not twice).
    const seatATime = must(
      page.region.querySelector('[data-row-key="recent:seat-a"] .time'),
      "seat-a time",
    );
    seatATime.setAttribute("data-session-status", "warning");
    const seatBTime = must(
      page.region.querySelector('[data-row-key="recent:seat-b"] .time'),
      "seat-b time",
    );
    seatBTime.setAttribute("data-session-status", "ongoing");
    host.emitTree(
      makeTree(
        {
          "seat-a": { title: "主笔", status: "waiting" },
          "seat-b": { title: "核查", status: "running" },
          "seat-c": { title: "润色", status: "running" },
          "del-1": { title: "委派任务", status: "waiting" },
          "del-2": { title: "二级委派", status: "running" },
          "del-muted-child": { title: "静音成员委派", status: "running" },
        },
        {
          "seat-b": "seat-a",
          "del-1": "seat-a",
          "del-2": "del-1",
          "del-muted-child": "seat-c",
        },
      ),
    );
    await settle();
    // Active seats: seat-a (waiting), seat-b (running, counted once), seat-c (muted -> ignored).
    // Delegated: del-1 (waiting), del-2 (running), del-muted-child (running).
    // Total: 3 seats, 3 running, 2 waiting.
    expect(row.querySelector(".cxh-group-summary")?.textContent).toBe(
      "3 个成员会话 · 3 运行中 · 2 待处理",
    );

    // When all activity clears, omit zero segments.
    seatATime.removeAttribute("data-session-status");
    seatBTime.removeAttribute("data-session-status");
    host.emitTree(
      makeTree(
        {
          "seat-a": { title: "主笔", status: "idle" },
          "seat-b": { title: "核查", status: "idle" },
          "seat-c": { title: "润色", status: "idle" },
        },
        { "seat-b": "seat-a" },
      ),
    );
    await settle();
    expect(row.querySelector(".cxh-group-summary")?.textContent).toBe("3 个成员会话");
  });

  it("toggles [data-group-expand] on summary click, Enter, and Space without opening the group chat", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: STUDIO,
            expanded: false,
            members: [
              { id: "m-1", title: "成员一", status: "ongoing" },
              { id: "m-2", title: "成员二" },
            ],
          },
        },
        { thread: { id: "m-1", group: STUDIO.name, groupId: STUDIO.id, title: "成员一", status: "ongoing" } },
        { thread: { id: "m-2", group: STUDIO.name, groupId: STUDIO.id, title: "成员二" } },
      ],
    });

    startPlugin(
      makeTree({
        "m-1": { title: "成员一", status: "running" },
        "m-2": { title: "成员二", status: "idle" },
      }),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "m-1": [{ roomId: STUDIO.id, memberId: "seat-1", displayName: "统筹", status: "active" }],
            "m-2": [{ roomId: STUDIO.id, memberId: "seat-2", displayName: "起草", status: "active" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const rowKey = `recent-group:${STUDIO.id}`;
    const ctrl = page.groupOf(rowKey);

    // Click on summary's activity span -> expands via [data-group-expand], does not open room.
    const summary = must(ctrl.row.querySelector<HTMLButtonElement>(".cxh-group-summary"), "summary");
    must(summary.querySelector<HTMLElement>('[data-cxh-activity="running"]'), "running span").click();
    await settle();
    expect(ctrl.isExpanded()).toBe(true);
    expect(page.expandClicks).toEqual([rowKey]);
    expect(page.openRoomCalls).toEqual([]);

    // Collapse back, press Enter on focused summary -> expands without opening room.
    ctrl.setExpanded(false);
    await settle();
    const summaryForEnter = must(ctrl.row.querySelector<HTMLButtonElement>(".cxh-group-summary"), "summary");
    summaryForEnter.focus();
    expect(press(summaryForEnter, "Enter").defaultPrevented).toBe(true);
    await settle();
    expect(ctrl.isExpanded()).toBe(true);
    expect(page.expandClicks).toEqual([rowKey, rowKey]);
    expect(page.openRoomCalls).toEqual([]);

    // Collapse back, press Space on focused summary -> expands without opening room.
    ctrl.setExpanded(false);
    await settle();
    const summaryForSpace = must(ctrl.row.querySelector<HTMLButtonElement>(".cxh-group-summary"), "summary");
    summaryForSpace.focus();
    expect(press(summaryForSpace, " ").defaultPrevented).toBe(true);
    await settle();
    expect(ctrl.isExpanded()).toBe(true);
    expect(page.expandClicks).toEqual([rowKey, rowKey, rowKey]);
    expect(page.openRoomCalls).toEqual([]);

    // Clicking the group title still opens the group chat.
    must(ctrl.row.querySelector<HTMLElement>(".groupTitle"), "group title").click();
    expect(page.openRoomCalls).toEqual([rowKey]);
  });

  it("shows summary in Recent, Group chats and Pinned, while folder copies keep exactly one summary and plugin-drawn rows stay unchanged", async () => {
    const page = sidebar048({
      pinnedGroups: [
        {
          room: STUDIO,
          expanded: false,
          members: [
            { id: "m-1", title: "成员一", status: "ongoing" },
            { id: "m-2", title: "成员二" },
          ],
        },
      ],
      groupChats: [
        {
          room: STUDIO,
          expanded: false,
          members: [
            { id: "m-1", title: "成员一", status: "ongoing" },
            { id: "m-2", title: "成员二" },
          ],
        },
      ],
      recent: [
        {
          room: {
            room: STUDIO,
            expanded: false,
            members: [
              { id: "m-1", title: "成员一", status: "ongoing" },
              { id: "m-2", title: "成员二" },
            ],
          },
        },
        { thread: { id: "m-1", group: STUDIO.name, groupId: STUDIO.id, title: "成员一", status: "ongoing" } },
        { thread: { id: "m-2", group: STUDIO.name, groupId: STUDIO.id, title: "成员二" } },
      ],
      folders: [
        {
          key: "folder-demo",
          name: "示例项目",
          threads: [
            { id: "m-1", group: STUDIO.name, groupId: STUDIO.id, title: "成员一", status: "ongoing" },
          ],
        },
        {
          key: "section-demo",
          name: "自定义分区",
          kind: "section",
          threads: [
            { id: "h-1", group: HARBOR.name, groupId: HARBOR.id, title: "港湾成员", status: "ongoing" },
          ],
        },
      ],
    });

    startPlugin(
      makeTree({
        "m-1": { title: "成员一", status: "running" },
        "m-2": { title: "成员二", status: "idle" },
        "h-1": { title: "港湾成员", status: "running" },
      }),
      {
        groups: makeGroups({
          groups: {
            [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name },
            [HARBOR.id]: { roomId: HARBOR.id, title: HARBOR.name },
          },
          memberships: {
            "m-1": [{ roomId: STUDIO.id, memberId: "seat-1", displayName: "统筹", status: "active" }],
            "m-2": [{ roomId: STUDIO.id, memberId: "seat-2", displayName: "起草", status: "active" }],
            "h-1": [{ roomId: HARBOR.id, memberId: "seat-h1", displayName: "领航", status: "active" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // All three native placements show the native summary independently.
    const recentCtrl = page.groupOf(`recent-group:${STUDIO.id}`);
    const sectionCtrl = page.groupOf(`group:${STUDIO.id}`);
    const pinnedCtrl = page.groupOf(`pinned-group:${STUDIO.id}`);
    expect(recentCtrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话 · 1 运行中");
    expect(sectionCtrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话 · 1 运行中");
    expect(pinnedCtrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话 · 1 运行中");

    // Expanding only Recent removes Recent's summary while Group chats and Pinned keep theirs.
    recentCtrl.setExpanded(true);
    await settle();
    expect(recentCtrl.row.querySelector(".cxh-group-summary")).toBeNull();
    expect(sectionCtrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话 · 1 运行中");
    expect(pinnedCtrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话 · 1 运行中");

    // Collapse Recent back so the copied folder row clones a native row that HAS a native summary!
    recentCtrl.setExpanded(false);
    await settle();

    // Folder copied row must NOT duplicate the native summary: exactly ONE summary counting folder's 1 member.
    const folderList = page.folderOf("folder-demo");
    const copiedRow = must(
      folderList.querySelector<HTMLElement>("[data-cxh-group-row]"),
      "copied folder group row",
    );
    expect(copiedRow.hasAttribute("data-cxh-group-drawn")).toBe(false);
    expect(copiedRow.querySelectorAll(".cxh-group-summary")).toHaveLength(1);
    expect(copiedRow.querySelectorAll(".cxh-group-summary-mount")).toHaveLength(1);
    expect(copiedRow.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话 · 1 运行中");

    // Expanding the folder copy removes its summary cleanly (no leftover native summary inside the copy!).
    must(copiedRow.querySelector<HTMLButtonElement>(".cxh-group-summary"), "folder summary").click();
    await settle();
    expect(copiedRow.querySelectorAll(".cxh-group-summary")).toHaveLength(0);

    // Custom section plugin-drawn row (HARBOR has no native row) keeps its single summary unchanged.
    const sectionList = page.folderOf("section-demo");
    const drawnRow = must(
      sectionList.querySelector<HTMLElement>("[data-cxh-group-drawn]"),
      "drawn custom section row",
    );
    expect(drawnRow.querySelectorAll(".cxh-group-summary")).toHaveLength(1);
    expect(drawnRow.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话 · 1 运行中");
  });

  it("remembers native group avatar stacks in localStorage, reuses them in Activity view and after reload, falls back for unseen groups and on image error", async () => {
    // Phase 1: Normal view renders codexhost's native group row with 3 otter Role avatars.
    const normalPage = sidebar048({
      recent: [
        {
          room: {
            room: STUDIO,
            expanded: false,
            avatars: OTTER_AVATARS,
            members: [
              { id: "m-1", title: "底座", harnessId: "claude-code" },
              { id: "m-2", title: "润色", role: "润色" },
            ],
          },
        },
        {
          room: {
            room: HARBOR,
            expanded: false,
            avatars: [
              { kind: "role", src: "role-avatars/builtin/harbor-lead.webp?v=2", accent: "#6d8fb3" },
              { kind: "harness", src: "harness-icons/codex.svg", accent: "#7d95b5" },
            ],
            members: [{ id: "h-1", title: "港湾一", harnessId: "claude-code" }],
          },
        },
      ],
    });

    const host1 = startPlugin(makeTree({ "m-1": { status: "running" }, "h-1": { status: "running" } }), {
      groups: makeGroups({
        groups: {
          [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name },
          [HARBOR.id]: { roomId: HARBOR.id, title: HARBOR.name },
        },
        memberships: {
          "m-1": [{ roomId: STUDIO.id, memberId: "seat-1", displayName: "主笔", status: "active" }],
          "m-2": [{ roomId: STUDIO.id, memberId: "seat-2", displayName: "润色", status: "active" }],
          "h-1": [{ roomId: HARBOR.id, memberId: "seat-h1", displayName: "领航", status: "active" }],
        },
      }),
    });
    await settle();
    await settle();

    // Verify localStorage holds structured data only (no HTML), with exact order, src, accent, kind.
    const rawSaved = must(localStorage.getItem(GROUP_AVATARS_KEY), "saved group avatars");
    expect(rawSaved).not.toMatch(/<[a-z!/]/iu);
    const parsed = JSON.parse(rawSaved) as Record<
      string,
      { items: Array<{ kind: string; src?: string; accent?: string }>; seenAt: number }
    >;
    expect(parsed[STUDIO.id]?.items).toEqual([
      { kind: "role", src: "role-avatars/builtin/alpha-otter.webp?v=2", accent: "#8e8a84" },
      { kind: "role", src: "role-avatars/builtin/beta-otter.webp?v=2", accent: "#8a9aae" },
      { kind: "role", src: "role-avatars/builtin/gamma-otter.webp?v=2", accent: "#b48a8a" },
    ]);
    expect(parsed[HARBOR.id]?.items).toEqual([
      { kind: "role", src: "role-avatars/builtin/harbor-lead.webp?v=2", accent: "#6d8fb3" },
      { kind: "harness", src: "harness-icons/codex.svg", accent: "#7d95b5" },
    ]);

    // Updating the native group row's avatar stack updates the stored record.
    const updatedOtters: readonly AvatarSpec[] = [
      OTTER_AVATARS[2]!,
      OTTER_AVATARS[0]!,
      OTTER_AVATARS[1]!,
    ];
    normalPage.groupOf(`recent-group:${STUDIO.id}`).setAvatars(updatedOtters);
    await settle();
    const afterUpdate = JSON.parse(must(localStorage.getItem(GROUP_AVATARS_KEY), "updated avatars")) as typeof parsed;
    expect(afterUpdate[STUDIO.id]?.items.map((item) => item.src)).toEqual(
      updatedOtters.map((item) => item.src),
    );
    // Restore original order before switching to Activity view.
    normalPage.groupOf(`recent-group:${STUDIO.id}`).setAvatars(OTTER_AVATARS);
    await settle();

    // Phase 2: Switch to Activity view (no native group rows on page).
    // STUDIO has only 1 active plain-harness member (claude-code, no Role avatar) listed in Activity view.
    // FOREST was never seen on a native group row -> must fall back to its member row icon.
    const activityWrap = document.createElement("div");
    activityWrap.append(
      element('<div role="region" aria-label="活动"></div>'),
      (() => {
        const list = element('<div role="tree" aria-label="活动"></div>');
        list.append(
          buildSessionBranch(
            {
              id: "m-1",
              group: STUDIO.name,
              groupId: STUDIO.id,
              title: "底座",
              harnessId: "claude-code",
              status: "ongoing",
            },
            "session",
            null,
            0,
          ),
          buildSessionBranch(
            {
              id: "h-1",
              group: HARBOR.name,
              groupId: HARBOR.id,
              title: "港湾一",
              harnessId: "claude-code",
              status: "ongoing",
            },
            "session",
            null,
            0,
          ),
          buildSessionBranch(
            {
              id: "f-1",
              group: FOREST.name,
              groupId: FOREST.id,
              title: "林间一",
              harnessId: "claude-code",
              status: "ongoing",
            },
            "session",
            null,
            0,
          ),
        );
        return list;
      })(),
    );
    normalPage.region.replaceChildren(activityWrap);
    await settle();
    await settle();

    const studioDrawn = must(
      normalPage.region.querySelector<HTMLElement>(`[data-cxh-group-drawn][data-group-room-id="${STUDIO.id}"]`),
      "STUDIO drawn row in Activity view",
    );
    const studioAvatarItems = [...studioDrawn.querySelectorAll<HTMLElement>(".cxh-group-drawn-avatar")];
    expect(studioAvatarItems).toHaveLength(3);
    expect(studioDrawn.querySelector(".cxh-group-drawn-harness")).toBeNull();
    expect(studioAvatarItems.map((el) => el.querySelector("img")?.getAttribute("src"))).toEqual(
      OTTER_AVATARS.map((item) => item.src),
    );
    expect(studioAvatarItems.map((el) => el.style.getPropertyValue("--group-accent").trim())).toEqual(
      OTTER_AVATARS.map((item) => item.accent),
    );
    // Activity view summary numbers stay unchanged: counts only Activity view's listed member (1).
    expect(studioDrawn.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话 · 1 运行中");

    // Mixed role + harness remembered record renders both kinds with their accents and src.
    const harborDrawn = must(
      normalPage.region.querySelector<HTMLElement>(`[data-cxh-group-drawn][data-group-room-id="${HARBOR.id}"]`),
      "HARBOR drawn row",
    );
    const harborItems = [...harborDrawn.querySelectorAll<HTMLElement>(".cxh-group-drawn-avatar")];
    expect(harborItems).toHaveLength(2);
    expect(harborItems[0]?.querySelector("[data-role-avatar] img")?.getAttribute("src")).toBe(
      "role-avatars/builtin/harbor-lead.webp?v=2",
    );
    expect(harborItems[1]?.querySelector(".cxh-group-drawn-harness img")?.getAttribute("src")).toBe(
      "harness-icons/codex.svg",
    );
    expect(harborItems[1]?.style.getPropertyValue("--group-accent").trim()).toBe("#7d95b5");

    // Never-seen group (FOREST) falls back to member row's Agent icon as before.
    const forestDrawn = must(
      normalPage.region.querySelector<HTMLElement>(`[data-cxh-group-drawn][data-group-room-id="${FOREST.id}"]`),
      "FOREST drawn row",
    );
    expect(forestDrawn.querySelectorAll(".cxh-group-drawn-avatar")).toHaveLength(1);
    expect(forestDrawn.querySelector('.cxh-group-drawn-harness [data-harness-id="claude-code"]')).not.toBeNull();

    // Phase 3: Simulate full page reload (stop extension, rebuild Activity view DOM from scratch, restart).
    host1.stop();
    document.body.replaceChildren();
    const reloadedPage = sidebar048({
      activity: [
        {
          id: "m-1",
          group: STUDIO.name,
          groupId: STUDIO.id,
          title: "底座",
          harnessId: "claude-code",
          status: "ongoing",
        },
      ],
    });
    startPlugin(makeTree({ "m-1": { status: "running" } }));
    await settle();
    await settle();

    const reloadedDrawn = must(
      reloadedPage.activityList().querySelector<HTMLElement>(
        `[data-cxh-group-drawn][data-group-room-id="${STUDIO.id}"]`,
      ),
      "reloaded STUDIO drawn row",
    );
    const reloadedImgs = [...reloadedDrawn.querySelectorAll<HTMLImageElement>(".cxh-group-drawn-avatar img")];
    expect(reloadedImgs.map((img) => img.getAttribute("src"))).toEqual(
      OTTER_AVATARS.map((item) => item.src),
    );
    expect(reloadedDrawn.querySelector(".cxh-group-drawn-harness")).toBeNull();

    // Phase 4: Image load error on any reconstructed image falls back to member row's avatars!
    must(reloadedImgs[1], "second remembered image").dispatchEvent(new Event("error"));
    await settle();
    const fallbackDrawn = must(
      reloadedPage.activityList().querySelector<HTMLElement>(
        `[data-cxh-group-drawn][data-group-room-id="${STUDIO.id}"]`,
      ),
      "fallback STUDIO drawn row",
    );
    expect(fallbackDrawn.querySelectorAll(".cxh-group-drawn-avatar")).toHaveLength(1);
    expect(
      fallbackDrawn.querySelector('.cxh-group-drawn-harness [data-harness-id="claude-code"]'),
    ).not.toBeNull();
  });

  it("evicts the oldest group avatar record beyond 50 groups and ignores corrupted/unsafe storage values", async () => {
    // Pre-seed 50 groups with ascending timestamps 1..50, plus check unsafe values are ignored.
    const seed: Record<
      string,
      { items: Array<{ kind: "role"; src: string; accent: string }>; seenAt: number }
    > = {};
    for (let i = 1; i <= 50; i += 1) {
      seed[`room-${String(i)}`] = {
        items: [{ kind: "role", src: `role-avatars/builtin/otter-${String(i)}.webp`, accent: "#888888" }],
        seenAt: i * 1000,
      };
    }
    localStorage.setItem(GROUP_AVATARS_KEY, JSON.stringify(seed));

    sidebar048({
      groupChats: [
        {
          room: { id: "room-51", name: "第五十一组" },
          expanded: false,
          avatars: [{ kind: "role", src: "role-avatars/builtin/otter-51.webp", accent: "#999999" }],
        },
      ],
    });
    const host = startPlugin(makeTree({}));
    await settle();
    await settle();

    const stored = JSON.parse(must(localStorage.getItem(GROUP_AVATARS_KEY), "capped storage")) as Record<
      string,
      unknown
    >;
    expect(Object.keys(stored)).toHaveLength(50);
    expect(Object.hasOwn(stored, "room-1")).toBe(false);
    expect(Object.hasOwn(stored, "room-2")).toBe(true);
    expect(Object.hasOwn(stored, "room-51")).toBe(true);
    host.stop();
    document.body.replaceChildren();

    // Unsafe javascript: URL in localStorage must be ignored and fall back to member row avatars.
    localStorage.setItem(
      GROUP_AVATARS_KEY,
      JSON.stringify({
        [STUDIO.id]: {
          items: [{ kind: "role", src: "javascript:alert(1)", accent: "#123456" }],
          seenAt: 999999,
        },
      }),
    );
    const unsafePage = sidebar048({
      activity: [
        {
          id: "m-1",
          group: STUDIO.name,
          groupId: STUDIO.id,
          title: "底座",
          harnessId: "claude-code",
          status: "ongoing",
        },
      ],
    });
    startPlugin(makeTree({ "m-1": { status: "running" } }));
    await settle();
    await settle();
    const drawn = must(
      unsafePage.activityList().querySelector<HTMLElement>("[data-cxh-group-drawn]"),
      "drawn row with unsafe storage",
    );
    expect(drawn.querySelector('img[src^="javascript:"]')).toBeNull();
    expect(drawn.querySelector('.cxh-group-drawn-harness [data-harness-id="claude-code"]')).not.toBeNull();
  });

  it("remembers vector SVG harness icons without storing HTML and uses remembered avatars in collapsed project folders", async () => {
    const vectorAvatars: readonly AvatarSpec[] = [
      { kind: "role", src: "role-avatars/builtin/alpha-otter.webp?v=2", accent: "#8e8a84" },
      {
        kind: "harness",
        accent: "#7d95b5",
        vector: {
          viewBox: "0 0 16 16",
          fill: "#d97757",
          paths: [{ d: "M3 3h10v10H3z" }],
        },
      },
    ];
    sidebar048({
      pinnedGroups: [{ room: STUDIO, expanded: false, avatars: vectorAvatars }],
    });
    const host1 = startPlugin(makeTree({}));
    await settle();
    await settle();

    const raw = must(localStorage.getItem(GROUP_AVATARS_KEY), "saved vector avatars");
    expect(raw).not.toMatch(/<[a-z!/]/iu);
    host1.stop();
    document.body.replaceChildren();

    // Project folder with no native group rows on page (Recent/Group chats/Pinned collapsed).
    const folderPage = sidebar048({
      folders: [
        {
          key: "proj-alpha",
          name: "示例项目",
          threads: [
            {
              id: "m-1",
              group: STUDIO.name,
              groupId: STUDIO.id,
              title: "底座",
              harnessId: "claude-code",
            },
          ],
        },
      ],
    });
    startPlugin(makeTree({ "m-1": { status: "idle" } }));
    await settle();
    await settle();

    const drawn = must(
      folderPage.folderOf("proj-alpha").querySelector<HTMLElement>("[data-cxh-group-drawn]"),
      "folder drawn row",
    );
    const items = [...drawn.querySelectorAll<HTMLElement>(".cxh-group-drawn-avatar")];
    expect(items).toHaveLength(2);
    expect(items[0]?.querySelector("[data-role-avatar] img")?.getAttribute("src")).toBe(
      "role-avatars/builtin/alpha-otter.webp?v=2",
    );
    const vecPath = must(
      items[1]?.querySelector<SVGPathElement>(".cxh-group-drawn-harness svg path"),
      "reconstructed vector path",
    );
    expect(vecPath.getAttribute("d")).toBe("M3 3h10v10H3z");
    expect(items[1]?.style.getPropertyValue("--group-accent").trim()).toBe("#7d95b5");
  });
});
