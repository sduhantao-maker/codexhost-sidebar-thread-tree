// @vitest-environment jsdom
// S11: codexhost 0.51 draws a group's avatar as a mosaic (the default), the overlapping stack or a
// built-in preset picture (`data-group-avatar-mode`). The extension remembers the avatar of a group
// it saw, draws a group row of its own in the same look, and lays the arrow over it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterFrames } from "./after-frames.js";
import {
  ALPHA,
  BETA,
  CHIP,
  GAMMA,
  GLYPH,
  PRESET_SRC,
  mosaicAvatar,
  presetAvatar,
  stackAvatar,
  type Tile,
} from "./codexhost-051-avatars.js";
import {
  buildSessionBranch048,
  cleanups,
  element,
  fullWebApi,
  makeTree,
  must,
  sidebar048,
  STAR,
  type Room,
} from "./native-group-page.js";

const GROUP_AVATARS_KEY = "codexhost.sidebar-thread-tree.web-group-avatars.v1";
const FOUR: Room = { id: "room-four", name: "四格组" };
const THREE: Room = { id: "room-three", name: "三格组" };
const ONE: Room = { id: "room-one", name: "单格组" };
const PRESET: Room = { id: "room-preset", name: "预设组" };
const STACK: Room = { id: "room-stack", name: "叠放组" };

const settle = async () => {
  await afterFrames();
  await afterFrames();
};
const savedRecord = (room: Room) =>
  (JSON.parse(localStorage.getItem(GROUP_AVATARS_KEY) ?? "{}") as Record<string, Record<string, unknown>>)[room.id];
/** What the extension keeps of a tile: the picture's address and ring, or the vector of its icon. */
const kept = (tile: Tile) =>
  tile.vector
    ? { kind: "harness", accent: tile.accent, vector: { viewBox: tile.vector.viewBox, paths: tile.vector.paths.map((d) => ({ d })) } }
    : { kind: tile.kind, src: tile.src, ...(tile.accent ? { accent: tile.accent } : {}) };

beforeEach(() => {
  document.documentElement.lang = "zh-CN";
});
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.lang = "";
  localStorage.clear();
});

/** The Activity view before codexhost 0.50: one member of each room on its own, no group row. */
function activityOf(rooms: readonly Room[]): { pane: HTMLElement; list: HTMLElement } {
  const pane = element('<div><div role="region" aria-label="Activity"></div><div role="tree" aria-label="Activity"></div></div>');
  const list = must(pane.querySelector<HTMLElement>('[role="tree"]'), "Activity tree");
  for (const room of rooms)
    list.append(
      buildSessionBranch048(
        { id: `member-${room.id}`, group: room.name, groupId: room.id, title: "成员", harnessId: "claude-code", status: "ongoing" },
        "session",
        null,
        0,
      ),
    );
  return { pane, list };
}
const drawnRow = (root: Element, room: Room) =>
  must(root.querySelector<HTMLElement>(`[data-cxh-group-drawn][data-group-room-id="${room.id}"]`), `drawn row of ${room.name}`);
const srcs = (root: Element, selector: string) =>
  [...root.querySelectorAll<HTMLImageElement>(selector)].map((img) => img.getAttribute("src"));

