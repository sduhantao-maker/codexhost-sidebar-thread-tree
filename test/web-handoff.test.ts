// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  threadTreeSnapshotSchema,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import {
  WEB_HANDOFF_FOLDS_KEY,
  activateWebHandoffs,
  threadIdOfRowKey,
  webTimeLabel,
} from "../src/web/handoff-web.js";
import {
  THREAD_LINKS_EVENT,
  createEmptyThreadLinks,
  type ThreadLinksV1,
} from "../src/thread-links.js";
import { afterFrames as settle } from "./after-frames.js";

const ID = "sidebar-thread-tree";
const NOW = Date.UTC(2026, 10, 28, 8, 0, 0);
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.body.replaceChildren();
  document.documentElement.lang = "";
  localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
});

/** A Web sidebar list, built like codexhost Web's (`Rows.tsx`, `ThreadTreeControls.tsx`). */
function webSidebar(): HTMLElement {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const list = document.createElement("div");
  list.setAttribute("role", "group");
  region.append(list);
  document.body.append(region);
  return list;
}

/** How Web shows a row: its state's mark at the end of the row, open, or with a summary line. */
interface RowState {
  /** `data-session-status` of Web's time cell: running, waiting for the user, or unread. */
  status?: "ongoing" | "warning" | "done";
  current?: boolean;
  summary?: boolean;
}

function webRow(
  list: HTMLElement,
  threadId: string,
  title: string,
  agent: string,
  state: RowState = {},
) {
  const branch = document.createElement("div");
  branch.className = "branch";
  branch.setAttribute("data-thread-branch", "true");
  const hover = document.createElement("span");
  hover.className = "hover-card";
  const row = document.createElement("div");
  row.setAttribute("data-row-key", `recent:${threadId}`);
  row.setAttribute("data-thread-depth", "0");
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-selected", "false");
  row.setAttribute("tabindex", "-1");
  row.setAttribute("draggable", "true");
  row.className = "sessionRow";
  row.innerHTML = `<div class="sessionMain"><span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;"><span data-harness-id="${agent}" role="img" aria-label="${agent}"><svg></svg></span></div><span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span></span><span data-session-title="true" class="title"><span class="titleText">${title}</span></span><span class="trailing"><span class="time">5分钟</span><span class="rowActions"><span><button type="button" aria-label="actions" aria-haspopup="menu" aria-expanded="false"></button></span><span class="quickActions"><button type="button" aria-label="归档会话"></button></span></span></span></div>`;
  if (state.status) row.querySelector(".time")?.setAttribute("data-session-status", state.status);
  if (state.current) {
    row.setAttribute("aria-selected", "true");
    row.setAttribute("aria-current", "page");
  }
  if (state.summary) {
    const summary = document.createElement("button");
    summary.type = "button";
    summary.setAttribute("data-thread-summary", "");
    summary.textContent = "2 个子会话";
    row.append(summary);
  }
  hover.append(row);
  branch.append(hover);
  list.append(branch);
  return { branch, row };
}

type TreeNodeInput = {
  harnessId?: string;
  title?: string;
  status?: "running" | "waiting" | "idle" | "unknown";
  archived?: boolean;
  updatedAtMs?: number;
};

/** A Thread tree as codexhost 0.29.0 and later send it, checked against their contract. */
function tree(
  nodes: Record<string, TreeNodeInput>,
  handoffs: Record<string, { sourceThreadId: string; createdAtMs: number }> = {
    claude: { sourceThreadId: "codex", createdAtMs: 5 },
  },
  parents: Record<string, string> = {},
  handoffReturns: Record<string, { sourceThreadId: string; createdAtMs: number }> = {},
): ThreadTreeSnapshot {
  return threadTreeSnapshotSchema.parse({
    revision: 1,
    parents,
    handoffs,
    ...(Object.keys(handoffReturns).length > 0 ? { handoffReturns } : {}),
    nodes: Object.fromEntries(
      Object.entries(nodes).map(([threadId, node]) => [
        threadId,
        { harnessId: "codex", status: "idle", archived: false, ...node },
      ]),
    ),
    truncated: false,
  });
}

/** `claude` continues `codex`, and Web shows both. */
const SHOWN = { claude: { harnessId: "claude-code" }, codex: {} };

/**
 * codexhost Web's extension API: `threads.watchTree` answers after a moment and then whenever a
 * test pushes a tree. Without `threads`, it is codexhost before 0.29.0. With `session`, it also has
 * the main view's open Thread (`session`, codexhost 0.29.0 and later), which a test can change.
 */
function webApi(
  initial: ThreadTreeSnapshot | null,
  options: {
    threads?: boolean;
    session?: string | null;
    onClaims?: (threadIds: ReadonlySet<string>) => void;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const listeners = new Set<(tree: ThreadTreeSnapshot) => void>();
  const openThread = vi.fn(async (_threadId: string): Promise<void> => undefined);
  const describe = vi.fn((harnessId: string) =>
    harnessId === "gemini"
      ? { name: "Gemini CLI", icon: "http://localhost/base/harness-icons/gemini" }
      : undefined,
  );
  const api: WebExtensionApi = {
    id: ID,
    apiVersion: 1,
    signal: abort.signal,
    dom: {
      mount(target, position = "append") {
        if (typeof target === "string") return undefined;
        const container = document.createElement("div");
        container.setAttribute("data-cx-web-ext-mount", ID);
        target[position](container);
        return { container, dispose: () => container.remove() };
      },
      mark: (target, name) => target.setAttribute(`data-cx-ext-${ID}-${name}`, ""),
      unmark: (target, name) => target.removeAttribute(`data-cx-ext-${ID}-${name}`),
    },
    track: (dispose) => {
      disposers.push(() => void dispose());
    },
    ...(options.threads === false
      ? {}
      : {
          threads: {
            watchTree(callback: (tree: ThreadTreeSnapshot) => void) {
              listeners.add(callback);
              if (initial) setTimeout(() => callback(initial), 0);
              return () => {
                listeners.delete(callback);
              };
            },
          },
          navigate: { openThread },
          harnesses: { describe },
        }),
  };
  let active = options.session ?? null;
  const sessionListeners = new Set<(session: { id: string } | null) => void>();
  if (options.session !== undefined)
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
  const stop = activateWebHandoffs(api, {
    now: () => NOW,
    ...(options.onClaims ? { onClaims: options.onClaims } : {}),
  });
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const dispose of disposers) dispose();
  });
  return {
    api,
    stop,
    openThread,
    describe,
    listeners,
    push: (next: ThreadTreeSnapshot) => {
      for (const listener of [...listeners]) listener(next);
    },
    sessionListeners,
    open: (threadId: string | null) => {
      active = threadId;
      for (const listener of [...sessionListeners])
        listener(threadId === null ? null : { id: threadId });
    },
  };
}

const hidden = (element: Element) => element.hasAttribute(`data-cx-ext-${ID}-hidden`);

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** The line that folds a chain's older Threads, by the Thread the chain started from. */
function foldIn(scope: Element, chainKey: string): HTMLButtonElement {
  return must(
    scope.querySelector<HTMLButtonElement>(`[data-handoff-fold="${chainKey}"]`),
    `the line of the chain that started from ${chainKey}`,
  );
}

/** What a handoff group shows, in order: each Thread's row by its key, and the line. */
function shownIn(group: Element): (string | null | undefined)[] {
  return [...group.children].map((child) =>
    child.classList.contains("cxh-handoff-unit")
      ? child.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key")
      : child.className,
  );
}

describe("context handoffs on Web", () => {
  it("reads Web's row keys and writes Web's relative time", () => {
    expect(threadIdOfRowKey("recent:abc")).toBe("abc");
    expect(threadIdOfRowKey("session:abc")).toBe("abc");
    expect(threadIdOfRowKey("linked:codex-project:proj-1:abc")).toBe("abc");
    expect(threadIdOfRowKey("linked:remote:host-1:codex-project:proj-1:abc")).toBe("abc");
    expect(threadIdOfRowKey("linked:local-ws:abc")).toBe("abc");
    expect(threadIdOfRowKey("linked:abc")).toBeNull();
    expect(threadIdOfRowKey("linked::abc")).toBeNull();
    expect(threadIdOfRowKey("linked:codex-project:proj-1:")).toBeNull();
    expect(threadIdOfRowKey("workspace:codex-project:x")).toBeNull();
    expect(threadIdOfRowKey("section:pinned")).toBeNull();
    expect(threadIdOfRowKey("host:remote-1")).toBeNull();
    expect(threadIdOfRowKey("overflow:")).toBeNull();
    expect(threadIdOfRowKey("overflow:workspaces")).toBeNull();
    expect(threadIdOfRowKey("recent:overflow-children:parent-1")).toBeNull();
    expect(threadIdOfRowKey("session:overflow-children:parent-1")).toBeNull();
    expect(threadIdOfRowKey("linked:codex-project:proj-1:overflow-children:parent-1")).toBeNull();
    expect(threadIdOfRowKey("group:room-1")).toBeNull();
    expect(threadIdOfRowKey("recent-group:room-1")).toBeNull();
    expect(threadIdOfRowKey("pinned-group:room-1")).toBeNull();
    expect(threadIdOfRowKey("search:query")).toBeNull();
    expect(webTimeLabel(NOW - 30_000, NOW, true)).toBe("刚刚");
    expect(webTimeLabel(NOW - 2 * 86_400_000, NOW, true)).toBe("2天");
    expect(webTimeLabel(NOW - 3 * 3_600_000, NOW, false)).toBe("3h");
  });

  it("folds the older Thread under a line after the one that received context, and hands its copy presses", async () => {
    document.documentElement.lang = "zh-CN";
    const list = webSidebar();
    const claude = webRow(list, "claude", "评估第三方支付 SDK", "claude-code");
    const other = webRow(list, "other", "整理支付接入文档", "claude-code");
    const codex = webRow(list, "codex", "评估第三方支付 SDK", "codex");
    webApi(tree(SHOWN));
    await settle();

    expect(hidden(codex.branch)).toBe(true);
    expect(hidden(other.branch)).toBe(false);
    const group = must(claude.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(group.getAttribute("data-mode")).toBe("root");
    expect(claude.branch.lastElementChild).toBe(group);
    // Folded at first: the line says how many older Threads the chain has; none is copied.
    expect(foldIn(group, "codex").textContent).toBe("1 个已转接会话");
    expect(foldIn(group, "codex").getAttribute("aria-expanded")).toBe("false");
    expect(foldIn(group, "codex").getAttribute("aria-label")).toBe(
      "评估第三方支付 SDK，1 个已转接会话，展开",
    );
    expect(shownIn(group)).toEqual(["cxh-handoff-fold"]);

    // Expanded, the older Thread's copy follows the line.
    foldIn(group, "codex").click();
    expect(foldIn(group, "codex").textContent).toBe("收起已转接会话");
    expect(foldIn(group, "codex").getAttribute("aria-expanded")).toBe("true");
    expect(foldIn(group, "codex").getAttribute("aria-label")).toBe(
      "评估第三方支付 SDK，1 个已转接会话，收起",
    );
    expect(shownIn(group)).toEqual(["cxh-handoff-fold", "recent:codex"]);
    // Web's keyboard and motion code never take the mirror for one of its rows.
    expect(group.querySelector("[data-row-key]")).toBeNull();
    const mirror = must(
      group.querySelector<HTMLElement>('[data-cxh-row-key="recent:codex"]'),
      "older Thread's copy",
    );
    expect(mirror.textContent).toContain("评估第三方支付 SDK");
    expect(mirror.hasAttribute("draggable")).toBe(false);
    expect(mirror.hasAttribute("data-cxh-handed-off")).toBe(true);

    const presses: string[] = [];
    codex.row.addEventListener("click", () => presses.push("row"));
    codex.row.addEventListener("contextmenu", (event) =>
      presses.push(`menu@${String(event.clientX)},${String(event.clientY)}`),
    );
    const archive = codex.row.querySelector<HTMLButtonElement>('[aria-label="归档会话"]');
    archive?.addEventListener("click", () => presses.push("archive"));

    mirror.querySelector<HTMLElement>(".titleText")?.click();
    mirror.querySelector<HTMLElement>('[aria-label="归档会话"]')?.click();
    mirror.querySelector(".titleText")?.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 40,
        clientY: 50,
      }),
    );
    mirror.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.click();
    // The archive button's click bubbles to Web's row, as a press on Web's own button does.
    expect(presses).toEqual(["row", "archive", "row", "menu@40,50", "menu@0,0"]);

    // The mirror follows Web's row.
    const nativeTitle = codex.row.querySelector(".titleText");
    if (nativeTitle) nativeTitle.textContent = "改名后的标题";
    await settle();
    expect(group.querySelector('[data-cxh-row-key="recent:codex"]')?.textContent).toContain(
      "改名后的标题",
    );

    // Folded again, the copy goes.
    foldIn(group, "codex").click();
    expect(shownIn(group)).toEqual(["cxh-handoff-fold"]);
  });

  it("tells which Threads its groups hold, so a group chat leaves them to their handoff", async () => {
    const list = webSidebar();
    webRow(list, "claude", "评估第三方支付 SDK", "claude-code");
    webRow(list, "other", "整理支付接入文档", "claude-code");
    webRow(list, "codex", "评估第三方支付 SDK", "codex");
    const told: string[][] = [];
    const { stop } = webApi(tree(SHOWN), {
      onClaims: (threadIds) => told.push([...threadIds].sort()),
    });
    await settle();
    expect(told).toEqual([["claude", "codex"]]);
    stop();
    expect(told).toEqual([["claude", "codex"], []]);
  });

  it("draws a Thread Web shows nowhere from what the Thread tree says, and opens it when selected", async () => {
    document.documentElement.lang = "zh-CN";
    const list = webSidebar();
    const claude = webRow(list, "claude", "评估第三方支付 SDK", "claude-code");
    webRow(list, "other", "别的会话", "codex");
    const { openThread } = webApi(
      tree({
        claude: { harnessId: "claude-code", title: "评估第三方支付 SDK" },
        codex: { title: "评估第三方支付 SDK", updatedAtMs: NOW - 86_400_000 },
      }),
    );
    await settle();
    foldIn(claude.branch, "codex").click();

    const drawn = claude.branch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:codex"]');
    expect(drawn).not.toBeNull();
    expect(drawn?.querySelector(".titleText")?.textContent).toBe("评估第三方支付 SDK");
    expect(drawn?.querySelector(".time")?.textContent).toBe("1天");
    // The agent icon is copied from a row of the same agent, and Web's row buttons are left out.
    expect(drawn?.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe(
      "codex",
    );
    expect(drawn?.querySelector(".rowActions")).toBeNull();
    expect(drawn?.hasAttribute("data-cxh-handed-off")).toBe(true);

    drawn?.click();
    expect(openThread).toHaveBeenCalledWith("codex");
  });

  it("names an agent no row shows from codexhost's description of it", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Review", "claude-code");
    webApi(
      tree({ claude: { harnessId: "claude-code" }, codex: { harnessId: "gemini", title: "Plan" } }),
    );
    await settle();
    foldIn(claude.branch, "codex").click();

    const icon = claude.branch.querySelector<HTMLElement>(
      '[data-cxh-row-key="handoff:codex"] [data-harness-id]',
    );
    expect(icon?.getAttribute("data-harness-id")).toBe("gemini");
    expect(icon?.getAttribute("aria-label")).toBe("Gemini CLI");
    expect(icon?.querySelector("img")?.getAttribute("src")).toBe(
      "http://localhost/base/harness-icons/gemini",
    );
  });

  it("leaves out an archived Thread Web shows nowhere", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Review", "claude-code");
    webApi(
      tree({ claude: { harnessId: "claude-code" }, codex: { title: "Plan", archived: true } }),
    );
    await settle();

    expect(claude.branch.querySelector(".cxh-handoff")).toBeNull();
  });

  it("shows the whole group where the older Thread stands when it sorts first, and cleans up", async () => {
    const list = webSidebar();
    const codex = webRow(list, "codex", "Plan the run", "codex");
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    const { stop, listeners } = webApi(tree(SHOWN));
    await settle();

    expect(codex.branch.hasAttribute(`data-cx-ext-${ID}-anchor`)).toBe(true);
    expect(hidden(claude.branch)).toBe(true);
    const group = must(codex.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(group.getAttribute("data-mode")).toBe("virtual");
    // The newest Thread's copy first, then the line; the older Thread folded.
    expect(shownIn(group)).toEqual(["recent:claude", "cxh-handoff-fold"]);
    foldIn(group, "codex").click();
    expect(shownIn(group)).toEqual(["recent:claude", "cxh-handoff-fold", "recent:codex"]);
    const newest = must(group.querySelector('[data-cxh-row-key="recent:claude"]'), "newest");
    expect(newest.hasAttribute("data-cxh-handed-off")).toBe(false);

    stop();
    expect(listeners.size).toBe(0);
    expect(codex.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(codex.branch.hasAttribute(`data-cx-ext-${ID}-anchor`)).toBe(false);
    expect(hidden(claude.branch)).toBe(false);
  });

  it("follows the trees codexhost pushes", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    const codex = webRow(list, "codex", "Plan the run", "codex");
    const { push } = webApi(tree(SHOWN, {}));
    await settle();
    expect(claude.branch.querySelector(".cxh-handoff")).toBeNull();

    // A handoff starts the Thread that received context.
    push(tree(SHOWN));
    await settle();
    expect(claude.branch.querySelector(".cxh-handoff")).not.toBeNull();
    expect(hidden(codex.branch)).toBe(true);

    // A Thread whose row Web still shows keeps its place in the group, archived or not.
    push(tree({ ...SHOWN, codex: { archived: true } }));
    await settle();
    expect(claude.branch.querySelector(".cxh-handoff")).not.toBeNull();
  });

  it("leaves Web's sidebar alone on codexhost before 0.29.0", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    const codex = webRow(list, "codex", "Plan the run", "codex");
    webApi(null, { threads: false });
    await settle();

    expect(claude.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(codex.branch)).toBe(false);
  });
});

