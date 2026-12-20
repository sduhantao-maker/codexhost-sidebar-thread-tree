// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { threadIdOfRowKey, WEB_HANDOFF_FOLDS_KEY } from "../src/web/handoff-web.js";
import { afterFrames } from "./after-frames.js";
import { cleanups, fullWebApi, makeGroups, makeTree, MARK, must, sidebar048, STAR } from "./native-group-page.js";

beforeEach(() => { document.documentElement.lang = "zh-CN"; });
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.body.replaceChildren();
  document.documentElement.lang = "";
  localStorage.clear();
});
const key = "activity-group:" + STAR.id;
const history = { id: "moss", expanded: true, children: [{ id: "bud", status: "ongoing" as const }] };
const seat = { id: "fern", expanded: true, children: [history] };
const start = (nested = false) => fullWebApi(
  makeTree({ fern: { title: "Fern" }, moss: { title: "Moss" }, bud: { title: "Bud", status: "running" },
    ash: { title: "Ash" }, reed: { title: "Reed" } }, {}, { bud: "moss", ...(nested ? { ash: "fern", reed: "fern" } : {}) }),
  { groups: makeGroups({
    groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
    memberships: Object.fromEntries((nested ? ["fern", "ash"] : ["fern"]).map(id =>
      [id, [{ roomId: STAR.id, memberId: "seat-" + id, displayName: id, status: "active" }]])),
    formerMemberships: { moss: [{ roomId: STAR.id, memberId: "seat-fern", displayName: "fern" }] },
  }) },
);
const settle = async () => { await afterFrames(); await afterFrames(); };
const folded = (el: Element) => el.hasAttribute(MARK + "hidden");
const find = (el: Element, selector: string) => must(el.querySelector<HTMLElement>(selector), selector);

describe("native Activity groups", () => {
  it("parses member keys and rejects Activity group headers and overflow controls", () => {
    expect(threadIdOfRowKey(key + ":fern")).toBe("fern");
    expect(threadIdOfRowKey(key)).toBeNull();
    expect(threadIdOfRowKey(key + ":overflow-children:fern")).toBeNull();
  });

  it("draws its own group row only while codexhost lists no row for the group", async () => {
    const drawn = (page: ReturnType<typeof sidebar048>) => page.region.querySelector("[data-cxh-group-drawn]");
    const first = sidebar048({ activity: { groups: [], standalone: [history] } });
    start();
    await settle();
    expect(drawn(first)).not.toBeNull();
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    const second = sidebar048({ activity: { groups: [{ room: STAR, members: [seat] }], standalone: [history] } });
    start();
    await settle();
    expect(drawn(second)).toBeNull();
    expect(second.region.querySelectorAll(`[data-row-key="${key}"]`)).toHaveLength(1);
  });

  it("remembers a seat's portrait from its member row under codexhost's Activity group", async () => {
    const src = "role-avatars/builtin/river-otter.webp?v=2";
    const page = sidebar048({ activity: { groups: [{ room: STAR, expanded: true, members: [
      { id: "fern", role: "Fern", roleAccent: "#8496aa" },
    ] }] } });
    must(page.groupOf(key).membersGroup()?.querySelector("[data-role-avatar] img"), "native portrait").setAttribute("src", src);
    start();
    await settle();
    expect(JSON.parse(localStorage.getItem("codexhost.sidebar-thread-tree.web-seat-avatars.v1") ?? "{}")).toEqual({
      [STAR.id + "\u0000seat-fern"]: { items: [{ kind: "role", src, accent: "#8496aa" }], seenAt: expect.any(Number) },
    });
  });

  it("keeps the native header, summary, status, avatar toggle, seat badges and lifted seats", async () => {
    const page = sidebar048({ activity: { groups: [{ room: STAR, members: [{
      id: "fern", expanded: false, children: [{ id: "ash" }, { id: "reed" }],
    }] }], standalone: [history] } });
    const group = page.groupOf(key);
    start(true);
    await settle();
    expect(page.region.querySelector(".cxh-group-seat")).toBeNull();
    expect(group.row.querySelector(".cxh-group-summary")?.textContent).toContain("1 运行中");
    expect(group.row.querySelector("[data-cxh-group-status]")).not.toBeNull();
    find(group.row, ".avatarSlot [data-role-avatar]").click();
    await settle();
    expect(page.openRoomCalls).toEqual([]);
    const members = must(group.membersGroup(), "expanded native group");
    expect(find(members, '[data-cxh-raised-seat="ash"] [data-cxh-seat-badge]').textContent).toBe("ash");
    expect(find(members, '[data-thread-branch="fern"] [data-cxh-child-summary]').textContent).toContain("1 个子会话");
  });

  it("reveals an active former subtree for this window and hides only the displayed standalone duplicate", async () => {
    const page = sidebar048({ activity: { groups: [{ room: STAR, expanded: true, members: [seat] }], standalone: [history] } });
    const group = page.groupOf(key);
    const list = find(page.region, '[role="tree"]');
    const standalone = find(list, ':scope > [data-thread-branch="moss"]');
    start();
    await settle();
    const members = must(group.membersGroup(), "native members");
    const original = find(members, '[data-thread-branch="moss"]');
    const button = find(members, "[data-handoff-fold]");
    expect(folded(original)).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(members.querySelector('.cxh-handoff [data-cxh-row-key$=":moss"]')).not.toBeNull();
    expect(members.querySelector('.cxh-handoff [data-cxh-row-key$=":bud"]')).not.toBeNull();
    expect(folded(standalone)).toBe(true);
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();
    button.click();
    await settle();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(folded(standalone)).toBe(false);
    group.setExpanded(false);
    await settle();
    expect(folded(standalone)).toBe(false);
  });

  it("reveals a hidden seat's active former subtree with no standalone source", async () => {
    const page = sidebar048({ activity: { groups: [{ room: STAR, expanded: true, members: [seat] }] } });
    start();
    await settle();
    const members = must(page.groupOf(key).membersGroup(), "native members");
    expect(find(members, "[data-handoff-fold]").getAttribute("aria-expanded")).toBe("true");
    expect(folded(find(members, '[data-thread-branch="moss"]'))).toBe(true);
    expect(members.querySelector('.cxh-handoff [data-cxh-row-key$=":bud"]')).not.toBeNull();
  });

  it("leaves standalone former rows visible on an unrecognized native layout", async () => {
    const page = sidebar048({ activity: { groups: [{ room: STAR, expanded: true, layout: "unknown-expanded", members: [seat] }], standalone: [history] } });
    start();
    await settle();
    expect(page.region.querySelector(".cxh-group-seat, [data-handoff-fold]")).toBeNull();
    expect(folded(find(page.region, '[role="tree"] > [data-thread-branch="moss"]'))).toBe(false);
  });
});