describe("remembering the group avatar in each of codexhost 0.51's looks", () => {
  it("keeps the mosaic's tiles in reading order, the preset's picture, and the stack as before", async () => {
    sidebar048({
      recent: [
        { room: { room: FOUR, avatar: mosaicAvatar([ALPHA, BETA, GLYPH, GAMMA]) } },
        { room: { room: THREE, avatar: mosaicAvatar([GAMMA, CHIP, ALPHA]) } },
        { room: { room: ONE, avatar: mosaicAvatar([BETA]) } },
        { room: { room: PRESET, avatar: presetAvatar() } },
        { room: { room: STACK, avatar: stackAvatar([ALPHA, BETA]) } },
      ],
    });
    fullWebApi(makeTree({}));
    await settle();
    const raw = must(localStorage.getItem(GROUP_AVATARS_KEY), "saved group avatars");
    expect(raw).not.toMatch(/<[a-z!/]/iu);
    expect(savedRecord(FOUR)).toEqual({
      layout: "mosaic",
      items: [ALPHA, BETA, GLYPH, GAMMA].map(kept),
      seenAt: expect.any(Number),
    });
    expect(savedRecord(THREE)).toEqual({ layout: "mosaic", items: [GAMMA, CHIP, ALPHA].map(kept), seenAt: expect.any(Number) });
    expect(savedRecord(ONE)).toEqual({ layout: "mosaic", items: [kept(BETA)], seenAt: expect.any(Number) });
    expect(savedRecord(PRESET)).toEqual({
      layout: "preset",
      items: [{ kind: "preset", src: PRESET_SRC }],
      seenAt: expect.any(Number),
    });
    // A stack keeps the shape the extension has always kept: no look is named.
    expect(savedRecord(STACK)).toEqual({ items: [ALPHA, BETA].map(kept), seenAt: expect.any(Number) });
    expect(Object.keys(savedRecord(STACK) ?? {}).sort()).toEqual(["items", "seenAt"]);
  });

  it("keeps the stack of a codexhost that marks no look (0.50 and before) as a stack", async () => {
    sidebar048({ recent: [{ room: { room: STACK, avatar: stackAvatar([ALPHA, BETA, GAMMA], { marked: false }) } }] });
    fullWebApi(makeTree({}));
    await settle();
    expect(savedRecord(STACK)).toEqual({ items: [ALPHA, BETA, GAMMA].map(kept), seenAt: expect.any(Number) });
  });

  it("replaces what it kept when the group's look changes", async () => {
    const page = sidebar048({ recent: [{ room: { room: FOUR, avatar: stackAvatar([ALPHA, BETA]) } }] });
    fullWebApi(makeTree({}));
    await settle();
    expect(savedRecord(FOUR)?.layout).toBeUndefined();
    must(page.groupOf(`recent-group:${FOUR.id}`).row.querySelector(".avatarSlot"), "avatar slot").replaceChildren(
      element(mosaicAvatar([ALPHA, BETA])),
    );
    await settle();
    expect(savedRecord(FOUR)).toEqual({ layout: "mosaic", items: [ALPHA, BETA].map(kept), seenAt: expect.any(Number) });
  });
});