/** The rules of web.css `pick` chooses, with each selector on one line. */
function webCss(pick: (selector: string, body: string) => boolean) {
  // jsdom's URL would resolve the file against its page, so the path is joined by hand.
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//gu, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .map(([, selector = "", body = ""]) => ({
      selector: selector.replace(/\s+/gu, " ").trim(),
      body,
    }))
    .filter(({ selector, body }) => pick(selector, body));
}

/** Each Thread continues the one after it, so the chain reads in this order. */
function chainOf(ids: readonly string[]) {
  return Object.fromEntries(
    ids.slice(0, -1).map((id, index) => [
      id,
      { sourceThreadId: must(ids[index + 1], "source"), createdAtMs: 100 - index },
    ]),
  );
}

describe("the line that folds a Web handoff group's older Threads", () => {
  /** A chain whose Threads Web lists in the order given, newest first, each with `states`. */
  async function chain(
    ids: readonly string[],
    states: Record<string, RowState> = {},
    nodes: Record<string, TreeNodeInput> = {},
    session?: string,
    /** Threads below the chain's, by their parent; their nodes come from `nodes`. */
    parents: Record<string, string> = {},
  ) {
    const list = webSidebar();
    const rows = ids.map((id) => webRow(list, id, `Plan ${id}`, "codex", states[id] ?? {}));
    const api = webApi(
      tree(
        Object.fromEntries(
          [...ids, ...Object.keys(parents)].map((id) => [id, { title: `Plan ${id}`, ...nodes[id] }]),
        ),
        chainOf(ids),
        parents,
      ),
      session === undefined ? {} : { session },
    );
    await settle();
    const branch = must(rows[0], "newest row").branch;
    const chainKey = must(ids.at(-1), "where the chain started");
    return {
      ...api,
      rows,
      group: () => must(branch.querySelector<HTMLElement>(".cxh-handoff"), "group"),
      fold: () => foldIn(branch, chainKey),
      shown: () => shownIn(must(branch.querySelector<HTMLElement>(".cxh-handoff"), "group")),
    };
  }

  it("says how many older Threads it folds, then the running, waiting and unread ones, in either language", async () => {
    const ids = ["top", "m1", "m2", "m3", "m4", "origin"];
    // m1 runs as the Thread tree says, m2 waits and m3 is unread as Web marks their rows.
    const states: Record<string, RowState> = { m2: { status: "warning" }, m3: { status: "done" } };
    const nodes: Record<string, TreeNodeInput> = {
      m1: { status: "running" },
      origin: { status: "running" },
    };
    const parts = (fold: HTMLElement) =>
      [...fold.querySelectorAll<HTMLElement>("[data-cxh-activity]")].map((part) => [
        part.getAttribute("data-cxh-activity"),
        part.textContent,
      ]);

    document.documentElement.lang = "zh-CN";
    const zh = await chain(ids, states, nodes);
    expect(zh.fold().textContent).toBe("5 个已转接会话 · 2 运行中 · 1 待处理 · 1 未读");
    // As on Web's own summary line, a count that needs the user is colored with what leads it.
    expect(parts(zh.fold())).toEqual([
      ["running", " · 2 运行中"],
      ["pending", " · 1 待处理"],
      ["unread", " · 1 未读"],
    ]);
    expect(zh.fold().getAttribute("aria-label")).toBe(
      "Plan top，5 个已转接会话 · 2 运行中 · 1 待处理 · 1 未读，展开",
    );
    zh.fold().click();
    expect(zh.fold().textContent).toBe("收起已转接会话");
    expect(zh.fold().getAttribute("aria-label")).toBe("Plan top，5 个已转接会话，收起");
    zh.stop();
    document.body.replaceChildren();
    localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);

    document.documentElement.lang = "en";
    const en = await chain(ids, states, nodes);
    expect(en.fold().textContent).toBe("5 handed-off sessions · 2 running · 1 waiting · 1 unread");
    expect(en.fold().getAttribute("aria-label")).toBe(
      "Plan top, 5 handed-off sessions · 2 running · 1 waiting · 1 unread, expand",
    );
    en.fold().click();
    expect(en.fold().textContent).toBe("Collapse handed-off sessions");
    en.stop();
    document.body.replaceChildren();

    const one = await chain(["next", "first"]);
    expect(one.fold().textContent).toBe("1 handed-off session");
  });

  it("adds what waits or runs below the folded Threads, as the Thread tree says, in either language", async () => {
    // b handed to c, a to b. Web shows none of the Threads below: the Thread tree tells of them.
    const below = { a1: "a", a1x: "a1", b1: "b", b2: "b", b3: "b" };
    const nodes: Record<string, TreeNodeInput> = {
      // a's grandchild waits.
      a1x: { status: "waiting" },
      // b's child runs; its archived children count for nothing.
      b1: { status: "running" },
      b2: { status: "waiting", archived: true },
      b3: { status: "running", archived: true },
    };
    const lead = (fold: HTMLElement) =>
      [...fold.childNodes].map((node) =>
        node instanceof HTMLElement
          ? [node.getAttribute("data-cxh-activity") ?? "", node.textContent]
          : ["", node.textContent],
      );
    const reset = (api: { stop(): void }) => {
      api.stop();
      document.body.replaceChildren();
      localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
    };

    document.documentElement.lang = "zh-CN";
    const zh = await chain(["c", "b", "a"], {}, nodes, undefined, below);
    expect(zh.fold().textContent).toBe("2 个已转接会话 · 子会话 1 待处理 · 1 运行中");
    // The word before the counts keeps the line's color; each count takes its state's, with what
    // leads it, as on Web's own summary line.
    expect(lead(zh.fold())).toEqual([
      ["", "2 个已转接会话"],
      ["", " · 子会话 "],
      ["pending", "1 待处理"],
      ["running", " · 1 运行中"],
    ]);
    expect(zh.fold().getAttribute("aria-label")).toBe(
      "Plan c，2 个已转接会话 · 子会话 1 待处理 · 1 运行中，展开",
    );
    zh.fold().click();
    expect(zh.fold().textContent).toBe("收起已转接会话");
    reset(zh);

    document.documentElement.lang = "en";
    const en = await chain(["c", "b", "a"], {}, nodes, undefined, below);
    expect(en.fold().textContent).toBe("2 handed-off sessions · children: 1 waiting · 1 running");
    reset(en);

    // An older Thread's own state comes first; nothing below that is quiet adds a word.
    const own = await chain(["c", "b", "a"], {}, { a: { status: "running" } }, undefined, { a1: "a" });
    expect(own.fold().textContent).toBe("2 handed-off sessions · 1 running");
  });

  it("counts again when only a Thread below the folded ones starts or stops", async () => {
    document.documentElement.lang = "en";
    const below = { b1: "b" };
    const line = await chain(["c", "b"], {}, {}, undefined, below);
    expect(line.fold().textContent).toBe("1 handed-off session");
    // codexhost sends a new tree when b's child starts or stops; the handoffs stay as they were.
    const withChild = (status: "running" | "idle") =>
      tree(
        { c: { title: "Plan c" }, b: { title: "Plan b" }, b1: { title: "Plan b1", status } },
        chainOf(["c", "b"]),
        below,
      );
    line.push(withChild("running"));
    await settle();
    expect(line.fold().textContent).toBe("1 handed-off session · children: 1 running");
    line.push(withChild("idle"));
    await settle();
    expect(line.fold().textContent).toBe("1 handed-off session");
  });

  it("expands and collapses with a press, Enter or Space, keeping focus on the line", async () => {
    const tree3 = await chain(["c", "b", "a"]);
    const press = (key: string, repeat = false) =>
      tree3
        .fold()
        .dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
    tree3.fold().focus();
    press("Enter");
    expect(tree3.shown()).toEqual(["cxh-handoff-fold", "recent:b", "recent:a"]);
    expect(tree3.fold().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(tree3.fold());
    press(" ");
    expect(tree3.shown()).toEqual(["cxh-handoff-fold"]);
    expect(document.activeElement).toBe(tree3.fold());
    // A key held down does not toggle it again and again.
    press("Enter", true);
    expect(tree3.shown()).toEqual(["cxh-handoff-fold"]);
  });

  it("remembers in this browser the chains expanded by hand, by the Thread each started from", async () => {
    const saved = () => JSON.parse(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "[]") as unknown;
    const first = await chain(["c", "b", "a"]);
    expect(saved()).toEqual([]);
    first.fold().click();
    expect(saved()).toEqual(["a"]);
    first.stop();
    document.body.replaceChildren();

    // The page opens again: the chain is expanded as it was left.
    const again = await chain(["c", "b", "a"]);
    expect(again.fold().getAttribute("aria-expanded")).toBe("true");
    expect(again.shown()).toEqual(["cxh-handoff-fold", "recent:b", "recent:a"]);
    again.fold().click();
    expect(saved()).toEqual([]);
    again.stop();
    document.body.replaceChildren();

    // Only the latest ones, up to a limit.
    localStorage.setItem(
      WEB_HANDOFF_FOLDS_KEY,
      JSON.stringify(Array.from({ length: 200 }, (_, index) => `k${String(index)}`)),
    );
    const full = await chain(["c", "b", "a"]);
    full.fold().click();
    const latest = saved() as string[];
    expect(latest).toHaveLength(200);
    expect(latest.at(-1)).toBe("a");
    expect(latest).not.toContain("k0");
  });

  it("expands the chain of an older Thread that is open, for this window only", async () => {
    const tree3 = await chain(["c", "b", "a"], {}, {}, "b");
    expect(tree3.shown()).toEqual(["cxh-handoff-fold", "recent:b", "recent:a"]);
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();

    // Collapsed by hand, it stays collapsed while that Thread is open, and when another opens.
    tree3.fold().click();
    expect(tree3.shown()).toEqual(["cxh-handoff-fold"]);
    tree3.open("c");
    await settle();
    expect(tree3.shown()).toEqual(["cxh-handoff-fold"]);
    // An older Thread opened again expands its chain again; nothing is remembered for it.
    tree3.open("a");
    await settle();
    expect(tree3.shown()).toEqual(["cxh-handoff-fold", "recent:b", "recent:a"]);
    expect(JSON.parse(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "[]")).toEqual([]);
  });

  it("follows the older Threads' states", async () => {
    const tree3 = await chain(["c", "b", "a"]);
    expect(tree3.fold().textContent).toBe("2 handed-off sessions");
    tree3.push(
      tree(
        { c: { title: "Plan c" }, b: { title: "Plan b", status: "running" }, a: { title: "Plan a" } },
        chainOf(["c", "b", "a"]),
      ),
    );
    await settle();
    expect(tree3.fold().textContent).toBe("2 handed-off sessions · 1 running");
    // Web marks a's row unread.
    must(tree3.rows[2], "a's row").row.querySelector(".time")?.setAttribute("data-session-status", "done");
    await settle();
    expect(tree3.fold().textContent).toBe("2 handed-off sessions · 1 running · 1 unread");
  });

  it("starts under the newest Thread's title, measured from the rows as laid out", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    webRow(list, "codex", "Plan the run", "codex");
    const title = must(claude.row.querySelector<HTMLElement>("[data-session-title]"), "title");
    // Web's layout: the list at x=12, the title 30px into the row; the group after the row.
    const layout = (element: HTMLElement) => {
      if (element === list) return { top: 100, left: 12, height: 200, parent: null };
      if (element === claude.branch) return { top: 0, left: 0, height: 68, parent: list };
      if (element === claude.row) return { top: 0, left: 0, height: 32, parent: claude.branch };
      if (element === title) return { top: 6, left: 30, height: 20, parent: claude.row };
      if (element.classList.contains("cxh-handoff"))
        return { top: 34, left: 0, height: 24, parent: claude.branch };
      return { top: 0, left: 0, height: 0, parent: null };
    };
    const spies = [
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return layout(this).top;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return layout(this).left;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return layout(this).height;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return layout(this).parent;
      }),
    ];
    try {
      webApi(tree(SHOWN));
      await settle();
      const group = must(claude.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
      expect(group.style.getPropertyValue("--cxh-title-x")).toBe("30px");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("reads as Web's own summary line, and draws no line, arrowhead or mark beside the group", async () => {
    const [line] = webCss((selector) => selector === ".cxh-handoff-summary");
    const body = must(line, "the line's rule").body;
    for (const declaration of [
      "font-size: 11px;",
      "line-height: 18px;",
      "padding: 2px 8px;",
      "border-radius: 6px;",
    ])
      expect(body).toContain(declaration);
    expect(body).toMatch(/color:\s*var\(\s*--dsw-alias-label-tertiary\b/u);
    expect(body).toMatch(/margin-inline-start:\s*calc\(var\(--cxh-title-x/u);

    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
      "utf8",
    );
    for (const gone of [
      "data-handoff=",
      "--cxh-rail",
      "cxh-handoff-pill",
      "cxh-handoff-dot",
      'viewBox="0 0 11 10"',
    ])
      expect(css, gone).not.toContain(gone);

    const tree3 = await chain(["c", "b", "a"]);
    tree3.fold().click();
    expect(document.querySelector("[data-handoff]")).toBeNull();
    expect(document.querySelector('[style*="--cxh-rail"]')).toBeNull();
  });
});

describe("the older Threads of a Web handoff group", () => {
  /**
   * The rules that set an older Thread back: its own row's title in Web's tertiary label color,
   * and its agent icon at 0.45.
   */
  function olderSelectors(): { title: string; icon: string } {
    const title = webCss(
      (selector, body) =>
        selector.includes("[data-cxh-handed-off]") && body.includes("--dsw-alias-label-tertiary"),
    );
    const icon = webCss(
      (selector, body) => selector.includes("[data-cxh-handed-off]") && /opacity:\s*0\.45/u.test(body),
    );
    expect(title).toHaveLength(1);
    expect(icon).toHaveLength(1);
    const titleRule = must(title[0], "older title rule");
    // Only the title's color and the icon's opacity change; the state's mark keeps its own.
    expect(titleRule.selector).toMatch(/\[data-session-title\]$/u);
    expect(titleRule.body.trim()).toMatch(/^color:\s*var\(\s*--dsw-alias-label-tertiary\b[^;]*;$/u);
    const iconRule = must(icon[0], "older icon rule");
    // The agent icon, or on a row without one, the stand-in the extension marks in its place.
    expect(iconRule.selector).toMatch(/:is\(\[data-cxh-icon\], \[data-harness-id\]\)$/u);
    return { title: titleRule.selector, icon: iconRule.selector };
  }

  /** The title of a Thread's own row in the group, whether Web shows its row or not. */
  function rowIn(scope: Element, threadId: string): Element {
    return must(
      scope.querySelector(
        `:is([data-cxh-row-key="recent:${threadId}"], [data-cxh-row-key="handoff:${threadId}"])`,
      ),
      `${threadId} row`,
    );
  }
  const titleIn = (scope: Element, threadId: string) =>
    must(rowIn(scope, threadId).querySelector("[data-session-title]"), `${threadId} title`);

  it("sets the older Threads back, unless one is running, waiting, unread or open", async () => {
    const ids = [
      "newest",
      "idle",
      "run",
      "wait",
      "unread",
      "open",
      "drawnIdle",
      "drawnRun",
      "drawnWait",
    ] as const;
    const list = webSidebar();
    const newest = webRow(list, "newest", "Plan newest", "claude-code");
    webRow(list, "idle", "Plan idle", "codex", { summary: true });
    webRow(list, "run", "Plan run", "codex", { status: "ongoing" });
    webRow(list, "wait", "Plan wait", "codex", { status: "warning" });
    webRow(list, "unread", "Plan unread", "codex", { status: "done" });
    webRow(list, "open", "Plan open", "codex", { current: true });
    // Web shows the last three nowhere: they are drawn from what the Thread tree says.
    const nodes: Record<string, TreeNodeInput> = Object.fromEntries(
      ids.map((id) => [id, { title: `Plan ${id}` }]),
    );
    nodes.drawnRun = { title: "Plan drawnRun", status: "running" };
    nodes.drawnWait = { title: "Plan drawnWait", status: "waiting" };
    webApi(tree(nodes, chainOf(ids)), { session: "open" });
    await settle();

    const group = must(newest.branch.querySelector(".cxh-handoff"), "group");
    // The open Thread is an older one, so the chain shows expanded.
    expect(foldIn(group, "drawnWait").getAttribute("aria-expanded")).toBe("true");
    const { title: older, icon } = olderSelectors();
    // The newest Thread keeps Web's own row, which the extension leaves as it is.
    const title = (id: string) =>
      id === "newest"
        ? must(newest.row.querySelector("[data-session-title]"), "newest title")
        : titleIn(group, id);
    const iconOf = (id: string) =>
      must(rowIn(group, id).querySelector("[data-harness-id]"), `${id} icon`);
    const setBack = () => ids.filter((id) => title(id).matches(older));
    expect(setBack()).toEqual(["idle", "drawnIdle"]);
    expect(ids.slice(1).filter((id) => iconOf(id).matches(icon))).toEqual(["idle", "drawnIdle"]);
    expect(group.querySelectorAll("[data-cxh-row-key]")).toHaveLength(ids.length - 1);

    // Keyboard focus on an older Thread's row, its summary line included, brings it forward.
    const summary = must(
      group.querySelector<HTMLElement>('[data-cxh-row-key="recent:idle"] [data-thread-summary]'),
      "summary line",
    );
    summary.focus();
    expect(setBack()).toEqual(["drawnIdle"]);
    expect(iconOf("idle").matches(icon)).toBe(false);
    summary.blur();
    expect(setBack()).toEqual(["idle", "drawnIdle"]);

    // So does the pointer: jsdom matches :hover from the latest mouse event.
    titleIn(group, "drawnIdle").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(setBack()).toEqual(["idle"]);
  });

  it("keeps an older Thread Web shows nowhere as it is while it is open, running or waiting", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    const nodes = { claude: { harnessId: "claude-code" }, codex: { title: "Plan the run" } };
    const { open, push } = webApi(tree(nodes), { session: "codex" });
    await settle();
    const { title: older } = olderSelectors();
    const setBack = () => titleIn(claude.branch, "codex").matches(older);
    expect(setBack()).toBe(false);

    open("claude");
    await settle();
    expect(setBack()).toBe(true);

    push(tree({ ...nodes, codex: { ...nodes.codex, status: "running" } }));
    await settle();
    expect(setBack()).toBe(false);
    push(tree({ ...nodes, codex: { ...nodes.codex, status: "waiting" } }));
    await settle();
    expect(setBack()).toBe(false);
    push(tree({ ...nodes, codex: { ...nodes.codex, status: "idle" } }));
    await settle();
    expect(setBack()).toBe(true);
  });

  it("sets back only the older Thread's own row in a group drawn where it stands", async () => {
    const list = webSidebar();
    const codex = webRow(list, "codex", "Plan the run", "codex", { summary: true });
    // A delegated Thread of the older one, in Web's group of its children.
    const children = document.createElement("div");
    children.setAttribute("role", "group");
    codex.branch.append(children);
    const child = webRow(children, "child", "Check the inputs", "codex");
    child.row.setAttribute("data-thread-depth", "1");
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    webApi(tree(SHOWN));
    await settle();

    const group = must(codex.branch.querySelector(".cxh-handoff"), "group");
    expect(group.getAttribute("data-mode")).toBe("virtual");
    expect(hidden(claude.branch)).toBe(true);
    foldIn(group, "codex").click();
    const { title: older, icon } = olderSelectors();
    expect(titleIn(group, "claude").matches(older)).toBe(false);
    expect(titleIn(group, "codex").matches(older)).toBe(true);
    expect(titleIn(group, "child").matches(older)).toBe(false);
    expect(must(rowIn(group, "child").querySelector("[data-harness-id]"), "icon").matches(icon)).toBe(
      false,
    );
  });
});

describe("external handoff links on Web", () => {
  it("draws external handoff links on codexhost:thread-links, honors host precedence and corroboration, and clears on empty snapshot", async () => {
    document.documentElement.lang = "zh-CN";
    const list = webSidebar();
    const successor = webRow(list, "ext-next", "续接新会话", "claude-code");
    const origin = webRow(list, "ext-origin", "原始对话", "codex");
    const { stop } = webApi(
      tree(
        {
          // Host node with unknown status and no title (normally excluded when no native row).
          "host-backed": { harnessId: "gemini", status: "unknown" },
        },
        {},
      ),
    );
    await settle();
    expect(successor.branch.querySelector(".cxh-handoff")).toBeNull();

    const snapshot: ThreadLinksV1 = {
      ...createEmptyThreadLinks("example-plugin"),
      links: [
        { target: "ext-next", source: "ext-origin", createdAtMs: 200 },
        { target: "ext-origin", source: "host-backed", createdAtMs: 100 },
        // Unanchored pair: neither endpoint has a visible native row.
        { target: "ghost-next", source: "ghost-origin", createdAtMs: 300 },
      ],
      endpoints: {
        "ext-next": { harnessId: "claude-code", title: "续接新会话", status: "running" },
        "ext-origin": { harnessId: "codex", title: "原始对话", status: "idle" },
        "host-backed": { harnessId: "codex", title: "External Title", status: "waiting" },
        "ghost-next": { status: "unknown" },
        "ghost-origin": { status: "unknown" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();

    const group = must(successor.branch.querySelector(".cxh-handoff"), "external handoff group");
    expect(hidden(origin.branch)).toBe(true);
    // host-backed takes codexhost's state, unknown, not the link's: nothing on the line for it.
    expect(foldIn(group, "host-backed").textContent).toBe("2 个已转接会话");
    foldIn(group, "host-backed").click();
    expect(group.querySelector('[data-cxh-row-key="recent:ext-origin"]')).not.toBeNull();
    // Corroborated titleless unknown-status endpoint without a native row is drawn using host's fields (`gemini`, not `waiting`).
    const drawnBacked = must(
      group.querySelector<HTMLElement>('[data-cxh-row-key="handoff:host-backed"]'),
      "drawn host-backed row",
    );
    expect(drawnBacked.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe(
      "gemini",
    );
    expect(drawnBacked.querySelector(".titleText")?.textContent).toBe("Gemini CLI");
    expect(drawnBacked.getAttribute("data-cxh-thread-status")).toBeNull();
    // Unanchored external link without any visible native row is not drawn.
    expect(document.querySelector('[data-cxh-row-key="handoff:ghost-next"]')).toBeNull();
    expect(document.querySelector('[data-handoff-fold="ghost-origin"]')).toBeNull();

    // Valid empty snapshot clears that provider's links.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks("example-plugin") }),
    );
    await settle();
    expect(successor.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(origin.branch)).toBe(false);

    // After dispose, subsequent link events are ignored.
    stop();
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();
    expect(successor.branch.querySelector(".cxh-handoff")).toBeNull();
  });

  it("draws links from two providers together and clears only the provider that sends an empty snapshot", async () => {
    const list = webSidebar();
    const a2 = webRow(list, "a2", "Alpha Next", "claude-code");
    const a1 = webRow(list, "a1", "Alpha Start", "codex");
    const b2 = webRow(list, "b2", "Beta Next", "claude-code");
    const b1 = webRow(list, "b1", "Beta Start", "codex");
    webApi(tree({}, {}));
    await settle();

    const alpha: ThreadLinksV1 = {
      ...createEmptyThreadLinks("alpha-plugin"),
      links: [{ target: "a2", source: "a1", createdAtMs: 100 }],
      endpoints: {
        a2: { harnessId: "claude-code", title: "Alpha Next", status: "idle" },
        a1: { harnessId: "codex", title: "Alpha Start", status: "idle" },
      },
    };
    const beta: ThreadLinksV1 = {
      ...createEmptyThreadLinks("beta-plugin"),
      links: [{ target: "b2", source: "b1", createdAtMs: 200 }],
      endpoints: {
        b2: { harnessId: "claude-code", title: "Beta Next", status: "idle" },
        b1: { harnessId: "codex", title: "Beta Start", status: "idle" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: alpha }));
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: beta }));
    await settle();

    expect(a2.branch.querySelector('[data-handoff-fold="a1"]')).not.toBeNull();
    expect(b2.branch.querySelector('[data-handoff-fold="b1"]')).not.toBeNull();

    // Clearing alpha-plugin removes only alpha's link; beta's link stays drawn.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks("alpha-plugin") }),
    );
    await settle();
    expect(a2.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(a1.branch)).toBe(false);
    expect(b2.branch.querySelector('[data-handoff-fold="b1"]')).not.toBeNull();
    expect(hidden(b1.branch)).toBe(true);
  });

  it("leaves the sidebar unchanged when a link snapshot arrives after unload", async () => {
    const list = webSidebar();
    const successor = webRow(list, "ext-next", "Next", "claude-code");
    const origin = webRow(list, "ext-origin", "Origin", "codex");
    const { stop } = webApi(tree({}, {}));
    await settle();

    stop();
    const beforeHtml = list.innerHTML;
    const snapshot: ThreadLinksV1 = {
      ...createEmptyThreadLinks("example-plugin"),
      links: [{ target: "ext-next", source: "ext-origin", createdAtMs: 500 }],
      endpoints: {
        "ext-next": { harnessId: "claude-code", title: "Next", status: "running" },
        "ext-origin": { harnessId: "codex", title: "Origin", status: "idle" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();

    expect(list.innerHTML).toBe(beforeHtml);
    expect(successor.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(origin.branch)).toBe(false);
  });

  it("ignores conversation-area streaming without querying added nodes or rescheduling", async () => {
    const list = webSidebar();
    const sidebar = must(list.closest<HTMLElement>('[data-cx-region="sidebar"]'), "sidebar");
    const next = webRow(list, "next", "Next", "claude-code");
    const prev = webRow(list, "prev", "Prev", "codex");
    webApi(
      tree(
        {
          next: { harnessId: "claude-code", title: "Next", status: "idle" },
          prev: { harnessId: "codex", title: "Prev", status: "idle" },
        },
        { next: { sourceThreadId: "prev", createdAtMs: 5 } },
      ),
    );
    await settle();
    expect(next.branch.querySelector(".cxh-handoff")).not.toBeNull();
    expect(hidden(prev.branch)).toBe(true);

    const conversation = document.createElement("main");
    conversation.setAttribute("data-cx-region", "conversation");
    document.body.append(conversation);
    await settle();

    const sidebarScanSpy = vi.spyOn(sidebar, "querySelectorAll");
    const msg = document.createElement("div");
    msg.innerHTML = `<pre><code>streaming code block</code></pre>`;
    const msgQuerySpy = vi.spyOn(msg, "querySelector");
    conversation.append(msg);
    msg.remove();
    await settle();

    expect(msgQuerySpy).not.toHaveBeenCalled();
    expect(sidebarScanSpy).not.toHaveBeenCalled();
  });

  it("rebinds when the sidebar is replaced and still reacts to document lang changes", async () => {
    document.documentElement.lang = "en";
    const shell = document.createElement("div");
    shell.setAttribute("data-cx-region", "app");
    const conversation = document.createElement("main");
    conversation.setAttribute("data-cx-region", "conversation");
    shell.append(conversation);
    document.body.append(shell);

    const buildSidebar = () => {
      const wrapper = document.createElement("div");
      const region = document.createElement("div");
      region.setAttribute("data-cx-region", "sidebar");
      const list = document.createElement("div");
      list.setAttribute("role", "group");
      region.append(list);
      wrapper.append(region);
      const top = webRow(list, "step4", "Top", "claude-code");
      const origin = webRow(list, "origin", "Origin", "codex");
      return { wrapper, region, top, origin };
    };

    const first = buildSidebar();
    shell.prepend(first.wrapper);
    webApi(
      tree(
        {
          step4: { harnessId: "claude-code", title: "Top", status: "idle" },
          step3: { harnessId: "codex", title: "Step 3", status: "idle" },
          step2: { harnessId: "codex", title: "Step 2", status: "idle" },
          step1: { harnessId: "codex", title: "Step 1", status: "idle" },
          origin: { harnessId: "codex", title: "Origin", status: "idle" },
        },
        {
          step4: { sourceThreadId: "step3", createdAtMs: 400 },
          step3: { sourceThreadId: "step2", createdAtMs: 300 },
          step2: { sourceThreadId: "step1", createdAtMs: 200 },
          step1: { sourceThreadId: "origin", createdAtMs: 100 },
        },
      ),
    );
    await settle();
    const line = (branch: Element) => branch.querySelector('[data-handoff-fold="origin"]')?.textContent;
    expect(line(first.top.branch)).toBe("4 handed-off sessions");

    // Remount the sidebar (e.g. desktop <-> phone drawer switch).
    first.wrapper.remove();
    const second = buildSidebar();
    shell.prepend(second.wrapper);
    await settle();
    expect(line(second.top.branch)).toBe("4 handed-off sessions");
    expect(hidden(second.origin.branch)).toBe(true);

    // Changing documentElement.lang updates the localized line.
    document.documentElement.lang = "zh-CN";
    await settle();
    expect(line(second.top.branch)).toBe("4 个已转接会话");

    // Streaming outside the remounted sidebar still does not query added nodes.
    const msg = document.createElement("article");
    msg.innerHTML = `<p>streamed text</p>`;
    const msgQuerySpy = vi.spyOn(msg, "querySelector");
    conversation.append(msg);
    await settle();
    expect(msgQuerySpy).not.toHaveBeenCalled();
  });
});

/** A Thread in codexhost Web's sidebar from 0.37.2 on. */
interface Listed {
  id: string;
  /** Pinned: Web lists it in Pinned too, and its rows say so. */
  pinned?: boolean;
  /** `data-session-status` of the row's time. */
  status?: "ongoing" | "warning" | "done";
  /** Agent icon on the row (defaults to `"codex"` unless `roleAvatar` is set). */
  agent?: string;
  /** Group member prefix before the title, as codexhost 0.38.0 renders it. */
  group?: { roomId: string; name: string };
  /** Role badge before the title, and by default its circular avatar in place of an agent icon. */
  role?: string;
  /** Whether the row shows a Role avatar instead of an agent icon (defaults to `Boolean(role)`). */
  roleAvatar?: boolean;
  /** Extra class on the row, to tell which row `templateRow()` copied. */
  rowClass?: string;
  /** `aria-selected="true"` on the row. */
  selected?: boolean;
  /** `aria-current="page"` on the row. */
  current?: boolean;
  /** Nesting depth (`0` for root, `1` for direct child). */
  depth?: number;
  /** Direct children rendered under this branch in Web's `[role="group"]`. */
  children?: readonly Listed[];
}

/**
 * A branch of codexhost Web 0.37.2+'s sidebar (SessionRow.tsx), with the hooks Web gives it: the
 * row inside Web's hover card; the title in a group with what Web sets before it, so nothing
 * follows the title; then the end of the row, the time and Web's row buttons
 * (`[data-row-actions]`), which take the time's place under the pointer. Pinned lists a Thread
 * under a `session:` key, Recent under `recent:`, and cross-project copies under
 * `linked:<group.key>:`; the rows of a pinned Thread say so. Group member and Role rows carry
 * `[data-group-prefix]`, `[data-role-badge]` and `[data-role-avatar]` in place of
 * `[data-harness-id]`.
 */
function currentBranch(key: string, thread: Listed): HTMLElement {
  const pinned = thread.pinned === true;
  const depth = thread.depth ?? 0;
  const agent = thread.agent ?? "codex";
  const hasRoleAvatar = thread.roleAvatar ?? Boolean(thread.role);
  const identity = hasRoleAvatar
    ? `<span role="img" aria-label="${thread.role ?? "Reviewer"} · Pi" data-role-avatar=""><img alt="" width="22" height="22"></span>`
    : `<span data-harness-id="${agent}" role="img" aria-label="${agent === "codex" ? "Codex" : agent}"><svg></svg></span>`;
  const groupPrefix = thread.group
    ? `<span data-group-prefix="" data-group-room-id="${thread.group.roomId}"><span>${thread.group.name}</span><span>/</span></span>`
    : "";
  const roleBadge = thread.role ? `<span data-role-badge="">${thread.role}</span>` : "";
  const rowClass = thread.rowClass ? `sessionRow ${thread.rowClass}` : "sessionRow";
  const selected = thread.selected === true || thread.current === true;
  const currentAttr = thread.current === true ? ' aria-current="page"' : "";
  const expandedAttr = thread.children?.length ? ' aria-expanded="true"' : "";
  const holder = document.createElement("div");
  holder.innerHTML = `<div class="branch" data-thread-branch="${thread.id}"><span class="hoverCard"><div data-row-key="${key}:${thread.id}" data-thread-depth="${String(depth)}" data-thread-sortable="${String(key === "recent")}" data-thread-pinned="${String(pinned)}" role="treeitem" aria-selected="${String(selected)}"${currentAttr}${expandedAttr} aria-level="${String(depth + 1)}" tabindex="-1" draggable="true" class="${rowClass}"><div class="sessionMain"><span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;">${identity}</div><span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span></span><span class="titleGroup"><div data-slot="sidebar.session.row.titlePrefix" style="display: contents;">${groupPrefix}${roleBadge}</div><span data-session-title="true" class="title"><span class="titleText">Plan ${thread.id}</span></span></span><span class="trailing"><span class="time"${thread.status ? ` data-session-status="${thread.status}"` : ""}>5天</span><span data-row-actions="" class="rowActions"><span><button type="button" aria-label="会话“Plan ${thread.id}”的操作" aria-haspopup="menu" aria-expanded="false"><svg></svg></button></span><span class="quickActions"><div data-slot="sidebar.workspaces.session.row.action" style="display: contents;"><button type="button" aria-label="归档会话"><svg></svg></button><button type="button" aria-label="${pinned ? "取消置顶" : "置顶会话"}"><svg></svg></button></div></span></span></span></div></div></span><span role="status"></span></div>`;
  const branch = must(holder.firstElementChild as HTMLElement | null, `${thread.id}'s branch`);
  if (thread.children?.length) {
    const group = document.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("data-thread-guide", "");
    for (const child of thread.children) {
      group.append(currentBranch(key, { ...child, depth: depth + 1 }));
    }
    branch.append(group);
  }
  return branch;
}

/**
 * codexhost Web 0.37.2's sidebar (WorkspaceBrowser.tsx): Pinned, marked `data-sidebar-pinned`, lists
 * the pinned Threads after its heading; Recent lists the latest Threads, pinned ones too; a project
 * lists its own. `marked: false` is a codexhost that does not mark Pinned.
 */
function currentSidebar(layout: {
  pinned?: readonly Listed[];
  recent?: readonly Listed[];
  projects?: readonly (readonly Listed[])[];
  marked?: boolean;
}): { pinned: HTMLElement | null; recent: HTMLElement | null; projects: HTMLElement[] } {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const threads = document.createElement("div");
  threads.setAttribute("role", "tree");
  region.append(threads);
  let pinned: HTMLElement | null = null;
  if (layout.pinned) {
    pinned = document.createElement("div");
    pinned.setAttribute("role", "group");
    pinned.setAttribute("aria-label", "置顶");
    if (layout.marked !== false) pinned.setAttribute("data-sidebar-pinned", "true");
    pinned.innerHTML =
      '<div role="treeitem" tabindex="0" data-row-key="section:pinned" aria-expanded="true">置顶</div>';
    for (const thread of layout.pinned) pinned.append(currentBranch("session", thread));
    threads.append(pinned);
  }
  const listOf = (key: "session" | "recent", listed: readonly Listed[]): HTMLElement => {
    const section = document.createElement("div");
    section.setAttribute("data-sidebar-group", "");
    const list = document.createElement("div");
    list.setAttribute("role", "group");
    for (const thread of listed) list.append(currentBranch(key, thread));
    section.append(list);
    threads.append(section);
    return list;
  };
  const recent = layout.recent ? listOf("recent", layout.recent) : null;
  const projects = (layout.projects ?? []).map((listed) => listOf("session", listed));
  document.body.append(region);
  return { pinned, recent, projects };
}

/** A Thread's branch among the branches of a list. */
function branchIn(list: Element | null | undefined, threadId: string): HTMLElement {
  return must(
    list?.querySelector<HTMLElement>(`:scope > [data-thread-branch="${threadId}"]`),
    `${threadId}'s branch`,
  );
}

/** The marks the extension set on an element of Web's. */
const marksOf = (element: Element) =>
  element.getAttributeNames().filter((name) => name.startsWith("data-cx-ext-"));

const MOUNT = "[data-cx-web-ext-mount]";

describe("the lists a Web handoff chain shows in", () => {
  /** b continues a, which handed its context off to it; x stands on its own. */
  const continued = () =>
    tree(
      {
        a: { harnessId: "claude-code", title: "Plan a" },
        b: { title: "Plan b", updatedAtMs: NOW - 60_000 },
        x: { title: "Plan x" },
      },
      { b: { sourceThreadId: "a", createdAtMs: 5 } },
    );
  const pinnedA: Listed = { id: "a", pinned: true };
  const pinnedB: Listed = { id: "b", pinned: true };

  /** What pressing a button of a copy does to Web's own button: the buttons that got a click. */
  const presses = (branch: Element, ...labels: string[]): string[] => {
    const got: string[] = [];
    for (const label of labels)
      branch
        .querySelector(`[aria-label="${label}"]`)
        ?.addEventListener("click", () => got.push(label));
    return got;
  };
  const pressGlyph = (copy: Element, label: string): void => {
    must(copy.querySelector(`[aria-label="${label}"] svg`), `${label}'s glyph`).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }),
    );
  };

  // Pinned shows a chain only where it lists the newest Thread, the one that received context last.

  it("leaves Pinned alone when only the older Thread of a chain is pinned, and folds it under the newest Thread where Recent lists that", async () => {
    document.documentElement.lang = "zh-CN";
    const page = currentSidebar({ pinned: [pinnedA], recent: [{ id: "b" }, pinnedA] });
    const pinned = must(page.pinned, "Pinned");
    const before = pinned.outerHTML;
    webApi(continued());
    await settle();

    // The pinned row is Web's own, with Web's way to unpin it, and nothing of the newest Thread is
    // drawn or copied into Pinned.
    expect(pinned.outerHTML).toBe(before);
    expect(pinned.querySelector(MOUNT)).toBeNull();
    expect(marksOf(branchIn(page.pinned, "a"))).toEqual([]);
    expect(pinned.querySelector("[data-handoff-fold], [data-cxh-row-key]")).toBeNull();
    // Recent holds the chain where the newest Thread stands; the pinned one folds under it.
    const group = must(
      branchIn(page.recent, "b").querySelector<HTMLElement>(".cxh-handoff"),
      "group in Recent",
    );
    expect(group.getAttribute("data-mode")).toBe("root");
    expect(hidden(branchIn(page.recent, "a"))).toBe(true);
    expect(shownIn(group)).toEqual(["cxh-handoff-fold"]);
    expect(foldIn(group, "a").textContent).toBe("1 个已转接会话");
  });

  it("leaves Pinned alone when no list shows the newest Thread of a pinned older one, and draws it in Recent", async () => {
    const page = currentSidebar({ pinned: [pinnedA], recent: [pinnedA, { id: "x" }] });
    const pinned = must(page.pinned, "Pinned");
    const before = pinned.outerHTML;
    webApi(continued());
    await settle();

    expect(pinned.outerHTML).toBe(before);
    // In Recent, the newest Thread is drawn where the pinned one stands, the line after it.
    const host = branchIn(page.recent, "a");
    expect(marksOf(host)).toEqual([`data-cx-ext-${ID}-anchor`]);
    const group = must(host.querySelector<HTMLElement>(".cxh-handoff"), "group in Recent");
    expect(group.getAttribute("data-mode")).toBe("virtual");
    expect(shownIn(group)).toEqual(["handoff:b", "cxh-handoff-fold"]);
  });

  it("leaves Pinned alone when the pinned Thread is the one that carried the work and the Thread handed the progress back is not pinned", async () => {
    // a handed its context to b (5); b handed its progress back to a (9): a is the head again.
    const handedBack = tree(
      { a: { harnessId: "claude-code", title: "Plan a" }, b: { title: "Plan b" } },
      { b: { sourceThreadId: "a", createdAtMs: 5 } },
      {},
      { a: { sourceThreadId: "b", createdAtMs: 9 } },
    );
    document.documentElement.lang = "zh-CN";
    const page = currentSidebar({ pinned: [pinnedB], recent: [{ id: "a" }, pinnedB] });
    const pinned = must(page.pinned, "Pinned");
    const before = pinned.outerHTML;
    webApi(handedBack);
    await settle();

    expect(pinned.outerHTML).toBe(before);
    expect(pinned.querySelector(MOUNT)).toBeNull();
    // Recent: a heads the chain, b, which carried the work, folded under it.
    const group = must(
      branchIn(page.recent, "a").querySelector<HTMLElement>(".cxh-handoff"),
      "group in Recent",
    );
    expect(group.getAttribute("data-mode")).toBe("root");
    expect(hidden(branchIn(page.recent, "b"))).toBe(true);
    expect(foldIn(group, "a").textContent).toBe("1 个已转接会话");
  });

  it("takes a list whose rows are all pinned for Pinned on a codexhost that does not mark it, and leaves it alone", async () => {
    const page = currentSidebar({ pinned: [pinnedA], recent: [pinnedA, { id: "x" }], marked: false });
    const pinned = must(page.pinned, "Pinned");
    const before = pinned.outerHTML;
    webApi(continued());
    await settle();

    expect(pinned.outerHTML).toBe(before);
    expect(
      shownIn(must(branchIn(page.recent, "a").querySelector(".cxh-handoff"), "group in Recent")),
    ).toEqual(["handoff:b", "cxh-handoff-fold"]);
    expect(marksOf(branchIn(page.recent, "x"))).toEqual([]);
  });

  it("copies the pinned older Thread's row in Pinned into Recent's chain when Recent does not list it, and leaves Pinned as it is", async () => {
    // A codexhost that does not list a pinned Thread in Recent too: Recent has the newest Thread.
    const page = currentSidebar({ pinned: [pinnedA], recent: [{ id: "b" }, { id: "x" }] });
    const pinned = must(page.pinned, "Pinned");
    const before = pinned.outerHTML;
    webApi(continued());
    await settle();

    const group = must(
      branchIn(page.recent, "b").querySelector<HTMLElement>(".cxh-handoff"),
      "group in Recent",
    );
    expect(group.getAttribute("data-mode")).toBe("root");
    foldIn(group, "a").click();
    // The older Thread's row is Web's only in Pinned: Recent copies it, in place of one drawn, and
    // its way to unpin acts on the row in Pinned, which stays as Web draws it.
    expect(shownIn(group)).toEqual(["cxh-handoff-fold", "session:a"]);
    const unpinned = presses(branchIn(page.pinned, "a"), "取消置顶");
    pressGlyph(must(group.querySelector<HTMLElement>('[data-cxh-row-key="session:a"]'), "copy"), "取消置顶");
    expect(unpinned).toEqual(["取消置顶"]);
    expect(pinned.outerHTML).toBe(before);
    expect(marksOf(branchIn(page.pinned, "a"))).toEqual([]);

    // Nothing keeps the page busy.
    const settled = document.body.innerHTML;
    await settle();
    await settle();
    expect(document.body.innerHTML).toBe(settled);
  });

  it("shows the older Thread in Pinned under a pinned newest one, as a copy of Web's row of it", async () => {
    document.documentElement.lang = "zh-CN";
    const page = currentSidebar({ pinned: [pinnedB], recent: [pinnedB, { id: "a" }] });
    webApi(continued());
    await settle();

    // The pinned newest Thread keeps its own row, with Web's way to unpin it, and the line follows.
    const own = branchIn(page.pinned, "b");
    expect(marksOf(own)).toEqual([]);
    expect(hidden(own)).toBe(false);
    const inPinned = must(own.querySelector<HTMLElement>(".cxh-handoff"), "group in Pinned");
    expect(inPinned.getAttribute("data-mode")).toBe("root");
    expect(shownIn(inPinned)).toEqual(["cxh-handoff-fold"]);
    expect(foldIn(inPinned, "a").textContent).toBe("1 个已转接会话");
    foldIn(inPinned, "a").click();
    expect(shownIn(inPinned)).toEqual(["cxh-handoff-fold", "recent:a"]);
    expect(page.pinned?.querySelector('[data-cxh-row-key^="handoff:"]')).toBeNull();
    // Recent holds the chain too, the older Thread's own row hidden there.
    const inRecent = must(
      branchIn(page.recent, "b").querySelector<HTMLElement>(".cxh-handoff"),
      "group in Recent",
    );
    expect(hidden(branchIn(page.recent, "a"))).toBe(true);
    expect(shownIn(inRecent)).toEqual(["cxh-handoff-fold", "recent:a"]);
    // The older Thread is not pinned: its copy offers to pin it, on Web's row of it in Recent.
    const pinsA = presses(branchIn(page.recent, "a"), "置顶会话");
    pressGlyph(
      must(inPinned.querySelector<HTMLElement>('[data-cxh-row-key="recent:a"]'), "copy of a"),
      "置顶会话",
    );
    expect(pinsA).toEqual(["置顶会话"]);
  });

  it("draws an older Thread no list shows in the fold under a pinned newest one, without Web's buttons, and opens it when selected", async () => {
    const page = currentSidebar({ pinned: [pinnedB], recent: [pinnedB] });
    const { openThread } = webApi(continued());
    await settle();

    const inPinned = must(
      branchIn(page.pinned, "b").querySelector<HTMLElement>(".cxh-handoff"),
      "group in Pinned",
    );
    expect(shownIn(inPinned)).toEqual(["cxh-handoff-fold"]);
    foldIn(inPinned, "a").click();
    expect(shownIn(inPinned)).toEqual(["cxh-handoff-fold", "handoff:a"]);
    const drawn = must(inPinned.querySelector<HTMLElement>('[data-cxh-row-key="handoff:a"]'), "drawn row");
    expect(drawn.querySelector("[data-row-actions]")).toBeNull();
    expect(inPinned.querySelectorAll("button:not([data-handoff-fold])")).toHaveLength(0);
    drawn.querySelector<HTMLElement>(".titleText")?.click();
    expect(openThread).toHaveBeenCalledWith("a");
  });

  it("puts the chain where the pinned newest Thread stands when both Threads are pinned, the older one's row in the fold", async () => {
    // Whichever of the two Pinned lists first.
    for (const order of [[pinnedA, pinnedB], [pinnedB, pinnedA]]) {
      const page = currentSidebar({ pinned: order, recent: [pinnedB, pinnedA] });
      const { stop } = webApi(continued());
      await settle();

      const own = branchIn(page.pinned, "b");
      expect(marksOf(own)).toEqual([]);
      const group = must(own.querySelector<HTMLElement>(".cxh-handoff"), "group in Pinned");
      expect(group.getAttribute("data-mode")).toBe("root");
      expect(branchIn(page.pinned, "a").querySelector(MOUNT)).toBeNull();
      expect(hidden(branchIn(page.pinned, "a"))).toBe(true);
      expect(shownIn(group)).toEqual(["cxh-handoff-fold"]);
      foldIn(group, "a").click();
      // The older Thread's copy is Web's row of it in Pinned, not the one in Recent, and its way
      // to unpin acts there.
      expect(shownIn(group)).toEqual(["cxh-handoff-fold", "session:a"]);
      const unpinned = presses(branchIn(page.pinned, "a"), "取消置顶");
      const unpinnedInRecent = presses(branchIn(page.recent, "a"), "取消置顶");
      pressGlyph(must(group.querySelector('[data-cxh-row-key="session:a"]'), "copy of a"), "取消置顶");
      expect(unpinned).toEqual(["取消置顶"]);
      expect(unpinnedInRecent).toEqual([]);
      expect(page.pinned?.querySelector('[data-cxh-row-key^="handoff:"]')).toBeNull();
      stop();
      document.body.replaceChildren();
      // The press that expanded the chain is remembered in this browser.
      localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
    }
  });

  it("keeps the chain where its pinned newest Thread stands among the other pinned Threads, and leaves those as Web draws them", async () => {
    const page = currentSidebar({
      pinned: [{ id: "x", pinned: true }, pinnedB, { id: "y", pinned: true }],
      recent: [pinnedB, { id: "a" }],
    });
    webApi(continued());
    await settle();

    expect(
      [...(page.pinned?.querySelectorAll(":scope > [data-thread-branch]") ?? [])].map((branch) =>
        branch.getAttribute("data-thread-branch"),
      ),
    ).toEqual(["x", "b", "y"]);
    expect(marksOf(branchIn(page.pinned, "x"))).toEqual([]);
    expect(marksOf(branchIn(page.pinned, "y"))).toEqual([]);
    expect(branchIn(page.pinned, "x").querySelector(MOUNT)).toBeNull();
    expect(branchIn(page.pinned, "y").querySelector(MOUNT)).toBeNull();
    expect(branchIn(page.pinned, "b").querySelector(".cxh-handoff")).not.toBeNull();
  });

  it("keeps the Thread handed the progress back, pinned, as the head in Pinned, the one that carried the work folded under it", async () => {
    document.documentElement.lang = "zh-CN";
    // a handed its context to b (5); b handed its progress back to a (9): a is the main Thread again.
    const handedBack = tree(
      {
        a: { harnessId: "claude-code", title: "Plan a" },
        b: { title: "Plan b", updatedAtMs: NOW - 60_000 },
      },
      { b: { sourceThreadId: "a", createdAtMs: 5 } },
      {},
      { a: { sourceThreadId: "b", createdAtMs: 9 } },
    );
    const page = currentSidebar({ pinned: [pinnedA], recent: [pinnedA, { id: "b" }] });
    webApi(handedBack);
    await settle();

    const inPinned = must(
      branchIn(page.pinned, "a").querySelector<HTMLElement>(".cxh-handoff"),
      "group in Pinned",
    );
    expect(inPinned.getAttribute("data-mode")).toBe("root");
    expect(foldIn(inPinned, "a").textContent).toBe("1 个已转接会话");
    foldIn(inPinned, "a").click();
    // b is not pinned, so Pinned shows a copy of Web's row of it in Recent.
    expect(shownIn(inPinned)).toEqual(["cxh-handoff-fold", "recent:b"]);
    expect(hidden(branchIn(page.recent, "b"))).toBe(true);
  });

  it("copies the older Thread's row from Recent into the chain under a newest Thread that only Pinned lists, and settles", async () => {
    // A codexhost that does not list a pinned Thread in Recent too.
    const page = currentSidebar({ pinned: [pinnedB], recent: [{ id: "a" }, { id: "x" }] });
    webApi(continued());
    await settle();

    const inPinned = must(
      branchIn(page.pinned, "b").querySelector<HTMLElement>(".cxh-handoff"),
      "group in Pinned",
    );
    expect(inPinned.getAttribute("data-mode")).toBe("root");
    foldIn(inPinned, "a").click();
    expect(shownIn(inPinned)).toEqual(["cxh-handoff-fold", "recent:a"]);
    // Recent does not list the newest Thread, so it stays as Web draws it, the copy's buttons
    // acting on its row there.
    expect(page.recent?.querySelector(MOUNT)).toBeNull();
    expect(marksOf(branchIn(page.recent, "a"))).toEqual([]);
    const pinsA = presses(branchIn(page.recent, "a"), "置顶会话");
    pressGlyph(must(inPinned.querySelector('[data-cxh-row-key="recent:a"]'), "copy of a"), "置顶会话");
    expect(pinsA).toEqual(["置顶会话"]);

    const settled = document.body.innerHTML;
    await settle();
    await settle();
    expect(document.body.innerHTML).toBe(settled);
  });

  it("shows a chain only in the list of its newest Thread when two other lists hold its Threads", async () => {
    const page = currentSidebar({ projects: [[{ id: "a" }], [{ id: "b" }]] });
    webApi(continued());
    await settle();

    const [p, q] = page.projects;
    const older = branchIn(p, "a");
    expect(marksOf(older)).toEqual([]);
    expect(older.querySelector(MOUNT)).toBeNull();
    const group = must(branchIn(q, "b").querySelector<HTMLElement>(".cxh-handoff"), "group in Q");
    expect(group.getAttribute("data-mode")).toBe("root");
    // The older Thread is a copy of Web's row of it in the other list, with Web's buttons.
    foldIn(group, "a").click();
    expect(shownIn(group)).toEqual(["cxh-handoff-fold", "session:a"]);
    const pinsA = presses(older, "置顶会话");
    pressGlyph(must(group.querySelector('[data-cxh-row-key="session:a"]'), "copy of a"), "置顶会话");
    expect(pinsA).toEqual(["置顶会话"]);
  });

  it("draws a row without Web's buttons, with its own time, neither pinned nor draggable, that opens its Thread", async () => {
    document.documentElement.lang = "zh-CN";
    // Recent with an unread Thread that is not pinned; then with the pinned one only, so that the
    // only rows to copy are a pinned Thread's.
    const layouts: Listed[][] = [[pinnedA, { id: "x", status: "done" }], [pinnedA]];
    for (const recent of layouts) {
      const page = currentSidebar({ pinned: [pinnedA], recent });
      const { openThread, stop } = webApi(continued());
      await settle();

      const unit = must(
        branchIn(page.recent, "a").querySelector<HTMLElement>(".cxh-handoff-unit"),
        "the drawn Thread's unit",
      );
      const drawn = must(
        unit.querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
        "drawn row",
      );
      expect(drawn.querySelector("[data-row-actions]")).toBeNull();
      expect(unit.querySelectorAll("button")).toHaveLength(0);
      const time = must(drawn.querySelector<HTMLElement>(".time"), "time");
      expect(time.textContent).toBe(webTimeLabel(NOW - 60_000, NOW, true));
      expect(time.hasAttribute("data-session-status")).toBe(false);
      expect(drawn.hasAttribute("data-thread-pinned")).toBe(false);
      expect(drawn.hasAttribute("data-thread-sortable")).toBe(false);
      expect(drawn.getAttribute("draggable")).toBe("false");
      // Under the pointer, where Web hides the time for its buttons, the time shows as its row does.
      expect(
        webCss((_, body) => /visibility:\s*inherit\s*!important/u.test(body)).some(
          ({ selector }) => time.matches(selector),
        ),
      ).toBe(true);

      drawn.querySelector<HTMLElement>(".titleText")?.click();
      expect(openThread).toHaveBeenCalledWith("b");
      // A secondary press does nothing, as before.
      const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      expect(drawn.dispatchEvent(menu)).toBe(false);
      expect(openThread).toHaveBeenCalledTimes(1);
      stop();
      document.body.replaceChildren();
    }
  });

  it("leaves out Web's buttons and writes the time on rows whose end follows the title", async () => {
    document.documentElement.lang = "zh-CN";
    const list = webSidebar();
    const a = webRow(list, "a", "Plan a", "claude-code");
    webApi(continued());
    await settle();

    const drawn = must(
      a.branch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
      "drawn row",
    );
    expect(drawn.querySelectorAll("button")).toHaveLength(0);
    expect(drawn.querySelector(".rowActions")).toBeNull();
    expect(drawn.querySelector(".time")?.textContent).toBe(webTimeLabel(NOW - 60_000, NOW, true));
  });

  it("cleans group prefixes, Role badges, Role avatars, room ids and extension marks when copying a group member's row, and fills its own icon", async () => {
    document.documentElement.lang = "zh-CN";
    // Case 1: Only a group member row exists in the sidebar; the drawn Thread's agent has no
    // sampled icon and falls back to harness-icons/<id> via harnesses.describe().
    {
      const page = currentSidebar({
        recent: [
          {
            id: "a",
            group: { roomId: "room-demo-1", name: "设计评审组" },
            role: "评审员",
          },
        ],
      });
      const templateBranch = branchIn(page.recent, "a");
      const templateRow = must(templateBranch.querySelector<HTMLElement>("[data-row-key]"), "row a");
      // Simulate extension marks on the template branch/row, a stray room id attribute, and a
      // Role badge sitting outside titlePrefix (older layout).
      templateBranch.setAttribute(`data-cx-ext-${ID}-grouped`, "");
      templateRow.setAttribute("data-group-room-id", "room-demo-1");
      templateRow.setAttribute("data-cxh-icon", "");
      templateRow.querySelector("[data-group-prefix]")?.setAttribute("data-cxh-group-prefix", "");
      const strayBadge = document.createElement("span");
      strayBadge.setAttribute("data-role-badge", "");
      strayBadge.textContent = "外置角色";
      templateRow.querySelector(".titleGroup")?.append(strayBadge);

      const { openThread, stop } = webApi(
        tree(
          {
            a: { harnessId: "codex", title: "Plan a" },
            b: { harnessId: "gemini", title: "Plan b", updatedAtMs: NOW - 60_000 },
          },
          { b: { sourceThreadId: "a", createdAtMs: 5 } },
        ),
      );
      await settle();

      const unit = must(
        templateBranch.querySelector<HTMLElement>(".cxh-handoff-unit"),
        "drawn Thread's unit",
      );
      const drawn = must(
        unit.querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
        "drawn row",
      );
      expect(
        drawn.querySelector('[data-slot="sidebar.session.row.titlePrefix"]')?.childNodes,
      ).toHaveLength(0);
      expect(unit.querySelector("[data-group-prefix]")).toBeNull();
      expect(unit.querySelector("[data-role-badge]")).toBeNull();
      expect(unit.querySelector("[data-role-avatar]")).toBeNull();
      expect(unit.querySelector("[data-group-room-id]")).toBeNull();
      const copiedExtMarks = [unit, ...unit.querySelectorAll("*")].flatMap((el) =>
        el.getAttributeNames().filter((name) => name.startsWith("data-cx-ext-")),
      );
      expect(copiedExtMarks).toEqual([]);
      const copiedCxhAttrs = [unit, ...unit.querySelectorAll("*")].flatMap((el) =>
        el
          .getAttributeNames()
          .filter(
            (name) =>
              name.startsWith("data-cxh-") &&
              name !== "data-cxh-row-key" &&
              name !== "data-cxh-time",
          ),
      );
      expect(copiedCxhAttrs).toEqual([]);

      const icon = must(
        drawn.querySelector<HTMLElement>(
          '[data-slot="sidebar.session.row.identity"] [data-harness-id]',
        ),
        "drawn agent icon",
      );
      expect(icon.getAttribute("data-harness-id")).toBe("gemini");
      expect(icon.getAttribute("role")).toBe("img");
      expect(icon.getAttribute("aria-label")).toBe("Gemini CLI");
      expect(icon.querySelector("img")?.getAttribute("src")).toBe(
        "http://localhost/base/harness-icons/gemini",
      );
      expect(drawn.querySelector(".titleText")?.textContent).toBe("Plan b");
      expect(drawn.querySelector(".time")?.textContent).toBe(webTimeLabel(NOW - 60_000, NOW, true));
      expect(drawn.querySelector("[data-row-actions]")).toBeNull();
      expect(unit.querySelectorAll("button")).toHaveLength(0);
      expect(drawn.hasAttribute("data-thread-pinned")).toBe(false);
      expect(drawn.hasAttribute("data-thread-sortable")).toBe(false);
      expect(drawn.getAttribute("draggable")).toBe("false");

      drawn.querySelector<HTMLElement>(".titleText")?.click();
      expect(openThread).toHaveBeenCalledWith("b");
      const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      expect(drawn.dispatchEvent(menu)).toBe(false);
      expect(openThread).toHaveBeenCalledTimes(1);

      stop();
      document.body.replaceChildren();
    }

    // Case 2: Only unselected row is a group member row, while a selected row elsewhere in the
    // sidebar supplies the drawn Thread's native agent icon.
    {
      const page = currentSidebar({
        recent: [
          { id: "open", agent: "claude-code", selected: true },
          {
            id: "a",
            group: { roomId: "room-demo-2", name: "测试讨论组" },
            role: "架构师",
          },
        ],
      });
      branchIn(page.recent, "open")
        .querySelector('[data-harness-id="claude-code"] svg')
        ?.setAttribute("data-sample-svg", "claude");

      const { stop } = webApi(
        tree(
          {
            open: { harnessId: "claude-code", title: "Plan open" },
            a: { harnessId: "codex", title: "Plan a" },
            b: { harnessId: "claude-code", title: "Plan b", updatedAtMs: NOW - 120_000 },
          },
          { b: { sourceThreadId: "a", createdAtMs: 5 } },
        ),
      );
      await settle();

      const drawn = must(
        branchIn(page.recent, "a").querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
        "drawn row with sampled icon",
      );
      expect(drawn.querySelector("[data-group-prefix]")).toBeNull();
      expect(drawn.querySelector("[data-role-badge]")).toBeNull();
      expect(drawn.querySelector("[data-role-avatar]")).toBeNull();
      expect(drawn.querySelector("[data-group-room-id]")).toBeNull();
      const icon = must(
        drawn.querySelector<HTMLElement>(
          '[data-slot="sidebar.session.row.identity"] [data-harness-id="claude-code"]',
        ),
        "sampled agent icon",
      );
      expect(icon.querySelector('svg[data-sample-svg="claude"]')).not.toBeNull();
      expect(drawn.querySelector(".titleText")?.textContent).toBe("Plan b");
      expect(drawn.querySelector(".time")?.textContent).toBe(
        webTimeLabel(NOW - 120_000, NOW, true),
      );
      stop();
      document.body.replaceChildren();
    }

    // Case 3: Agent with neither a sidebar sample nor a harnesses.describe() entry falls back to
    // `harness-icons/<id>` inside the identity slot.
    {
      const page = currentSidebar({
        recent: [{ id: "a", role: "顾问" }],
      });
      const { stop } = webApi(
        tree(
          {
            a: { harnessId: "codex", title: "Plan a" },
            b: { harnessId: "opencode", title: "Plan b", updatedAtMs: NOW - 60_000 },
          },
          { b: { sourceThreadId: "a", createdAtMs: 5 } },
        ),
      );
      await settle();

      const drawn = must(
        branchIn(page.recent, "a").querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
        "drawn row with URL fallback icon",
      );
      expect(drawn.querySelector("[data-role-badge]")).toBeNull();
      expect(drawn.querySelector("[data-role-avatar]")).toBeNull();
      const icon = must(
        drawn.querySelector<HTMLElement>(
          '[data-slot="sidebar.session.row.identity"] [data-harness-id="opencode"]',
        ),
        "fallback URL icon",
      );
      expect(icon.getAttribute("aria-label")).toBe("opencode");
      expect(icon.querySelector("img")?.getAttribute("src")).toMatch(/\/harness-icons\/opencode$/u);
      stop();
      document.body.replaceChildren();
    }
  });

  it("prefers a clean row over a group member or Role row when choosing a template", async () => {
    document.documentElement.lang = "zh-CN";
    // Case 1: Group member first, clean unpinned row second -> copies the clean unpinned row.
    {
      const page = currentSidebar({
        recent: [
          {
            id: "a",
            group: { roomId: "room-demo-1", name: "设计评审组" },
            role: "评审员",
            rowClass: "from-member",
          },
          { id: "x", agent: "codex", rowClass: "from-clean" },
        ],
      });
      const { stop } = webApi(continued());
      await settle();

      const drawn = must(
        branchIn(page.recent, "a").querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
        "drawn row",
      );
      expect(drawn.classList.contains("from-clean")).toBe(true);
      expect(drawn.classList.contains("from-member")).toBe(false);
      expect(
        drawn.querySelector('[data-slot="sidebar.session.row.titlePrefix"]')?.childNodes,
      ).toHaveLength(0);
      expect(drawn.querySelector("[data-group-prefix]")).toBeNull();
      expect(drawn.querySelector("[data-role-badge]")).toBeNull();
      expect(drawn.querySelector("[data-role-avatar]")).toBeNull();
      expect(drawn.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe(
        "codex",
      );
      stop();
      document.body.replaceChildren();
    }

    // Case 2: Unpinned group member first, clean pinned row second, no clean unpinned row ->
    // copies the clean pinned row instead of the group member row.
    {
      const page = currentSidebar({
        recent: [
          {
            id: "a",
            group: { roomId: "room-demo-1", name: "设计评审组" },
            role: "评审员",
            rowClass: "from-member",
          },
          { id: "x", pinned: true, agent: "codex", rowClass: "from-pinned-clean" },
        ],
      });
      const { stop } = webApi(continued());
      await settle();

      const drawn = must(
        branchIn(page.recent, "a").querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
        "drawn row from pinned clean template",
      );
      expect(drawn.classList.contains("from-pinned-clean")).toBe(true);
      expect(drawn.classList.contains("from-member")).toBe(false);
      expect(drawn.hasAttribute("data-thread-pinned")).toBe(false);
      expect(drawn.querySelector("[data-row-actions]")).toBeNull();
      expect(drawn.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe(
        "codex",
      );
      stop();
      document.body.replaceChildren();
    }

    // Case 3: Clean pinned row first, unpinned Role-only row second, clean unpinned row third ->
    // still picks the clean unpinned row.
    {
      const page = currentSidebar({
        recent: [
          { id: "a", pinned: true, agent: "codex", rowClass: "from-pinned-clean" },
          { id: "r", role: "编辑", rowClass: "from-role" },
          { id: "x", agent: "codex", rowClass: "from-clean" },
        ],
      });
      const { stop } = webApi(continued());
      await settle();

      const drawn = must(
        branchIn(page.recent, "a").querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
        "drawn row skipping pinned and role rows",
      );
      expect(drawn.classList.contains("from-clean")).toBe(true);
      expect(drawn.classList.contains("from-role")).toBe(false);
      expect(drawn.classList.contains("from-pinned-clean")).toBe(false);
      stop();
      document.body.replaceChildren();
    }
  });

  it("still draws a clean row without buttons when only a pinned Thread's row can be copied", async () => {
    document.documentElement.lang = "zh-CN";
    const page = currentSidebar({ pinned: [pinnedA], recent: [pinnedA] });
    webApi(continued());
    await settle();

    const unit = must(
      branchIn(page.recent, "a").querySelector<HTMLElement>(".cxh-handoff-unit"),
      "drawn unit",
    );
    const drawn = must(
      unit.querySelector<HTMLElement>('[data-cxh-row-key="handoff:b"]'),
      "drawn row",
    );
    expect(drawn.querySelector("[data-row-actions]")).toBeNull();
    expect(unit.querySelectorAll("button")).toHaveLength(0);
    expect(drawn.hasAttribute("data-thread-pinned")).toBe(false);
    expect(drawn.getAttribute("draggable")).toBe("false");
    expect(drawn.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe("codex");
    expect(drawn.querySelector(".titleText")?.textContent).toBe("Plan b");
    expect(drawn.querySelector(".time")?.textContent).toBe(webTimeLabel(NOW - 60_000, NOW, true));
  });

  it("folds sibling handoffs in cross-project linked copies alongside normal projects and Recent without mixing copies", async () => {
    document.documentElement.lang = "zh-CN";
    const linkedGroupKey = "codex-project:01a20000-0000-7000-8000-000000000002";
    const region = document.createElement("div");
    region.setAttribute("data-cx-region", "sidebar");
    const treeEl = document.createElement("div");
    treeEl.setAttribute("role", "tree");
    region.append(treeEl);

    const addWorkspace = (groupKey: string, keyPrefix: string, roots: readonly Listed[]) => {
      const section = document.createElement("div");
      section.setAttribute("data-sidebar-group", groupKey);
      const list = document.createElement("div");
      list.setAttribute("role", "group");
      for (const item of roots) list.append(currentBranch(keyPrefix, item));
      section.append(list);
      treeEl.append(section);
      return list;
    };

    const parentTree: Listed = {
      id: "parent",
      children: [
        { id: "c2", agent: "claude-code" },
        { id: "c1", agent: "codex" },
      ],
    };
    const recentList = addWorkspace("", "recent", [parentTree]);
    const normalList = addWorkspace("codex-project:01a20000-0000-7000-8000-000000000001", "session", [
      parentTree,
    ]);
    const linkedList = addWorkspace(linkedGroupKey, `linked:${linkedGroupKey}`, [parentTree]);
    document.body.append(region);

    webApi(
      tree(
        {
          parent: { title: "Plan parent" },
          c2: { harnessId: "claude-code", title: "Plan c2" },
          c1: { harnessId: "codex", title: "Plan c1" },
        },
        { c2: { sourceThreadId: "c1", createdAtMs: 10 } },
        { c1: "parent", c2: "parent" },
      ),
    );
    await settle();

    const copies = [
      { name: "recent", list: recentList, expectedKey: "recent:c1" },
      { name: "normal project", list: normalList, expectedKey: "session:c1" },
      { name: "cross-project linked", list: linkedList, expectedKey: `linked:${linkedGroupKey}:c1` },
    ];
    for (const { name, list, expectedKey } of copies) {
      const parentBranch = branchIn(list, "parent");
      const childrenGroup = must(
        parentBranch.querySelector<HTMLElement>(':scope > [role="group"]'),
        `${name} children group`,
      );
      const c2Branch = branchIn(childrenGroup, "c2");
      const c1Branch = branchIn(childrenGroup, "c1");
      expect(hidden(c1Branch), `${name} hides c1`).toBe(true);
      const folds = parentBranch.querySelectorAll<HTMLButtonElement>('[data-handoff-fold="c1"]');
      expect(folds, `${name} fold count`).toHaveLength(1);
      expect(folds[0]?.textContent, `${name} fold label`).toBe("1 个已转接会话");
      const group = must(c2Branch.querySelector<HTMLElement>(".cxh-handoff"), `${name} group`);
      expect(group.getAttribute("data-cxh-level")).toBe("child");
      expect(shownIn(group)).toEqual(["cxh-handoff-fold"]);
      // Keep the native row key untouched on the hidden native row.
      expect(c1Branch.querySelector("[data-row-key]")?.getAttribute("data-row-key")).toBe(
        expectedKey,
      );
    }

    // Expanding in the cross-project linked copy preserves each copy's full row key and forwards
    // presses to that copy's own native row rather than the normal project's row.
    const linkedParent = branchIn(linkedList, "parent");
    const normalParent = branchIn(normalList, "parent");
    const linkedFold = foldIn(linkedParent, "c1");
    linkedFold.click();

    const linkedGroup = must(linkedParent.querySelector<HTMLElement>(".cxh-handoff"), "linked group");
    const normalGroup = must(normalParent.querySelector<HTMLElement>(".cxh-handoff"), "normal group");
    expect(shownIn(linkedGroup)).toEqual(["cxh-handoff-fold", `linked:${linkedGroupKey}:c1`]);
    expect(shownIn(normalGroup)).toEqual(["cxh-handoff-fold", "session:c1"]);

    const presses: string[] = [];
    normalParent
      .querySelector<HTMLElement>('[data-row-key="session:c1"]')
      ?.addEventListener("click", () => presses.push("normal"));
    linkedParent
      .querySelector<HTMLElement>(`[data-row-key="linked:${linkedGroupKey}:c1"]`)
      ?.addEventListener("click", () => presses.push("linked"));
    linkedGroup
      .querySelector<HTMLElement>(`[data-cxh-row-key="linked:${linkedGroupKey}:c1"] .titleText`)
      ?.click();
    expect(presses).toEqual(["linked"]);
  });

  it("folds top-level handoffs and reveals an open older Thread in cross-project linked copies", async () => {
    document.documentElement.lang = "zh-CN";
    const linkedGroupKey = "codex-project:01a20000-0000-7000-8000-000000000003";
    const region = document.createElement("div");
    region.setAttribute("data-cx-region", "sidebar");
    const treeEl = document.createElement("div");
    treeEl.setAttribute("role", "tree");
    region.append(treeEl);

    const section = document.createElement("div");
    section.setAttribute("data-sidebar-group", linkedGroupKey);
    const linkedList = document.createElement("div");
    linkedList.setAttribute("role", "group");
    linkedList.append(
      currentBranch(`linked:${linkedGroupKey}`, { id: "b", agent: "claude-code" }),
      currentBranch(`linked:${linkedGroupKey}`, { id: "a", agent: "codex", current: true }),
    );
    section.append(linkedList);
    treeEl.append(section);
    document.body.append(region);

    // No `api.session` — falls back to `openOnPage()`, which must parse `linked:` rows too.
    webApi(continued());
    await settle();

    expect(hidden(branchIn(linkedList, "a"))).toBe(true);
    const group = must(branchIn(linkedList, "b").querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(foldIn(group, "a").getAttribute("aria-expanded")).toBe("true");
    expect(shownIn(group)).toEqual(["cxh-handoff-fold", `linked:${linkedGroupKey}:a`]);
  });

  it("sets data-thread-branch on drawn rows to the drawn Thread's own id rather than the template's", async () => {
    const page = currentSidebar({
      recent: [
        { id: "x", agent: "codex" },
        { id: "a", agent: "claude-code" },
      ],
    });
    webApi(continued());
    await settle();

    const unit = must(
      branchIn(page.recent, "a").querySelector<HTMLElement>(".cxh-handoff-unit"),
      "drawn unit",
    );
    const drawnBranchEl = must(
      unit.querySelector<HTMLElement>("[data-thread-branch]"),
      "drawn branch",
    );
    expect(drawnBranchEl.getAttribute("data-thread-branch")).toBe("b");
    expect(
      drawnBranchEl.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"),
    ).toBe("handoff:b");
  });
});

describe("pressing Web's buttons on the copy of a handed-off Thread", () => {
  /** b continues a, which handed its context off to it. */
  const continued = () =>
    tree(
      { a: { harnessId: "claude-code", title: "Plan a" }, b: { title: "Plan b" } },
      { b: { sourceThreadId: "a", createdAtMs: 5 } },
    );

  /** In a browser a press on a button's glyph lands on the svg inside the button, not on the button. */
  const press = (target: Element, type = "click", init: MouseEventInit = {}): boolean =>
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, ...init }),
    );

  /** Recent lists both Threads; the folded older one `a` is copied once its chain is expanded. */
  async function expandedCopyOfA(listed: { a?: Listed } = {}) {
    const page = currentSidebar({ recent: [{ id: "b" }, listed.a ?? { id: "a" }] });
    webApi(continued());
    await settle();
    const group = must(
      branchIn(page.recent, "b").querySelector<HTMLElement>(".cxh-handoff"),
      "group in Recent",
    );
    foldIn(group, "a").click();
    return {
      native: branchIn(page.recent, "a"),
      copy: must(
        group.querySelector<HTMLElement>('[data-cxh-row-key="recent:a"]'),
        "the older Thread's copy",
      ),
    };
  }

  it("hands a press on the glyph of Web's pin button to Web's own button, so the older Thread can be pinned", async () => {
    const { native, copy } = await expandedCopyOfA();
    const presses: string[] = [];
    for (const label of ["置顶会话", "归档会话"])
      native
        .querySelector(`[aria-label="${label}"]`)
        ?.addEventListener("click", () => presses.push(label));

    press(must(copy.querySelector('[aria-label="置顶会话"] svg'), "pin glyph"));
    press(must(copy.querySelector('[aria-label="归档会话"] svg'), "archive glyph"));
    // The button's own box works too.
    press(must(copy.querySelector('[aria-label="置顶会话"]'), "pin button"));
    expect(presses).toEqual(["置顶会话", "归档会话", "置顶会话"]);
  });

  it("hands a press on the glyph of Web's unpin button of a pinned older Thread to Web's own button", async () => {
    const { native, copy } = await expandedCopyOfA({ a: { id: "a", pinned: true } });
    const presses: string[] = [];
    native.querySelector('[aria-label="取消置顶"]')?.addEventListener("click", () => presses.push("unpin"));
    press(must(copy.querySelector('[aria-label="取消置顶"] svg'), "unpin glyph"));
    expect(presses).toEqual(["unpin"]);
  });

  it("opens Web's own menu of the older Thread from a press on the glyph of its menu button and from a secondary press", async () => {
    const { native, copy } = await expandedCopyOfA();
    const menus: string[] = [];
    must(native.querySelector("[data-row-key]"), "Web's row").addEventListener("contextmenu", (event) =>
      menus.push(`menu@${String((event as MouseEvent).clientX)},${String((event as MouseEvent).clientY)}`),
    );
    press(must(copy.querySelector('[aria-haspopup="menu"] svg'), "menu glyph"));
    press(must(copy.querySelector(".titleText"), "title"), "contextmenu", { clientX: 40, clientY: 50 });
    expect(menus).toEqual(["menu@0,0", "menu@40,50"]);
  });
});

describe("a Web handoff chain when the progress is handed back", () => {
  const nodes = { o: { title: "Plan o" }, n: { title: "Plan n", harnessId: "claude-code" } };
  /** o handed its context to n (5). */
  const handedOff = () => tree(nodes, { n: { sourceThreadId: "o", createdAtMs: 5 } });
  /** n handed its progress back to o (9): o is the main Thread again. */
  const handedBack = () =>
    tree(nodes, { n: { sourceThreadId: "o", createdAtMs: 5 } }, {}, { o: { sourceThreadId: "n", createdAtMs: 9 } });

  it("makes the Thread handed the progress back the head when codexhost reports it, and keeps the chain as expanded as it was", async () => {
    document.documentElement.lang = "zh-CN";
    // Recent lists n above o, for n received context last.
    const list = webSidebar();
    const n = webRow(list, "n", "Plan n", "claude-code");
    const o = webRow(list, "o", "Plan o", "codex");
    const api = webApi(handedOff());
    await settle();

    const before = must(n.branch.querySelector<HTMLElement>(".cxh-handoff"), "group before");
    expect(before.getAttribute("data-mode")).toBe("root");
    expect(hidden(o.branch)).toBe(true);
    foldIn(before, "o").click();
    expect(shownIn(before)).toEqual(["cxh-handoff-fold", "recent:o"]);

    api.push(handedBack());
    await settle();

    // o heads the chain now: its copy first, n's row gives way, and n, which carried the work,
    // is the folded Thread. The chain is still named by where it started, so it stays expanded.
    expect(hidden(o.branch)).toBe(true);
    expect(marksOf(n.branch)).toEqual([`data-cx-ext-${ID}-anchor`]);
    const after = must(n.branch.querySelector<HTMLElement>(".cxh-handoff"), "group after");
    expect(after.getAttribute("data-mode")).toBe("virtual");
    expect(shownIn(after)).toEqual(["recent:o", "cxh-handoff-fold", "recent:n"]);
    expect(foldIn(after, "o").textContent).toBe("收起已转接会话");
    foldIn(after, "o").click();
    expect(foldIn(after, "o").textContent).toBe("1 个已转接会话");
    expect(after.querySelector('[data-cxh-row-key="recent:n"]')).toBeNull();
    // The folded Thread, n, is the one set back: its row stays behind o's, as every older Thread's.
    foldIn(after, "o").click();
    expect(
      after.querySelector('[data-cxh-row-key="recent:n"]')?.hasAttribute("data-cxh-handed-off"),
    ).toBe(true);
    expect(
      after.querySelector('[data-cxh-row-key="recent:o"]')?.hasAttribute("data-cxh-handed-off"),
    ).toBe(false);

    // And when codexhost reports the chain without the hand back, n heads it again.
    api.push(handedOff());
    await settle();
    expect(hidden(n.branch)).toBe(false);
    expect(hidden(o.branch)).toBe(true);
    const again = must(n.branch.querySelector<HTMLElement>(".cxh-handoff"), "group again");
    expect(again.getAttribute("data-mode")).toBe("root");
  });

  it("goes by a link from another extension that points back, as it goes by codexhost's hand back", async () => {
    const list = webSidebar();
    const n = webRow(list, "n", "Plan n", "claude-code");
    const o = webRow(list, "o", "Plan o", "codex");
    webApi(handedOff());
    await settle();
    expect(n.branch.querySelector<HTMLElement>(".cxh-handoff")?.getAttribute("data-mode")).toBe("root");

    // An extension reports that o continues n: o received context last.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, {
        detail: {
          ...createEmptyThreadLinks("example-plugin"),
          links: [{ target: "o", source: "n", createdAtMs: 9 }],
          endpoints: { o: { status: "idle" }, n: { status: "idle" } },
        } satisfies ThreadLinksV1,
      }),
    );
    await settle();

    expect(hidden(o.branch)).toBe(true);
    const group = must(n.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(group.getAttribute("data-mode")).toBe("virtual");
    expect(shownIn(group)).toEqual(["recent:o", "cxh-handoff-fold"]);
    // Both Threads received context by a handoff now, so the chain is named by the one after the head.
    expect(foldIn(group, "n").textContent).toBe("1 handed-off session");

    // Cleared, the chain is as codexhost reports it.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks("example-plugin") }),
    );
    await settle();
    expect(n.branch.querySelector<HTMLElement>(".cxh-handoff")?.getAttribute("data-mode")).toBe("root");
  });

  it("keeps a chain whose progress went round to where it started in one group, headed by the Thread that received context last", async () => {
    const list = webSidebar();
    const rows = ["n2", "n", "o"].map((id) => webRow(list, id, `Plan ${id}`, "codex"));
    webApi(
      tree(
        { o: { title: "Plan o" }, n: { title: "Plan n" }, n2: { title: "Plan n2" } },
        { n: { sourceThreadId: "o", createdAtMs: 5 }, n2: { sourceThreadId: "n", createdAtMs: 6 } },
        {},
        { o: { sourceThreadId: "n2", createdAtMs: 9 } },
      ),
    );
    await settle();

    // o heads it: n2's row stands first in Recent, so the group stands there, o's copy first.
    const [n2, n, o] = rows;
    const host = must(n2, "n2's row").branch;
    expect(marksOf(host)).toEqual([`data-cx-ext-${ID}-anchor`]);
    expect(hidden(must(n, "n's row").branch)).toBe(true);
    expect(hidden(must(o, "o's row").branch)).toBe(true);
    const group = must(host.querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(shownIn(group)).toEqual(["recent:o", "cxh-handoff-fold"]);
    expect(foldIn(group, "o").textContent).toBe("2 handed-off sessions");
    foldIn(group, "o").click();
    // After the head, the Thread that received context last, then the one before it.
    expect(shownIn(group)).toEqual(["recent:o", "cxh-handoff-fold", "recent:n2", "recent:n"]);
  });

  it("keeps hover time visible with opacity: 1 !important on drawn rows only, leaving native and mirrored rows untouched", async () => {
    const timeRules = webCss((selector) => selector === "[data-cxh-time]");
    expect(timeRules.some(({ body }) => /visibility:\s*inherit\s*!important/u.test(body))).toBe(true);
    expect(timeRules.some(({ body }) => /opacity:\s*1\s*!important/u.test(body))).toBe(true);

    const list = webSidebar();
    const newer = webRow(list, "n", "Plan n", "codex");
    const mirrored = webRow(list, "m", "Plan m", "codex");
    webApi(
      tree(
        {
          n: { title: "Plan n", updatedAtMs: 300 },
          m: { title: "Plan m", updatedAtMs: 200 },
          d: { title: "Plan d", updatedAtMs: 100 },
        },
        {
          n: { sourceThreadId: "m", createdAtMs: 250 },
          m: { sourceThreadId: "d", createdAtMs: 150 },
        },
      ),
    );
    await settle();

    const group = must(newer.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
    foldIn(group, "d").click();

    // Only the drawn row carries [data-cxh-time]; native and mirrored rows keep Web's own time cell.
    expect(newer.row.querySelector("[data-cxh-time]")).toBeNull();
    expect(mirrored.row.querySelector("[data-cxh-time]")).toBeNull();
    expect(
      group.querySelector('[data-cxh-row-key="recent:m"] [data-cxh-time]'),
    ).toBeNull();
    expect(
      group.querySelector('[data-cxh-row-key="handoff:d"] [data-cxh-time]'),
    ).not.toBeNull();
  });
});