// S11: codexhost 0.50 also lists a visible seat's current Thread as a row of its own (`session:<id>`)
// beside the group that shows it. The extension hides that row while the expanded group shows the
// Thread, as it does for a seat's earlier Threads.
describe("native Activity groups: a current seat's own row", () => {
  /** A page whose seats are `seats` (each Thread holds the seat "seat-<id>"), nested as `parents` says. */
  const startSeats = (seats: readonly string[], parents: Record<string, string> = {}) => fullWebApi(
    makeTree({ fern: { title: "Fern" }, ash: { title: "Ash" }, reed: { title: "Reed" } }, {}, parents),
    { groups: makeGroups({
      groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
      memberships: Object.fromEntries(seats.map(id =>
        [id, [{ roomId: STAR.id, memberId: "seat-" + id, displayName: id, status: "active" as const }]])),
    }) },
  );
  const standaloneOf = (region: Element, id: string) =>
    find(find(region, '[role="tree"]'), `:scope > [data-thread-branch="${id}"]`);

  it("hides the row only while the expanded group shows the seat, and brings it back with the group closed", async () => {
    const page = sidebar048({ activity: {
      groups: [{ room: STAR, expanded: true, members: [{ id: "fern" }, { id: "reed" }] }],
      standalone: [{ id: "fern" }, { id: "ash" }],
    } });
    const group = page.groupOf(key);
    startSeats(["fern", "reed"]);
    await settle();
    const own = standaloneOf(page.region, "fern");
    expect(folded(own)).toBe(true);
    expect(folded(standaloneOf(page.region, "ash"))).toBe(false);
    expect(folded(find(must(group.membersGroup(), "native members"), '[data-thread-branch="fern"]'))).toBe(false);
    group.setExpanded(false);
    await settle();
    expect(folded(own)).toBe(false);
    group.setExpanded(true);
    await settle();
    expect(folded(own)).toBe(true);
  });

  it("keeps the row of a seat the expanded group does not show", async () => {
    const page = sidebar048({ activity: {
      groups: [{ room: STAR, expanded: true, members: [{ id: "reed" }] }],
      standalone: [{ id: "fern" }],
    } });
    startSeats(["fern", "reed"]);
    await settle();
    expect(folded(standaloneOf(page.region, "fern"))).toBe(false);
  });

  it("hides the row of a seat inside another Thread's tree, and only that row", async () => {
    const page = sidebar048({ activity: {
      groups: [{ room: STAR, expanded: true, members: [{ id: "fern" }] }],
      standalone: [{ id: "ash", expanded: true, children: [{ id: "fern" }, { id: "reed" }] }],
    } });
    startSeats(["fern"], { fern: "ash", reed: "ash" });
    await settle();
    const holder = standaloneOf(page.region, "ash");
    expect(folded(holder)).toBe(false);
    expect(folded(find(holder, '[data-thread-branch="fern"]'))).toBe(true);
    expect(folded(find(holder, '[data-thread-branch="reed"]'))).toBe(false);
  });

  it("counts a seat the extension lifts beside a collapsed delegator as shown in the group", async () => {
    const page = sidebar048({ activity: {
      groups: [{ room: STAR, expanded: true, members: [{ id: "fern", expanded: false, children: [{ id: "ash" }, { id: "reed" }] }] }],
      standalone: [{ id: "ash" }],
    } });
    startSeats(["fern", "ash"], { ash: "fern", reed: "fern" });
    await settle();
    find(must(page.groupOf(key).membersGroup(), "native members"), '[data-cxh-raised-seat="ash"]');
    expect(folded(standaloneOf(page.region, "ash"))).toBe(true);
  });

  it("hides nothing on a native layout it does not recognize", async () => {
    const page = sidebar048({ activity: {
      groups: [{ room: STAR, expanded: true, layout: "unknown-expanded", members: [{ id: "fern" }] }],
      standalone: [{ id: "fern" }],
    } });
    startSeats(["fern"]);
    await settle();
    expect(folded(standaloneOf(page.region, "fern"))).toBe(false);
  });
});