describe("drawing a group row of its own in the look codexhost shows", () => {
  /** Lets the extension see every room's native row, then shows a page with none: it draws them. */
  async function seenThenDrawn(rooms: readonly Room[], avatars: readonly string[]) {
    const page = sidebar048({
      recent: rooms.map((room, index) => ({ room: { room, avatar: must(avatars[index], "avatar") } })),
    });
    const host = fullWebApi(makeTree({}));
    await settle();
    const { pane, list } = activityOf(rooms);
    page.region.replaceChildren(pane);
    await settle();
    return { page, host, list };
  }

  it("draws a remembered mosaic as a mosaic of its tiles, one tile as large as the square", async () => {
    const { list } = await seenThenDrawn(
      [FOUR, THREE, ONE],
      [mosaicAvatar([ALPHA, BETA, GLYPH, GAMMA]), mosaicAvatar([GAMMA, CHIP, ALPHA]), mosaicAvatar([BETA])],
    );
    const four = drawnRow(list, FOUR);
    const mosaic = must(four.querySelector<HTMLElement>(".cxh-group-drawn-mosaic"), "mosaic");
    expect(mosaic.getAttribute("data-group-avatar-mode")).toBe("mosaic");
    expect(mosaic.getAttribute("aria-hidden")).toBe("true");
    expect(four.querySelector(".cxh-group-drawn-stack, .cxh-group-drawn-avatar")).toBeNull();
    const rows = [...mosaic.querySelectorAll(".cxh-group-drawn-mosaic-row")];
    expect(rows.map((row) => row.querySelectorAll(".cxh-group-drawn-mosaic-tile").length)).toEqual([2, 2]);
    expect(srcs(mosaic, "[data-role-avatar] img")).toEqual([ALPHA.src, BETA.src, GAMMA.src]);
    const tiles = [...mosaic.querySelectorAll<HTMLElement>(".cxh-group-drawn-mosaic-tile")];
    const portrait = must(tiles[0]?.querySelector<HTMLElement>("[data-role-avatar]"), "first portrait");
    expect([portrait.style.width, portrait.style.height]).toEqual(["9px", "9px"]);
    expect(portrait.style.getPropertyValue("--role-avatar-ring")).toBe("#8e8a84");
    const glyph = must(tiles[2]?.querySelector<HTMLElement>(".cxh-group-drawn-harness"), "third tile's icon chip");
    expect([glyph.style.width, glyph.style.height]).toEqual(["9px", "9px"]);
    expect(glyph.style.getPropertyValue("--group-accent")).toBe("#7d95b5");
    expect(glyph.querySelector("svg path")?.getAttribute("d")).toBe("M3 3h10v10H3z");

    const three = drawnRow(list, THREE).querySelector(".cxh-group-drawn-mosaic");
    expect([...(three?.querySelectorAll(".cxh-group-drawn-mosaic-row") ?? [])].map((row) => row.childElementCount)).toEqual([1, 2]);
    expect(srcs(three!, "img")).toEqual([GAMMA.src, CHIP.src, ALPHA.src]);

    const one = drawnRow(list, ONE).querySelector<HTMLElement>(".cxh-group-drawn-mosaic");
    const single = must(one?.querySelector<HTMLElement>("[data-role-avatar]"), "single portrait");
    expect([single.style.width, single.style.height]).toEqual(["18px", "18px"]);
  });

  it("draws a remembered preset as its one picture, and a remembered stack as the stack", async () => {
    const { list } = await seenThenDrawn([PRESET, STACK], [presetAvatar(), stackAvatar([ALPHA, BETA])]);
    const preset = drawnRow(list, PRESET);
    const picture = must(preset.querySelector<HTMLElement>(".cxh-group-drawn-preset"), "preset picture");
    expect(picture.getAttribute("data-group-avatar-mode")).toBe("preset");
    expect(srcs(picture, "img")).toEqual([PRESET_SRC]);
    expect(preset.querySelector(".cxh-group-drawn-stack, .cxh-group-drawn-mosaic, .cxh-group-drawn-avatar")).toBeNull();
    const stack = drawnRow(list, STACK);
    expect(srcs(stack, ".cxh-group-drawn-stack .cxh-group-drawn-avatar img")).toEqual([ALPHA.src, BETA.src]);
    expect(stack.querySelector(".cxh-group-drawn-mosaic, .cxh-group-drawn-preset")).toBeNull();
  });

  it("draws them again from the saved record after the page reloads", async () => {
    const { host } = await seenThenDrawn([FOUR, PRESET], [mosaicAvatar([ALPHA, BETA, GAMMA]), presetAvatar()]);
    host.stop();
    document.body.replaceChildren();
    const page = sidebar048({});
    const { pane, list } = activityOf([FOUR, PRESET]);
    page.region.replaceChildren(pane);
    fullWebApi(makeTree({}));
    await settle();
    expect(srcs(drawnRow(list, FOUR), ".cxh-group-drawn-mosaic [data-role-avatar] img")).toEqual([ALPHA.src, BETA.src, GAMMA.src]);
    expect(srcs(drawnRow(list, PRESET), ".cxh-group-drawn-preset img")).toEqual([PRESET_SRC]);
  });

  it.each([
    ["a preset picture", PRESET, () => presetAvatar(), ".cxh-group-drawn-preset img"],
    ["a mosaic tile", FOUR, () => mosaicAvatar([ALPHA, BETA]), ".cxh-group-drawn-mosaic img"],
  ] as const)("falls back to the members' avatars when %s cannot load", async (_name, room, avatar, imageSelector) => {
    const { page, list } = await seenThenDrawn([room], [avatar()]);
    const image = must(drawnRow(list, room).querySelector<HTMLImageElement>(imageSelector), "remembered picture");
    image.dispatchEvent(new Event("error"));
    await settle();
    const fallback = drawnRow(page.region, room);
    expect(fallback.querySelector(".cxh-group-drawn-preset, .cxh-group-drawn-mosaic")).toBeNull();
    expect(fallback.querySelectorAll(".cxh-group-drawn-avatar")).toHaveLength(1);
    expect(fallback.querySelector('.cxh-group-drawn-harness [data-harness-id="claude-code"]')).not.toBeNull();
  });

  it("does not trust a look it cannot read, or a picture it must not load", async () => {
    const unknown: Room = { id: "room-unknown", name: "未知组" };
    const unsafe: Room = { id: "room-unsafe", name: "不安全组" };
    const crowd: Room = { id: "room-crowd", name: "多图组" };
    const misplaced: Room = { id: "room-misplaced", name: "错位组" };
    localStorage.setItem(
      GROUP_AVATARS_KEY,
      JSON.stringify({
        [unknown.id]: { layout: "spiral", items: [kept(ALPHA)], seenAt: 4 },
        [unsafe.id]: { layout: "preset", items: [{ kind: "preset", src: "javascript:alert(1)" }], seenAt: 3 },
        [crowd.id]: { layout: "preset", items: [{ kind: "preset", src: PRESET_SRC }, { kind: "preset", src: PRESET_SRC }], seenAt: 2 },
        [misplaced.id]: { items: [{ kind: "preset", src: PRESET_SRC }], seenAt: 1 },
      }),
    );
    const page = sidebar048({});
    const { pane, list } = activityOf([unknown, unsafe, crowd, misplaced]);
    page.region.replaceChildren(pane);
    fullWebApi(makeTree({}));
    await settle();
    for (const room of [unknown, unsafe, crowd, misplaced]) {
      const row = drawnRow(list, room);
      expect(row.querySelector(".cxh-group-drawn-preset, .cxh-group-drawn-mosaic"), room.name).toBeNull();
      expect(row.querySelector('img[src^="javascript:"]'), room.name).toBeNull();
      expect(row.querySelector('.cxh-group-drawn-harness [data-harness-id="claude-code"]'), room.name).not.toBeNull();
    }
  });
});

