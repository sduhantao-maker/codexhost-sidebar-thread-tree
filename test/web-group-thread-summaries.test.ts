// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  threadGroupsSnapshotSchema,
  type ThreadGroupsSnapshot,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import { activate } from "../src/web/index.js";
import { afterFrames } from "./after-frames.js";
import {
  ID,
  MARK,
  MOUNT,
  cleanups,
  makeTree,
  must,
  sidebar048,
  type Room,
} from "./native-group-page.js";

const webCss = readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8");

/** Matches codexhost 0.50+ Rows.module.css: plain time cell collapses at rest and shows on hover/focus. */
const ROWS_050 = `
.sessionRow:not(:hover):not(:focus-within):not(.menuOpen) .time:not(.timeStatus):not(:has([data-host-id])) {
  max-width: 0; opacity: 0; overflow: hidden; margin: 0; pointer-events: none;
}
.sessionRow:is(:hover, :focus-within, .menuOpen) .time:not(.timeStatus):not(:has([data-host-id])) {
  max-width: 56px; opacity: 0.78; pointer-events: none;
}`;

const CHECKOUT: Room = { id: "room-checkout", name: "结账改版小组" };

const settle = async () => {
  await afterFrames();
  await afterFrames();
};

const isTimeHidden = (cell: Element): boolean => {
  const style = getComputedStyle(cell);
  return Number.parseFloat(style.maxWidth) === 0 || Number(style.opacity) === 0;
};

interface SummaryNodeInput {
  harnessId?: string;
  title?: string;
  status?: "running" | "waiting" | "idle" | "unknown";
  archived?: boolean;
  updatedAtMs?: number;
}

interface GroupsInput {
  groups: ThreadGroupsSnapshot["groups"];
  memberships: ThreadGroupsSnapshot["memberships"];
  formerMemberships?: ThreadGroupsSnapshot["formerMemberships"];
  threads?: Record<string, SummaryNodeInput>;
}

function makeGroups(input: GroupsInput): ThreadGroupsSnapshot {
  const raw: Record<string, unknown> = {
    groups: input.groups,
    memberships: input.memberships,
    ...(input.formerMemberships !== undefined ? { formerMemberships: input.formerMemberships } : {}),
    ...(input.threads !== undefined
      ? {
          threads: Object.fromEntries(
            Object.entries(input.threads).map(([id, node]) => [
              id,
              {
                harnessId: node.harnessId ?? "codex",
                ...(node.title !== undefined ? { title: node.title } : {}),
                status: node.status ?? "idle",
                archived: node.archived ?? false,
                ...(node.updatedAtMs !== undefined ? { updatedAtMs: node.updatedAtMs } : {}),
              },
            ]),
          ),
        }
      : {}),
  };
  return threadGroupsSnapshotSchema.parse(raw);
}

function startHost(
  initialTree: ThreadTreeSnapshot,
  initialGroups: ThreadGroupsSnapshot,
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const treeListeners = new Set<(tree: ThreadTreeSnapshot) => void>();
  const groupListeners = new Set<(groups: ThreadGroupsSnapshot) => void>();
  const openThread = vi.fn(async (_threadId: string): Promise<void> => undefined);
  const describeHarness = vi.fn((id: string) => {
    if (id === "claude-code")
      return { name: "Claude Code", icon: "http://localhost/harness-icons/claude-code" };
    if (id === "gemini")
      return { name: "Gemini CLI", icon: "http://localhost/harness-icons/gemini" };
    if (id === "codex")
      return { name: "Codex", icon: "http://localhost/harness-icons/codex" };
    return undefined;
  });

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
      watchGroups(callback) {
        groupListeners.add(callback);
        setTimeout(() => callback(initialGroups), 0);
        return () => {
          groupListeners.delete(callback);
        };
      },
    },
    navigate: { openThread },
    harnesses: { describe: describeHarness },
  };
  Object.assign(api, {
    storage: {
      get: async () => ({}),
      onChange: () => () => undefined,
    },
    session: {
      getActive: () => null,
      onChange: () => () => undefined,
    },
  });

  const stop = activate(api);
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const dispose of disposers) dispose();
  });

  return {
    openThread,
    describeHarness,
    pushTree(next: ThreadTreeSnapshot) {
      for (const listener of [...treeListeners]) listener(next);
    },
    pushGroups(next: ThreadGroupsSnapshot) {
      for (const listener of [...groupListeners]) listener(next);
    },
  };
}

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

