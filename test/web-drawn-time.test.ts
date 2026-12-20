// @vitest-environment jsdom
// S11: the time cell of a row the extension draws (`[data-cxh-time]`, drawn-row.ts) follows the page's
// own rows. From codexhost 0.50 a row at rest shows no time (Rows.module.css: `.time` collapses
// unless the row is hovered, has focus within or its menu open), but a cell with a state of its own
// (`.timeStatus`, a state dot) stays; a drawn row copies one of Web's rows, whichever the page offers
// first, so its cell had the state's class when that row had a state, and showed its time at rest.
// Where Web's rows show their time at rest (0.49 and before), the drawn row shows it too.
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import type { WebExtensionApi } from "@codexhost/shared-contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drawThreadBranch } from "../src/web/drawn-row.js";
import { afterFrames } from "./after-frames.js";
import { MOUNT, cleanups, element, fullWebApi, makeTree, must, sidebar048, type ThreadSpec } from "./native-group-page.js";

const webCss = readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8");
const settle = async () => {
  await afterFrames();
  await afterFrames();
};

/**
 * Rows.module.css at 0.50 and 0.51, with class names in place of its generated ones and without its
 * `@media (hover: hover) and (pointer: fine)` wrapper (jsdom takes no media rules and has no pointer).
 */
const ROWS_050 = `
.sessionRow:not(:hover):not(:focus-within):not(.menuOpen) .time:not(.timeStatus):not(:has([data-host-id])) {
  max-width: 0; opacity: 0; overflow: hidden; margin: 0; pointer-events: none;
}
.sessionRow:is(:hover, :focus-within, .menuOpen) .time:not(.timeStatus):not(:has([data-host-id])) {
  max-width: 56px; opacity: 0.78; pointer-events: none;
}
.sessionRow:not(.disabledMember):is(:hover, :focus-within, .menuOpen) .time:not(.timeStatus) { margin-inline-end: 54px; }
.sessionRow:not(.disabledMember):is(:hover, :focus-visible, :has(:focus-visible), .menuOpen) :is(.timeStatus, .hostBadge) {
  opacity: 0; pointer-events: none;
}`;
/** Rows.module.css at 0.49: the time shows at rest and gives way to the row's buttons under the pointer. */
const ROWS_049 = `
.sessionRow:not(.disabledMember):is(:hover, :focus-visible, :has(:focus-visible), .menuOpen) :is(.time, .hostBadge) {
  opacity: 0; pointer-events: none;
}`;

beforeEach(() => {
  document.documentElement.lang = "zh-CN";
});
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.lang = "";
  localStorage.clear();
});

/** Rows of Web's, a cell with a state (`data-session-status`) carrying `timeStatus` as 0.50's Rows.tsx gives it. */
function webRows(rows: readonly ThreadSpec[]) {
  const page = sidebar048({ recent: rows.map((thread) => ({ thread })) });
  for (const cell of page.region.querySelectorAll("[data-session-status]")) cell.classList.add("timeStatus");
  return page;
}

/** A row drawn for a Thread Web lists nowhere, in the extension's own container. */
function drawnRow(region: HTMLElement) {
  const api = {} as unknown as WebExtensionApi;
  const branch = must(
    drawThreadBranch(document, api, Date.now(), true, "gone", { title: "旧会话", agent: "claude-code", updatedAt: Date.now() - 300_000 }),
    "drawn branch",
  );
  const container = element(`<div ${MOUNT}="sidebar-thread-tree"></div>`);
  container.append(branch);
  region.append(container);
  return {
    row: must(branch.querySelector<HTMLElement>("[data-cxh-row-key]"), "drawn row"),
    cell: must(branch.querySelector<HTMLElement>("[data-cxh-time]"), "drawn time cell"),
  };
}

/** Whether a cell takes no room or no light: how Web collapses a time at rest, whichever way a version does it. */
const hidden = (cell: Element) => {
  const style = getComputedStyle(cell);
  return Number.parseFloat(style.maxWidth) === 0 || Number(style.opacity) === 0;
};

const MARK = "data-cx-ext-sidebar-thread-tree-time-hidden-at-rest";

