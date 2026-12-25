// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebExtensionApi } from "@codexhost/shared-contracts";
import { PATH_COLOR_VALUES, PATH_DIM_SHARE } from "../src/path-color.js";
import { activateWebPath } from "../src/web/path-web.js";
import { afterFrames as settle } from "./after-frames.js";
import { MARK, marked, nameOf, tones, way } from "./group-path-marks.js";
import { normalized, usePseudoPaint } from "./pseudo-paint.js";

/**
 * The way to the open Thread, and the tone of the rest, inside a group chat the extension draws
 * itself (group-web.ts): in project folders, custom sections and the Activity view, where Web has
 * no group branch, and in Recent on a codexhost that draws none. The group's row is the tree's
 * root; the members hang from it in the container `.cxh-group-fold` after the row: a wrapper for
 * each member, a handoff group of its older Threads among the wrapper's content, a list of
 * replaced seats below. The page is built as group-web.ts renders it.
 */

const ID = "sidebar-thread-tree";
const MOUNT = "data-cx-web-ext-mount";
const WEB_CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
  "utf8",
);
const cleanups: Array<() => void> = [];

beforeEach(() => {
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
  for (const { name } of [...document.documentElement.attributes])
    if (name.startsWith("data-cx-")) document.documentElement.removeAttribute(name);
});

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** A Thread and, when it is expanded, its children. */
type Tree = readonly [threadId: string, children?: readonly Tree[]];

function div(className: string, attributes: Record<string, string> = {}): HTMLElement {
  const element = document.createElement("div");
  if (className) element.className = className;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

/** A branch of Web's tree, as a copy of one holds it: the Thread's row, then its children. */
function branch([threadId, children]: Tree, depth = 0): HTMLElement {
  const element = div("branch", { "data-thread-branch": threadId });
  element.append(
    div("", {
      role: "treeitem",
      "data-cxh-row-key": `recent:${threadId}`,
      "data-thread-depth": String(depth),
    }),
  );
  if (children) {
    const group = div("children", { role: "group" });
    if (depth < 3) group.setAttribute("data-thread-guide", "");
    group.append(...children.map((child) => branch(child, depth + 1)));
    element.append(group);
  }
  return element;
}

interface Member {
  id: string;
  /** The member's own children, expanded. */
  tree?: readonly Tree[];
  /** Its older Threads, as copies in its handoff group, each with its own tree. */
  older?: readonly Tree[];
  /** A seat lifted beside its delegator, with the children shown under it. */
  lifted?: readonly string[];
}

interface Spec {
  members: readonly Member[];
  /** The replaced seats listed below the members, expanded, each with its tree. */
  former?: readonly Tree[];
  selected?: boolean;
}

/**
 * The item of a group in a list: the group's row, and the fold after it, as group-web.ts renders
 * them. The fold is the extension's own mount.
 */
function drawnGroup(spec: Spec): { item: HTMLElement; fold: HTMLElement; row: HTMLElement } {
  const item = div("cxh-group-seat", { [MOUNT]: ID });
  const row = div("groupRow", {
    role: "treeitem",
    "data-group-room-id": "room-x",
    "aria-selected": String(spec.selected === true),
  });
  const fold = div("cxh-group-fold", { [MOUNT]: ID, "data-expanded": "true" });
  const members = div("cxh-group-members", { role: "group" });
  for (const member of spec.members) {
    const wrapper = div("cxh-group-member", { "data-thread": member.id });
    const copy = branch(member.tree ? [member.id, member.tree] : [member.id]);
    if (member.lifted) {
      wrapper.setAttribute("data-cxh-raised-seat", member.id);
      const nested = div("children", {
        role: "group",
        "data-cxh-nested-children": "",
        "data-thread-guide": "",
      });
      for (const kid of member.lifted) {
        const wrapperOfKid = div("branch", { "data-thread": kid });
        wrapperOfKid.append(branch([kid]));
        nested.append(wrapperOfKid);
      }
      copy.append(nested);
    }
    wrapper.append(copy);
    if (member.older) {
      const handoff = div("cxh-handoff", {
        role: "group",
        "data-mode": "root",
        "data-cxh-level": "group",
        "data-cxh-guides": "",
      });
      handoff.append(div("cxh-handoff-fold"));
      for (const old of member.older) {
        const unit = div("cxh-handoff-unit", { "data-cxh-sibling": "older" });
        unit.append(branch(old));
        handoff.append(unit);
      }
      wrapper.append(handoff);
    }
    members.append(wrapper);
  }
  fold.append(members);
  if (spec.former) {
    const section = div("cxh-group-former", { role: "group", "data-expanded": "true" });
    const line = div("cxh-group-former-fold");
    line.append(document.createElement("button"));
    section.append(line);
    for (const tree of spec.former) {
      const rowOf = div("cxh-group-former-row", { "data-thread": tree[0] });
      rowOf.append(branch(tree));
      section.append(rowOf);
    }
    fold.append(section);
  }
  item.append(row, fold);
  return { item, fold, row };
}

/** Web's sidebar, with the lists given, in the order given. */
function sidebar(...lists: readonly HTMLElement[][]): HTMLElement {
  const region = div("", { "data-cx-region": "sidebar" });
  const tree = div("", { role: "tree" });
  for (const items of lists) {
    const list = div("", { role: "group" });
    list.append(...items);
    tree.append(list);
  }
  region.append(tree);
  document.body.append(region);
  return region;
}

/** A tree of no group, which stands beside the group in the list. */
const OTHER: Tree = ["solo", [["solo-kid"]]];

function start(open: string | null) {
  const abort = new AbortController();
  const listeners = new Set<(session: { id: string } | null) => void>();
  let active = open;
  const mounts = new Set<HTMLElement>();
  const api = {
    id: ID,
    apiVersion: 1,
    signal: abort.signal,
    dom: {
      mount(target: HTMLElement, position: "append" | "prepend" = "append") {
        const container = div("", { [MOUNT]: ID });
        target[position](container);
        mounts.add(container);
        return { container, dispose: () => container.remove() };
      },
      mark: (target: Element, name: string) => target.setAttribute(`${MARK}${name}`, ""),
      unmark: (target: Element, name: string) => target.removeAttribute(`${MARK}${name}`),
    },
    track: () => undefined,
    session: {
      getActive: () => (active === null ? null : { id: active, title: "", running: false }),
      onChange(listener: (session: { id: string } | null) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    storage: {
      get: async () => ({ pathColor: "purple" }),
      onChange: () => () => undefined,
    },
  } as unknown as WebExtensionApi;
  const stop = activateWebPath(api);
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const mount of mounts) mount.remove();
  });
  return {
    async open(threadId: string | null) {
      active = threadId;
      for (const listener of [...listeners]) listener(active === null ? null : { id: active });
      await settle();
    },
  };
}