describe("the arrow over the group's avatar", () => {
  /** jsdom lays nothing out: every element sits in the body at `data-x`, `data-y` with `data-w` by `data-h`. */
  function sizedLayout(): void {
    const number = (element: HTMLElement, name: string, fallback: number) => Number(element.getAttribute(name) ?? fallback);
    const spies = [
      vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
        return this === document.body ? null : document.body;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
        return number(this, "data-x", 0);
      }),
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
        return number(this, "data-y", 0);
      }),
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        return number(this, "data-w", 20);
      }),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return number(this, "data-h", 20);
      }),
    ];
    cleanups.push(() => {
      for (const spy of spies) spy.mockRestore();
    });
  }
  const place = (target: Element | null | undefined, box: { x: number; y: number; w: number; h: number }) => {
    const node = must(target, "avatar part");
    node.setAttribute("data-x", String(box.x));
    node.setAttribute("data-y", String(box.y));
    node.setAttribute("data-w", String(box.w));
    node.setAttribute("data-h", String(box.h));
  };

  /** A project folder's first member stands where the extension puts a copy of the group's row. */
  async function folderCopy(avatar: string, lay: (avatars: HTMLElement) => void) {
    sizedLayout();
    const page = sidebar048({ groupChats: [{ room: STAR, avatar, members: [{ id: "m-1" }] }] });
    const folder = element('<div data-sidebar-group="proj" style="--dsh-workspace-indent: 0px;"><div role="group" aria-label="示例项目" class="groupSessions"></div></div>');
    const list = must(folder.querySelector<HTMLElement>('[role="group"]'), "folder list");
    for (const id of ["f-1", "f-2"])
      list.append(buildSessionBranch048({ id, group: STAR.name, groupId: STAR.id, title: id, harnessId: "claude-code" }, "session", null, 0));
    page.region.append(folder);
    lay(must(page.groupOf(`group:${STAR.id}`).row.querySelector<HTMLElement>(".avatarSlot"), "avatar slot"));
    fullWebApi(makeTree({ "f-1": {}, "f-2": {} }));
    await settle();
    const arrow = must(list.querySelector<HTMLElement>(".cxh-group-seat .cxh-group-toggle-mount"), "arrow container");
    const summary = must(list.querySelector<HTMLElement>(".cxh-group-seat .cxh-group-summary"), "summary line");
    summary.click();
    await settle();
    const fold = must(list.querySelector<HTMLElement>(".cxh-group-seat .cxh-group-fold"), "fold");
    const first = must(fold.querySelector<HTMLElement>(".cxh-group-member"), "first member");
    return { arrow, fold, first };
  }

  it("takes the whole of a mosaic's square, not its first row", async () => {
    const { arrow, fold, first } = await folderCopy(mosaicAvatar([ALPHA, BETA, GAMMA]), (slot) => {
      place(slot.querySelector(".mosaic"), { x: 30, y: 2, w: 22, h: 22 });
      place(slot.querySelector(".mosaicRow"), { x: 31, y: 3, w: 20, h: 9 });
    });
    expect(arrow.style.getPropertyValue("--cxh-chevron-x")).toBe("30px");
    expect(arrow.style.getPropertyValue("--cxh-chevron-w")).toBe("22px");
    // The guide runs down the middle of the square (30 + 22 / 2 + 0.5) and starts below all of it.
    expect(fold.style.getPropertyValue("--cxh-group-axis")).toBe("41.5px");
    expect(first.style.getPropertyValue("--cxh-stem-start")).toBe("34px");
  });

  it("takes the whole of a preset picture", async () => {
    const { arrow, fold, first } = await folderCopy(presetAvatar(), (slot) => {
      place(slot.querySelector(".preset"), { x: 30, y: 2, w: 22, h: 22 });
      place(slot.querySelector(".preset img"), { x: 31, y: 3, w: 20, h: 20 });
    });
    expect(arrow.style.getPropertyValue("--cxh-chevron-x")).toBe("30px");
    expect(arrow.style.getPropertyValue("--cxh-chevron-w")).toBe("22px");
    expect(fold.style.getPropertyValue("--cxh-group-axis")).toBe("41.5px");
    expect(first.style.getPropertyValue("--cxh-stem-start")).toBe("34px");
  });

  it.each([
    ["a stack 0.51 marks", true],
    ["a stack of 0.50 and before", false],
  ] as const)("keeps taking the first avatar of %s", async (_name, marked) => {
    const { arrow, fold, first } = await folderCopy(stackAvatar([ALPHA, BETA, GAMMA], { marked }), (slot) => {
      place(slot.querySelector(".stack"), { x: 28, y: 2, w: 40, h: 22 });
      place(slot.querySelector(".item"), { x: 30, y: 4, w: 18, h: 18 });
    });
    expect(arrow.style.getPropertyValue("--cxh-chevron-x")).toBe("30px");
    expect(arrow.style.getPropertyValue("--cxh-chevron-w")).toBe("18px");
    expect(fold.style.getPropertyValue("--cxh-group-axis")).toBe("39.5px");
    expect(first.style.getPropertyValue("--cxh-stem-start")).toBe("32px");
  });
});