describe("S12: watchGroups thread summaries for former seat rows", () => {
  it("accepts watchGroups snapshots with optional threads in threadGroupsSnapshotSchema", () => {
    const withThreads = makeGroups({
      groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
      memberships: {
        "plan-cur": [
          { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
        ],
      },
      formerMemberships: {
        "plan-old-1": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        "plan-old-missing": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
      },
      threads: {
        "plan-old-1": {
          harnessId: "gemini",
          title: "整理优惠券规则",
          status: "idle",
          archived: false,
          updatedAtMs: 1_700_000_000_000,
        },
        "plan-old-missing": {
          harnessId: "codex",
          status: "unknown",
          archived: false,
        },
      },
    });
    expect(withThreads.threads?.["plan-old-1"]?.title).toBe("整理优惠券规则");
    expect(withThreads.threads?.["plan-old-missing"]?.title).toBeUndefined();

    const withoutThreads = makeGroups({
      groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
      memberships: {},
    });
    expect(withoutThreads.threads).toBeUndefined();
  });

  it("renders a titled handed-off row with Agent icon, faded style, hover/focus time, and click-to-open from watchGroups.threads when absent from page and watchTree", async () => {
    const style = document.createElement("style");
    style.textContent = `${ROWS_050}\n${webCss}`;
    document.head.append(style);

    const now = Date.now();
    const page = sidebar048({
      recent: [
        {
          room: {
            room: CHECKOUT,
            expanded: true,
            members: [
              { id: "plan-cur", title: "列出页面改动", harnessId: "claude-code" },
              { id: "api-cur", title: "联调优惠券", harnessId: "codex" },
            ],
          },
        },
        // Plain idle rows on the page so time-web.ts detects codexhost 0.50's hidden-at-rest time cell
        // and drawThreadBranch has a clean template row.
        { thread: { id: "plain-1", title: "日常杂项", harnessId: "codex" } },
      ],
    });

    const host = startHost(
      makeTree({
        "plan-cur": { title: "列出页面改动", harnessId: "claude-code", updatedAtMs: now - 60_000 },
        "api-cur": { title: "联调优惠券", harnessId: "codex", updatedAtMs: now - 120_000 },
      }),
      makeGroups({
        groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
        memberships: {
          "plan-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
          ],
          "api-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-api", displayName: "接口联调", status: "active" },
          ],
          "gone-old-1": [
            { roomId: CHECKOUT.id, memberId: "seat-gone", displayName: "旧版排版", status: "removed" },
          ],
        },
        formerMemberships: {
          "plan-old-1": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-old-2": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        },
        threads: {
          "plan-old-1": {
            harnessId: "codex",
            title: "整理优惠券规则",
            status: "idle",
            archived: false,
            updatedAtMs: now - 300_000,
          },
          "plan-old-2": {
            harnessId: "gemini",
            title: "对比三种支付方式",
            status: "idle",
            archived: false,
            updatedAtMs: now - 180_000,
          },
          "gone-old-1": {
            harnessId: "gemini",
            title: "旧版收银台样式",
            status: "idle",
            archived: false,
            updatedAtMs: now - 600_000,
          },
        },
      }),
    );
    await settle();
    await settle();

    const groupBranch = page.groupOf(`recent-group:${CHECKOUT.id}`).branchEl;
    const planBranch = must(
      groupBranch.querySelector<HTMLElement>('[data-thread-branch="plan-cur"]'),
      "plan-cur branch",
    );

    // Count stays 2 (same as when they were placeholders), with no running/waiting counts.
    const foldBtn = must(
      planBranch.querySelector<HTMLButtonElement>(".cxh-handoff-summary"),
      "seat handed-off fold",
    );
    expect(foldBtn.textContent).toBe("2 个已转接会话");

    foldBtn.click();
    await settle();

    // No placeholder rows anywhere in the seat fold; sorted by updatedAtMs descending (plan-old-2 first).
    expect(planBranch.querySelector("[data-cxh-placeholder]")).toBeNull();
    expect(planBranch.querySelector("[data-cxh-placeholder-icon]")).toBeNull();
    const units = [...planBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit")];
    expect(units).toHaveLength(2);

    const firstRow = must(units[0]?.querySelector<HTMLElement>("[data-cxh-row-key]"), "first drawn row");
    expect(firstRow.getAttribute("data-cxh-row-key")).toBe("handoff:plan-old-2");
    expect(firstRow.hasAttribute("data-cxh-handed-off")).toBe(true);
    expect(firstRow.hasAttribute("data-cxh-thread-status")).toBe(false);
    expect(firstRow.querySelector("[data-session-title]")?.textContent).toBe("对比三种支付方式");

    // Gemini is not on the page -> resolved via api.harnesses.describe("gemini").
    expect(host.describeHarness).toHaveBeenCalledWith("gemini");
    const geminiIcon = must(firstRow.querySelector<HTMLElement>('[data-harness-id="gemini"]'), "gemini icon");
    expect(geminiIcon.getAttribute("aria-label")).toBe("Gemini CLI");
    expect(geminiIcon.querySelector("img")?.getAttribute("src")).toBe(
      "http://localhost/harness-icons/gemini",
    );

    // Time cell follows codexhost 0.50 rule: hidden at rest, shown under focus/hover.
    const firstTime = must(firstRow.querySelector<HTMLElement>("[data-cxh-time]"), "first time cell");
    expect(firstTime.textContent).toBe("3分钟");
    expect(isTimeHidden(firstTime)).toBe(true);
    firstRow.focus();
    expect(isTimeHidden(firstTime)).toBe(false);
    firstRow.blur();
    expect(isTimeHidden(firstTime)).toBe(true);

    // Second row (older updatedAtMs) uses codex icon and opens on click.
    const secondRow = must(units[1]?.querySelector<HTMLElement>("[data-cxh-row-key]"), "second drawn row");
    expect(secondRow.getAttribute("data-cxh-row-key")).toBe("handoff:plan-old-1");
    expect(secondRow.querySelector("[data-session-title]")?.textContent).toBe("整理优惠券规则");
    expect(secondRow.querySelector('[data-harness-id="codex"]')).not.toBeNull();
    expect(secondRow.querySelector("[data-cxh-time]")?.textContent).toBe("5分钟");

    firstRow.click();
    expect(host.openThread).toHaveBeenLastCalledWith("plan-old-2");
    secondRow.click();
    expect(host.openThread).toHaveBeenLastCalledWith("plan-old-1");

    // Group bottom footer ("群里还有 1 个已转接会话") also upgrades from placeholder to titled row.
    const footerSummary = must(
      groupBranch.querySelector<HTMLButtonElement>(".cxh-group-former-summary"),
      "group footer summary",
    );
    expect(footerSummary.textContent).toBe("群里还有 1 个已转接会话");
    footerSummary.click();
    await settle();

    const footerRow = must(
      groupBranch.querySelector<HTMLElement>('.cxh-group-former-row [data-cxh-row-key="handoff:gone-old-1"]'),
      "footer drawn row",
    );
    expect(footerRow.hasAttribute("data-cxh-placeholder")).toBe(false);
    expect(footerRow.hasAttribute("data-cxh-former-seat")).toBe(true);
    expect(footerRow.querySelector("[data-session-title]")?.textContent).toBe("旧版收银台样式");
    expect(footerRow.querySelector('[data-harness-id="gemini"]')).not.toBeNull();
    const footerTime = must(footerRow.querySelector<HTMLElement>("[data-cxh-time]"), "footer time");
    expect(footerTime.textContent).toBe("10分钟");
    expect(isTimeHidden(footerTime)).toBe(true);
    footerRow.focus();
    expect(isTimeHidden(footerTime)).toBe(false);
    footerRow.click();
    expect(host.openThread).toHaveBeenLastCalledWith("gone-old-1");

    // Live update: a newly added untitled former seat starts as a placeholder, then upgrades in
    // place once watchGroups delivers its title.
    host.pushGroups(
      makeGroups({
        groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
        memberships: {
          "plan-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
          ],
          "api-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-api", displayName: "接口联调", status: "active" },
          ],
          "gone-old-1": [
            { roomId: CHECKOUT.id, memberId: "seat-gone", displayName: "旧版排版", status: "removed" },
          ],
        },
        formerMemberships: {
          "plan-old-1": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-old-2": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-old-3": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        },
        threads: {
          "plan-old-1": {
            harnessId: "codex",
            title: "整理优惠券规则",
            status: "idle",
            archived: false,
            updatedAtMs: now - 300_000,
          },
          "plan-old-2": {
            harnessId: "gemini",
            title: "对比三种支付方式",
            status: "idle",
            archived: false,
            updatedAtMs: now - 180_000,
          },
          "plan-old-3": {
            harnessId: "codex",
            status: "unknown",
            archived: false,
          },
          "gone-old-1": {
            harnessId: "gemini",
            title: "旧版收银台样式",
            status: "idle",
            archived: false,
            updatedAtMs: now - 600_000,
          },
        },
      }),
    );
    await settle();
    await settle();
    expect(
      planBranch
        .querySelector('[data-cxh-row-key="handoff:plan-old-3"]')
        ?.hasAttribute("data-cxh-placeholder"),
    ).toBe(true);

    host.pushGroups(
      makeGroups({
        groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
        memberships: {
          "plan-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
          ],
          "api-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-api", displayName: "接口联调", status: "active" },
          ],
          "gone-old-1": [
            { roomId: CHECKOUT.id, memberId: "seat-gone", displayName: "旧版排版", status: "removed" },
          ],
        },
        formerMemberships: {
          "plan-old-1": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-old-2": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-old-3": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        },
        threads: {
          "plan-old-1": {
            harnessId: "codex",
            title: "整理优惠券规则",
            status: "idle",
            archived: false,
            updatedAtMs: now - 300_000,
          },
          "plan-old-2": {
            harnessId: "gemini",
            title: "对比三种支付方式",
            status: "idle",
            archived: false,
            updatedAtMs: now - 180_000,
          },
          "plan-old-3": {
            harnessId: "claude-code",
            title: "核对退款文案",
            status: "idle",
            archived: false,
            updatedAtMs: now - 60_000,
          },
          "gone-old-1": {
            harnessId: "gemini",
            title: "旧版收银台样式",
            status: "idle",
            archived: false,
            updatedAtMs: now - 600_000,
          },
        },
      }),
    );
    await settle();
    await settle();
    const upgradedRow = must(
      planBranch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:plan-old-3"]'),
      "upgraded plan-old-3 row",
    );
    expect(upgradedRow.hasAttribute("data-cxh-placeholder")).toBe(false);
    expect(upgradedRow.querySelector("[data-session-title]")?.textContent).toBe("核对退款文案");
    expect(upgradedRow.querySelector('[data-harness-id="claude-code"]')).not.toBeNull();
  });

  it("keeps the placeholder row when watchGroups.threads has an entry without a non-empty title (e.g. status: unknown)", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: CHECKOUT,
            expanded: true,
            members: [{ id: "plan-cur", title: "列出页面改动", harnessId: "codex" }],
          },
        },
        { thread: { id: "plain-1", title: "日常杂项", harnessId: "codex" } },
      ],
    });

    const host = startHost(
      makeTree({ "plan-cur": { title: "列出页面改动", updatedAtMs: 500 } }),
      makeGroups({
        groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
        memberships: {
          "plan-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
          ],
          "gone-old-unknown": [
            { roomId: CHECKOUT.id, memberId: "seat-gone", displayName: "旧版排版", status: "removed" },
          ],
        },
        formerMemberships: {
          "plan-old-unknown": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-old-blank": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        },
        threads: {
          "plan-old-unknown": {
            harnessId: "codex",
            status: "unknown",
            archived: false,
          },
          "plan-old-blank": {
            harnessId: "claude-code",
            title: "   ",
            status: "idle",
            archived: false,
            updatedAtMs: 400,
          },
          "gone-old-unknown": {
            harnessId: "codex",
            status: "unknown",
            archived: false,
          },
        },
      }),
    );
    await settle();
    await settle();

    const groupBranch = page.groupOf(`recent-group:${CHECKOUT.id}`).branchEl;
    const planBranch = must(
      groupBranch.querySelector<HTMLElement>('[data-thread-branch="plan-cur"]'),
      "plan-cur branch",
    );
    const foldBtn = must(
      planBranch.querySelector<HTMLButtonElement>(".cxh-handoff-summary"),
      "seat fold",
    );
    expect(foldBtn.textContent).toBe("2 个已转接会话");
    foldBtn.click();
    await settle();

    const seatRows = [...planBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")];
    expect(seatRows).toHaveLength(2);
    for (const row of seatRows) {
      expect(row.hasAttribute("data-cxh-placeholder")).toBe(true);
      expect(row.querySelector("[data-session-title]")?.textContent).toBe(
        "一个旧会话（暂时拿不到标题）",
      );
      expect(row.querySelector("[data-cxh-placeholder-icon] svg")).not.toBeNull();
      expect(row.querySelector("[data-harness-id]")).toBeNull();
      expect(row.querySelector("[data-cxh-time]")).toBeNull();
    }
    seatRows[0]?.click();
    expect(host.openThread).toHaveBeenCalledTimes(1);

    const footerBtn = must(
      groupBranch.querySelector<HTMLButtonElement>(".cxh-group-former-summary"),
      "footer fold",
    );
    footerBtn.click();
    await settle();
    const footerRow = must(
      groupBranch.querySelector<HTMLElement>(".cxh-group-former-row [data-cxh-row-key]"),
      "footer placeholder",
    );
    expect(footerRow.hasAttribute("data-cxh-placeholder")).toBe(true);
    expect(footerRow.querySelector("[data-session-title]")?.textContent).toBe(
      "一个旧会话（暂时拿不到标题）",
    );
  });

  it("keeps the placeholder row on older hosts whose watchGroups snapshot omits threads", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: CHECKOUT,
            expanded: true,
            members: [{ id: "plan-cur", title: "列出页面改动", harnessId: "codex" }],
          },
        },
      ],
    });

    startHost(
      makeTree({ "plan-cur": { title: "列出页面改动", updatedAtMs: 500 } }),
      makeGroups({
        groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
        memberships: {
          "plan-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
          ],
          "gone-legacy": [
            { roomId: CHECKOUT.id, memberId: "seat-gone", displayName: "旧版排版", status: "removed" },
          ],
        },
        formerMemberships: {
          "plan-old-legacy": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        },
        // No `threads` field (codexhost < 0.60.0).
      }),
    );
    await settle();
    await settle();

    const groupBranch = page.groupOf(`recent-group:${CHECKOUT.id}`).branchEl;
    const planBranch = must(
      groupBranch.querySelector<HTMLElement>('[data-thread-branch="plan-cur"]'),
      "plan-cur branch",
    );
    must(planBranch.querySelector<HTMLButtonElement>(".cxh-handoff-summary"), "seat fold").click();
    must(groupBranch.querySelector<HTMLButtonElement>(".cxh-group-former-summary"), "footer fold").click();
    await settle();

    const seatRow = must(
      planBranch.querySelector<HTMLElement>('.cxh-handoff-unit [data-cxh-row-key="handoff:plan-old-legacy"]'),
      "legacy seat placeholder",
    );
    expect(seatRow.hasAttribute("data-cxh-placeholder")).toBe(true);
    expect(seatRow.querySelector("[data-session-title]")?.textContent).toBe(
      "一个旧会话（暂时拿不到标题）",
    );

    const footerRow = must(
      groupBranch.querySelector<HTMLElement>('.cxh-group-former-row [data-cxh-row-key="handoff:gone-legacy"]'),
      "legacy footer placeholder",
    );
    expect(footerRow.hasAttribute("data-cxh-placeholder")).toBe(true);
  });

  it("handles archived: true in watchGroups.threads identically to archived: true in watchTree", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: CHECKOUT,
            expanded: true,
            members: [{ id: "plan-cur", title: "列出页面改动", harnessId: "codex" }],
          },
        },
        // Archived former seat still shown on the page keeps its mirrored copy (same as watchTree).
        { thread: { id: "plan-archived-on-page", title: "仍在侧栏的已归档旧座", harnessId: "codex" } },
      ],
    });

    startHost(
      makeTree({
        "plan-cur": { title: "列出页面改动", updatedAtMs: 900 },
        "plan-archived-tree": {
          title: "会话树里已归档",
          archived: true,
          updatedAtMs: 500,
        },
      }),
      makeGroups({
        groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
        memberships: {
          "plan-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
          ],
          "gone-archived-summary": [
            { roomId: CHECKOUT.id, memberId: "seat-gone", displayName: "旧版排版", status: "removed" },
          ],
        },
        formerMemberships: {
          "plan-live-summary": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-archived-tree": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-archived-summary": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-archived-untitled": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-archived-on-page": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        },
        threads: {
          "plan-live-summary": {
            harnessId: "codex",
            title: "未归档的旧会话",
            status: "idle",
            archived: false,
            updatedAtMs: 700,
          },
          "plan-archived-summary": {
            harnessId: "claude-code",
            title: "摘要里已归档",
            status: "idle",
            archived: true,
            updatedAtMs: 600,
          },
          "plan-archived-untitled": {
            harnessId: "codex",
            status: "unknown",
            archived: true,
          },
          "plan-archived-on-page": {
            harnessId: "codex",
            title: "摘要里标成已归档",
            status: "idle",
            archived: true,
            updatedAtMs: 650,
          },
          "gone-archived-summary": {
            harnessId: "gemini",
            title: "被移出且已归档",
            status: "idle",
            archived: true,
            updatedAtMs: 400,
          },
        },
      }),
    );
    await settle();
    await settle();

    const groupBranch = page.groupOf(`recent-group:${CHECKOUT.id}`).branchEl;
    const planBranch = must(
      groupBranch.querySelector<HTMLElement>('[data-thread-branch="plan-cur"]'),
      "plan-cur branch",
    );

    // Off-page archived entries (whether from watchTree or watchGroups.threads, titled or untitled)
    // are excluded completely, leaving only the non-archived summary and the on-page row.
    const foldBtn = must(
      planBranch.querySelector<HTMLButtonElement>(".cxh-handoff-summary"),
      "seat fold",
    );
    expect(foldBtn.textContent).toBe("2 个已转接会话");
    foldBtn.click();
    await settle();

    const keys = [
      ...planBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]"),
    ].map((el) => el.getAttribute("data-cxh-row-key"));
    expect(keys).toEqual(["handoff:plan-live-summary", "recent:plan-archived-on-page"]);

    // Off-page archived removed member is excluded too, so no group footer appears at all.
    expect(groupBranch.querySelector(".cxh-group-former-summary")).toBeNull();
  });

  it("enforces source precedence: page row copy > watchTree node > watchGroups.threads summary > placeholder", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: CHECKOUT,
            expanded: true,
            members: [{ id: "plan-cur", title: "列出页面改动", harnessId: "codex" }],
          },
        },
        { thread: { id: "from-page", title: "页面上的真实标题", harnessId: "claude-code" } },
      ],
    });

    startHost(
      makeTree({
        "plan-cur": { title: "列出页面改动", updatedAtMs: 1000 },
        "from-page": { title: "会话树里的标题", harnessId: "codex", updatedAtMs: 900 },
        "from-tree": { title: "会话树里的旧标题", harnessId: "claude-code", updatedAtMs: 800 },
        "tree-archived": { title: "会话树标已归档", archived: true, updatedAtMs: 750 },
      }),
      makeGroups({
        groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
        memberships: {
          "plan-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
          ],
        },
        formerMemberships: {
          "from-page": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "from-tree": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "from-summary": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "from-placeholder": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "tree-archived": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        },
        threads: {
          "from-page": {
            harnessId: "gemini",
            title: "摘要里过期的标题",
            status: "idle",
            archived: false,
            updatedAtMs: 100,
          },
          "from-tree": {
            harnessId: "gemini",
            title: "摘要里较旧的标题",
            status: "idle",
            archived: false,
            updatedAtMs: 100,
          },
          "from-summary": {
            harnessId: "gemini",
            title: "来自摘要的标题",
            status: "idle",
            archived: false,
            updatedAtMs: 700,
          },
          "from-placeholder": {
            harnessId: "codex",
            status: "unknown",
            archived: false,
          },
          "tree-archived": {
            harnessId: "codex",
            title: "摘要里还没归档",
            status: "idle",
            archived: false,
            updatedAtMs: 750,
          },
        },
      }),
    );
    await settle();
    await settle();

    const groupBranch = page.groupOf(`recent-group:${CHECKOUT.id}`).branchEl;
    const planBranch = must(
      groupBranch.querySelector<HTMLElement>('[data-thread-branch="plan-cur"]'),
      "plan-cur branch",
    );
    const foldBtn = must(
      planBranch.querySelector<HTMLButtonElement>(".cxh-handoff-summary"),
      "seat fold",
    );
    // tree-archived is excluded because watchTree says archived: true even though threads says false.
    expect(foldBtn.textContent).toBe("4 个已转接会话");
    foldBtn.click();
    await settle();

    const rows = [...planBranch.querySelectorAll<HTMLElement>(".cxh-handoff-unit [data-cxh-row-key]")];
    expect(rows.map((row) => row.getAttribute("data-cxh-row-key"))).toEqual([
      "recent:from-page",
      "handoff:from-tree",
      "handoff:from-summary",
      "handoff:from-placeholder",
    ]);

    // 1) Page row copy wins over watchTree and threads, and forwards clicks to the native page row.
    const nativeClicks: string[] = [];
    page.rowOf("from-page").addEventListener("click", () => nativeClicks.push("from-page"));
    expect(rows[0]?.querySelector("[data-session-title]")?.textContent).toBe("页面上的真实标题");
    expect(rows[0]?.querySelector('[data-harness-id="claude-code"]')).not.toBeNull();
    must(rows[0]?.querySelector<HTMLElement>(".titleText"), "page copy title").click();
    expect(nativeClicks).toEqual(["from-page"]);

    // 2) watchTree wins over watchGroups.threads.
    expect(rows[1]?.querySelector("[data-session-title]")?.textContent).toBe("会话树里的旧标题");
    expect(rows[1]?.querySelector('[data-harness-id="claude-code"]')).not.toBeNull();

    // 3) watchGroups.threads wins over placeholder.
    expect(rows[2]?.hasAttribute("data-cxh-placeholder")).toBe(false);
    expect(rows[2]?.querySelector("[data-session-title]")?.textContent).toBe("来自摘要的标题");
    expect(rows[2]?.querySelector('[data-harness-id="gemini"]')).not.toBeNull();

    // 4) Missing title falls back to placeholder last.
    expect(rows[3]?.hasAttribute("data-cxh-placeholder")).toBe(true);
    expect(rows[3]?.querySelector("[data-session-title]")?.textContent).toBe(
      "一个旧会话（暂时拿不到标题）",
    );
  });

  it("does not read running or waiting status from watchGroups.threads for row state, handed-off lines, group summary, or group status dot", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: CHECKOUT,
            expanded: false,
            members: [
              { id: "plan-cur", title: "列出页面改动", harnessId: "codex" },
              { id: "api-cur", title: "联调优惠券", harnessId: "codex" },
            ],
          },
        },
        { thread: { id: "plain-1", title: "日常杂项", harnessId: "codex" } },
      ],
    });

    startHost(
      makeTree({
        "plan-cur": { title: "列出页面改动", status: "idle", updatedAtMs: 900 },
        "api-cur": { title: "联调优惠券", status: "idle", updatedAtMs: 800 },
      }),
      makeGroups({
        groups: { [CHECKOUT.id]: { roomId: CHECKOUT.id, title: CHECKOUT.name } },
        memberships: {
          "plan-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点", status: "active" },
          ],
          "api-cur": [
            { roomId: CHECKOUT.id, memberId: "seat-api", displayName: "接口联调", status: "active" },
          ],
          "gone-running": [
            { roomId: CHECKOUT.id, memberId: "seat-gone", displayName: "旧版排版", status: "removed" },
          ],
        },
        formerMemberships: {
          "plan-old-running": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
          "plan-old-waiting": [{ roomId: CHECKOUT.id, memberId: "seat-plan", displayName: "需求盘点" }],
        },
        threads: {
          "plan-old-running": {
            harnessId: "claude-code",
            title: "摘要里写着运行中",
            status: "running",
            archived: false,
            updatedAtMs: 700,
          },
          "plan-old-waiting": {
            harnessId: "gemini",
            title: "摘要里写着待处理",
            status: "waiting",
            archived: false,
            updatedAtMs: 600,
          },
          "gone-running": {
            harnessId: "claude-code",
            title: "移出成员摘要写着运行中",
            status: "running",
            archived: false,
            updatedAtMs: 500,
          },
        },
      }),
    );
    await settle();
    await settle();

    // Collapsed group row: summary counts NO running/waiting and NO plugin status dot mounts.
    const ctrl = page.groupOf(`recent-group:${CHECKOUT.id}`);
    expect(ctrl.row.querySelector(".cxh-group-summary")?.textContent).toBe("2 个成员会话");
    expect(ctrl.row.querySelector("[data-cxh-group-status]")).toBeNull();

    // Expand group: handed-off fold lines show NO running/waiting counts, and drawn rows have NO
    // `data-cxh-thread-status` attribute (no spinner / waiting highlight).
    ctrl.setExpanded(true);
    await settle();
    await settle();

    const planBranch = must(
      ctrl.branchEl.querySelector<HTMLElement>('[data-thread-branch="plan-cur"]'),
      "plan-cur branch",
    );
    const foldBtn = must(
      planBranch.querySelector<HTMLButtonElement>(".cxh-handoff-summary"),
      "seat fold",
    );
    expect(foldBtn.textContent).toBe("2 个已转接会话");
    foldBtn.click();

    const footerBtn = must(
      ctrl.branchEl.querySelector<HTMLButtonElement>(".cxh-group-former-summary"),
      "footer fold",
    );
    expect(footerBtn.textContent).toBe("群里还有 1 个已转接会话");
    footerBtn.click();
    await settle();

    const runningRow = must(
      planBranch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:plan-old-running"]'),
      "running summary row",
    );
    const waitingRow = must(
      planBranch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:plan-old-waiting"]'),
      "waiting summary row",
    );
    const footerRow = must(
      ctrl.branchEl.querySelector<HTMLElement>('[data-cxh-row-key="handoff:gone-running"]'),
      "footer running summary row",
    );
    for (const row of [runningRow, waitingRow, footerRow]) {
      expect(row.hasAttribute("data-cxh-placeholder")).toBe(false);
      expect(row.hasAttribute("data-cxh-thread-status")).toBe(false);
      expect(row.querySelector("[data-session-status]")).toBeNull();
    }
    expect(runningRow.querySelector("[data-session-title]")?.textContent).toBe("摘要里写着运行中");
    expect(waitingRow.querySelector("[data-session-title]")?.textContent).toBe("摘要里写着待处理");
    expect(footerRow.querySelector("[data-session-title]")?.textContent).toBe("移出成员摘要写着运行中");
  });
});