/** Three members; the second has a child, two older Threads (one with a child) and a lifted seat. */
const MEMBERS: readonly Member[] = [
  { id: "m1" },
  {
    id: "m2",
    tree: [["m2-kid"]],
    older: [["m2-old1", [["old1-kid"]]], ["m2-old2"]],
  },
  { id: "m3" },
];

describe("the way inside a group chat the extension draws", () => {
  it("runs from the group down the members to the open member, past the members above it", async () => {
    const { item, fold } = drawnGroup({ members: MEMBERS });
    sidebar([item, branch(OTHER)]);
    const web = start("m2");
    await settle();
    expect(way(item)).toEqual(["pass member m1", "turn member m2"]);
    // The container takes the tone of the group, so the members' guides can be painted in it.
    expect(fold.getAttribute("data-cxh-tone")).toBe("dim");
    expect(way(document.body)).toHaveLength(2);
    await web.open("m1");
    expect(way(item)).toEqual(["turn member m1"]);
  });

  it("runs through a member's own tree to its open child", async () => {
    const { item } = drawnGroup({ members: MEMBERS });
    sidebar([item]);
    start("m2-kid");
    await settle();
    expect(way(item)).toEqual([
      "pass member m1",
      "turn member m2",
      "group m2's children",
      "turn m2-kid",
    ]);
  });

  it("turns into an older Thread of a member's handoff group, past the member and the copies before it", async () => {
    const { item } = drawnGroup({ members: MEMBERS });
    sidebar([item]);
    const web = start("m2-old2");
    await settle();
    expect(way(item)).toEqual([
      "pass member m1",
      "pass member m2",
      "pass fold of member m2",
      "pass unit m2-old1",
      "turn unit m2-old2",
    ]);
    await web.open("m2-old1");
    expect(way(item)).toEqual([
      "pass member m1",
      "pass member m2",
      "pass fold of member m2",
      "turn unit m2-old1",
    ]);
  });

  it("goes from a child of an older Thread through its copy to the group", async () => {
    const { item } = drawnGroup({ members: MEMBERS });
    sidebar([item]);
    start("old1-kid");
    await settle();
    expect(way(item)).toEqual([
      "pass member m1",
      "pass member m2",
      "pass fold of member m2",
      "turn unit m2-old1",
      "group m2-old1's children",
      "turn old1-kid",
    ]);
  });

  it("turns into a seat lifted beside its delegator, and into the items of the tree under it", async () => {
    const { item } = drawnGroup({
      members: [{ id: "m1" }, { id: "r1", lifted: ["r1-kid-a", "r1-kid-b"] }, { id: "m3" }],
    });
    sidebar([item]);
    const web = start("r1");
    await settle();
    expect(way(item)).toEqual(["pass member m1", "turn raised r1"]);
    await web.open("r1-kid-b");
    expect(way(item)).toEqual([
      "pass member m1",
      "turn raised r1",
      "group r1's children",
      "pass item r1-kid-a",
      "turn item r1-kid-b",
    ]);
  });

  it("passes every member to a replaced seat below them, past the line that folds them", async () => {
    const { item } = drawnGroup({
      members: MEMBERS,
      former: [["f1", [["f1-kid"]]], ["f2"]],
    });
    sidebar([item]);
    const web = start("f2");
    await settle();
    expect(way(item)).toEqual([
      "pass member m1",
      "pass member m2",
      "pass fold of member m2",
      "pass unit m2-old1",
      "pass unit m2-old2",
      "pass member m3",
      "pass former line",
      "pass row f1",
      "turn row f2",
    ]);
    await web.open("f1-kid");
    expect(way(item)).toContain("turn row f1");
    expect(way(item)).toContain("turn f1-kid");
  });

  it("leaves the group alone while another tree is open, and takes the way away when none is", async () => {
    const { item } = drawnGroup({ members: MEMBERS });
    const other = branch(OTHER);
    sidebar([item, other]);
    const web = start("m2-old2");
    await settle();
    expect(marked(item)).toBeGreaterThan(0);
    await web.open("solo-kid");
    expect(marked(item)).toBe(0);
    expect(way(other)).toEqual(["group solo's children", "turn solo-kid"]);
    await web.open(null);
    expect(marked(document.body)).toBe(0);
  });

  it("draws the way alike in every list that shows the group", async () => {
    const first = drawnGroup({ members: MEMBERS, former: [["f1"]] });
    const second = drawnGroup({ members: MEMBERS, former: [["f1"]] });
    sidebar([first.item], [second.item]);
    start("m2-old1");
    await settle();
    expect(way(first.item)).not.toEqual([]);
    expect(way(second.item)).toEqual(way(first.item));
    expect(tones(second.item)).toEqual(tones(first.item));
  });
});

