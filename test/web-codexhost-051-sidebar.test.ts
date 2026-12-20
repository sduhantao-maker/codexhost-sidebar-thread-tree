// @vitest-environment jsdom
// S11: codexhost 0.51 rebuilds the sidebar around its lists. It drops the flat list and the
// workspace tree (eb197897), and puts sliding tabs and a host filter in the header (708bbc6d), but
// the lists and sections the extension finds its groups by keep their markup: `data-sidebar-pinned`,
// `data-sidebar-group-chats`, `data-sidebar-group`, `data-sidebar-custom-section`, `role="group"`
// lists, the Activity view's `role="tree"` beside its `role="region"` toolbar, the `data-row-key`
// prefixes, `data-group-*` and `data-thread-*`. The page below is made as 0.51 makes it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterFrames } from "./after-frames.js";
import {
  MARK,
  MOUNT,
  STAR,
  buildSessionBranch048,
  cleanups,
  element,
  fullWebApi,
  makeGroups,
  makeTree,
  must,
  sidebar048,
} from "./native-group-page.js";

const settle = async () => {
  await afterFrames();
  await afterFrames();
};
const hidden = (el: Element) => el.hasAttribute(`${MARK}hidden`);

beforeEach(() => {
  document.documentElement.lang = "zh-CN";
});
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.documentElement.lang = "";
  localStorage.clear();
});

/** HostScopeFilter and SlidingTabs at v0.51.0: a tablist of tabs, and the button of the filter's dialog. */
const HEADER = `<div class="hostScope" data-header="">
  <div class="root" data-size="sm" data-variant="tray"><div class="scroller"><div class="track" role="tablist" aria-label="主机范围">
    <span class="pill" aria-hidden="true"></span>
    <button type="button" class="option" data-st-opt="" role="tab" aria-selected="true" tabindex="0" data-active="true"><span class="content" data-st-content=""><span class="label" data-st-label="">全部</span></span></button>
    <button type="button" class="option" data-st-opt="" role="tab" aria-selected="false" tabindex="-1"><span class="content" data-st-content=""><span class="label" data-st-label="">本机</span></span></button>
  </div></div></div>
  <button type="button" class="iconTrigger" aria-haspopup="dialog" aria-expanded="false" aria-label="主机筛选"><svg></svg></button>
</div>`;

/** The project folder of WorkspaceBrowser.tsx: `data-sidebar-group`, its heading, and its list. */
const projectFolder = (key: string, name: string) =>
  element(`<div data-sidebar-group="${key}" style="--dsh-workspace-indent: 0px;"><span class="projectHeader"><div role="treeitem" tabindex="-1" data-row-key="workspace:${key}" aria-expanded="true"><span>${name}</span></div></span><div role="group" style="--dsh-workspace-indent: 22px;" class="groupSessions"></div></div>`);
/** A custom section of PinnedSection.tsx: the section is the list, `data-sidebar-custom-section`. */
const customSection = (key: string, name: string) =>
  element(`<div role="group" aria-label="${name}" class="section" data-sidebar-custom-section="${key}"><div role="treeitem" tabindex="-1" data-row-key="section:native-section:${key}" aria-expanded="true">${name}</div></div>`);
const member = (id: string, title: string, rowKeyPrefix: string, pinned = false) =>
  buildSessionBranch048(
    { id, title, group: STAR.name, groupId: STAR.id, harnessId: "claude-code", pinned },
    rowKeyPrefix,
    null,
    0,
    { pinned },
  );

describe("the sidebar as codexhost 0.51 builds it", () => {
  it("finds its lists and sections, leaves the header alone, and does not look for the modes 0.51 dropped", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = sidebar048({
      pinned: { groups: [{ room: STAR, members: [{ id: "fern" }] }], threads: [{ id: "elm", title: "Elm", group: STAR.name, groupId: STAR.id, pinned: true }] },
      groupChats: [{ room: STAR, members: [{ id: "fern" }] }],
      recent: [{ room: { room: STAR, members: [{ id: "fern" }] } }],
    });
    const header = element(HEADER);
    page.region.prepend(header);
    const folder = projectFolder("proj", "示例项目");
    const folderList = must(folder.querySelector<HTMLElement>('[role="group"]'), "folder list");
    const section = customSection("fav", "常用");
    for (const id of ["f-1", "f-2"]) folderList.append(member(id, id, "session"));
    for (const id of ["s-1", "s-2"]) section.append(member(id, id, "session"));
    page.region.append(folder, section);
    fullWebApi(makeTree({ fern: {}, elm: {}, "f-1": {}, "f-2": {}, "s-1": {}, "s-2": {} }), {
      groups: makeGroups({
        groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
        memberships: { fern: [{ roomId: STAR.id, memberId: "seat-fern", displayName: "fern", status: "active" }] },
      }),
    });
    await settle();

    // A project folder and a custom section list the group's members one by one: each gets a copy of
    // the group's row, in the branch of its first member, as in Recent.
    for (const [list, first] of [[folderList, "f-1"], [section, "s-1"]] as const) {
      const seat = must(
        list.querySelector<HTMLElement>(`:scope > [data-thread-branch="${first}"] > .cxh-group-seat`),
        `group row in ${first}'s branch`,
      );
      const row = must(seat.querySelector<HTMLElement>("[data-group-room-id]"), "group row");
      expect(row.hasAttribute("data-cxh-group-row")).toBe(true);
      expect(row.hasAttribute("data-cxh-group-drawn")).toBe(false);
      expect(list.querySelectorAll(".cxh-group-seat")).toHaveLength(1);
    }
    // Pinned keeps its Threads: a pinned member is not folded away.
    expect(hidden(must(page.pinnedBranchOf("elm"), "pinned member"))).toBe(false);
    // The native rows of the group are codexhost's own: none of them is drawn again.
    expect(page.region.querySelectorAll("[data-cxh-group-drawn]")).toHaveLength(0);
    // The header is codexhost's: no mount of the extension and no mark of it in or on it.
    expect(header.querySelector(`[${MOUNT}]`)).toBeNull();
    for (const node of [header, ...header.querySelectorAll("*")])
      expect(node.getAttributeNames().filter((name) => name.startsWith("data-cx-ext-"))).toEqual([]);
    // Nothing the extension looks for is missing in a way that it would say so.
    expect(warnings).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });

  it("reads the Activity view of 0.51 the way it reads 0.50's: codexhost draws the group row, the extension adds none", async () => {
    const page = sidebar048({
      activity: { groups: [{ room: STAR, expanded: true, members: [{ id: "fern" }] }], standalone: [{ id: "elm", title: "Elm" }] },
    });
    page.region.prepend(element(HEADER));
    fullWebApi(makeTree({ fern: {}, elm: {} }), {
      groups: makeGroups({
        groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
        memberships: { fern: [{ roomId: STAR.id, memberId: "seat-fern", displayName: "fern", status: "active" }] },
      }),
    });
    await settle();
    expect(page.region.querySelectorAll(`[data-row-key="activity-group:${STAR.id}"]`)).toHaveLength(1);
    expect(page.region.querySelector("[data-cxh-group-drawn], .cxh-group-seat")).toBeNull();
  });
});
