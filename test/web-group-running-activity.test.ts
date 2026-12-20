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
import { FOLD_GROUP_MEMBERS_SETTING, GROUP_FOLDS_KEY } from "../src/web/group-web.js";
import { WEB_HANDOFF_FOLDS_KEY } from "../src/web/handoff-web.js";
import { activate } from "../src/web/index.js";
import { THREAD_LINKS_EVENT, type ThreadLinksV1 } from "../src/thread-links.js";
import { afterFrames as settle } from "./after-frames.js";

const ID = "sidebar-thread-tree";
const MARK = `data-cx-ext-${ID}-`;
const MOUNT = "data-cx-web-ext-mount";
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
  /** The Role label codexhost 0.50 keeps in a collapsed parent's summary line. */
  summaryRole?: string;
  /** The Role label codexhost 0.51 keeps before the title, collapsed or not (0.49 did the same). */
  titleRole?: string;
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

interface Group047Spec {
  room: Room;
  expanded?: boolean;
  members?: ReadonlyArray<{ memberId: string; displayName: string; threadId: string }>;
  statusDot?: { state: "ongoing" | "warning" | "done"; title: string };
}

interface FolderSpec {
  key: string;
  name: string;
  threads: readonly ThreadSpec[];
}

const STUDIO: Room = { id: "room-studio", name: "编研组" };
const HARBOR: Room = { id: "room-harbor", name: "青岚组" };

const STUDIO_AVATARS: readonly AvatarSpec[] = [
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

function renderAvatarStackHtml(avatars: readonly AvatarSpec[]): string {
  const list = avatars.length > 0 ? avatars : STUDIO_AVATARS.slice(0, 2);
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
    : `<span data-harness-id="${thread.harnessId ?? "codex"}" role="img" aria-label="Codex"><svg viewBox="0 0 16 16"><path d="M2 2h12v12H2z"></path></svg></span>`;
  const prefix =
    !options.hideTitlePrefix && thread.group
      ? `<span data-group-prefix=""${thread.groupId ? ` data-group-room-id="${thread.groupId}"` : ""} title="${thread.group}" class="prefix"><span class="prefixName">${thread.group}</span><span aria-hidden="true">/</span></span>`
      : "";
  const hasChildren = Boolean(thread.children?.length || thread.collapsed);
  const expanded = Boolean(hasChildren && thread.expanded === true && !thread.collapsed);
  const indentPx = Math.min(depth, 3) * 24;
  const rowKey = `${rowKeyPrefix}:${thread.id}`;
  const summaryHtml =
    thread.collapsed === "summary" || (hasChildren && !expanded && thread.collapsed !== "ring")
      ? `<button type="button" data-thread-summary="true" aria-expanded="false">${
          thread.summaryRole
            ? `<span class="summaryRole"><span data-role-badge="" class="roleBadge" title="${thread.summaryRole}">${thread.summaryRole}</span></span>`
            : ""
        }${String(thread.children?.length ?? 1)} 个子会话</button>`
      : "";

  const slotHtml = hasChildren
    ? `<button type="button" class="slot identityButton" data-thread-icon-toggle="true" aria-expanded="${String(expanded)}"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div></button>`
    : `<span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div></span>`;

  const branch = element(`<div class="branch" data-thread-branch="${thread.id}">
    <span class="hoverCard">
      <div data-row-key="${rowKey}"${parentId ? ` data-thread-parent="${parentId}"` : ""} data-thread-depth="${String(depth)}" data-thread-pinned="${String(Boolean(thread.pinned))}" role="treeitem" aria-selected="${String(thread.current === true)}"${thread.current ? ' aria-current="page"' : ""} aria-level="${String(depth + 1)}"${hasChildren ? ` aria-expanded="${String(expanded)}"` : ""} tabindex="-1" style="--dsh-thread-indent: ${String(indentPx)}px;" class="sessionRow">
        <div class="sessionMain">${slotHtml}<span class="titleGroup">${prefix}${thread.titleRole ? `<span data-role-badge="" class="roleBadge" title="${thread.titleRole}">${thread.titleRole}</span>` : ""}<span data-session-title="true" class="title"><span class="titleText">${title}</span></span></span><span class="trailing"><span class="time"${thread.status ? ` data-session-status="${thread.status}"` : ""}>5分钟</span></span></div>${summaryHtml}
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

function buildGroupMetaHtml(
  prefix: "recent-group" | "group" | "pinned-group",
  count: number,
  statusDot?: { state: "ongoing" | "warning" | "done"; title: string },
): string {
  if (statusDot) {
    return (
      `<span class="metaCluster statusCluster" data-group-status="${statusDot.state}" title="${statusDot.title}" aria-label="${statusDot.title}">` +
      (statusDot.state === "ongoing"
        ? `<svg data-state="ongoing" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"></circle></svg>`
        : `<span data-state="${statusDot.state}" style="width: 10px; height: 10px;" aria-hidden="true"></span>`) +
      `</span>`
    );
  }
  return `<span class="metaCluster"><span class="memberCount">${prefix === "recent-group" ? "5分钟" : String(count)}</span></span>`;
}