describe("the tone inside a group chat the extension draws", () => {
  it("dims every group of the group, and draws the open Thread's own tree at full strength", async () => {
    const { item, fold } = drawnGroup({ members: MEMBERS, former: [["f1", [["f1-kid"]]]] });
    sidebar([item]);
    start("m2-old1");
    await settle();
    expect(fold.getAttribute("data-cxh-tone")).toBe("dim");
    expect(tones(item)).toEqual({
      fold: "dim",
      "m2's children": "dim",
      "m2-old1's children": "full",
      "f1's children": "dim",
    });
  });

  it("draws everything below an open member at full strength, and the rest dimmed", async () => {
    const { item, fold } = drawnGroup({ members: MEMBERS });
    sidebar([item]);
    start("m2");
    await settle();
    expect(fold.getAttribute("data-cxh-tone")).toBe("dim");
    expect(tones(item)["m2's children"]).toBe("full");
    // The handoff group stands beside the member's copy, not in it: its copies are not below it.
    expect(tones(item)["m2-old1's children"]).toBe("dim");
  });

  it("dims the tree of an older Thread in the open member's handoff group, and draws the member's own tree at full strength", async () => {
    // The same case as in Web's own group: a member with a tree of its own and an older Thread
    // that shows children in its handoff group.
    const { item, fold } = drawnGroup({ members: MEMBERS });
    sidebar([item]);
    const web = start("m2");
    await settle();
    expect(way(item)).toEqual(["pass member m1", "turn member m2"]);
    expect(tones(item)).toEqual({
      fold: "dim",
      "m2's children": "full",
      "m2-old1's children": "dim",
    });
    expect(fold.getAttribute("data-cxh-tone")).toBe("dim");
    // The older Thread itself open: its own tree at full strength, the member's dimmed.
    await web.open("m2-old1");
    expect(tones(item)).toEqual({
      fold: "dim",
      "m2's children": "dim",
      "m2-old1's children": "full",
    });
  });

  it("leaves a handoff chain among the children of an ordinary tree as it was: the copies in the open child's fold stay at full strength", async () => {
    // Outside a group chat the rule is the one of 0.4.0: what hangs in the open Thread's branch is
    // below it, the fold's copies included.
    const parent = branch(["p1", [["h1"]]]);
    const host = must(parent.querySelector('[data-thread-branch="h1"]'), "open child");
    const chain = div("cxh-handoff", {
      [MOUNT]: ID,
      role: "group",
      "data-mode": "root",
      "data-cxh-level": "child",
      "data-cxh-guides": "",
    });
    const unit = div("cxh-handoff-unit", { "data-cxh-sibling": "older" });
    unit.append(branch(["h1-old", [["old-kid"]]], 1));
    chain.append(unit);
    host.append(chain);
    sidebar([parent]);
    const web = start("h1");
    await settle();
    expect(way(parent)).toEqual(["group p1's children", "turn h1"]);
    expect(tones(parent)).toEqual({ "p1's children": "dim", "h1-old's children": "full" });
    await web.open("h1-old");
    expect(tones(parent)).toEqual({ "p1's children": "dim", "h1-old's children": "full" });
    await web.open("p1");
    expect(tones(parent)).toEqual({ "p1's children": "full", "h1-old's children": "full" });
  });

  it("draws the whole group at full strength while the group chat itself is open", async () => {
    const { item, fold } = drawnGroup({
      members: MEMBERS,
      former: [["f1", [["f1-kid"]]]],
      selected: true,
    });
    const other = branch(OTHER);
    sidebar([item, other]);
    start(null);
    await settle();
    expect(way(item)).toEqual([]);
    expect(fold.getAttribute("data-cxh-tone")).toBe("full");
    expect(Object.values(tones(item)).every((tone) => tone === "full")).toBe(true);
    expect(Object.keys(tones(item))).toEqual(
      expect.arrayContaining(["m2's children", "m2-old1's children", "f1's children"]),
    );
    expect(marked(other)).toBe(0);
  });

  it("leaves a group chat that is not open alone while no Thread is open", async () => {
    const { item } = drawnGroup({ members: MEMBERS });
    sidebar([item]);
    start(null);
    await settle();
    expect(marked(item)).toBe(0);
  });
});

