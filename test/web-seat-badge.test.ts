// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { afterFrames as settle } from "./after-frames.js";
import { STAR, cleanups, fullWebApi, makeGroups, makeTree, must, sidebar048 } from "./native-group-page.js";

const webCss = readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8");

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.body.replaceChildren();
  document.head.replaceChildren();
});

/** A native member row with a seat badge, in a page whose title group has the given CSS. */
function badgeOn(titleGroupCss: string) {
  const style = document.createElement("style");
  style.textContent = `${titleGroupCss}\n${webCss}`;
  document.head.append(style);
  const page = sidebar048({ recent: [{ room: { room: STAR, expanded: true, members: [{ id: "fern" }] } }] });
  fullWebApi(makeTree({ fern: {} }), {
    groups: makeGroups({
      groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
      memberships: { fern: [{ roomId: STAR.id, memberId: "seat-fern", displayName: "Fern", status: "active" }] },
    }),
  });
  return () => must(page.region.querySelector<HTMLElement>("[data-cxh-seat-badge]"), "seat badge");
}

it("adds no gap of its own to a seat badge where the title group already stands off the icon (0.50 layout)", async () => {
  const badge = badgeOn(".titleGroup { margin-inline-start: 8px; }");
  await settle();
  expect(badge().hasAttribute("data-cxh-flush")).toBe(true);
  expect(getComputedStyle(badge()).marginInlineStart).toBe("0px");
});

it("keeps the seat badge's own gap where the title group stands against the icon (0.49 layout)", async () => {
  const badge = badgeOn(".titleGroup { margin-inline-start: 0; }");
  await settle();
  expect(badge().hasAttribute("data-cxh-flush")).toBe(false);
  expect(getComputedStyle(badge()).marginInlineStart).toBe("8px");
});

it("starts a seat badge where codexhost 0.51's own Role label starts, 8px from the icon (0.51 layout)", async () => {
  // Rows.module.css at 0.51: the title group stands 8px off the icon, and a Role label stands first
  // in it again (0.50 sent it to the title's trailing edge), with 6px after it.
  const style = document.createElement("style");
  style.textContent = [
    ".titleGroup { margin-inline-start: 8px; }",
    ".title { margin: 0 6px 0 0; }",
    ".titleGroup [data-role-badge] { flex: 0 1 auto; margin-inline-end: 6px; }",
    webCss,
  ].join("\n");
  document.head.append(style);
  const page = sidebar048({
    recent: [
      { room: { room: STAR, expanded: true, members: [{ id: "fern" }] } },
      { thread: { id: "solo", title: "Solo", role: "Plum" } },
    ],
  });
  fullWebApi(makeTree({ fern: {}, solo: {} }), {
    groups: makeGroups({
      groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
      memberships: { fern: [{ roomId: STAR.id, memberId: "seat-fern", displayName: "Fern", status: "active" }] },
    }),
  });
  await settle();
  const badge = must(page.region.querySelector<HTMLElement>("[data-cxh-seat-badge]"), "seat badge");
  const label = must(page.region.querySelector<HTMLElement>("[data-role-badge]"), "codexhost's Role label");
  // How far from the icon's slot each starts: the title group's margin and its own.
  const start = (element: HTMLElement) =>
    Number.parseFloat(getComputedStyle(must(element.closest(".titleGroup"), "title group")).marginInlineStart) +
    Number.parseFloat(getComputedStyle(element).marginInlineStart);
  expect(start(label)).toBe(8);
  expect(start(badge)).toBe(start(label));
  expect(badge.hasAttribute("data-cxh-flush")).toBe(true);
});

/** A seat badge and one of codexhost's own Role labels, in rows with the given CSS. */
async function badgeBesideLabel(css: readonly string[]) {
  const style = document.createElement("style");
  style.textContent = [...css, webCss].join("\n");
  document.head.append(style);
  const page = sidebar048({
    recent: [
      { room: { room: STAR, expanded: true, members: [{ id: "fern" }] } },
      { thread: { id: "solo", title: "Solo", role: "Plum" } },
    ],
  });
  fullWebApi(makeTree({ fern: {}, solo: {} }), {
    groups: makeGroups({
      groups: { [STAR.id]: { roomId: STAR.id, title: STAR.name } },
      memberships: { fern: [{ roomId: STAR.id, memberId: "seat-fern", displayName: "Fern", status: "active" }] },
    }),
  });
  await settle();
  return must(page.region.querySelector<HTMLElement>("[data-cxh-seat-badge]"), "seat badge");
}

// The extension gives the title 5px after a seat badge (web.css); where codexhost's own Role label
// leaves more before the title, the badge leaves the difference, so the title stands where it does
// after the label. What the label leaves is read from the page, not taken from a version.
it.each([
  [
    "0.51: the label stands before the title with 6px after it",
    [".titleGroup { margin-inline-start: 8px; }", ".title { margin: 0 6px 0 0; }", ".titleGroup [data-role-badge] { flex: 0 1 auto; margin-inline-end: 6px; }"],
    "1px",
  ],
  [
    "0.50: the label goes to the title's trailing edge with 6px before it",
    [".titleGroup { margin-inline-start: 8px; }", ".title { order: 1; margin: 0 6px 0 0; }", ".titleGroup [data-role-badge] { order: 2; flex: none; margin-inline-start: 6px; }"],
    "",
  ],
  [
    "0.49: the title keeps 5px after a label, and the label leaves nothing itself",
    [".titleGroup { margin-inline-start: 0; }", ".title { margin: 0 6px 0 4px; }", ".sessionRow:has([data-role-badge]) .title { margin-left: 5px; }"],
    "",
  ],
] as const)("leaves the title the gap codexhost's own Role label leaves (%s)", async (_layout, css, extra) => {
  const badge = await badgeBesideLabel(css);
  expect(badge.style.getPropertyValue("--cxh-seat-badge-extra")).toBe(extra);
});

it("keeps the gap it read once the last Role label of codexhost's is gone, so a title does not move", async () => {
  const badge = await badgeBesideLabel([
    ".titleGroup { margin-inline-start: 8px; }",
    ".titleGroup [data-role-badge] { margin-inline-end: 6px; }",
  ]);
  expect(badge.style.getPropertyValue("--cxh-seat-badge-extra")).toBe("1px");
  document.querySelector("[data-role-badge]")?.remove();
  await settle();
  const again = must(document.querySelector<HTMLElement>("[data-cxh-seat-badge]"), "seat badge");
  expect(again.style.getPropertyValue("--cxh-seat-badge-extra")).toBe("1px");
});

it("adds nothing after the badge while the sidebar has shown no Role label of codexhost's to read from", async () => {
  const badge = badgeOn(".titleGroup { margin-inline-start: 8px; }");
  await settle();
  expect(badge().style.getPropertyValue("--cxh-seat-badge-extra")).toBe("");
});