function buildGroupRow048(
  prefix: "recent-group" | "group" | "pinned-group",
  spec: Group048Spec,
): HTMLElement {
  const { room } = spec;
  const rowKey = `${prefix}:${room.id}`;
  const expanded = Boolean(spec.expanded);
  const meta = buildGroupMetaHtml(prefix, spec.members?.length ?? 2, spec.statusDot);
  return element(
    `<div role="treeitem" tabindex="-1" data-row-key="${rowKey}" data-group-room-id="${room.id}" aria-selected="false" aria-expanded="${String(expanded)}" class="groupRow">` +
      `<span class="avatarSlot">${renderAvatarStackHtml(spec.avatars ?? STUDIO_AVATARS)}</span>` +
      `<span class="groupTitle" title="${room.name}">${room.name}</span>` +
      `<span class="trailing">` +
      `<button type="button" class="expandTrigger" data-group-expand="${room.id}" data-thread-icon-toggle="" tabindex="-1" aria-label="${expanded ? `收起「${room.name}」的成员` : `展开「${room.name}」的成员`}" aria-expanded="${String(expanded)}"><svg></svg></button>` +
      `<span class="trailingSlot">${meta}<span class="menuWrap"><button type="button" class="menuTrigger" aria-label="群聊「${room.name}」的更多操作" aria-expanded="false"><svg></svg></button></span></span>` +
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
  const groupControllers = new Map<
    string,
    {
      row: HTMLElement;
      branchEl: HTMLElement;
      setExpanded: (next: boolean) => void;
      isExpanded: () => boolean;
      setStatusDot: (next: { state: "ongoing" | "warning" | "done"; title: string } | undefined) => void;
      membersGroup: () => HTMLElement;
    }
  >();
  const folderLists = new Map<string, HTMLElement>();
  let activityList: HTMLElement | null = null;
  let activityWrap: HTMLElement | null = null;

  const mountGroup = (
    prefix: "recent-group" | "group" | "pinned-group",
    spec: Group048Spec,
    wrapSlot: boolean,
  ): HTMLElement => {
    const rowKey = `${prefix}:${spec.room.id}`;
    let expanded = Boolean(spec.expanded);
    const row = buildGroupRow048(prefix, spec);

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

    const expandBtn = must(
      row.querySelector<HTMLButtonElement>("button[data-group-expand]"),
      "expand button",
    );
    expandBtn.addEventListener("click", (event) => {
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
      setStatusDot(next) {
        const trailingSlot = must(row.querySelector<HTMLElement>(".trailingSlot"), "trailingSlot");
        const oldMeta = trailingSlot.querySelector(":scope > .metaCluster");
        const replacement = element(buildGroupMetaHtml(prefix, spec.members?.length ?? 2, next));
        if (oldMeta) oldMeta.replaceWith(replacement);
        else trailingSlot.prepend(replacement);
      },
      membersGroup: () => membersGroup,
    });
    return branchEl;
  };

  if (options.activity) {
    activityWrap = document.createElement("div");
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
      const wrapper = element(
        `<div data-sidebar-group="${folder.key}"><div role="group" aria-label="${folder.name}"></div></div>`,
      );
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
    groupOf: (rowKey: string) => must(groupControllers.get(rowKey), `group ${rowKey}`),
    folderOf: (key: string) => must(folderLists.get(key), `folder ${key}`),
    activityList: () => must(activityList, "activity list"),
    activityWrap: () => must(activityWrap, "activity wrap"),
  };
}

function sidebar047(spec: Group047Spec) {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const list = element('<div role="group" class="rows"></div>');
  const rowKey = `recent-group:${spec.room.id}`;
  const expanded = Boolean(spec.expanded);
  const meta = buildGroupMetaHtml("recent-group", spec.members?.length ?? 2, spec.statusDot);
  const item = document.createElement("div");
  const row = element(
    `<div role="treeitem" tabindex="-1" data-row-key="${rowKey}" data-group-room-id="${spec.room.id}" aria-selected="false" aria-expanded="${String(expanded)}" class="groupRow">` +
      `<button type="button" class="expandButton" data-group-expand="${spec.room.id}" aria-expanded="${String(expanded)}"><svg></svg></button>` +
      `<span class="avatarSlot">${renderAvatarStackHtml(STUDIO_AVATARS)}</span>` +
      `<span class="groupTitle" title="${spec.room.name}">${spec.room.name}</span>` +
      `<span class="trailing">${meta}<span class="menuWrap"><button type="button" class="menuTrigger" aria-expanded="false"><svg></svg></button></span></span>` +
      `</div>`,
  );
  item.append(row);
  if (expanded) {
    const membersEl = element(`<div role="group" data-group-members-of="${spec.room.id}"></div>`);
    for (const member of spec.members ?? []) {
      membersEl.append(
        element(
          `<div data-group-member-id="${member.memberId}" aria-label="${member.displayName}"><span></span><span>${member.displayName}</span></div>`,
        ),
      );
    }
    item.append(membersEl);
  }
  list.append(item);
  region.append(list);
  document.body.append(region);
  return { region, row };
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
  options: {
    parents?: Record<string, string>;
    handoffs?: Record<string, { sourceThreadId: string; createdAtMs: number }>;
  } = {},
): ThreadTreeSnapshot {
  return threadTreeSnapshotSchema.parse({
    revision: 1,
    parents: options.parents ?? {},
    handoffs: options.handoffs ?? {},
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
    open?: string | null;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const treeListeners = new Set<(tree: ThreadTreeSnapshot) => void>();
  const groupListeners = new Set<(groups: ThreadGroupsSnapshot) => void>();
  const storageListeners = new Set<(values: Record<string, unknown>) => void>();
  let values = { ...(options.settings ?? {}) };
  const openedThreads: string[] = [];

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
    navigate: {
      openThread: vi.fn(async (id: string) => {
        openedThreads.push(id);
      }),
    },
    harnesses: {
      describe: (id) =>
        id === "claude-code"
          ? { name: "Claude Code" }
          : id === "codex"
            ? { name: "Codex" }
            : undefined,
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
    session: {
      getActive: () => (options.open ? { id: options.open } : null),
      onChange: () => () => undefined,
    },
  });

  const stop = activate(api);
  const cleanup = () => {
    stop();
    for (const dispose of disposers.splice(0)) dispose();
    abort.abort();
  };
  cleanups.push(cleanup);

  return {
    stop: cleanup,
    openedThreads,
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

describe("S7: group activity counts across former seats, plugin status dot, and Activity view whole-group rendering", () => {
  it("Req 1 & 3: counts registered former activity in the room and keeps the full history on expanded handed-off lines", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: STUDIO,
            expanded: false,
            members: [
              { id: "lead-cur", title: "统筹现行" },
              { id: "polish-cur", title: "Relay 1 · 润色" },
            ],
          },
        },
        { thread: { id: "lead-cur", group: STUDIO.name, groupId: STUDIO.id, title: "统筹现行" } },
        { thread: { id: "polish-cur", group: STUDIO.name, groupId: STUDIO.id, title: "Relay 1 · 润色" } },
        {
          thread: {
            id: "polish-old",
            title: "润色旧会话",
            children: [{ id: "draw-child", title: "配图子会话", status: "ongoing" }],
          },
        },
      ],
    });

    const host = startPlugin(
      makeTree(
        {
          "lead-cur": { title: "统筹现行", status: "idle", updatedAtMs: 900 },
          "polish-cur": { title: "Relay 1 · 润色", status: "idle", updatedAtMs: 800 },
          "polish-old": { title: "润色旧会话", status: "idle", updatedAtMs: 700 },
          "draw-child": { title: "配图子会话", status: "running", updatedAtMs: 750 },
        },
        {
          parents: { "draw-child": "polish-old" },
          handoffs: { "polish-cur": { sourceThreadId: "polish-old", createdAtMs: 790 } },
        },
      ),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "lead-cur": [{ roomId: STUDIO.id, memberId: "seat-lead", displayName: "统筹", status: "active" }],
            "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
          },
          formerMemberships: {
            // polish-old is in BOTH formerMemberships and polish-cur's handoff chain -> must count once!
            "polish-old": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const ctrl = page.groupOf(`recent-group:${STUDIO.id}`);
    // Current seats are both idle, only former seat's delegated child is running -> 2 members, 1 running.
    expect(ctrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话 · 1 运行中");

    // Expand group: summary disappears; seat's handed-off line shows child running count.
    ctrl.setExpanded(true);
    await settle();
    await settle();
    expect(ctrl.row.querySelector(".cxh-group-summary")).toBeNull();
    const polishBranch = must(
      ctrl.membersGroup().querySelector<HTMLElement>('[data-thread-branch="polish-cur"]'),
      "polish-cur branch",
    );
    const foldButton = must(
      polishBranch.querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "seat handed-off line",
    );
    expect(foldButton.textContent).toBe("1 个已转接会话 · 子会话 1 运行中");

    // Collapse back and add: earlier handoff chain session (NOT in formerMemberships) with a waiting grandchild,
    // plus a removed member with a running child. Both belong only to the handed-off lines.
    ctrl.setExpanded(false);
    await settle();
    host.emitTree(
      makeTree(
        {
          "lead-cur": { title: "统筹现行", status: "idle", updatedAtMs: 900 },
          "polish-cur": { title: "Relay 1 · 润色", status: "idle", updatedAtMs: 800 },
          "polish-old": { title: "润色旧会话", status: "idle", updatedAtMs: 700 },
          "polish-earliest": { title: "更早交接会话", status: "idle", updatedAtMs: 600 },
          "draw-child": { title: "配图子会话", status: "running", updatedAtMs: 750 },
          "earliest-child": { title: "一级委派", status: "idle", updatedAtMs: 620 },
          "earliest-grandchild": { title: "二级待处理委派", status: "waiting", updatedAtMs: 630 },
          "removed-member": { title: "已移除成员", status: "idle", updatedAtMs: 500 },
          "removed-child": { title: "已移除成员子会话", status: "running", updatedAtMs: 550 },
        },
        {
          parents: {
            "draw-child": "polish-old",
            "earliest-child": "polish-earliest",
            "earliest-grandchild": "earliest-child",
            "removed-child": "removed-member",
          },
          handoffs: {
            "polish-cur": { sourceThreadId: "polish-old", createdAtMs: 790 },
            "polish-old": { sourceThreadId: "polish-earliest", createdAtMs: 650 },
          },
        },
      ),
    );
    host.emitGroups(
      makeGroups({
        groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
        memberships: {
          "lead-cur": [{ roomId: STUDIO.id, memberId: "seat-lead", displayName: "统筹", status: "active" }],
          "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
          "removed-member": [{ roomId: STUDIO.id, memberId: "seat-gone", displayName: "旧座", status: "removed" }],
        },
        formerMemberships: {
          "polish-old": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色" }],
          // Duplicate removed-member in formerMemberships too -> must NOT double-count!
          "removed-member": [{ roomId: STUDIO.id, memberId: "seat-gone", displayName: "旧座" }],
        },
      }),
    );
    await settle();
    await settle();

    // Only draw-child descends from a registered former binding.
    expect(ctrl.row.querySelector(".cxh-group-summary")?.textContent).toBe(
      "2 个成员会话 · 1 运行中",
    );

    // Expand group: orphan footer line for removed-member also reports its running child!
    ctrl.setExpanded(true);
    await settle();
    await settle();
    const footerSummary = must(
      ctrl.membersGroup().querySelector<HTMLButtonElement>(".cxh-group-former-summary"),
      "group orphan former footer",
    );
    expect(footerSummary.textContent).toBe("群里还有 1 个已转接会话 · 子会话 1 运行中");
    // Seat handed-off line reports both waiting (earliest-grandchild) and running (draw-child).
    const seatFold = must(
      ctrl.membersGroup().querySelector<HTMLButtonElement>('[data-thread-branch="polish-cur"] [data-handoff-fold]'),
      "seat handed-off line after chain update",
    );
    expect(seatFold.textContent).toBe("2 个已转接会话 · 子会话 1 待处理 · 1 运行中");

    // External handoff links alone do not establish a seat binding.
    ctrl.setExpanded(false);
    await settle();
    host.emitTree(
      makeTree(
        {
          "lead-cur": { title: "统筹现行", status: "idle", updatedAtMs: 900 },
          "polish-cur": { title: "Relay 1 · 润色", status: "idle", updatedAtMs: 800 },
          "ext-old": { title: "外部接力前任", status: "idle", updatedAtMs: 650 },
          "ext-child": { title: "外部前任子会话", status: "running", updatedAtMs: 660 },
        },
        { parents: { "ext-child": "ext-old" } },
      ),
    );
    host.emitGroups(
      makeGroups({
        groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
        memberships: {
          "lead-cur": [{ roomId: STUDIO.id, memberId: "seat-lead", displayName: "统筹", status: "active" }],
          "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
        },
        formerMemberships: {},
      }),
    );
    const links: ThreadLinksV1 = {
      version: 1,
      provider: "relay-demo",
      kind: "handoff",
      links: [{ target: "polish-cur", source: "ext-old", createdAtMs: 780 }],
      endpoints: {
        "polish-cur": { status: "idle", title: "Relay 1 · 润色" },
        "ext-old": { status: "idle", title: "外部接力前任" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: links }));
    await settle();
    await settle();
    expect(ctrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话");
  });

  it("Req 2: mounts plugin status dot on native group rows (Recent/Group chats/Pinned, collapsed & expanded), prefers warning over ongoing, respects native active dot, removes at 0, and touches no host nodes", async () => {
    const styleEl = document.createElement("style");
    styleEl.textContent = readFileSync(WEB_CSS_PATH, "utf8");
    document.head.append(styleEl);

    const page = sidebar048({
      pinnedGroups: [{ room: STUDIO, expanded: false, members: [{ id: "polish-cur", title: "Relay 1" }] }],
      groupChats: [
        {
          room: STUDIO,
          expanded: false,
          // Unread blue dot ("done") is NOT ongoing/warning -> plugin overrides with running spinner!
          statusDot: { state: "done", title: "有未读消息" },
          members: [{ id: "polish-cur", title: "Relay 1" }],
        },
      ],
      recent: [
        {
          room: {
            room: STUDIO,
            expanded: false,
            members: [{ id: "polish-cur", title: "Relay 1" }],
          },
        },
        { thread: { id: "polish-cur", group: STUDIO.name, groupId: STUDIO.id, title: "Relay 1" } },
      ],
      folders: [
        {
          key: "proj-a",
          name: "示例项目",
          threads: [{ id: "polish-cur", group: STUDIO.name, groupId: STUDIO.id, title: "Relay 1" }],
        },
      ],
    });

    const recentCtrl = page.groupOf(`recent-group:${STUDIO.id}`);
    const sectionCtrl = page.groupOf(`group:${STUDIO.id}`);
    const pinnedCtrl = page.groupOf(`pinned-group:${STUDIO.id}`);
    const nativeMetaBefore = must(
      recentCtrl.row.querySelector<HTMLElement>(".trailingSlot > .metaCluster"),
      "native metaCluster",
    );
    const nativeMetaAttrsBefore = nativeMetaBefore.getAttributeNames();

    const host = startPlugin(
      makeTree(
        {
          "polish-cur": { title: "Relay 1", status: "idle" },
          "polish-old": { title: "润色旧会话", status: "idle" },
          "draw-child": { title: "配图子会话", status: "running" },
        },
        { parents: { "draw-child": "polish-old" } },
      ),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
          },
          formerMemberships: {
            "polish-old": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // All three native placements show the plugin's spinning ongoing dot inside plugin's own mount.
    for (const ctrl of [recentCtrl, sectionCtrl, pinnedCtrl]) {
      const mount = must(
        ctrl.row.querySelector<HTMLElement>(`.trailingSlot > [${MOUNT}].cxh-group-status-mount`),
        "plugin status mount",
      );
      const dot = must(
        mount.querySelector<HTMLElement>('[data-cxh-group-status="ongoing"]'),
        "ongoing plugin status dot",
      );
      expect(dot.getAttribute("title")).toBe("1 工作中");
      expect(dot.getAttribute("aria-label")).toBe("1 工作中");
      const svg = must(dot.querySelector<SVGSVGElement>('svg[data-state="ongoing"]'), "spinner svg");
      expect(svg.getAttribute("width")).toBe("16");
      expect(svg.getAttribute("height")).toBe("16");
    }
    // Codexhost's own metaCluster node attributes were NOT mutated.
    expect(nativeMetaBefore.getAttributeNames()).toEqual(nativeMetaAttrsBefore);
    // The folder copy also indicates former-seat activity, exactly once.
    expect(page.folderOf("proj-a").querySelectorAll(".cxh-group-status-mount")).toHaveLength(1);

    // English locale updates tooltip/aria-label to "1 working".
    document.documentElement.lang = "en";
    await settle();
    expect(
      recentCtrl.row.querySelector('[data-cxh-group-status="ongoing"]')?.getAttribute("title"),
    ).toBe("1 working");
    document.documentElement.lang = "zh-CN";
    await settle();

    // Expanded state: summary disappears, but plugin status dot STAYS visible!
    recentCtrl.setExpanded(true);
    await settle();
    expect(recentCtrl.row.querySelector(".cxh-group-summary")).toBeNull();
    expect(
      recentCtrl.row.querySelector('.cxh-group-status-mount [data-cxh-group-status="ongoing"]'),
    ).not.toBeNull();

    // Waiting takes priority over running -> switches to warning dot with "{count} 待处理" / "{count} needs you".
    host.emitTree(
      makeTree(
        {
          "polish-cur": { title: "Relay 1", status: "idle" },
          "polish-old": { title: "润色旧会话", status: "waiting" },
          "draw-child": { title: "配图子会话", status: "running" },
        },
        { parents: { "draw-child": "polish-old" } },
      ),
    );
    await settle();
    const warnDot = must(
      recentCtrl.row.querySelector<HTMLElement>('.cxh-group-status-mount [data-cxh-group-status="warning"]'),
      "warning plugin status dot",
    );
    expect(warnDot.getAttribute("title")).toBe("1 待处理");
    expect(warnDot.getAttribute("aria-label")).toBe("1 待处理");
    expect(warnDot.querySelector('span[data-state="warning"]')).not.toBeNull();
    document.documentElement.lang = "en";
    await settle();
    expect(warnDot.getAttribute("title")).toBe("1 needs you");
    document.documentElement.lang = "zh-CN";
    await settle();

    // When codexhost's own dot turns ongoing or warning, plugin removes its dot on that row immediately.
    recentCtrl.setStatusDot({ state: "ongoing", title: "1 工作中" });
    await settle();
    expect(recentCtrl.row.querySelector(".cxh-group-status-mount")).toBeNull();
    // Other placements without native active dot still keep plugin's dot.
    expect(sectionCtrl.row.querySelector(".cxh-group-status-mount")).not.toBeNull();

    recentCtrl.setStatusDot({ state: "warning", title: "1 待处理" });
    await settle();
    expect(recentCtrl.row.querySelector(".cxh-group-status-mount")).toBeNull();

    // Native dot clears while plugin count > 0 -> plugin dot returns.
    recentCtrl.setStatusDot(undefined);
    await settle();
    expect(
      recentCtrl.row.querySelector('.cxh-group-status-mount [data-cxh-group-status="warning"]'),
    ).not.toBeNull();

    // Count drops to 0 -> plugin removes its dot on all placements.
    host.emitTree(
      makeTree(
        {
          "polish-cur": { title: "Relay 1", status: "idle" },
          "polish-old": { title: "润色旧会话", status: "idle" },
          "draw-child": { title: "配图子会话", status: "idle" },
        },
        { parents: { "draw-child": "polish-old" } },
      ),
    );
    await settle();
    expect(recentCtrl.row.querySelector(".cxh-group-status-mount")).toBeNull();
    expect(sectionCtrl.row.querySelector(".cxh-group-status-mount")).toBeNull();
    expect(pinnedCtrl.row.querySelector(".cxh-group-status-mount")).toBeNull();

    // Verify 0.47 layout also mounts cleanly when idle native row has former-seat activity.
    host.stop();
    document.body.replaceChildren();
    const page047 = sidebar047({
      room: STUDIO,
      expanded: false,
      members: [{ memberId: "seat-polish", displayName: "润色", threadId: "polish-cur" }],
    });
    const host047 = startPlugin(
      makeTree(
        {
          "polish-cur": { title: "Relay 1", status: "idle" },
          "polish-old": { title: "润色旧会话", status: "running" },
        },
        {},
      ),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
          },
          formerMemberships: {
            "polish-old": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色" }],
          },
        }),
      },
    );
    await settle();
    await settle();
    expect(
      page047.row.querySelector('.trailing > .cxh-group-status-mount [data-cxh-group-status="ongoing"]')?.getAttribute(
        "title",
      ),
    ).toBe("1 工作中");
    host047.saveSettings({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(page047.row.querySelector(".cxh-group-status-mount")).toBeNull();
  });

  it("Req 4: Activity view listing only an active former seat draws the group row, lists the idle incumbent, folds and auto-expands to the active old session without a standalone handoff chain", async () => {
    // Seed remembered group avatars from earlier normal-view visit.
    const normal = sidebar048({
      recent: [{ room: { room: STUDIO, expanded: false, avatars: STUDIO_AVATARS } }],
    });
    const seedHost = startPlugin(makeTree({}));
    await settle();
    await settle();
    seedHost.stop();
    normal.region.remove();

    // Activity view ONLY lists polish-old (former seat, no group prefix!) with its running delegated child.
    const page = sidebar048({
      activity: [
        { id: "plain-1", title: "普通告警", status: "warning" },
        {
          id: "polish-old",
          title: "润色旧会话",
          expanded: true,
          children: [{ id: "draw-child", title: "配图子会话", status: "ongoing" }],
        },
      ],
    });
    const beforeHtml = page.region.innerHTML;

    const host = startPlugin(
      makeTree(
        {
          "plain-1": { title: "普通告警", status: "waiting", updatedAtMs: 950 },
          "polish-cur": { title: "Relay 1 · 润色", status: "idle", updatedAtMs: 850 },
          "polish-old": { title: "润色旧会话", status: "idle", updatedAtMs: 700 },
          "draw-child": { title: "配图子会话", status: "running", updatedAtMs: 800 },
        },
        {
          parents: { "draw-child": "polish-old" },
          handoffs: { "polish-cur": { sourceThreadId: "polish-old", createdAtMs: 750 } },
        },
      ),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "lead-cur": [{ roomId: STUDIO.id, memberId: "seat-lead", displayName: "统筹", status: "active" }],
            "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
          },
          formerMemberships: {
            "polish-old": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const list = page.activityList();
    // Unrelated thread is untouched.
    const plainBranch = must(list.querySelector<HTMLElement>(':scope > [data-thread-branch="plain-1"]'), "plain-1");
    expect(plainBranch.hasAttribute(`${MARK}group-host`)).toBe(false);
    expect(plainBranch.hasAttribute(`${MARK}hidden`)).toBe(false);

    // Group row for STUDIO is mounted at polish-old's branch, with group-host (NOT hidden!).
    const oldBranch = must(
      list.querySelector<HTMLElement>(':scope > [data-thread-branch="polish-old"]'),
      "polish-old branch",
    );
    expect(oldBranch.hasAttribute(`${MARK}group-host`)).toBe(true);
    expect(oldBranch.hasAttribute(`${MARK}hidden`)).toBe(false);
    expect(list.querySelectorAll(".cxh-group-seat")).toHaveLength(1);
    // NO standalone handoff chain outside the group fold!
    expect(oldBranch.querySelector(":scope > .cxh-handoff")).toBeNull();

    const seat = must(oldBranch.querySelector<HTMLElement>(":scope > .cxh-group-seat"), "group seat");
    const groupRow = must(
      seat.querySelector<HTMLElement>(`:scope > [role="treeitem"][data-group-room-id="${STUDIO.id}"]`),
      "drawn group row",
    );
    expect(groupRow.querySelector(".cxh-group-drawn-title")?.textContent).toBe(STUDIO.name);
    // Uses remembered group avatars!
    expect(groupRow.querySelectorAll(".cxh-group-drawn-avatar")).toHaveLength(3);

    // Group auto-expanded for current window ONLY (not saved to localStorage!).
    const fold = must(seat.querySelector<HTMLElement>(":scope > .cxh-group-fold"), "group fold");
    expect(fold.getAttribute("data-expanded")).toBe("true");
    expect(localStorage.getItem(GROUP_FOLDS_KEY)).toBeNull();

    // Lists ONLY the relevant seat's current incumbent (polish-cur), NOT unrelated idle lead-cur!
    const memberWrappers = [...fold.querySelectorAll<HTMLElement>(".cxh-group-member")];
    expect(memberWrappers).toHaveLength(1);
    const polishWrapper = must(memberWrappers[0], "polish member wrapper");
    expect(polishWrapper.dataset.thread).toBe("polish-cur");
    expect(polishWrapper.querySelector("[data-session-title]")?.textContent).toBe("Relay 1 · 润色");

    // Clicking the drawn incumbent opens polish-cur via api.navigate.openThread.
    must(polishWrapper.querySelector<HTMLElement>("[data-cxh-row-key]"), "drawn incumbent row").click();
    expect(host.openedThreads).toEqual(["polish-cur"]);

    // Seat's handed-off fold auto-expanded for current window ONLY (not saved to localStorage!),
    // showing polish-old and its running delegated child draw-child.
    const seatHandoff = must(polishWrapper.querySelector<HTMLElement>(".cxh-handoff"), "seat handoff");
    const seatFoldBtn = must(
      seatHandoff.querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "seat fold button",
    );
    expect(seatFoldBtn.getAttribute("aria-expanded")).toBe("true");
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();
    expect(seatHandoff.querySelector('[data-cxh-row-key="session:polish-old"]')).not.toBeNull();
    expect(seatHandoff.querySelector('[data-cxh-row-key="session:draw-child"]')).not.toBeNull();

    // Manually collapsing the handed-off fold stays collapsed and shows child running count!
    seatFoldBtn.click();
    await settle();
    expect(seatFoldBtn.getAttribute("aria-expanded")).toBe("false");
    expect(seatFoldBtn.textContent).toBe("1 个已转接会话 · 子会话 1 运行中");

    // Manually collapsing the group stays collapsed and counts displayed member rows (= 1) + 1 running!
    groupRow.click();
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("false");
    expect(groupRow.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话 · 1 运行中");

    // Turning foldGroupMembers off removes the group row/fold completely (normal handoffs stay active);
    // disposing the extension restores the exact original Activity view DOM with zero leftovers.
    host.saveSettings({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(page.region.querySelector(".cxh-group-seat, .cxh-group-fold")).toBeNull();
    host.stop();
    await settle();
    expect(page.region.innerHTML).toBe(beforeHtml);
  });

  it("Req 4: Activity view reuses an incumbent row from elsewhere on the page when present, combines former seat + active member under one group row, and handles removed members & reset-session former seats", async () => {
    const page = sidebar048({
      activity: [
        // Former seat of seat-polish (reset session, NO handoff link!) appears FIRST in Activity view.
        { id: "polish-reset-old", title: "润色重置前", status: "ongoing" },
        // Active current member of seat-lead appears LATER in Activity view.
        { id: "lead-cur", group: STUDIO.name, groupId: STUDIO.id, title: "统筹现行", status: "warning" },
        // Removed member (no incumbent) of HARBOR appears in Activity view.
        { id: "harbor-removed", title: "青岚已移除", status: "ongoing" },
      ],
      folders: [
        {
          key: "proj-b",
          name: "工作区",
          // polish-cur exists elsewhere on the page -> Activity view must reuse a live copy of it!
          threads: [{ id: "polish-cur", group: STUDIO.name, groupId: STUDIO.id, title: "润色现行" }],
        },
      ],
    });

    const folderPolishClicks: string[] = [];
    must(
      page.folderOf("proj-b").querySelector<HTMLElement>('[data-row-key="session:polish-cur"]'),
      "folder polish-cur row",
    ).addEventListener("click", () => {
      folderPolishClicks.push("clicked");
    });

    const host = startPlugin(
      makeTree(
        {
          "polish-cur": { title: "润色现行", status: "idle", updatedAtMs: 900 },
          "polish-reset-old": { title: "润色重置前", status: "running", updatedAtMs: 800 },
          "lead-cur": { title: "统筹现行", status: "waiting", updatedAtMs: 850 },
          "harbor-removed": { title: "青岚已移除", status: "running", updatedAtMs: 700 },
        },
        {},
      ),
      {
        groups: makeGroups({
          groups: {
            [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name },
            [HARBOR.id]: { roomId: HARBOR.id, title: HARBOR.name },
          },
          memberships: {
            "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
            "lead-cur": [{ roomId: STUDIO.id, memberId: "seat-lead", displayName: "统筹", status: "active" }],
            "harbor-removed": [{ roomId: HARBOR.id, memberId: "seat-h1", displayName: "航标", status: "removed" }],
          },
          formerMemberships: {
            "polish-reset-old": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const list = page.activityList();
    // STUDIO group row stands at polish-reset-old (first occurrence) and combines both seats.
    const studioSeat = must(
      list.querySelector<HTMLElement>('[data-thread-branch="polish-reset-old"] > .cxh-group-seat'),
      "STUDIO group seat",
    );
    const studioFold = must(studioSeat.querySelector<HTMLElement>(":scope > .cxh-group-fold"), "STUDIO fold");
    expect(studioFold.getAttribute("data-expanded")).toBe("true");
    const studioMembers = [...studioFold.querySelectorAll<HTMLElement>(".cxh-group-member")];
    expect(studioMembers.map((el) => el.dataset.thread)).toEqual(["polish-cur", "lead-cur"]);

    // polish-cur inside Activity view is a live mirror copy of the folder's row (NOT drawn handoff: row),
    // and clicking it forwards to the folder's native row without hiding the folder's row!
    const polishRow = must(
      studioMembers[0]?.querySelector<HTMLElement>("[data-cxh-row-key]"),
      "mirrored polish-cur row",
    );
    expect(polishRow.getAttribute("data-cxh-row-key")).toBe("session:polish-cur");
    polishRow.click();
    expect(folderPolishClicks).toEqual(["clicked"]);
    // Folder's polish-cur branch was NOT hidden by Activity view's fold (only folded by folder's own group).
    expect(
      page.folderOf("proj-b").querySelector('[data-thread-branch="polish-cur"]')?.hasAttribute(`${MARK}hidden`),
    ).toBe(false);

    // polish-reset-old is folded and auto-expanded under polish-cur.
    expect(
      studioMembers[0]?.querySelector('.cxh-handoff [data-cxh-row-key="session:polish-reset-old"]'),
    ).not.toBeNull();

    // Collapsing STUDIO counts displayed member rows (= 2) + 1 running + 1 waiting.
    const studioRow = must(
      studioSeat.querySelector<HTMLElement>(`:scope > [role="treeitem"][data-group-room-id="${STUDIO.id}"]`),
      "STUDIO group row",
    );
    studioRow.click();
    await settle();
    expect(studioRow.querySelector(".cxh-group-summary")?.textContent).toBe(
      "2 个成员会话 · 1 运行中 · 1 待处理",
    );

    // HARBOR (removed member only, no incumbent) draws group row and auto-expands orphan footer to harbor-removed!
    const harborSeat = must(
      list.querySelector<HTMLElement>('[data-thread-branch="harbor-removed"] > .cxh-group-seat'),
      "HARBOR group seat",
    );
    const harborRow = must(
      harborSeat.querySelector<HTMLElement>(`:scope > [role="treeitem"][data-group-room-id="${HARBOR.id}"]`),
      "HARBOR group row",
    );
    const harborArrow = must(
      harborRow.querySelector<HTMLButtonElement>(".cxh-group-toggle"),
      "HARBOR expand arrow",
    );
    const harborFold = must(harborSeat.querySelector<HTMLElement>(":scope > .cxh-group-fold"), "HARBOR fold");
    expect(harborFold.getAttribute("data-expanded")).toBe("true");
    expect(harborFold.querySelector('.cxh-group-former[data-expanded="true"]')).not.toBeNull();
    expect(
      harborFold.querySelector('.cxh-group-former-row [data-cxh-row-key="session:harbor-removed"]'),
    ).not.toBeNull();

    // Expanded with 0 displayed members: row tooltip, aria-label, and arrow omit "0 个" (same as unknown total).
    expect(harborRow.getAttribute("title")).toBe(`${HARBOR.name} · 点击收起成员会话`);
    expect(harborRow.getAttribute("aria-label")).toBe(`${HARBOR.name}，收起成员会话`);
    expect(harborArrow.getAttribute("title")).toBe("收起成员会话");
    expect(harborArrow.getAttribute("aria-label")).toBe("收起成员会话");

    // This room only has removed members. Its handed-off activity leaves the group summary empty.
    harborRow.click();
    await settle();
    expect(harborFold.getAttribute("data-expanded")).toBe("false");
    const harborSummary = () => harborRow.querySelector(".cxh-group-summary");
    expect(harborSummary()).toBeNull();
    expect(harborRow.getAttribute("title")).toBe(`${HARBOR.name} · 点击展开成员会话`);
    expect(harborRow.getAttribute("aria-label")).toBe(`${HARBOR.name}，展开成员会话`);
    expect(harborRow.querySelector(":scope > span[title]")?.getAttribute("title")).toBe(
      `${HARBOR.name} · 点击展开成员会话`,
    );
    expect(harborArrow.getAttribute("title")).toBe("展开成员会话");
    expect(harborArrow.getAttribute("aria-label")).toBe("展开成员会话");

    // The empty summary and expand tooltip follow the same rule in English.
    document.documentElement.lang = "en";
    await settle();
    expect(harborSummary()).toBeNull();
    expect(harborRow.getAttribute("title")).toBe(`${HARBOR.name} · Click to expand member sessions`);
    expect(harborRow.getAttribute("aria-label")).toBe(`${HARBOR.name}, Expand member sessions`);
    expect(harborArrow.getAttribute("title")).toBe("Expand member sessions");
    expect(harborArrow.getAttribute("aria-label")).toBe("Expand member sessions");

    // A removed member gaining a waiting child still contributes no group activity.
    host.emitTree(
      makeTree(
        {
          "polish-cur": { title: "润色现行", status: "idle", updatedAtMs: 900 },
          "polish-reset-old": { title: "润色重置前", status: "running", updatedAtMs: 800 },
          "lead-cur": { title: "统筹现行", status: "waiting", updatedAtMs: 850 },
          "harbor-removed": { title: "青岚已移除", status: "running", updatedAtMs: 700 },
          "harbor-child": { title: "青岚子会话", status: "waiting", updatedAtMs: 710 },
        },
        { parents: { "harbor-child": "harbor-removed" } },
      ),
    );
    await settle();
    expect(harborSummary()).toBeNull();
    document.documentElement.lang = "zh-CN";
    await settle();
    expect(harborSummary()).toBeNull();

    // 0 members + 0 running + 0 waiting (e.g. unread/idle removed member): hides summary line completely.
    const harborNativeRow = must(
      list.querySelector<HTMLElement>('[data-row-key="session:harbor-removed"]'),
      "native harbor-removed row",
    );
    harborNativeRow.querySelector("[data-session-status]")?.setAttribute("data-session-status", "done");
    host.emitTree(
      makeTree(
        {
          "polish-cur": { title: "润色现行", status: "idle", updatedAtMs: 900 },
          "polish-reset-old": { title: "润色重置前", status: "running", updatedAtMs: 800 },
          "lead-cur": { title: "统筹现行", status: "waiting", updatedAtMs: 850 },
          "harbor-removed": { title: "青岚已移除", status: "idle", updatedAtMs: 700 },
        },
        {},
      ),
    );
    await settle();
    expect(harborRow.querySelector(".cxh-group-summary")).toBeNull();
    expect(harborRow.querySelector(".cxh-group-summary-mount")).toBeNull();
  });

  it("Req 4: Activity view recognizes a top-level delegated descendant of a former seat and keeps it visible and clickable", async () => {
    const page = sidebar048({
      activity: [{ id: "draw-child", title: "配图子会话", status: "ongoing" }],
    });

    const childClicks: string[] = [];
    must(
      page.activityList().querySelector<HTMLElement>('[data-row-key="session:draw-child"]'),
      "draw-child row",
    ).addEventListener("click", () => {
      childClicks.push("clicked");
    });

    startPlugin(
      makeTree(
        {
          "polish-cur": { title: "Relay 1 · 润色", status: "idle", updatedAtMs: 900 },
          "polish-old": { title: "润色旧会话", status: "idle", updatedAtMs: 700 },
          "draw-child": { title: "配图子会话", status: "running", updatedAtMs: 850 },
        },
        {
          parents: { "draw-child": "polish-old" },
          handoffs: { "polish-cur": { sourceThreadId: "polish-old", createdAtMs: 750 } },
        },
      ),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
          },
          formerMemberships: {
            "polish-old": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    const list = page.activityList();
    const seat = must(
      list.querySelector<HTMLElement>('[data-thread-branch="draw-child"] > .cxh-group-seat'),
      "STUDIO seat on draw-child",
    );
    const fold = must(seat.querySelector<HTMLElement>(":scope > .cxh-group-fold"), "STUDIO fold");
    expect(fold.getAttribute("data-expanded")).toBe("true");
    // polish-cur is listed as member; polish-old is in handed-off; draw-child stays visible & clickable!
    expect(fold.querySelector('.cxh-group-member[data-thread="polish-cur"]')).not.toBeNull();
    const childCopy = must(
      fold.querySelector<HTMLElement>('[data-cxh-row-key="session:draw-child"]'),
      "mirrored draw-child row",
    );
    childCopy.click();
    expect(childClicks).toEqual(["clicked"]);
  });

  it("Req 4: Activity view handles handoff-only former seats (empty formerMemberships) and keeps auto-expand isolated from Recent when switching views", async () => {
    const page = sidebar048({
      activity: [
        {
          id: "polish-old",
          title: "润色交接前",
          status: "ongoing",
        },
      ],
    });

    startPlugin(
      makeTree(
        {
          "polish-cur": { title: "Relay 1 · 润色", status: "idle", updatedAtMs: 900 },
          "polish-old": { title: "润色交接前", status: "running", updatedAtMs: 850 },
        },
        {
          handoffs: { "polish-cur": { sourceThreadId: "polish-old", createdAtMs: 880 } },
        },
      ),
      {
        groups: makeGroups({
          groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
          memberships: {
            "polish-cur": [{ roomId: STUDIO.id, memberId: "seat-polish", displayName: "润色", status: "active" }],
          },
          formerMemberships: {},
        }),
      },
    );
    await settle();
    await settle();

    const list = page.activityList();
    const seat = must(
      list.querySelector<HTMLElement>('[data-thread-branch="polish-old"] > .cxh-group-seat'),
      "STUDIO seat for handoff-only former",
    );
    const fold = must(seat.querySelector<HTMLElement>(":scope > .cxh-group-fold"), "STUDIO fold");
    expect(fold.getAttribute("data-expanded")).toBe("true");
    expect(
      fold.querySelector('.cxh-group-member[data-thread="polish-cur"] .cxh-handoff [data-cxh-row-key="session:polish-old"]'),
    ).not.toBeNull();
    expect(localStorage.getItem(GROUP_FOLDS_KEY)).toBeNull();
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();

    // Switch sidebar to Recent with STUDIO natively expanded: seat fold in Recent MUST stay collapsed
    // (Activity view's auto-expand did not leak into Recent!).
    const recentSection = element('<div class="recentSection"><div role="group" class="rows"></div></div>');
    const recentList = must(recentSection.querySelector<HTMLElement>('[role="group"]'), "recent list");
    const rowKey = `recent-group:${STUDIO.id}`;
    const branchEl = document.createElement("div");
    branchEl.className = "branch";
    branchEl.setAttribute("data-group-thread-branch", rowKey);
    branchEl.append(
      buildGroupRow048("recent-group", {
        room: STUDIO,
        expanded: true,
        members: [{ id: "polish-cur", title: "Relay 1 · 润色" }],
      }),
    );
    const membersGroup = document.createElement("div");
    membersGroup.setAttribute("role", "group");
    membersGroup.setAttribute("data-thread-guide", "");
    membersGroup.append(
      buildSessionBranch({ id: "polish-cur", title: "Relay 1 · 润色" }, rowKey, rowKey, 1, {
        hideTitlePrefix: true,
      }),
    );
    branchEl.append(membersGroup);
    recentList.append(
      branchEl,
      buildSessionBranch({ id: "polish-old", title: "润色交接前", status: "ongoing" }, "recent", null, 0),
    );
    page.region.replaceChildren(recentSection);
    await settle();
    await settle();

    const recentSeatFold = must(
      membersGroup.querySelector<HTMLButtonElement>('[data-thread-branch="polish-cur"] [data-handoff-fold]'),
      "Recent seat fold button",
    );
    expect(recentSeatFold.getAttribute("aria-expanded")).toBe("false");
    expect(recentSeatFold.textContent).toBe("1 个已转接会话 · 1 运行中");
  });
});

describe("S8 nested seats in plugin-drawn groups", () => {
  it.each(["activity", "folder"] as const)(
    "%s inserts a nested seat in roster order and gives its descendants independent folds",
    async (kind) => {
      const threads = [
        { id: "fern", groupId: STUDIO.id, group: STUDIO.name, title: "蕨叶" },
        { id: "birch", groupId: STUDIO.id, group: STUDIO.name, title: "白桦" },
      ];
      const page = sidebar048(kind === "activity"
        ? { activity: threads }
        : { folders: [{ key: "grove", name: "林地", threads }] });
      const groups = makeGroups({
        groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
        memberships: Object.fromEntries(["birch", "moss", "fern"].map((id) => [
          id, [{ roomId: STUDIO.id, memberId: id, displayName: id + " seat", status: "active" }],
        ])),
      });
      const tree = makeTree({
        fern: {}, birch: {}, moss: { title: "青苔", status: "running" },
        seed: { title: "种子" }, bud: { title: "花芽" },
      }, { parents: { moss: "fern", seed: "moss", bud: "seed" } });
      const host = startPlugin(tree, { groups });
      await settle();
      const list = kind === "activity" ? page.activityList() : page.folderOf("grove");
      const groupRow = must(list.querySelector<HTMLElement>("[data-cxh-group-drawn]"), "drawn group");
      groupRow.click();
      await settle();
      const members = [...list.querySelectorAll<HTMLElement>(".cxh-group-members > .cxh-group-member")];
      expect(members.map((member) => member.dataset.thread)).toEqual(["birch", "moss", "fern"]);
      const member = must(members[1], "moss");
      expect(member.querySelector("[data-cxh-seat-badge]")?.textContent).toBe("moss seat");
      const row = must(member.querySelector<HTMLElement>("[data-cxh-row-key]"), "drawn seat");
      expect(row.getAttribute("data-cxh-thread-status")).toBe("running");
      row.click();
      expect(host.openedThreads).toEqual(["moss"]);
      expect(member.querySelector("[data-row-actions]")).toBeNull();
      const summary = must(member.querySelector<HTMLButtonElement>("[data-thread-summary]"), "summary");
      expect(summary.textContent).toBe("2 个子会话");
      summary.click();
      await settle();
      const child = must(member.querySelector<HTMLElement>('[data-thread-branch="seed"]'), "child");
      expect(child.querySelector("[data-thread-summary]")?.textContent).toBe("1 个子会话");
      child.querySelector<HTMLButtonElement>("[data-thread-summary]")!.click();
      await settle();
      member.querySelector<HTMLElement>('[data-thread-branch="bud"] [data-cxh-row-key]')!.click();
      expect(host.openedThreads).toEqual(["moss", "bud"]);
      groupRow.click();
      await settle();
      groupRow.click();
      await settle();
      expect(list.querySelector('.cxh-group-member [data-thread-branch="bud"]')).not.toBeNull();
      expect(list.querySelectorAll('.cxh-group-members [data-thread-branch="moss"]')).toHaveLength(1);
    },
  );
});

describe("S8 group row status", () => {
  const member = { id: "fern", group: STUDIO.name, groupId: STUDIO.id, title: "Fern" };
  const state = (root: Element) => root.querySelector("[data-cxh-group-status]");

  it("draws the Activity group's S7 counts in both fold states and removes the dot at zero", async () => {
    const page = sidebar048({ activity: [member] });
    const tree = (pending: boolean, working: boolean) => makeTree({
      fern: { title: "Fern" },
      moss: { title: "Moss", status: pending ? "waiting" : "idle" },
      larch: { title: "Larch", status: working ? "running" : "idle" },
    }, { parents: { larch: "moss" } });
    const host = startPlugin(tree(true, true), {
      groups: makeGroups({
        groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
        memberships: { fern: [{ roomId: STUDIO.id, memberId: "seat-fern", displayName: "Fern", status: "active" }] },
        formerMemberships: { moss: [{ roomId: STUDIO.id, memberId: "seat-fern", displayName: "Fern" }] },
      }),
    });
    await settle();
    const row = must(page.activityList().querySelector<HTMLElement>("[data-cxh-group-drawn]"), "drawn group");
    expect(row.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话 · 1 运行中 · 1 待处理");
    expect(state(row)?.getAttribute("title")).toBe("1 待处理");
    expect(state(row)?.querySelector('[data-state="warning"]')).not.toBeNull();
    row.click();
    document.documentElement.lang = "en";
    await settle();
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(state(row)?.getAttribute("aria-label")).toBe("1 needs you");
    host.emitTree(tree(false, true));
    await settle();
    expect(state(row)?.getAttribute("title")).toBe("1 working");
    expect(state(row)?.querySelector('svg[data-state="ongoing"]')).not.toBeNull();
    document.documentElement.lang = "zh-CN";
    await settle();
    expect(state(row)?.getAttribute("aria-label")).toBe("1 工作中");
    host.emitTree(tree(false, false));
    await settle();
    expect(state(row)).toBeNull();
  });

  it("keeps an active native dot on a folder copy and fills the trailing slot when that dot clears", async () => {
    const page = sidebar048({
      recent: [{ room: { room: STUDIO, statusDot: { state: "ongoing", title: "1 工作中" } } }],
      folders: [{ key: "grove", name: "Grove", threads: [{ ...member, status: "warning" }] }],
    });
    startPlugin(makeTree({ fern: { title: "Fern", status: "waiting" } }));
    await settle();
    const list = page.folderOf("grove");
    const native = page.groupOf(`recent-group:${STUDIO.id}`);
    for (const status of ["ongoing", "warning"] as const) {
      native.setStatusDot({ state: status, title: "Fern" });
      await settle();
      expect(list.querySelector(`[data-cxh-group-row] [data-group-status="${status}"]`)).not.toBeNull();
      expect(state(list)).toBeNull();
    }
    native.setStatusDot(undefined);
    await settle();
    expect(list.querySelector(".trailingSlot [data-cxh-group-status]")?.getAttribute("title")).toBe("1 待处理");
  });

  it("fills a pre-0.47 Recent row's resting status slot when the plugin folds its members", async () => {
    const page = sidebar048({
      recent: [{ room: { room: STUDIO } }, { thread: { ...member, status: "ongoing" } }],
    });
    const row = page.groupOf(`recent-group:${STUDIO.id}`).row;
    row.querySelector("[data-group-expand]")?.remove();
    const slot = must(row.querySelector(".trailingSlot"), "slot");
    slot.replaceWith(...slot.childNodes);
    startPlugin(makeTree({}));
    await settle();
    expect(row.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话 · 1 运行中");
    expect(row.querySelector(".trailing > .cxh-group-status-mount [data-cxh-group-status]")?.getAttribute("title")).toBe("1 工作中");
  });
});

it("S8b folder copy of a delegator with every child lifted shows no summary and hides its arrow", async () => {
  const page = sidebar048({ folders: [{ key: "orchard", name: "果园", threads: [{
    id: "pear", title: "梨", group: STUDIO.name, groupId: STUDIO.id, expanded: false,
    children: [{ id: "plum", title: "李" }],
  }] }] });
  startPlugin(makeTree({ pear: {}, plum: {} }, { parents: { plum: "pear" } }), {
    groups: makeGroups({
      groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
      memberships: Object.fromEntries(["pear", "plum"].map(id => [
        id, [{ roomId: STUDIO.id, memberId: id, displayName: id, status: "active" }],
      ])),
    }),
  });
  await settle();
  const list = page.folderOf("orchard");
  must(list.querySelector<HTMLElement>("[data-cxh-group-drawn]"), "group").click();
  await settle();
  const pear = must(list.querySelector<HTMLElement>('.cxh-group-member[data-thread="pear"]'), "pear copy");
  const summary = pear.querySelector<HTMLElement>("[data-thread-summary]");
  expect(summary === null || summary.hidden).toBe(true);
  expect(pear.querySelector("[data-thread-icon-toggle]")?.hasAttribute("data-cxh-childless")).toBe(true);
});

it("S8 Activity view lifts no seat whose delegating seat the view leaves out", async () => {
  const page = sidebar048({ activity: [{ id: "birch", groupId: STUDIO.id, group: STUDIO.name, title: "白桦" }] });
  startPlugin(makeTree({ fern: {}, birch: {}, moss: {} }, { parents: { moss: "fern" } }), {
    groups: makeGroups({
      groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
      memberships: Object.fromEntries(["fern", "moss", "birch"].map((id) => [
        id, [{ roomId: STUDIO.id, memberId: id, displayName: id, status: "active" }],
      ])),
    }),
  });
  await settle();
  must(page.activityList().querySelector<HTMLElement>("[data-cxh-group-drawn]"), "group").click();
  await settle();
  const ids = [...page.activityList().querySelectorAll<HTMLElement>(".cxh-group-members > .cxh-group-member")]
    .map((member) => member.dataset.thread);
  expect(ids).toEqual(["birch"]);
});

it("S8 folder removes the promoted branch from the delegator copy and forwards the promoted copy's row and menu", async () => {
  const page = sidebar048({ folders: [{ key: "orchard", name: "果园", threads: [{
    id: "pear", title: "梨", group: STUDIO.name, groupId: STUDIO.id, expanded: true,
    children: [{ id: "plum", title: "李", status: "done" }, { id: "bee", title: "蜂" }],
  }] }] });
  startPlugin(makeTree({ pear: {}, plum: {}, bee: {} }, { parents: { bee: "pear" } }), {
    groups: makeGroups({
      groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
      memberships: Object.fromEntries(["pear", "plum"].map(id => [
        id, [{ roomId: STUDIO.id, memberId: id, displayName: id, status: "active" }],
      ])),
    }),
  });
  await settle();
  const list = page.folderOf("orchard");
  const original = must(list.querySelector<HTMLElement>('[data-row-key="session:plum"]'), "original");
  const click = vi.fn();
  const menu = vi.fn();
  original.addEventListener("click", click);
  original.addEventListener("contextmenu", menu);
  must(list.querySelector<HTMLElement>("[data-cxh-group-drawn]"), "group").click();
  await settle();
  const plum = must(list.querySelector<HTMLElement>('.cxh-group-member[data-thread="plum"] [data-cxh-row-key]'), "promoted plum");
  expect(plum.querySelector('[data-session-status="done"]')).not.toBeNull();
  expect(list.querySelector('.cxh-group-member[data-thread="pear"] [data-thread-branch="plum"]')).toBeNull();
  expect(list.querySelector('.cxh-group-member[data-thread="pear"] [data-thread-branch="bee"]')).not.toBeNull();
  plum.click();
  plum.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  expect(click).toHaveBeenCalledOnce();
  expect(menu).toHaveBeenCalledOnce();
});

it("S10 shows a collapsed parent's Role label in the title group, not its summary, once the extension expands the copy", async () => {
  const page = sidebar048({ folders: [{ key: "orchard", name: "果园", threads: [{
    id: "pear", title: "梨", group: STUDIO.name, groupId: STUDIO.id, expanded: true,
    children: [
      { id: "plum", title: "李", role: "Plum", summaryRole: "Plum", children: [{ id: "kiwi", title: "猕猴桃" }] },
      { id: "bee", title: "蜂" },
    ],
  }] }] });
  startPlugin(makeTree({ pear: {}, plum: {}, kiwi: {}, bee: {} }, { parents: { plum: "pear", bee: "pear", kiwi: "plum" } }), {
    groups: makeGroups({
      groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
      memberships: Object.fromEntries(["pear", "plum"].map(id => [
        id, [{ roomId: STUDIO.id, memberId: id, displayName: id, status: "active" }],
      ])),
    }),
  });
  await settle();
  const list = page.folderOf("orchard");
  must(list.querySelector<HTMLElement>("[data-cxh-group-drawn]"), "group").click();
  await settle();
  const plum = () => must(list.querySelector<HTMLElement>('.cxh-group-member[data-thread="plum"] [data-cxh-row-key]'), "promoted plum");
  // Collapsed, the copy keeps what codexhost shows of a collapsed parent: the label stays in a summary line.
  expect(plum().querySelector(".titleGroup [data-role-badge]")).toBeNull();
  must(plum().querySelector<HTMLElement>("button[data-cxh-nested-toggle]"), "expand").click();
  await settle();
  // Expanded, it shows what codexhost shows of an expanded parent: the label in the title group, once.
  expect(plum().getAttribute("aria-expanded")).toBe("true");
  expect(plum().querySelector("[data-thread-summary]")).toBeNull();
  const badges = plum().querySelectorAll("[data-role-badge]");
  expect(badges).toHaveLength(1);
  expect(badges[0]?.closest(".titleGroup")).not.toBeNull();
  expect(badges[0]?.textContent).toBe("Plum");
  expect(plum().querySelector("[data-cxh-seat-badge]")).toBeNull();
});

it("S11 leaves a Role label that codexhost 0.51 keeps before the title where it is when the extension expands the copy", async () => {
  const page = sidebar048({ folders: [{ key: "orchard", name: "果园", threads: [{
    id: "pear", title: "梨", group: STUDIO.name, groupId: STUDIO.id, expanded: true,
    children: [
      { id: "plum", title: "李", role: "Plum", titleRole: "Plum", children: [{ id: "kiwi", title: "猕猴桃" }] },
      { id: "bee", title: "蜂" },
    ],
  }] }] });
  startPlugin(makeTree({ pear: {}, plum: {}, kiwi: {}, bee: {} }, { parents: { plum: "pear", bee: "pear", kiwi: "plum" } }), {
    groups: makeGroups({
      groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
      memberships: Object.fromEntries(["pear", "plum"].map(id => [
        id, [{ roomId: STUDIO.id, memberId: id, displayName: id, status: "active" }],
      ])),
    }),
  });
  await settle();
  const list = page.folderOf("orchard");
  must(list.querySelector<HTMLElement>("[data-cxh-group-drawn]"), "group").click();
  await settle();
  const plum = () => must(list.querySelector<HTMLElement>('.cxh-group-member[data-thread="plum"] [data-cxh-row-key]'), "promoted plum");
  const labelBefore = () => {
    const labels = plum().querySelectorAll("[data-role-badge]");
    expect(labels).toHaveLength(1);
    expect(labels[0]?.closest(".titleGroup")).not.toBeNull();
    expect(labels[0]?.textContent).toBe("Plum");
    expect(labels[0]?.nextElementSibling?.matches("[data-session-title]")).toBe(true);
  };
  // Collapsed, the label is where codexhost puts it, and the summary line holds none.
  labelBefore();
  expect(plum().querySelector("[data-thread-summary] [data-role-badge]")).toBeNull();
  must(plum().querySelector<HTMLElement>("button[data-cxh-nested-toggle]"), "expand").click();
  await settle();
  // Expanded, nothing is moved: the label is still the one before the title, and no seat badge joins it.
  expect(plum().getAttribute("aria-expanded")).toBe("true");
  expect(plum().querySelector("[data-thread-summary]")).toBeNull();
  labelBefore();
  expect(plum().querySelector("[data-cxh-seat-badge]")).toBeNull();
});

describe("S10 room activity scope", () => {
  const seat = { roomId: STUDIO.id, memberId: "seat-fern", displayName: "Fern" };
  const gone = { roomId: STUDIO.id, memberId: "seat-elm", displayName: "Elm" };
  const groups = { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } };

  it.each(["removed binding", "removed seat history", "handoff-only predecessor"] as const)(
    "leaves %s activity on handed-off rows and out of the room summary and dot",
    async (kind) => {
      const page = sidebar048({ recent: [
        { room: { room: STUDIO, members: [{ id: "fern", title: "Fern" }] } },
        { thread: { id: "elm", title: "Elm", status: "ongoing" } },
      ] });
      startPlugin(makeTree({
        fern: { title: "Fern" }, elm: { title: "Elm", status: "running" }, bud: { title: "Bud", status: "waiting" },
      }, {
        parents: { bud: "elm" },
        handoffs: kind === "handoff-only predecessor"
          ? { fern: { sourceThreadId: "elm", createdAtMs: 10 } } : {},
      }), {
        groups: makeGroups({
          groups,
          memberships: {
            fern: [{ ...seat, status: "active" }],
            ...(kind === "removed binding" ? { elm: [{ ...gone, status: "removed" as const }] } : {}),
            ...(kind === "removed seat history" ? { ash: [{ ...gone, status: "removed" as const }] } : {}),
          },
          formerMemberships: kind === "removed seat history" ? { elm: [gone] } : {},
        }),
      });
      await settle();
      const ctrl = page.groupOf(`recent-group:${STUDIO.id}`);
      expect(ctrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("1 个成员会话");
      expect(ctrl.row.querySelector("[data-cxh-group-status]")).toBeNull();
      ctrl.setExpanded(true);
      await settle();
      await settle();
      const selector = kind === "handoff-only predecessor" ? "[data-handoff-fold]" : ".cxh-group-former-summary";
      const history = ctrl.membersGroup().querySelector(selector)?.textContent;
      expect(history).toContain("1 运行中");
      expect(history).toContain("子会话 1 待处理");
    },
  );

  it("counts active bindings, former bindings and their descendants for native and folder rows", async () => {
    const page = sidebar048({
      recent: [{ room: { room: STUDIO } }],
      folders: [{ key: "grove", name: "Grove", threads: [
        { id: "fern", title: "Fern", group: STUDIO.name, groupId: STUDIO.id, status: "ongoing" },
      ] }],
    });
    startPlugin(makeTree({
      fern: { status: "running" }, ash: { status: "waiting" }, oak: { status: "waiting" },
      seed: { status: "running" }, leaf: { status: "waiting" }, bud: { status: "running" },
    }, { parents: { ash: "fern", seed: "ash", leaf: "seed", oak: "ash", bud: "oak" } }), {
      groups: makeGroups({
        groups,
        memberships: {
          fern: [{ ...seat, status: "active" }],
          ash: [{ ...gone, status: "muted" }],
        },
        formerMemberships: { oak: [seat, gone], ash: [seat] },
      }),
    });
    await settle();
    const native = page.groupOf(`recent-group:${STUDIO.id}`).row;
    const folder = must(page.folderOf("grove").querySelector<HTMLElement>("[data-cxh-group-row]"), "folder group");
    for (const [row, members] of [[native, 2], [folder, 1]] as const) {
      expect(row.querySelector(".cxh-group-summary")?.textContent).toBe(`${members} 个成员会话 · 3 运行中 · 2 待处理`);
      expect(row.querySelector("[data-cxh-group-status]")?.getAttribute("title")).toBe("2 待处理");
    }
  });
});

it("S10 draws the absent incumbent in legacy Activity with its seat's remembered role portrait", async () => {
  const src = "role-avatars/builtin/meadow-otter.webp?v=2";
  localStorage.setItem("codexhost.sidebar-thread-tree.web-seat-avatars.v1", JSON.stringify({
    [STUDIO.id + "\u0000brush"]: { items: [{ kind: "role", src }], seenAt: 10 },
  }));
  const page = sidebar048({ activity: [{ id: "dawn", title: "Dawn", status: "ongoing" }] });
  startPlugin(makeTree({ mist: {}, dawn: { status: "running" } }), { groups: makeGroups({
    groups: { [STUDIO.id]: { roomId: STUDIO.id, title: STUDIO.name } },
    memberships: { mist: [{ roomId: STUDIO.id, memberId: "brush", displayName: "Brush", status: "active" }] },
    formerMemberships: { dawn: [{ roomId: STUDIO.id, memberId: "brush", displayName: "Brush" }] },
  }) });
  await settle();
  // The running earlier session opens the group for this window, which shows its absent incumbent.
  expect(must(page.activityList().querySelector("[data-cxh-group-drawn]"), "legacy group").getAttribute("aria-expanded")).toBe("true");
  expect(page.activityList().querySelector('[data-cxh-row-key="handoff:mist"] [data-role-avatar] img')?.getAttribute("src")).toBe(src);
});