/** Web's own guide colors for the stand-in sidebar, as in web-path.test.ts. */
const WEB_GUIDE_CSS = `
:root { --dsw-alias-border-l2: rgb(1, 1, 1); --dsw-alias-label-tertiary: rgb(2, 2, 2); }
.children[data-thread-guide]::before { content: ""; background: var(--dsw-alias-border-l2); }
.children[data-thread-guide] > .branch::before { content: ""; background: var(--dsw-alias-border-l2); }
`;

describe("the group chat the extension draws, as drawn by web.css", () => {
  const [light, dark] = PATH_COLOR_VALUES.purple;
  const PURPLE = `light-dark(${light}, ${dark})`;

  /**
   * What every guide the extension draws in the group is painted with, by name: each member's
   * stem and elbow, each older copy's elbow, the line of the replaced seats, each replaced seat's.
   */
  function paints(item: Element): Record<string, string> {
    const pseudo = usePseudoPaint(`${WEB_GUIDE_CSS}\n${WEB_CSS}`);
    try {
      const names: Record<string, string> = {
        [normalized(PURPLE)]: "full",
        [normalized(`color-mix(in srgb, ${PURPLE} ${String(PATH_DIM_SHARE)}%, transparent)`)]: "dim",
        [normalized("rgb(1, 1, 1)")]: "guide",
        none: "-",
      };
      const name = (value: string): string =>
        names[value] ??
        value
          .split(/,(?![^(]*\))(?=linear-gradient)/u)
          .map((layer) => {
            const color = /^linear-gradient\((.+?),\1\)/u.exec(layer)?.[1] ?? layer;
            return names[color] ?? color;
          })
          .join("+");
      const painted: Record<string, string> = {};
      for (const el of item.querySelectorAll<HTMLElement>(
        ".cxh-group-member, .cxh-group-former-row, .cxh-group-former-fold, [data-cxh-sibling]",
      ))
        painted[nameOf(el)] = name(pseudo.paint(el, "before"));
      return painted;
    } finally {
      pseudo.remove();
    }
  }

  it("paints the way to a member in the picked color down the group, and the rest of the group dimmed", async () => {
    const { item } = drawnGroup({ members: MEMBERS, former: [["f1"]] });
    sidebar([item]);
    const web = start("m2");
    await settle();
    expect(paints(item)).toMatchObject({
      // The members above: their stems on the way, their elbows in the tone; the member the way
      // turns into: its stem down to the elbow, the elbow; the members below, dimmed.
      "member m1": "full+dim",
      "member m2": "full+dim+full",
      "member m3": "dim",
      "unit m2-old1": "dim",
      "unit m2-old2": "dim",
      "former line": "dim",
      "row f1": "dim",
    });
    await web.open("solo-kid");
    // Another tree: Web's own look, which here is the plain guide color.
    expect(new Set(Object.values(paints(item)))).toEqual(new Set(["guide"]));
  });

  it("paints the way through a member's handoff group down to the copy it turns into", async () => {
    const { item } = drawnGroup({ members: MEMBERS });
    sidebar([item]);
    start("m2-old2");
    await settle();
    expect(paints(item)).toMatchObject({
      "member m1": "full+dim",
      // The member the way passes by: its stem is all on the way; so is the line of the copies.
      "member m2": "full+dim",
      // A copy the way passes has its elbow in the tone; the copy the way turns into, all on it.
      "unit m2-old1": "dim",
      "unit m2-old2": "full",
      "member m3": "dim",
    });
  });

  it("paints the way through the members and the line of the replaced seats to a replaced seat", async () => {
    const { item } = drawnGroup({ members: MEMBERS, former: [["f1"], ["f2"], ["f3"]] });
    sidebar([item]);
    start("f2");
    await settle();
    expect(paints(item)).toMatchObject({
      "member m1": "full+dim",
      "member m2": "full+dim",
      "member m3": "full+dim",
      "former line": "full",
      "row f1": "full+dim",
      "row f2": "full+dim+full",
      "row f3": "dim",
    });
  });

  it("paints the whole group at full strength while the group chat is open", async () => {
    const { item } = drawnGroup({ members: MEMBERS, former: [["f1"]], selected: true });
    sidebar([item]);
    start(null);
    await settle();
    expect(new Set(Object.values(paints(item)))).toEqual(new Set(["full"]));
  });

  it("raises plugin-drawn group member, group handoff copy, former-seat fold and former-seat row guides above rows", async () => {
    const codexhost061StackCss = `
[role="treeitem"] {
  position: relative;
  z-index: 1;
}
.children[data-thread-guide]:has(> .branch)::before,
.children[data-thread-guide] > .branch::before {
  content: "";
  position: absolute;
  pointer-events: none;
  z-index: 1;
}
`;
    const { item } = drawnGroup({
      members: MEMBERS,
      former: [["f1", [["f1-kid"]]], ["f2"]],
    });
    const other = branch(OTHER);
    sidebar([item, other]);
    const web = start("m2");
    await settle();

    for (const openId of ["m2", "solo-kid"] as const) {
      await web.open(openId);
      const pseudo = usePseudoPaint(`${WEB_CSS}\n${codexhost061StackCss}`);
      try {
        const rowLevel = Number(
          getComputedStyle(must(item.querySelector('[role="treeitem"]'), "row")).zIndex,
        );
        expect(rowLevel).toBe(1);

        const member1 = must(item.querySelector('.cxh-group-member[data-thread="m1"]'), "member m1");
        const member3 = must(item.querySelector('.cxh-group-member[data-thread="m3"]'), "member m3");
        const groupHandoffCopy = must(
          item.querySelector('[data-cxh-level="group"][data-cxh-guides] > [data-cxh-sibling="older"]'),
          "group handoff older copy",
        );
        const formerSection = must(item.querySelector(".cxh-group-former"), "former section");
        const formerFold = must(
          item.querySelector('.cxh-group-former[data-expanded="true"] > .cxh-group-former-fold'),
          "expanded former fold",
        );
        const formerRow1 = must(item.querySelector('.cxh-group-former-row[data-thread="f1"]'), "former row f1");
        const formerRow2 = must(item.querySelector('.cxh-group-former-row[data-thread="f2"]'), "former row f2");

        for (const [label, el] of [
          [`drawn group member (${openId})`, member1],
          [`last drawn group member (${openId})`, member3],
          [`group-level handoff older copy (${openId})`, groupHandoffCopy],
          [`expanded former-seat fold (${openId})`, formerFold],
          [`former-seat row (${openId})`, formerRow1],
          [`last former-seat row (${openId})`, formerRow2],
        ] as const) {
          expect(Number(pseudo.level(el, "before")), label).toBeGreaterThan(rowLevel);
        }

        // Collapsed former-seat fold draws no stem and stays unset.
        formerSection.setAttribute("data-expanded", "false");
        expect(pseudo.level(formerFold, "before"), `collapsed former fold (${openId})`).toBe("auto");
        formerSection.setAttribute("data-expanded", "true");
      } finally {
        pseudo.remove();
      }
    }
  });
});
