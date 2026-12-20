// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { afterFrames as settle } from "./after-frames.js";
import { STAR, cleanups, fullWebApi, makeGroups, makeTree, must, sidebar048, type RecentEntry } from "./native-group-page.js";

const key = "codexhost.sidebar-thread-tree.web-seat-avatars.v1";
const src = "role-avatars/builtin/river-otter.webp?v=2";
const seat = (id: string) => ({ roomId: STAR.id, memberId: id, displayName: id, status: "active" as const });
const tree = (id: string) => makeTree({ base: {}, [id]: {}, fern: {}, leaf: {} }, {}, { [id]: "base", fern: "base", leaf: id });
const groups = (id: string) => makeGroups({ groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
  memberships: { base: [seat("leader")], [id]: [seat("brush")], fern: [seat("helper")] } });
const stored = () => JSON.parse(must(localStorage.getItem(key), "seat avatar cache")) as Record<string, unknown>;

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  localStorage.clear();
  document.body.replaceChildren();
  document.head.replaceChildren();
});

function openGroup(prefix = "recent-group", more: readonly RecentEntry[] = []) {
  const spec = { room: STAR, expanded: true, members: [{ id: "base", expanded: true, children: [
    { id: "ember", role: "Ember", roleAccent: "#8496aa" }, { id: "fern" },
  ] }] };
  const page = sidebar048(prefix === "recent-group" ? { recent: [{ room: spec }, ...more] }
    : prefix === "group" ? { groupChats: [spec] } : { pinned: { groups: [spec] } });
  const ctrl = page.groupOf(prefix + ":" + STAR.id);
  const img = must(ctrl.branchEl.querySelector<HTMLImageElement>('[data-row-key$=":ember"] [data-role-avatar] img'), "native portrait");
  img.src = src;
  img.setAttribute("title", "irrelevant markup");
  return { ctrl, img };
}

it.each(["recent-group", "group", "pinned-group"])("remembers a native %s seat portrait and redraws it when its delegator folds", async prefix => {
  const { ctrl } = openGroup(prefix);
  fullWebApi(tree("ember"), { groups: groups("ember") });
  await settle();
  expect(Object.keys(stored())).toEqual([STAR.id + "\u0000brush"]);
  expect(localStorage.getItem(key)).not.toMatch(/<|irrelevant markup/);
  ctrl.setMemberExpanded("base", false);
  await settle();
  const raised = must(ctrl.branchEl.querySelector('[data-cxh-raised-seat="ember"] [data-role-avatar]'), "drawn portrait");
  expect(raised.querySelector("img")?.getAttribute("src")).toBe(src);
  expect((raised as HTMLElement).style.getPropertyValue("--role-avatar-ring")).toBe("#8496aa");
  expect(ctrl.branchEl.querySelector('[data-cxh-raised-seat="fern"] [data-harness-id="codex"]')).not.toBeNull();
});

it("reuses the seat portrait after a reload and a new incumbent", async () => {
  openGroup();
  const first = fullWebApi(tree("ember"), { groups: groups("ember") });
  await settle();
  first.stop();
  document.body.replaceChildren();
  const page = sidebar048({ recent: [{ room: { room: STAR, expanded: true, members: [{ id: "base" }] } }] });
  fullWebApi(tree("cedar"), { groups: groups("cedar") });
  await settle();
  expect(page.region.querySelector('[data-cxh-raised-seat="cedar"] [data-role-avatar] img')?.getAttribute("src")).toBe(src);
});

it("rejects unsafe native URLs and evicts the oldest seat beyond the cache limit", async () => {
  const prior = Object.fromEntries(Array.from({ length: 200 }, (_, i) =>
    [STAR.id + "\u0000old-" + i, { items: [{ kind: "role", src }], seenAt: i }]));
  localStorage.setItem(key, JSON.stringify(prior));
  const { img } = openGroup();
  img.setAttribute("src", "javascript:invalid");
  fullWebApi(tree("ember"), { groups: groups("ember") });
  await settle();
  expect(stored()).toEqual(prior);
  img.setAttribute("src", src);
  await settle();
  const after = stored();
  expect(Object.keys(after)).toHaveLength(200);
  expect(after).not.toHaveProperty(STAR.id + "\u0000old-0");
  expect(after).toHaveProperty(STAR.id + "\u0000brush");
  expect(localStorage.getItem(key)).not.toContain("javascript:");
});

it("draws no seat portrait while Role avatars are hidden, as Web's Role rows show none", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8");
  document.head.append(style);
  const { ctrl } = openGroup("recent-group", [{ thread: { id: "birch", title: "Birch", role: "Birch" } }]);
  const host = fullWebApi(tree("ember"), { groups: groups("ember"), settings: { hideRoleAvatars: true } });
  await settle();
  // Web's own Role row hides its avatar; the seat's portrait is still remembered, but not drawn.
  const native = must(document.querySelector<HTMLElement>('[data-row-key="recent:birch"] [data-role-avatar]'), "Role row avatar");
  expect(getComputedStyle(native).display).toBe("none");
  expect(Object.keys(stored())).toEqual([STAR.id + "\u0000brush"]);
  ctrl.setMemberExpanded("base", false);
  await settle();
  const seat = () => must(ctrl.branchEl.querySelector('[data-cxh-raised-seat="ember"]'), "lifted seat");
  expect(seat().querySelector("[data-role-avatar]")).toBeNull();
  expect(seat().querySelector('[data-harness-id="codex"]')).not.toBeNull();
  host.save({ hideRoleAvatars: false });
  await settle();
  const drawn = must(seat().querySelector<HTMLElement>("[data-role-avatar]"), "seat portrait");
  expect(drawn.querySelector("img")?.getAttribute("src")).toBe(src);
  expect(getComputedStyle(drawn).display).not.toBe("none");
  expect(getComputedStyle(drawn).width).toBe("22px");
  expect(getComputedStyle(drawn).borderRadius).toBe("50%");
  host.save({ hideRoleAvatars: true });
  await settle();
  expect(seat().querySelector("[data-role-avatar]")).toBeNull();
});