describe("the time of a drawn row at rest, as Web's own rows show theirs", () => {
  const first = (state: ThreadSpec["status"]): ThreadSpec[] => [
    { id: "template", title: "模板", harnessId: "claude-code", ...(state ? { status: state } : {}) },
    { id: "idle-1", title: "甲", harnessId: "claude-code" },
    { id: "idle-2", title: "乙", harnessId: "claude-code" },
  ];

  it.each([
    ["with no state of its own", undefined],
    ["with a state of its own (running)", "ongoing"],
    ["with a state of its own (unread)", "done"],
  ] as const)("hides it at rest where Web's rows hide theirs (0.50 and later), drawn from a row %s, and shows it under focus", async (_name, state) => {
    const style = document.createElement("style");
    style.textContent = `${ROWS_050}\n${webCss}`;
    document.head.append(style);
    const page = webRows(first(state));
    const { row, cell } = drawnRow(page.region);
    fullWebApi(makeTree({}));
    await settle();
    const nativePlain = must(page.region.querySelector<HTMLElement>('[data-row-key="recent:idle-1"] .time'), "Web's time");
    expect(hidden(nativePlain)).toBe(true);
    expect(hidden(cell)).toBe(true);
    row.focus();
    expect(hidden(cell)).toBe(false);
    expect(Number(getComputedStyle(cell).opacity)).toBe(1);
    row.blur();
    expect(hidden(cell)).toBe(true);
  });

  it("leaves Web's own cells and their states as they are", async () => {
    const style = document.createElement("style");
    style.textContent = `${ROWS_050}\n${webCss}`;
    document.head.append(style);
    const page = webRows(first("ongoing"));
    drawnRow(page.region);
    fullWebApi(makeTree({}));
    await settle();
    const status = must(page.region.querySelector<HTMLElement>('[data-row-key="recent:template"] [data-session-status]'), "state cell");
    expect(hidden(status)).toBe(false);
    for (const cell of page.region.querySelectorAll("[data-row-key] .time, [data-row-key] [data-session-status]"))
      expect(cell.getAttributeNames().filter((name) => name.startsWith("data-cx"))).toEqual([]);
  });

  it.each([
    ["with no state of its own", undefined],
    ["with a state of its own (running)", "ongoing"],
  ] as const)("shows it where Web's rows show theirs (0.49 and before), drawn from a row %s", async (_name, state) => {
    const style = document.createElement("style");
    style.textContent = `${ROWS_049}\n${webCss}`;
    document.head.append(style);
    const page = webRows(first(state));
    const { cell } = drawnRow(page.region);
    fullWebApi(makeTree({}));
    await settle();
    expect(document.documentElement.hasAttribute(MARK)).toBe(false);
    expect(hidden(cell)).toBe(false);
    expect(Number(getComputedStyle(cell).opacity)).toBe(1);
  });

  it("keeps what it read of Web's rows when it can read none, as in the Activity view, where every row has a state", async () => {
    const style = document.createElement("style");
    style.textContent = `${ROWS_050}\n${webCss}`;
    document.head.append(style);
    const page = webRows(first("ongoing"));
    const { cell } = drawnRow(page.region);
    fullWebApi(makeTree({}));
    await settle();
    expect(hidden(cell)).toBe(true);
    // Only rows with a state are left: Web's own plain cells are gone, and what it read stays.
    for (const id of ["idle-1", "idle-2"]) page.region.querySelector(`[data-thread-branch="${id}"]`)?.remove();
    await settle();
    expect(page.region.querySelector(".time:not(.timeStatus)")).toBeNull();
    expect(document.documentElement.hasAttribute(MARK)).toBe(true);
    expect(hidden(cell)).toBe(true);
  });

  it("follows Web when its rows change from hiding the time to showing it", async () => {
    const style = document.createElement("style");
    style.textContent = `${ROWS_050}\n${webCss}`;
    document.head.append(style);
    const page = webRows(first(undefined));
    const { cell } = drawnRow(page.region);
    fullWebApi(makeTree({}));
    await settle();
    expect(document.documentElement.hasAttribute(MARK)).toBe(true);
    style.textContent = `${ROWS_049}\n${webCss}`;
    page.recentList.append(element('<button type="button" data-row-key="overflow:" tabindex="-1">展开显示</button>'));
    await settle();
    expect(document.documentElement.hasAttribute(MARK)).toBe(false);
    expect(hidden(cell)).toBe(false);
  });

  it("takes its mark away when the extension stops", async () => {
    const style = document.createElement("style");
    style.textContent = `${ROWS_050}\n${webCss}`;
    document.head.append(style);
    webRows(first(undefined));
    const host = fullWebApi(makeTree({}));
    await settle();
    expect(document.documentElement.hasAttribute(MARK)).toBe(true);
    host.stop();
    expect(document.documentElement.hasAttribute(MARK)).toBe(false);
  });
});
