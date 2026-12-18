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
  GROUP_FOLDS_KEY,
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

interface Thread {
  id: string;
  title?: string;
  group?: string;
  groupId?: string;
  role?: string;
  status?: "ongoing" | "warning" | "done";
  current?: boolean;
  collapsed?: "summary";
  summaryText?: string;
  rowKey?: string;
  children?: readonly Thread[];
}

interface Folder {
  key: string;
  name: string;
  threads: readonly Thread[];
}

type Entry = { thread: Thread } | { room: Room };

const DESIGN: Room = { id: "room-design", name: "设计组" };
const ENG: Room = { id: "room-eng", name: "研发组" };
const FOLDER = "codex-project:demo-app";

beforeEach(() => {
  document.documentElement.lang = "zh-CN";
  // jsdom computes no pseudo-element styles: answer Web's tree guide mask so child guides activate.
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

function groupItem(key: string, room: Room, meta: string): HTMLElement {
  return element(`<div>
    <div data-slot="sidebar.workspaces.groups.row" style="display: contents;">
      <div role="treeitem" tabindex="-1" data-row-key="${key}:${room.id}" data-group-room-id="${room.id}" aria-selected="false" class="groupRow">
        <span class="avatarSlot"><span aria-hidden="true" class="stack"><span style="z-index: 2;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span><span style="z-index: 1;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span></span></span>
        <span class="groupTitle" title="${room.name}">${room.name}</span>
        <span class="trailing">${meta}<span><button type="button" class="menuTrigger" aria-label="群聊「${room.name}」的更多操作" aria-expanded="false"><svg></svg></button></span></span>
      </div>
    </div>
  </div>`);
}

function threadBranch(
  thread: Thread,
  section: "recent" | "folder" = "recent",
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
  const summary =
    thread.collapsed === "summary" || thread.summaryText
      ? `<button type="button" data-thread-summary aria-expanded="${String(!thread.collapsed)}">${thread.summaryText ?? "2 个子会话"}</button>`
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
      <div data-row-key="${thread.rowKey ?? `${key}:${thread.id}`}" data-thread-depth="${String(depth)}" data-thread-sortable="false" data-thread-pinned="false" role="treeitem" aria-selected="${String(thread.current === true)}"${thread.current ? ' aria-current="page"' : ""} aria-level="${String(depth + 1)}"${thread.collapsed ? ' aria-expanded="false"' : thread.children?.length ? ' aria-expanded="true"' : ""} tabindex="-1" draggable="true" style="--dsh-thread-indent: ${String(indentPx)}px;" class="sessionRow">
        <div class="sessionMain"><span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div><span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span></span><div data-slot="sidebar.session.row.titlePrefix" style="display: contents;">${prefix}${badge}</div><span data-session-title="true" class="title"><span class="titleText">${title}</span></span><span class="trailing"><span class="time"${thread.status ? ` data-session-status="${thread.status}"` : ""}>5分钟</span><span data-row-actions="" class="rowActions"><span><button type="button" aria-label="会话“${title}”的操作" aria-haspopup="menu" aria-expanded="false"><svg></svg></button></span><span class="quickActions"><div data-slot="sidebar.workspaces.session.row.action" style="display: contents;"><button type="button" aria-label="归档会话"><svg></svg></button><button type="button" aria-label="置顶会话"><svg></svg></button></div></span></span></span></div>${summary}
      </div>
    </span>${children}
  </div>`);
}

function webSidebar(options: {
  recent: readonly Entry[];
  section?: readonly (Room & { count?: string })[];
  folders?: readonly Folder[];
}) {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const branches = new Map<string, HTMLElement>();

  const registerTree = (rootBranch: HTMLElement, target: Map<string, HTMLElement>) => {
    const id = rootBranch.getAttribute("data-thread-branch");
    if (id) target.set(id, rootBranch);
    for (const nested of rootBranch.querySelectorAll<HTMLElement>("[data-thread-branch]")) {
      const nestedId = nested.getAttribute("data-thread-branch");
      if (nestedId) target.set(nestedId, nested);
    }
  };

  if (options.section) {
    const section = element(
      '<div data-slot="sidebar.workspaces.groups.section" style="display: contents;"><div role="group" aria-label="群聊" data-sidebar-group-chats=""><div role="treeitem" tabindex="-1" data-row-key="section:groups" aria-label="群聊" aria-expanded="true">群聊</div><div class="rows"></div></div></div>',
    );
    const rows = must(section.querySelector(".rows"), "section rows");
    for (const room of options.section) {
      const item = groupItem(
        "group",
        room,
        `<span class="metaCluster"><span class="memberCount">${room.count ?? ""}</span></span>`,
      );
      rows.append(must(item.querySelector("[data-group-room-id]"), "section row"));
    }
    region.append(section);
  }

  const folders = new Map<string, { list: HTMLElement; branches: Map<string, HTMLElement> }>();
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
  const list = must(recent.querySelector<HTMLElement>('[role="group"]'), "Recent list");
  const items = new Map<string, HTMLElement>();
  for (const entry of options.recent) {
    if ("room" in entry) {
      const item = groupItem(
        "recent-group",
        entry.room,
        '<span class="metaCluster"><span class="memberCount">10 分钟前</span></span>',
      );
      items.set(entry.room.id, item);
      list.append(item);
    } else {
      const branch = threadBranch(entry.thread, "recent");
      registerTree(branch, branches);
      list.append(branch);
    }
  }
  list.append(element('<button type="button" data-row-key="overflow:" tabindex="-1">展开显示</button>'));
  region.append(recent);
  document.body.append(region);

  const rowOf = (threadId: string) =>
    must(branches.get(threadId)?.querySelector<HTMLElement>("[data-row-key]"), `row ${threadId}`);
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

  return {
    region,
    list,
    branchOf: (threadId: string) => must(branches.get(threadId), `branch ${threadId}`),
    rowOf,
    itemOf: (roomId: string) => must(items.get(roomId), `item ${roomId}`),
    folderOf,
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

const summaryOf = (item: Element) => item.querySelector<HTMLElement>(".cxh-group-summary");
const formerFoldOf = (scope: Element) =>
  scope.querySelector<HTMLButtonElement>(".cxh-group-former-summary");
const formerRowsOf = (scope: Element) => [
  ...scope.querySelectorAll<HTMLElement>(".cxh-group-former-row"),
];
const memberOf = (room: Room, id: string, role: string, extra: Partial<Thread> = {}): Thread => ({
  id,
  group: room.name,
  groupId: room.id,
  role,
  ...extra,
});
const folded = (branch: Element) => branch.hasAttribute(`${MARK}grouped`);
const hidden = (branch: Element) => branch.hasAttribute(`${MARK}hidden`);

function leftovers(): string[] {
  const found: string[] = [];
  for (const node of document.querySelectorAll("*")) {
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

describe("seat history folding via watchGroups (0.6.8)", () => {
  it("merges a top-level member's 2 former seats (one top-level, one from external client) with its own 1 handoff into one '3 个已转接会话' line", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "整体方案" }) },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
        { thread: { id: "review-old-top", title: "审校顶层旧会话" } },
        { thread: { id: "review-handoff-old", title: "审校交接前会话" } },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
      section: [{ ...DESIGN, count: "2" }],
    });

    const host = fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "整体方案", updatedAtMs: 500 },
          "review-cur": { title: "审校现行", updatedAtMs: 600 },
          "review-handoff-old": { title: "审校交接前会话", updatedAtMs: 400 },
          "review-old-ext": {
            harnessId: "claude-code",
            title: "外部客户端旧会话",
            updatedAtMs: 300,
          },
          "review-old-top": { title: "审校顶层旧会话", updatedAtMs: 200 },
          "plain-1": { title: "普通会话", updatedAtMs: 100 },
        },
        { "review-cur": { sourceThreadId: "review-handoff-old", createdAtMs: 350 } },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active", isLeader: true }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            "review-old-top": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-ext": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Active members fold into group; top-level former seat and handoff predecessor hide.
    expect(folded(page.branchOf("review-cur"))).toBe(true);
    expect(hidden(page.branchOf("review-old-top"))).toBe(true);
    expect(hidden(page.branchOf("review-handoff-old"))).toBe(true);
    expect(summaryOf(page.itemOf(DESIGN.id))?.textContent).toBe("2 个成员会话");

    // Expand group: one line "3 个已转接会话" under review-cur, no group footer.
    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();

    expect(formerFoldOf(page.itemOf(DESIGN.id))).toBeNull();
    const reviewWrapper = must(
      page.itemOf(DESIGN.id).querySelector<HTMLElement>('.cxh-group-member[data-thread="review-cur"]'),
      "review-cur wrapper",
    );
    const foldButtons = [...reviewWrapper.querySelectorAll<HTMLButtonElement>("[data-handoff-fold]")];
    expect(foldButtons).toHaveLength(1);
    const foldButton = must(foldButtons[0], "fold button");
    expect(foldButton.textContent).toBe("3 个已转接会话");
    expect(foldButton.getAttribute("aria-expanded")).toBe("false");

    // Expand the handed-off line: all 3 sessions appear in updatedAtMs descending order.
    foldButton.click();
    await settle();
    expect(foldButton.textContent).toBe("收起已转接会话");
    const keys = [
      ...reviewWrapper.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]"),
    ].map((row) => row.getAttribute("data-cxh-row-key"));
    expect(keys).toEqual([
      "recent:review-handoff-old",
      "handoff:review-old-ext",
      "recent:review-old-top",
    ]);

    // Clicking the drawn external-client session calls navigate.openThread; clicking native copy forwards.
    const nativeClicks: string[] = [];
    page.rowOf("review-old-top").addEventListener("click", () => nativeClicks.push("review-old-top"));
    must(
      reviewWrapper.querySelector<HTMLElement>('[data-cxh-row-key="handoff:review-old-ext"] .titleText'),
      "drawn ext title",
    ).click();
    must(
      reviewWrapper.querySelector<HTMLElement>('[data-cxh-row-key="recent:review-old-top"] .titleText'),
      "top title",
    ).click();
    expect(host.openThread).toHaveBeenCalledWith("review-old-ext");
    expect(nativeClicks).toEqual(["review-old-top"]);
  });

  it("attaches 3 former seats (2 delegated sibling children + 1 top-level) under a delegated member, hiding sibling children and leaving no group footer", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        {
          thread: memberOf(DESIGN, "lead-cur", "主程", {
            title: "主程统筹",
            summaryText: "4 个子会话",
            children: [
              { id: "review-cur", role: "审校", title: "审校现行" },
              { id: "qa-cur", role: "测试", title: "测试现行" },
              { id: "review-old-c1", role: "审校", title: "审校子旧一" },
              { id: "review-old-c2", role: "审校", title: "审校子旧二" },
            ],
          }),
        },
        { thread: { id: "review-old-top", title: "审校顶层旧会话" } },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
      section: [{ ...DESIGN, count: "3" }],
    });

    fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "主程统筹", updatedAtMs: 900 },
          "review-cur": { title: "审校现行", updatedAtMs: 800 },
          "qa-cur": { title: "测试现行", updatedAtMs: 700 },
          "review-old-c2": { title: "审校子旧二", updatedAtMs: 500 },
          "review-old-top": { title: "审校顶层旧会话", updatedAtMs: 400 },
          "review-old-c1": { title: "审校子旧一", updatedAtMs: 300 },
          "plain-1": { title: "普通会话", updatedAtMs: 100 },
        },
        {},
        {
          "review-cur": "lead-cur",
          "qa-cur": "lead-cur",
          "review-old-c1": "lead-cur",
          "review-old-c2": "lead-cur",
        },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active", isLeader: true }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
            "qa-cur": [{ roomId: DESIGN.id, memberId: "seat-qa", displayName: "测试", status: "active" }],
          },
          formerMemberships: {
            "review-old-c1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-c2": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-top": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Even before expanding the group, top-level old seat is hidden and won't sit in the footer.
    expect(hidden(page.branchOf("review-old-top"))).toBe(true);
    expect(hidden(page.branchOf("review-old-c1"))).toBe(true);
    expect(hidden(page.branchOf("review-old-c2"))).toBe(true);

    // Expand the group.
    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();

    // Group footer does not exist.
    expect(formerFoldOf(page.itemOf(DESIGN.id))).toBeNull();

    // S8: review-cur and qa-cur, delegated by the leader, stand beside it in seat order; the
    // leader's summary stops counting them.
    const fold = must(page.itemOf(DESIGN.id).querySelector<HTMLElement>(".cxh-group-members"), "members");
    expect([...fold.children].map((child) => (child as HTMLElement).dataset.thread)).toEqual([
      "lead-cur",
      "review-cur",
      "qa-cur",
    ]);
    const leadWrapper = must(
      fold.querySelector<HTMLElement>('.cxh-group-member[data-thread="lead-cur"]'),
      "lead-cur wrapper",
    );
    // S8b: what is left under the leader (review-old-c1, review-old-c2) shows under review-cur's
    // handed-off line, so the leader's copy shows no summary line.
    const leadSummary = leadWrapper.querySelector<HTMLElement>("[data-thread-summary]");
    expect(leadSummary === null || leadSummary.hidden).toBe(true);

    // In leader's mirrored children, the lifted seats are gone and the two sibling former seats hidden.
    const mirroredChildrenGroup = must(
      leadWrapper.querySelector<HTMLElement>(':scope > [data-thread-branch="lead-cur"] > [role="group"]'),
      "lead mirrored children group",
    );
    const visibleDirectChildren = [...mirroredChildrenGroup.children].filter(
      (child): child is HTMLElement =>
        child.hasAttribute("data-thread-branch") && !child.hasAttribute("data-cxh-hidden"),
    );
    expect(visibleDirectChildren).toEqual([]);
    expect(mirroredChildrenGroup.querySelector('[data-thread-branch="review-cur"]')).toBeNull();
    expect(
      mirroredChildrenGroup
        .querySelector('[data-thread-branch="review-old-c1"]')
        ?.hasAttribute("data-cxh-hidden"),
    ).toBe(true);
    expect(
      mirroredChildrenGroup
        .querySelector('[data-thread-branch="review-old-c2"]')
        ?.hasAttribute("data-cxh-hidden"),
    ).toBe(true);

    // Under the lifted review-cur sits one handed-off line "3 个已转接会话".
    const reviewBranch = must(
      fold.querySelector<HTMLElement>('.cxh-group-member[data-thread="review-cur"]'),
      "lifted review-cur",
    );
    const foldButton = must(
      reviewBranch.querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "review-cur fold button",
    );
    expect(foldButton.textContent).toBe("3 个已转接会话");

    // Expand review-cur's line: all 3 show in updatedAtMs desc order and clicks forward to native rows.
    foldButton.click();
    await settle();
    const keys = [
      ...reviewBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]"),
    ].map((row) => row.getAttribute("data-cxh-row-key"));
    expect(keys).toEqual(["recent:review-old-c2", "recent:review-old-top", "recent:review-old-c1"]);

    // The former seats align their thread indent with the lifted incumbent's member-level row.
    const topCopyRow = must(
      reviewBranch.querySelector<HTMLElement>('[data-cxh-row-key="recent:review-old-top"]'),
      "top copy row",
    );
    expect(topCopyRow.style.getPropertyValue("--dsh-thread-indent")).toBe("0px");

    const clicks: string[] = [];
    page.rowOf("review-old-c2").addEventListener("click", () => clicks.push("c2"));
    page.rowOf("review-old-top").addEventListener("click", () => clicks.push("top"));
    page.rowOf("review-cur").addEventListener("click", () => clicks.push("review-cur"));
    must(
      reviewBranch.querySelector<HTMLElement>('[data-cxh-row-key="recent:review-old-c2"] .titleText'),
      "c2 copy title",
    ).click();
    must(
      reviewBranch.querySelector<HTMLElement>('[data-cxh-row-key="recent:review-old-top"] .titleText'),
      "top copy title",
    ).click();
    must(
      reviewBranch.querySelector<HTMLElement>('[data-cxh-row-key="recent:review-cur"] .titleText'),
      "review-cur title",
    ).click();
    expect(clicks).toEqual(["c2", "top", "review-cur"]);
  });

  it("pulls a former seat's entire 2-session handoff chain into the seat and counts each session individually", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
        { thread: { id: "old-b", title: "旧座二", status: "warning" } },
        { thread: { id: "old-a", title: "旧座一", status: "ongoing" } },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
      section: [{ ...DESIGN, count: "1" }],
    });

    fullWebApi(
      makeTree(
        {
          "review-cur": { title: "审校现行", updatedAtMs: 500 },
          "old-b": { title: "旧座二", status: "waiting", updatedAtMs: 300 },
          "old-a": { title: "旧座一", status: "running", updatedAtMs: 200 },
          "plain-1": { title: "普通会话", updatedAtMs: 100 },
        },
        { "old-b": { sourceThreadId: "old-a", createdAtMs: 250 } },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            // Only old-b is listed in formerMemberships; old-a joins via old-b's handoff chain.
            "old-b": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Neither old-b nor old-a stands as a separate top-level handoff group.
    expect(page.list.querySelector(":scope > [data-thread-branch] > .cxh-handoff")).toBeNull();
    expect(hidden(page.branchOf("old-b"))).toBe(true);
    expect(hidden(page.branchOf("old-a"))).toBe(true);

    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();

    expect(formerFoldOf(page.itemOf(DESIGN.id))).toBeNull();
    const reviewWrapper = must(
      page.itemOf(DESIGN.id).querySelector<HTMLElement>('.cxh-group-member[data-thread="review-cur"]'),
      "review-cur wrapper",
    );
    const foldButton = must(
      reviewWrapper.querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "fold button",
    );
    expect(foldButton.textContent).toBe("2 个已转接会话 · 1 运行中 · 1 待处理");

    foldButton.click();
    await settle();
    expect(
      [...reviewWrapper.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (row) => row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:old-b", "recent:old-a"]);
  });

  it("places removed members and incumbent-less seats in the group footer, ignoring DOM markers and local history", async () => {
    localStorage.setItem(
      GROUP_SEATS_KEY,
      JSON.stringify({ "plain-local": { roomId: DESIGN.id, seenAt: 100 } }),
    );
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "主程现行" }) },
        { thread: { id: "removed-1", role: "排版", title: "被移出成员" } },
        { thread: { id: "empty-seat-1", role: "动效", title: "空座位旧会话" } },
        { thread: { id: "plain-marked", title: "仅页面标记" } },
        { thread: { id: "plain-local", title: "仅本机记录" } },
      ],
      section: [{ ...DESIGN, count: "1" }],
    });
    // Add 0.6.7 DOM former-seat marker on plain-marked; must be ignored when watchGroups exists.
    const marker = element(
      `<span hidden aria-hidden="true" data-former-group-room-id="${DESIGN.id}" data-former-group-member-id="seat-fake"></span>`,
    );
    must(
      page.rowOf("plain-marked").querySelector('[data-slot="sidebar.session.row.titlePrefix"]'),
      "title prefix",
    ).append(marker);

    const host = fullWebApi(
      makeTree({
        "lead-cur": { title: "主程现行", updatedAtMs: 500 },
        "removed-1": { title: "被移出成员", updatedAtMs: 400 },
        "empty-seat-1": { title: "空座位旧会话", updatedAtMs: 300 },
        "plain-marked": { title: "仅页面标记", updatedAtMs: 200 },
        "plain-local": { title: "仅本机记录", updatedAtMs: 100 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "removed-1": [{ roomId: DESIGN.id, memberId: "seat-layout", displayName: "排版", status: "removed" }],
          },
          formerMemberships: {
            "empty-seat-1": [{ roomId: DESIGN.id, memberId: "seat-motion", displayName: "动效" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // DOM-marker-only and localStorage-only rows stay untouched.
    expect(folded(page.branchOf("plain-marked"))).toBe(false);
    expect(folded(page.branchOf("plain-local"))).toBe(false);
    expect(folded(page.branchOf("removed-1"))).toBe(true);
    expect(folded(page.branchOf("empty-seat-1"))).toBe(true);

    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();

    const footer = must(formerFoldOf(page.itemOf(DESIGN.id)), "group footer");
    expect(footer.textContent).toBe("群里还有 2 个已转接会话");
    footer.click();
    await settle();
    expect(
      formerRowsOf(page.itemOf(DESIGN.id)).map((el) =>
        el.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:removed-1", "recent:empty-seat-1"]);

    // Once all former seats match an incumbent (or leave), the footer disappears completely.
    host.pushGroups(
      makeGroups({
        groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
        memberships: {
          "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
        },
        formerMemberships: {
          "empty-seat-1": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程" }],
        },
      }),
    );
    await settle();
    await settle();
    expect(formerFoldOf(page.itemOf(DESIGN.id))).toBeNull();
    expect(
      page.itemOf(DESIGN.id).querySelector('.cxh-group-member[data-thread="lead-cur"] [data-handoff-fold]')
        ?.textContent,
    ).toBe("1 个已转接会话");
  });

  it("places a former seat from two groups only once: folding group in current list > local history > first in snapshot", async () => {
    // Seed local history favoring ENG.
    localStorage.setItem(
      GROUP_SEATS_KEY,
      JSON.stringify({ "shared-old": { roomId: ENG.id, seenAt: 500 } }),
    );
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "design-cur", "审校", { title: "设计现任" }) },
        { room: ENG },
        { thread: memberOf(ENG, "eng-cur", "审校", { title: "研发现任" }) },
        { thread: { id: "shared-old", title: "双群旧座" } },
        { thread: { id: "tie-old", title: "无记录双群旧座" } },
      ],
      section: [
        { ...DESIGN, count: "1" },
        { ...ENG, count: "1" },
      ],
      folders: [
        {
          key: FOLDER,
          name: "示例项目",
          // Only DESIGN is folding in this folder, while ENG is absent.
          threads: [
            memberOf(DESIGN, "design-cur", "审校", { title: "设计现任" }),
            { id: "shared-old", title: "双群旧座" },
          ],
        },
      ],
    });

    fullWebApi(
      makeTree({
        "design-cur": { title: "设计现任", updatedAtMs: 500 },
        "eng-cur": { title: "研发现任", updatedAtMs: 500 },
        "shared-old": { title: "双群旧座", updatedAtMs: 300 },
        "tie-old": { title: "无记录双群旧座", updatedAtMs: 200 },
      }),
      {
        groups: makeGroups({
          groups: {
            [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name },
            [ENG.id]: { roomId: ENG.id, title: ENG.name },
          },
          memberships: {
            "design-cur": [{ roomId: DESIGN.id, memberId: "seat-a", displayName: "审校", status: "active" }],
            "eng-cur": [{ roomId: ENG.id, memberId: "seat-b", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            // DESIGN is listed first in snapshot, ENG second.
            "shared-old": [
              { roomId: DESIGN.id, memberId: "seat-a", displayName: "审校" },
              { roomId: ENG.id, memberId: "seat-b", displayName: "审校" },
            ],
            "tie-old": [
              { roomId: DESIGN.id, memberId: "seat-a", displayName: "审校" },
              { roomId: ENG.id, memberId: "seat-b", displayName: "审校" },
            ],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Expand both groups in Recent and the DESIGN group in the folder.
    must(summaryOf(page.itemOf(DESIGN.id)), "DESIGN summary").click();
    must(summaryOf(page.itemOf(ENG.id)), "ENG summary").click();
    const folderSeat = must(
      page.folderOf(FOLDER).list.querySelector<HTMLElement>(".cxh-group-seat"),
      "folder seat",
    );
    must(summaryOf(folderSeat), "folder DESIGN summary").click();
    await settle();
    await settle();

    // In Recent: shared-old goes ONLY to ENG (local history tie-break); tie-old goes ONLY to DESIGN (snapshot first).
    // In the folder where only DESIGN is folding: BOTH shared-old and tie-old go to DESIGN.
    const designRecentFold = must(
      page.itemOf(DESIGN.id).querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "DESIGN fold",
    );
    const engRecentFold = must(
      page.itemOf(ENG.id).querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "ENG fold",
    );
    const folderFold = must(
      folderSeat.querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "folder DESIGN fold",
    );
    expect(designRecentFold.textContent).toBe("1 个已转接会话");
    expect(engRecentFold.textContent).toBe("1 个已转接会话");
    expect(folderFold.textContent).toBe("2 个已转接会话");

    // Expanding DESIGN's seat fold expands it in both Recent and the folder (shared fold memory like handoffs).
    designRecentFold.click();
    engRecentFold.click();
    await settle();
    expect(
      [...page.itemOf(DESIGN.id).querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (el) => el.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:tie-old"]);
    expect(
      [...page.itemOf(ENG.id).querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (el) => el.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:shared-old"]);
    expect(
      [...folderSeat.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (el) => el.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["session:shared-old", "recent:tie-old"]);
  });

  it("keeps a session that is currently an active or muted incumbent of seat A at its own member row instead of duplicating under seat B", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "seat-a-cur", "主程", { title: "现坐A座" }) },
        { thread: memberOf(DESIGN, "seat-b-cur", "审校", { title: "B座现任" }) },
        { thread: { id: "real-old-b", title: "B座真正旧会话" } },
        { room: ENG },
        { thread: memberOf(ENG, "muted-cur", "测试", { title: "静音现任" }) },
      ],
      section: [
        { ...DESIGN, count: "2" },
        { ...ENG, count: "1" },
      ],
    });

    fullWebApi(
      makeTree({
        "seat-a-cur": { title: "现坐A座", updatedAtMs: 500 },
        "seat-b-cur": { title: "B座现任", updatedAtMs: 400 },
        "real-old-b": { title: "B座真正旧会话", updatedAtMs: 350 },
        "muted-cur": { title: "静音现任", updatedAtMs: 300 },
      }),
      {
        groups: makeGroups({
          groups: {
            [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name },
            [ENG.id]: { roomId: ENG.id, title: ENG.name },
          },
          memberships: {
            "seat-a-cur": [{ roomId: DESIGN.id, memberId: "seat-a", displayName: "主程", status: "active" }],
            "seat-b-cur": [{ roomId: DESIGN.id, memberId: "seat-b", displayName: "审校", status: "active" }],
            "muted-cur": [{ roomId: ENG.id, memberId: "seat-qa", displayName: "测试", status: "muted" }],
          },
          formerMemberships: {
            // Active seat-a-cur and muted muted-cur formerly sat in seat-b, alongside genuine former real-old-b.
            "seat-a-cur": [{ roomId: DESIGN.id, memberId: "seat-b", displayName: "审校" }],
            "muted-cur": [{ roomId: DESIGN.id, memberId: "seat-b", displayName: "审校" }],
            "real-old-b": [{ roomId: DESIGN.id, memberId: "seat-b", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    must(summaryOf(page.itemOf(DESIGN.id)), "DESIGN summary").click();
    must(summaryOf(page.itemOf(ENG.id)), "ENG summary").click();
    await settle();
    await settle();

    // seat-a-cur stays in DESIGN's members; muted-cur stays in ENG's members; seat-b-cur folds ONLY real-old-b.
    expect(
      [...page.itemOf(DESIGN.id).querySelectorAll<HTMLElement>(".cxh-group-member")].map(
        (el) => el.dataset.thread,
      ),
    ).toEqual(["seat-a-cur", "seat-b-cur"]);
    expect(
      [...page.itemOf(ENG.id).querySelectorAll<HTMLElement>(".cxh-group-member")].map(
        (el) => el.dataset.thread,
      ),
    ).toEqual(["muted-cur"]);
    const seatBFold = must(
      page.itemOf(DESIGN.id).querySelector<HTMLButtonElement>('.cxh-group-member[data-thread="seat-b-cur"] [data-handoff-fold]'),
      "seat-b fold",
    );
    expect(seatBFold.textContent).toBe("1 个已转接会话");
    seatBFold.click();
    await settle();
    expect(
      [...page.itemOf(DESIGN.id).querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (el) => el.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:real-old-b"]);
    expect(formerFoldOf(page.itemOf(DESIGN.id))).toBeNull();
  });

  it("sorts former seats by updatedAtMs descending, falls back to seat history (later replaced on top), and counts running/waiting/unread across all of them", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
        { thread: { id: "old-1", title: "旧一", status: "ongoing" } },
        { thread: { id: "old-2", title: "旧二", status: "done" } },
        { thread: { id: "old-3", title: "旧三", status: "warning" } },
      ],
      section: [{ ...DESIGN, count: "1" }],
    });

    const host = fullWebApi(
      makeTree({
        "review-cur": { title: "审校现行", updatedAtMs: 9000 },
        "old-1": { title: "旧一", status: "running", updatedAtMs: 1000 },
        "old-2": { title: "旧二", status: "idle", updatedAtMs: 5000 },
        "old-3": { title: "旧三", status: "waiting", updatedAtMs: 3000 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            "old-1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "old-2": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "old-3": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();

    const foldButton = must(
      page.itemOf(DESIGN.id).querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "fold button",
    );
    expect(foldButton.textContent).toBe("3 个已转接会话 · 1 运行中 · 1 待处理 · 1 未读");

    foldButton.click();
    await settle();
    expect(
      [...page.itemOf(DESIGN.id).querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (el) => el.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:old-2", "recent:old-3", "recent:old-1"]);

    // When updatedAtMs is omitted/tied, seat history order wins: later replaced (old-3) on top.
    host.pushTree(
      makeTree({
        "review-cur": { title: "审校现行" },
        "old-1": { title: "旧一", status: "running" },
        "old-2": { title: "旧二", status: "idle" },
        "old-3": { title: "旧三", status: "waiting" },
      }),
    );
    await settle();
    expect(
      [...page.itemOf(DESIGN.id).querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (el) => el.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:old-3", "recent:old-2", "recent:old-1"]);
  });

  it("auto-expands the group and seat handed-off line when opening a former seat, for the current window only", async () => {
    const setup = (openId: string | null) => {
      const page = webSidebar({
        recent: [
          { room: DESIGN },
          {
            thread: memberOf(DESIGN, "lead-cur", "主程", {
              title: "主程统筹",
              children: [
                { id: "review-cur", role: "审校", title: "审校现行" },
                { id: "review-old-c1", role: "审校", title: "审校子旧一", current: openId === "review-old-c1" },
              ],
            }),
          },
          { thread: { id: "review-old-top", title: "审校顶层旧", current: openId === "review-old-top" } },
        ],
        section: [{ ...DESIGN, count: "2" }],
      });
      const host = fullWebApi(
        makeTree(
          {
            "lead-cur": { title: "主程统筹", updatedAtMs: 500 },
            "review-cur": { title: "审校现行", updatedAtMs: 400 },
            "review-old-c1": { title: "审校子旧一", updatedAtMs: 300 },
            "review-old-top": { title: "审校顶层旧", updatedAtMs: 200 },
          },
          {},
          { "review-cur": "lead-cur", "review-old-c1": "lead-cur" },
        ),
        {
          open: openId,
          groups: makeGroups({
            groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
            memberships: {
              "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
              "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
            },
            formerMemberships: {
              "review-old-c1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
              "review-old-top": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            },
          }),
        },
      );
      return { page, host };
    };

    const { page, host } = setup(null);
    await settle();
    await settle();
    expect(
      page.itemOf(DESIGN.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded"),
    ).toBe("false");

    // Open review-old-top: group and delegated review-cur's line both auto-expand, with zero storage writes.
    page.rowOf("review-old-top").setAttribute("aria-current", "page");
    page.rowOf("review-old-top").setAttribute("aria-selected", "true");
    host.open("review-old-top");
    await settle();
    await settle();

    expect(
      page.itemOf(DESIGN.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded"),
    ).toBe("true");
    const foldButton = must(
      page.itemOf(DESIGN.id).querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "auto-expanded fold button",
    );
    expect(foldButton.getAttribute("aria-expanded")).toBe("true");
    expect(
      page.itemOf(DESIGN.id).querySelector('[data-cxh-row-key="recent:review-old-top"]')?.getAttribute("aria-current"),
    ).toBe("page");
    expect(localStorage.getItem(GROUP_FOLDS_KEY)).toBeNull();
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();

    // Fresh window without open thread starts collapsed again (window-only reveal).
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    const second = setup(null);
    await settle();
    await settle();
    expect(
      second.page.itemOf(DESIGN.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded"),
    ).toBe("false");
    must(summaryOf(second.page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();
    expect(
      second.page.itemOf(DESIGN.id).querySelector("[data-handoff-fold]")?.getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("reuses a copy from another list when a former seat is missing from Recent, and draws from watchTree when absent everywhere", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
        { thread: { id: "plain-1", title: "普通会话" } },
      ],
      section: [{ ...DESIGN, count: "1" }],
      folders: [
        {
          key: FOLDER,
          name: "示例项目",
          threads: [{ id: "elsewhere-old", title: "藏在展开显示后的旧座" }],
        },
      ],
    });

    const host = fullWebApi(
      makeTree({
        "review-cur": { title: "审校现行", updatedAtMs: 500 },
        "elsewhere-old": { title: "藏在展开显示后的旧座", updatedAtMs: 300 },
        "nowhere-old": { harnessId: "claude-code", title: "仅在会话树的旧座", updatedAtMs: 200 },
        "plain-1": { title: "普通会话", updatedAtMs: 100 },
      }),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            "elsewhere-old": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "nowhere-old": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();

    const foldButton = must(
      page.itemOf(DESIGN.id).querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "fold button",
    );
    expect(foldButton.textContent).toBe("2 个已转接会话");
    foldButton.click();
    await settle();

    const keys = [
      ...page.itemOf(DESIGN.id).querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]"),
    ].map((el) => el.getAttribute("data-cxh-row-key"));
    expect(keys).toEqual(["session:elsewhere-old", "handoff:nowhere-old"]);

    // Elsewhere copy forwards clicks to the folder's native row; drawn row calls openThread.
    const clicks: string[] = [];
    page.folderOf(FOLDER).rowOf("elsewhere-old").addEventListener("click", () => clicks.push("folder-old"));
    must(
      page.itemOf(DESIGN.id).querySelector<HTMLElement>('[data-cxh-row-key="session:elsewhere-old"] .titleText'),
      "elsewhere copy",
    ).click();
    must(
      page.itemOf(DESIGN.id).querySelector<HTMLElement>('[data-cxh-row-key="handoff:nowhere-old"] .titleText'),
      "drawn copy",
    ).click();
    expect(clicks).toEqual(["folder-old"]);
    expect(host.openThread).toHaveBeenCalledWith("nowhere-old");
  });

  it("keeps 0.6.7 DOM-marker fallback unchanged when watchGroups is absent", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "review-cur", "审校", { title: "审校现行" }) },
        { thread: { id: "legacy-old", role: "审校", title: "旧宿主旧座" } },
      ],
      section: [{ ...DESIGN, count: "1" }],
    });
    const marker = element(
      `<span hidden aria-hidden="true" data-former-group-room-id="${DESIGN.id}" data-former-group-member-id="seat-review"></span>`,
    );
    must(
      page.rowOf("legacy-old").querySelector('[data-slot="sidebar.session.row.titlePrefix"]'),
      "title prefix",
    ).append(marker);

    // No watchGroups supplied -> 0.6.7 fallback puts legacy-old in the group footer.
    fullWebApi(makeTree({ "review-cur": {}, "legacy-old": {} }));
    await settle();
    await settle();

    expect(folded(page.branchOf("legacy-old"))).toBe(true);
    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    expect(formerFoldOf(page.itemOf(DESIGN.id))?.textContent).toBe("群里还有 1 个已转接会话");
    expect(
      page.itemOf(DESIGN.id).querySelector('.cxh-group-member[data-thread="review-cur"] [data-handoff-fold]'),
    ).toBeNull();
  });

  it("leaves the sidebar completely as Web rendered it when foldGroupMembers is off", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        {
          thread: memberOf(DESIGN, "lead-cur", "主程", {
            title: "主程统筹",
            children: [
              { id: "review-cur", role: "审校", title: "审校现行" },
              { id: "review-old-c1", role: "审校", title: "审校子旧一" },
            ],
          }),
        },
        { thread: { id: "review-old-top", title: "审校顶层旧" } },
        { thread: { id: "removed-1", role: "排版", title: "被移出成员" } },
      ],
      section: [{ ...DESIGN, count: "2" }],
    });
    const before = page.region.innerHTML;

    const host = fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "主程统筹", updatedAtMs: 500 },
          "review-cur": { title: "审校现行", updatedAtMs: 400 },
          "review-old-c1": { title: "审校子旧一", updatedAtMs: 300 },
          "review-old-top": { title: "审校顶层旧", updatedAtMs: 200 },
          "removed-1": { title: "被移出成员", updatedAtMs: 100 },
        },
        {},
        { "review-cur": "lead-cur", "review-old-c1": "lead-cur" },
      ),
      {
        settings: { [FOLD_GROUP_MEMBERS_SETTING]: true },
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
            "removed-1": [{ roomId: DESIGN.id, memberId: "seat-layout", displayName: "排版", status: "removed" }],
          },
          formerMemberships: {
            "review-old-c1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-top": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Expand group, review-cur seat fold, and group footer.
    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();
    must(
      page.itemOf(DESIGN.id).querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "seat fold",
    ).click();
    must(formerFoldOf(page.itemOf(DESIGN.id)), "group footer").click();
    await settle();

    // Turn foldGroupMembers off: sidebar has zero extension marks/mounts and matches Web's original HTML.
    host.save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    await settle();

    expect(page.region.innerHTML).toBe(before);
    expect(
      [...page.region.querySelectorAll("*")].flatMap((node) =>
        node
          .getAttributeNames()
          .filter(
            (name) =>
              name.startsWith("data-cx-ext-") ||
              name === MOUNT ||
              name === "data-cxh-hidden" ||
              name === "data-cxh-guide-end",
          ),
      ),
    ).toEqual([]);

    // Stopping the extension also removes head mounts with zero document-wide leftovers.
    host.stop();
    expect(leftovers()).toEqual([]);
  });

  it("attaches seat history under a delegated member whose parent is not folded into a group, and draws a behind-Show-more removed member in the group footer", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        { thread: memberOf(DESIGN, "lead-cur", "主程", { title: "主程现行" }) },
        {
          thread: {
            id: "plain-parent",
            title: "外部委派父会话",
            children: [
              { id: "review-cur", role: "审校", title: "审校现行" },
              { id: "review-old-c1", role: "审校", title: "审校旧子会话" },
            ],
          },
        },
        { thread: { id: "review-old-top", title: "审校旧顶层" } },
      ],
      section: [{ ...DESIGN, count: "2" }],
    });

    const host = fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "主程现行", updatedAtMs: 500 },
          "plain-parent": { title: "外部委派父会话", updatedAtMs: 600 },
          "review-cur": { title: "审校现行", updatedAtMs: 450 },
          "review-old-c1": { title: "审校旧子会话", updatedAtMs: 350 },
          "review-old-top": { title: "审校旧顶层", updatedAtMs: 250 },
          "removed-behind-more": {
            harnessId: "claude-code",
            title: "折叠后的已移出成员",
            status: "waiting",
            updatedAtMs: 200,
          },
        },
        {},
        { "review-cur": "plain-parent", "review-old-c1": "plain-parent" },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
            "removed-behind-more": [{ roomId: DESIGN.id, memberId: "seat-gone", displayName: "排版", status: "removed" }],
          },
          formerMemberships: {
            "review-old-c1": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
            "review-old-top": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    // Native delegated review-cur gets its own 2-session fold; sibling review-old-c1 hides via native mark.
    expect(hidden(page.branchOf("review-old-c1"))).toBe(true);
    expect(hidden(page.branchOf("review-old-top"))).toBe(true);
    const foldButton = must(
      page.branchOf("review-cur").querySelector<HTMLButtonElement>("[data-handoff-fold]"),
      "native delegated fold button",
    );
    expect(foldButton.textContent).toBe("2 个已转接会话");
    foldButton.click();
    await settle();
    expect(
      [...page.branchOf("review-cur").querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (el) => el.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:review-old-c1", "recent:review-old-top"]);

    // Removed member absent from Recent is drawn in DESIGN's group footer and opens via navigate.openThread.
    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();
    const footer = must(formerFoldOf(page.itemOf(DESIGN.id)), "group footer");
    expect(footer.textContent).toBe("群里还有 1 个已转接会话 · 1 待处理");
    footer.click();
    await settle();
    const drawnRow = must(
      page.itemOf(DESIGN.id).querySelector<HTMLElement>('.cxh-group-former-row [data-cxh-row-key="handoff:removed-behind-more"]'),
      "drawn removed row",
    );
    must(drawnRow.querySelector<HTMLElement>(".titleText"), "drawn title").click();
    expect(host.openThread).toHaveBeenCalledWith("removed-behind-more");
  });

  it("deduplicates a delegated member's own handoff predecessor when also listed in formerMemberships and settles with zero rAF loops", async () => {
    const page = webSidebar({
      recent: [
        { room: DESIGN },
        {
          thread: memberOf(DESIGN, "lead-cur", "主程", {
            title: "主程统筹",
            children: [
              { id: "review-cur", role: "审校", title: "审校现行" },
              { id: "review-prev", role: "审校", title: "审校上一任" },
            ],
          }),
        },
      ],
      section: [{ ...DESIGN, count: "2" }],
    });

    fullWebApi(
      makeTree(
        {
          "lead-cur": { title: "主程统筹", updatedAtMs: 500 },
          "review-cur": { title: "审校现行", updatedAtMs: 400 },
          "review-prev": { title: "审校上一任", updatedAtMs: 300 },
        },
        { "review-cur": { sourceThreadId: "review-prev", createdAtMs: 350 } },
        { "review-cur": "lead-cur", "review-prev": "lead-cur" },
      ),
      {
        groups: makeGroups({
          groups: { [DESIGN.id]: { roomId: DESIGN.id, title: DESIGN.name } },
          memberships: {
            "lead-cur": [{ roomId: DESIGN.id, memberId: "seat-lead", displayName: "主程", status: "active" }],
            "review-cur": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校", status: "active" }],
          },
          formerMemberships: {
            "review-prev": [{ roomId: DESIGN.id, memberId: "seat-review", displayName: "审校" }],
          },
        }),
      },
    );
    await settle();
    await settle();

    must(summaryOf(page.itemOf(DESIGN.id)), "group summary").click();
    await settle();
    await settle();

    const foldButtons = [...page.itemOf(DESIGN.id).querySelectorAll<HTMLButtonElement>("[data-handoff-fold]")];
    expect(foldButtons).toHaveLength(1);
    const foldButton = must(foldButtons[0], "single fold button");
    expect(foldButton.textContent).toBe("1 个已转接会话");
    foldButton.click();
    await settle();
    expect(
      [...page.itemOf(DESIGN.id).querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")].map(
        (el) => el.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:review-prev"]);

    // Verify zero self-triggering MutationObserver / rAF loop once settled.
    const frames = vi.spyOn(window, "requestAnimationFrame");
    await settle();
    expect(frames).not.toHaveBeenCalled();
    frames.mockRestore();
  });
});
