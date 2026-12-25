// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATH_COLOR_VALUES, PATH_DIM_SHARE } from "../src/path-color.js";
import { afterFrames as settle } from "./after-frames.js";
import { HIDDEN, marked, nameOf, tones, way } from "./group-path-marks.js";
import {
  STAR,
  cleanups,
  fullWebApi,
  makeGroups,
  makeTree,
  must,
  sidebar048,
  type RecentEntry,
  type ThreadSpec,
} from "./native-group-page.js";
import { normalized, usePseudoPaint } from "./pseudo-paint.js";

/**
 * The way to the open Thread, and the tone of the rest, inside a group chat of codexhost 0.48+
 * (`GroupThreadTreeBranch`): the group's row is the tree's root, its members hang from it. The page
 * is the one the extension itself builds: handoff folds in the seats, seats lifted beside their
 * delegator, the footer of former members, with the names of an invented group.
 */

const WEB_CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
  "utf8",
);

type Drawing = "masked" | "borders";
let drawing: Drawing = "masked";

beforeEach(() => {
  drawing = "masked";
  document.documentElement.lang = "zh-CN";
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    if (pseudo === "::before" && element.matches("[data-thread-guide] > [data-thread-branch]")) {
      const guide: Readonly<Record<string, string>> =
        drawing === "masked"
          ? {
              content: '""',
              "mask-image":
                'linear-gradient(rgba(0, 0, 0, 0) 0px, rgb(0, 0, 0) 0px), url("data:image/svg+xml,<svg/>")',
              "mask-size": "1px calc(100% - 0px), 100% 8px",
            }
          : { content: '""', "mask-image": "none", "mask-size": "auto" };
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

const k = (id: string, extra: Partial<ThreadSpec> = {}): ThreadSpec => ({
  id,
  title: id,
  ...extra,
});

/**
 * A group of invented seats among other Threads, as Web 0.48 lists it:
 * - atlas delegated ember, another seat of the group, and an ordinary Thread; ember has a child;
 * - bram has two older Threads (bram-old1 with two children, bram-old2 without) in its fold;
 * - cora has an ordinary child; dune is the last seat;
 * - gone-old, the Thread of a removed member, with a child, sits in the footer;
 * - solo is a tree of no group.
 */
const SEATS = [
  k("atlas", { expanded: true, children: [k("ember", { children: [k("ember-kid")] }), k("atlas-kid")] }),
  k("bram"),
  k("cora", { expanded: true, children: [k("cora-kid")] }),
  k("dune"),
];
const OUTSIDE: ThreadSpec[] = [
  k("bram-old1", { children: [k("old1-kid-a"), k("old1-kid-b")] }),
  k("bram-old2"),
  k("gone-old", { children: [k("gone-kid")] }),
  k("solo", { children: [k("solo-kid")] }),
];
const PARENTS = {
  ember: "atlas",
  "atlas-kid": "atlas",
  "ember-kid": "ember",
  "old1-kid-a": "bram-old1",
  "old1-kid-b": "bram-old1",
  "cora-kid": "cora",
  "gone-kid": "gone-old",
  "solo-kid": "solo",
};

function scenarioGroups() {
  const seat = (id: string, status: "active" | "removed" = "active") => [
    { roomId: STAR.id, memberId: `seat-${id}`, displayName: `Seat ${id}`, status },
  ];
  const former = (id: string) => [
    { roomId: STAR.id, memberId: `seat-${id}`, displayName: `Seat ${id}` },
  ];
  return makeGroups({
    groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
    memberships: {
      atlas: seat("atlas"),
      ember: seat("ember"),
      bram: seat("bram"),
      cora: seat("cora"),
      dune: seat("dune"),
      "gone-old": seat("gone", "removed"),
    },
    formerMemberships: { "bram-old1": former("bram"), "bram-old2": former("bram") },
  });
}

const ALL_IDS = [
  "atlas",
  "ember",
  "ember-kid",
  "atlas-kid",
  "bram",
  "bram-old1",
  "old1-kid-a",
  "old1-kid-b",
  "bram-old2",
  "cora",
  "cora-kid",
  "dune",
  "gone-old",
  "gone-kid",
  "solo",
  "solo-kid",
];

/**
 * The page and the extension with `open` as the Thread the main view shows. `lists` says where the
 * group stands: Recent, Pinned, or both; the Threads outside the group stand in Recent.
 */
async function scenario(
  options: {
    open?: string | null;
    lists?: ReadonlyArray<"recent" | "pinned">;
    color?: string;
    /** bram delegated a Thread of its own, shown expanded under it: a tree beside its fold. */
    bramKid?: boolean;
    /**
     * bram delegated two Threads, the second continuing the first by a handoff: a chain among its
     * children, whose fold holds the first, which has a child.
     */
    bramChain?: boolean;
  } = {},
) {
  const lists = options.lists ?? ["recent"];
  const delegated = options.bramChain
    ? {
        kids: [k("bram-kid"), k("bram-kid-old", { children: [k("kid-old-leaf")] })],
        parents: { "bram-kid": "bram", "bram-kid-old": "bram", "kid-old-leaf": "bram-kid-old" },
      }
    : options.bramKid
      ? { kids: [k("bram-kid")], parents: { "bram-kid": "bram" } }
      : { kids: [], parents: {} };
  const seats = delegated.kids.length
    ? SEATS.map((seat) =>
        seat.id === "bram" ? k("bram", { expanded: true, children: delegated.kids }) : seat,
      )
    : SEATS;
  const spec = { room: STAR, expanded: true, members: seats };
  const recent: RecentEntry[] = [
    ...(lists.includes("recent") ? [{ room: spec }] : []),
    ...OUTSIDE.map((thread) => ({ thread })),
  ];
  const page = sidebar048({
    recent,
    ...(lists.includes("pinned") ? { pinned: { groups: [spec] } } : {}),
  });
  const host = fullWebApi(
    makeTree(
      Object.fromEntries([...ALL_IDS, ...Object.keys(delegated.parents)].map((id) => [id, {}])),
      options.bramChain
        ? { "bram-kid": { sourceThreadId: "bram-kid-old", createdAtMs: 10 } }
        : {},
      { ...PARENTS, ...delegated.parents },
    ),
    {
      open: options.open ?? null,
      settings: { pathColor: options.color ?? "purple" },
      groups: scenarioGroups(),
    },
  );
  await settle();
  await settle();
  // Both lists show the footer of former members folded; the user opens it where it matters.
  for (const summary of document.querySelectorAll<HTMLElement>(".cxh-group-former-summary")) {
    if (summary.getAttribute("aria-expanded") !== "true") summary.click();
  }
  await settle();
  return {
    page,
    host,
    group: (key = `recent-group:${STAR.id}`) => page.groupOf(key).branchEl,
    solo: () => page.branchOf("solo"),
    /** Opens `threadId` the way the user does and lets the page settle. */
    async open(threadId: string | null) {
      host.open(threadId);
      await settle();
      await settle();
    },
  };
}

const TRUNK_ABOVE_BRAM = ["group trunk", "pass atlas", "pass raised ember"];

describe("the way to the open Thread inside a group chat", () => {
  it("draws no way and no tone anywhere while no Thread is open", async () => {
    const s = await scenario({ open: null });
    expect(marked(document.body)).toBe(0);
    expect(s.group()).toBeTruthy();
  });

  it("runs from the group's row down the trunk to the open seat, past the seats above it", async () => {
    const s = await scenario();
    await s.open("bram");
    // The seats above bram, the lifted one among them, are passed; bram is turned into. The
    // seats below it, and the other tree, keep their own guides.
    expect(way(s.group())).toEqual([...TRUNK_ABOVE_BRAM, "turn bram"]);
    expect(way(s.solo())).toEqual([]);
  });

  it("runs through a seat's own tree to its open delegated Thread", async () => {
    const s = await scenario();
    await s.open("cora-kid");
    expect(way(s.group())).toEqual([
      ...TRUNK_ABOVE_BRAM,
      // bram has a fold of older Threads, which the way passes beside its line.
      "pass bram",
      "pass fold of bram",
      "turn cora",
      "group cora's children",
      "turn cora-kid",
    ]);
  });

  it("turns into an older Thread of a seat's fold, past its host, its line and the copies before it", async () => {
    const s = await scenario();
    await s.open("bram-old1");
    expect(way(s.group())).toEqual([
      ...TRUNK_ABOVE_BRAM,
      "pass bram",
      "pass fold of bram",
      "pass unit bram-old2",
      "turn unit bram-old1",
    ]);
  });

  it("turns into the first older Thread of a fold, which has no children", async () => {
    const s = await scenario();
    await s.open("bram-old2");
    expect(way(s.group())).toEqual([
      ...TRUNK_ABOVE_BRAM,
      "pass bram",
      "pass fold of bram",
      "turn unit bram-old2",
    ]);
  });

  it("goes on from a child of an older Thread through the fold's copy to the group's row", async () => {
    const s = await scenario();
    await s.open("old1-kid-b");
    expect(way(s.group())).toEqual([
      ...TRUNK_ABOVE_BRAM,
      "pass bram",
      "pass fold of bram",
      "pass unit bram-old2",
      "turn unit bram-old1",
      "group bram-old1's children",
      "pass old1-kid-a",
      "turn old1-kid-b",
    ]);
  });

  it("ends the way at a collapsed seat that holds the open Thread, as it ends at any collapsed row", async () => {
    const s = await scenario();
    s.page.groupOf(`recent-group:${STAR.id}`).setMemberExpanded("cora", false);
    await settle();
    await s.open("cora-kid");
    // Web shows none of cora's children, and the Thread tree says cora holds the open one.
    expect(way(s.group())).toEqual([
      ...TRUNK_ABOVE_BRAM,
      "pass bram",
      "pass fold of bram",
      "turn cora",
    ]);
  });

  it("turns into a seat lifted beside its delegator, which the delegator's own tree no longer draws", async () => {
    const s = await scenario();
    await s.open("ember");
    // The lifted copy is on the way; Web's own hidden row of it inside atlas is not, and atlas,
    // which only stands above it, is passed and not turned into.
    expect(way(s.group())).toEqual(["group trunk", "pass atlas", "turn raised ember"]);
  });

  it("goes from the child of a lifted seat, in the tree the extension draws under it, to the group's row", async () => {
    const s = await scenario();
    const toggle = must(
      s.group().querySelector<HTMLElement>('[data-cxh-raised-seat="ember"] [data-cxh-nested-toggle]'),
      "toggle of the lifted seat's tree",
    );
    toggle.click();
    await settle();
    await s.open("ember-kid");
    expect(way(s.group())).toEqual([
      "group trunk",
      "pass atlas",
      "turn raised ember",
      "group ember's children",
      "turn item ember-kid",
    ]);
  });

  it("passes the whole trunk to a former member's Thread in the footer", async () => {
    const s = await scenario();
    await s.open("gone-old");
    const found = way(s.group());
    // Every seat of the trunk is passed; nothing below the footer's Thread is on the way.
    expect(found.slice(0, 6)).toEqual([
      "group trunk",
      "pass atlas",
      "pass raised ember",
      "pass bram",
      "pass fold of bram",
      "pass cora",
    ]);
    expect(found).toContain("pass dune");
    expect(found).toContain("turn row gone-old");
    expect(found.some((entry) => entry.includes("gone-kid"))).toBe(false);
  });

  it("marks nothing for Threads hidden in favor of their copies", async () => {
    const s = await scenario();
    await s.open("ember-kid");
    for (const entry of way(document.body)) expect(entry, "no hidden element on the way").not.toContain("(hidden)");
  });

  it("goes down a seat's tree below the open Thread in the group, as it did outside one", async () => {
    const s = await scenario();
    await s.open("old1-kid-a");
    expect(way(s.group())).toContain("turn old1-kid-a");
    // Opening the footer's Thread reaches its child as well.
    await s.open("gone-kid");
    expect(way(s.group())).toContain("turn gone-kid");
  });
});

describe("the tone of the open Thread's group chat", () => {
  it("dims every group of guides in the group, and draws what is below the open Thread at full strength", async () => {
    const s = await scenario();
    await s.open("bram-old1");
    expect(tones(s.group())).toEqual({
      trunk: "dim",
      "atlas's children": "dim",
      "cora's children": "dim",
      // The open Thread's own tree is drawn at full strength.
      "bram-old1's children": "full",
      "gone-old's children": "dim",
    });
  });

  it("draws the tree of the open seat at full strength, and the rest of the group dimmed", async () => {
    const s = await scenario();
    await s.open("cora");
    // bram's fold is folded, so no copy of its older Threads is shown.
    expect(tones(s.group())).toEqual({
      trunk: "dim",
      "atlas's children": "dim",
      "cora's children": "full",
      "gone-old's children": "dim",
    });
  });

  it("dims the tree of an older Thread in the open seat's fold, though the fold stands in the seat's branch, and draws the seat's own tree at full strength", async () => {
    const s = await scenario({ bramKid: true });
    // The user unfolds bram's earlier Threads; bram-old1 shows its two children.
    must(
      s.group().querySelector<HTMLElement>('[data-thread-branch="bram"] .cxh-handoff [data-handoff-fold]'),
      "line of bram's earlier Threads",
    ).click();
    await settle();
    await s.open("bram");
    expect(way(s.group())).toEqual([...TRUNK_ABOVE_BRAM, "turn bram"]);
    expect(tones(s.group())).toEqual({
      trunk: "dim",
      "atlas's children": "dim",
      // What bram delegated is below the open Thread.
      "bram's children": "full",
      // An earlier Thread of the seat is not: its tree is dimmed like that of any other seat's.
      "bram-old1's children": "dim",
      "cora's children": "dim",
      "gone-old's children": "dim",
    });
    // Opening the older Thread itself draws its own tree at full strength, as before.
    await s.open("bram-old1");
    expect(tones(s.group())["bram-old1's children"]).toBe("full");
    expect(tones(s.group())["bram's children"]).toBe("dim");
  });

  it("draws the tree of an older Thread in a handoff chain among the open seat's own children at full strength: the seat delegated it", async () => {
    const s = await scenario({ bramChain: true });
    // The user unfolds bram's earlier Threads, and the earlier Thread of the chain among its children.
    for (const host of ["bram", "bram-kid"]) {
      must(
        s.group().querySelector<HTMLElement>(`[data-thread-branch="${host}"] > .cxh-handoff [data-handoff-fold]`),
        `line of ${host}'s earlier Threads`,
      ).click();
      await settle();
    }
    await s.open("bram");
    expect(way(s.group())).toEqual([...TRUNK_ABOVE_BRAM, "turn bram"]);
    expect(tones(s.group())).toEqual({
      trunk: "dim",
      "atlas's children": "dim",
      "bram's children": "full",
      // bram delegated both Threads of the chain: what hangs from the earlier one is below bram.
      "bram-kid-old's children": "full",
      // bram's own earlier Thread is not.
      "bram-old1's children": "dim",
      "cora's children": "dim",
      "gone-old's children": "dim",
    });
  });

  it("dims the tree of another older Thread, and leaves other trees as they are", async () => {
    const s = await scenario();
    await s.open("bram-old2");
    const found = tones(s.group());
    expect(found["bram-old1's children"]).toBe("dim");
    expect(Object.values(found).every((tone) => tone === "dim")).toBe(true);
    expect(tones(s.solo())).toEqual({ "solo's children": "-" });
    expect(marked(s.solo())).toBe(0);
  });

  it("draws the lifted seat's tree at full strength while that seat is open", async () => {
    const s = await scenario();
    const toggle = must(
      s.group().querySelector<HTMLElement>('[data-cxh-raised-seat="ember"] [data-cxh-nested-toggle]'),
      "toggle of the lifted seat's tree",
    );
    toggle.click();
    await settle();
    await s.open("ember");
    expect(tones(s.group())["ember's children"]).toBe("full");
    await s.open("atlas-kid");
    expect(tones(s.group())["ember's children"]).toBe("dim");
  });

  it("follows the Thread Web opens, and takes it all away when none is open", async () => {
    const s = await scenario();
    await s.open("bram-old1");
    expect(marked(s.group())).toBeGreaterThan(0);
    expect(tones(s.group())["bram-old1's children"]).toBe("full");
    await s.open("cora");
    expect(tones(s.group())["bram-old1's children"]).toBe("dim");
    await s.open(null);
    expect(marked(document.body)).toBe(0);
  });

  it("draws every group of the group chat at full strength while the group chat itself is open", async () => {
    const s = await scenario();
    must(s.group().querySelector('[role="treeitem"][data-group-room-id]'), "group row").setAttribute(
      "aria-selected",
      "true",
    );
    await settle();
    await settle();
    // The main view shows the group chat, so host reports no Thread; no way is drawn.
    expect(way(s.group())).toEqual([]);
    const found = tones(s.group());
    expect(Object.keys(found)).toEqual(
      expect.arrayContaining(["trunk", "atlas's children", "cora's children", "gone-old's children"]),
    );
    expect(Object.values(found).every((tone) => tone === "full")).toBe(true);
    // Other trees keep Web's guides.
    expect(marked(s.solo())).toBe(0);

    // Opening a Thread instead takes the group's full strength away again.
    must(s.group().querySelector('[role="treeitem"][data-group-room-id]'), "group row").setAttribute(
      "aria-selected",
      "false",
    );
    await s.open("cora");
    expect(tones(s.group())["trunk"]).toBe("dim");
  });

  it("draws nothing for a group chat that is not open, whatever else is selected", async () => {
    const s = await scenario();
    expect(marked(s.group())).toBe(0);
    expect(marked(document.body)).toBe(0);
  });
});

describe("a group chat shown in more than one list", () => {
  it("draws the way and the tone alike in Recent and in Pinned", async () => {
    const s = await scenario({ lists: ["recent", "pinned"] });
    await s.open("bram-old1");
    const recent = s.group(`recent-group:${STAR.id}`);
    const pinned = s.group(`pinned-group:${STAR.id}`);
    expect(way(recent)).toEqual([
      ...TRUNK_ABOVE_BRAM,
      "pass bram",
      "pass fold of bram",
      "pass unit bram-old2",
      "turn unit bram-old1",
    ]);
    expect(way(pinned)).toEqual(way(recent));
    expect(tones(pinned)).toEqual(tones(recent));
  });

  it("draws the whole group at full strength in every list while the group chat is open", async () => {
    const s = await scenario({ lists: ["recent", "pinned"] });
    for (const key of [`recent-group:${STAR.id}`, `pinned-group:${STAR.id}`]) {
      // Web marks the group's row in every list it is in alike.
      must(s.group(key).querySelector('[role="treeitem"][data-group-room-id]'), key).setAttribute(
        "aria-selected",
        "true",
      );
    }
    await settle();
    await settle();
    for (const key of [`recent-group:${STAR.id}`, `pinned-group:${STAR.id}`]) {
      const found = tones(s.group(key));
      expect(Object.keys(found).length, key).toBeGreaterThan(2);
      expect(Object.values(found).every((tone) => tone === "full"), key).toBe(true);
    }
  });
});

describe("what the extension does not recognize in a group chat", () => {
  it("marks nothing where Web no longer draws its guides the way web.css repaints them", async () => {
    drawing = "borders";
    const s = await scenario();
    await s.open("bram-old1");
    expect(marked(s.group())).toBe(0);
  });

  it("leaves a group whose structure it does not know exactly as it is", async () => {
    const page = sidebar048({
      recent: [
        {
          room: {
            room: STAR,
            layout: "unknown-expanded",
            expanded: true,
            members: [k("atlas"), k("bram")],
          },
        },
      ],
    });
    const host = fullWebApi(makeTree({ atlas: {}, bram: {} }), {
      open: "bram",
      settings: { pathColor: "purple" },
      groups: scenarioGroups(),
    });
    await settle();
    await settle();
    expect(marked(page.region)).toBe(0);
    host.open("atlas");
    await settle();
    expect(marked(page.region)).toBe(0);
  });
});

/**
 * Web's own guides (ThreadTreeControls.module.css), with the build's class names spelled plainly,
 * and the colors Web gives its tokens, made out for reading, as in web-path.test.ts.
 */
const WEB_GUIDE_CSS = `
:root { --dsw-alias-border-l2: rgb(1, 1, 1); --dsw-alias-label-tertiary: rgb(2, 2, 2); }
.children[data-thread-guide]::before { content: ""; background: var(--dsw-alias-border-l2); }
.children[data-thread-guide] > .branch::before { content: ""; background: var(--dsw-alias-border-l2); }
`;

describe("the group chat as drawn by web.css", () => {
  const [light, dark] = PATH_COLOR_VALUES.purple;
  const PURPLE = `light-dark(${light}, ${dark})`;

  /**
   * What every guide of the group chat is painted with: each group's stem, and each guide of a
   * branch, a lifted seat or an item of its tree, by name. `full` is the picked color, `dim` the
   * same color at the shared share, `guide` Web's own guide color.
   */
  function paints(group: Element): Record<string, string> {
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
      for (const el of group.querySelectorAll<HTMLElement>(
        '[role="group"][data-thread-guide], [role="group"][data-thread-guide] > *',
      )) {
        if (el.closest(HIDDEN)) continue;
        if (el.getAttribute("role") !== "group" && !el.matches("[data-thread-branch], [data-cxh-raised-seat], [data-thread]"))
          continue;
        painted[nameOf(el)] = name(pseudo.paint(el, "before"));
      }
      return painted;
    } finally {
      pseudo.remove();
    }
  }

  it("paints the way to a seat in the picked color down the trunk, and the rest of the group dimmed", async () => {
    const s = await scenario();
    await s.open("bram");
    const found = paints(s.group());
    expect(found).toMatchObject({
      // The trunk from the group's icon, and the seats above bram: their stems on the way, their
      // elbows in the tone; bram: its stem down to the elbow, the elbow; the seats below: dimmed.
      trunk: "full",
      atlas: "full+dim",
      "raised ember": "full+dim",
      bram: "full+dim+full",
      cora: "dim",
      dune: "dim",
    });
  });

  it("paints a lifted seat's guide, which carries Web's own class, dimmed, on the way, and as the way's end", async () => {
    const s = await scenario();
    // Below the open seat: dimmed, not Web's own color.
    await s.open("atlas");
    expect(paints(s.group())["raised ember"]).toBe("dim");
    // Above it: its stem on the way, its elbow in the tone.
    await s.open("cora");
    expect(paints(s.group())["raised ember"]).toBe("full+dim");
    // Open itself: its stem down to the elbow, the elbow.
    await s.open("ember");
    expect(paints(s.group())["raised ember"]).toBe("full+dim+full");
    // Another tree open: the group keeps Web's guides, the lifted seat's included.
    await s.open("solo-kid");
    const guides = paints(s.group());
    expect(guides["raised ember"]).toBe("guide");
    expect(guides.atlas).toBe("guide");
    expect(guides.trunk).toBe("guide");
  });

  it("paints the items of a lifted seat's tree in the picked color on the way and dimmed elsewhere", async () => {
    const s = await scenario();
    const toggle = must(
      s.group().querySelector<HTMLElement>('[data-cxh-raised-seat="ember"] [data-cxh-nested-toggle]'),
      "toggle of the lifted seat's tree",
    );
    toggle.click();
    await settle();
    await s.open("ember-kid");
    const found = paints(s.group());
    expect(found["ember's children"]).toBe("full");
    // The last item: all its guide is on the way.
    expect(found["item ember-kid"]).toBe("full");
    await s.open("ember");
    expect(paints(s.group())["item ember-kid"]).toBe("full");
    await s.open("dune");
    expect(paints(s.group())["item ember-kid"]).toBe("dim");
  });

  it("paints the guides of a fold's copies in the way's color down to the one the way turns into", async () => {
    const s = await scenario();
    await s.open("bram-old1");
    const found = paints(s.group());
    expect(found).toMatchObject({
      trunk: "full",
      bram: "full+dim",
      // below the open Thread, the tree is at full strength
      "bram-old1's children": "full",
      "old1-kid-a": "full",
      "old1-kid-b": "full",
      cora: "dim",
      dune: "dim",
      "atlas's children": "dim",
    });
  });

  it("paints the whole group chat at full strength while it is open", async () => {
    const s = await scenario();
    must(s.group().querySelector('[role="treeitem"][data-group-room-id]'), "group row").setAttribute(
      "aria-selected",
      "true",
    );
    await settle();
    await settle();
    const found = paints(s.group());
    expect(Object.keys(found).length).toBeGreaterThan(8);
    expect(new Set(Object.values(found))).toEqual(new Set(["full"]));
  });
});

/**
 * codexhost 0.61's real guide and row stacking rules (ThreadTreeControls.module.css,
 * Rows.module.css, GroupSidebar.module.css). Placed after web.css so web.css only wins when its
 * selectors have strictly higher specificity.
 */
const CODEXHOST_061_STACK_CSS = `
.sessionRow,
.groupRow {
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

describe("guide stacking above rows in web.css", () => {
  it("raises codexhost's parent-to-child stem and branch guides above rows, for both colored and uncolored trees", async () => {
    const s = await scenario();
    await s.open("cora-kid");
    // solo belongs to no group and is not open: its guides stay uncolored.
    expect(marked(s.solo())).toBe(0);

    const pseudo = usePseudoPaint(`${WEB_CSS}\n${CODEXHOST_061_STACK_CSS}`);
    try {
      const sessionRowLevel = Number(
        getComputedStyle(must(s.group().querySelector(".sessionRow"), "session row")).zIndex,
      );
      const groupRowLevel = Number(
        getComputedStyle(must(s.group().querySelector(".groupRow"), "group row")).zIndex,
      );
      expect(sessionRowLevel).toBe(1);
      expect(groupRowLevel).toBe(1);

      const trunk = must(
        s.group().querySelector(':scope > [role="group"][data-thread-guide]'),
        "group trunk",
      );
      const coraGroup = must(
        s.group().querySelector('[data-thread-branch="cora"] > [role="group"][data-thread-guide]'),
        "cora's children",
      );
      const soloGroup = must(
        s.solo().querySelector(':scope > [role="group"][data-thread-guide]'),
        "solo's children",
      );
      const atlas = must(s.group().querySelector('[data-thread-branch="atlas"]'), "atlas");
      const cora = must(s.group().querySelector('[data-thread-branch="cora"]'), "cora");
      const coraKid = must(s.group().querySelector('[data-thread-branch="cora-kid"]'), "cora-kid");
      const soloKid = must(s.solo().querySelector('[data-thread-branch="solo-kid"]'), "solo-kid");

      for (const [label, el] of [
        ["colored group trunk stem", trunk],
        ["colored member children stem", coraGroup],
        ["uncolored tree children stem", soloGroup],
        ["colored group member branch", atlas],
        ["colored parent branch", cora],
        ["colored child branch", coraKid],
        ["uncolored tree branch", soloKid],
      ] as const) {
        expect(Number(pseudo.level(el, "before")), label).toBeGreaterThan(sessionRowLevel);
      }
    } finally {
      pseudo.remove();
    }
  });

  it("raises lifted seats and items of a lifted seat's tree above rows despite codexhost's .branch rule", async () => {
    const s = await scenario();
    must(
      s.group().querySelector<HTMLElement>('[data-cxh-raised-seat="ember"] [data-cxh-nested-toggle]'),
      "toggle of the lifted seat's tree",
    ).click();
    await settle();

    for (const openId of ["ember-kid", "solo-kid"] as const) {
      await s.open(openId);
      const pseudo = usePseudoPaint(`${WEB_CSS}\n${CODEXHOST_061_STACK_CSS}`);
      try {
        const rowLevel = Number(
          getComputedStyle(must(s.group().querySelector(".sessionRow"), "session row")).zIndex,
        );
        expect(rowLevel).toBe(1);
        const raised = must(
          s.group().querySelector('[data-cxh-raised-seat="ember"]'),
          "lifted seat ember",
        );
        const nestedGroup = must(
          raised.querySelector('[data-cxh-nested-children][role="group"][data-thread-guide]'),
          "lifted seat's children group",
        );
        const nestedItem = must(
          nestedGroup.querySelector(':scope > [data-thread="ember-kid"]'),
          "lifted seat's child item",
        );
        expect(raised.classList.contains("branch")).toBe(true);
        expect(nestedGroup.classList.contains("children")).toBe(true);
        expect(nestedItem.classList.contains("branch")).toBe(true);

        for (const [label, el] of [
          [`lifted seat (${openId})`, raised],
          [`lifted seat children stem (${openId})`, nestedGroup],
          [`lifted seat child item (${openId})`, nestedItem],
        ] as const) {
          expect(Number(pseudo.level(el, "before")), label).toBeGreaterThan(rowLevel);
        }
      } finally {
        pseudo.remove();
      }
    }
  });
});
