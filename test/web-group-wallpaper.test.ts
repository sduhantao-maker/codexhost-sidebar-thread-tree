// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/**
 * codexhost Web's own rules for a group chat row (GroupSidebar.module.css), with the build's
 * generated class names spelled plainly. Under wallpaper mode, codexhost omits translucent
 * overrides for `.row`, leaving selected and hovered rows blended against opaque
 * `--dsw-specific-sidebar-fill`.
 */
const WEB_GROUP_ROW_CSS = `
.row {
  --dsh-row-surface: var(--dsw-specific-sidebar-fill);
  --dsh-group-avatar-ring: var(--dsh-row-surface);
}
.row:hover,
.row.menuOpen {
  --dsh-row-surface: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, var(--dsw-specific-sidebar-fill));
  background: var(--dsh-row-surface);
}
.row.selected {
  --dsh-row-surface: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, var(--dsw-specific-sidebar-fill));
  background: var(--dsh-row-surface);
}
.row.selected:hover {
  --dsh-row-surface: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, var(--dsw-specific-sidebar-fill));
}
`;

const WEB_CSS_PATH = join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css");

function readWebCss(): string {
  return readFileSync(WEB_CSS_PATH, "utf8");
}

/** Normalize whitespace around commas/parens so jsdom's serialized color-mix compares cleanly. */
function normCss(value: string): string {
  return value.replace(/\s+/gu, " ").replace(/,\s+/gu, ",").trim();
}

/** Rules in src/web/web.css that match `pick`, recording any enclosing `@media` condition. */
function webCss(pick: (selector: string, body: string, media: string) => boolean) {
  const css = readWebCss().replace(/\/\*[\s\S]*?\*\//gu, "");
  const rules: Array<{ selector: string; body: string; media: string }> = [];
  let index = 0;
  const parseBlock = (end: number, media: string): void => {
    while (index < end) {
      while (index < end && /\s/u.test(css[index] ?? "")) index += 1;
      if (index >= end) break;
      const open = css.indexOf("{", index);
      if (open === -1 || open >= end) break;
      const header = css.slice(index, open).replace(/\s+/gu, " ").trim();
      let depth = 1;
      let cursor = open + 1;
      while (cursor < end && depth > 0) {
        if (css[cursor] === "{") depth += 1;
        else if (css[cursor] === "}") depth -= 1;
        cursor += 1;
      }
      const close = cursor - 1;
      if (header.startsWith("@media")) {
        index = open + 1;
        parseBlock(close, header);
      } else {
        const body = css.slice(open + 1, close).replace(/\s+/gu, " ").trim();
        if (pick(header, body, media)) rules.push({ selector: header, body, media });
      }
      index = cursor;
    }
  };
  parseBlock(css.length, "");
  return rules;
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.body.removeAttribute("data-codexhost-wallpaper");
  document.body.replaceChildren();
  document.head.replaceChildren();
});

/** Load Web's group-row rules and src/web/web.css, answering `@media (hover: hover)` for jsdom. */
function useStyles(canHover = true): void {
  const style = document.createElement("style");
  const extension = readWebCss().replace(
    /@media\s*\(\s*hover:\s*hover\s*\)\s*\{/gu,
    canHover ? "@media all {" : "@media not all {",
  );
  style.textContent = `${WEB_GROUP_ROW_CSS}\n${extension}`;
  document.head.append(style);
  cleanups.push(() => style.remove());
}

/** Build a group chat row (or a non-group row) matching codexhost Web's sidebar structure. */
function makeRow(options: {
  rowKey: string;
  selected?: boolean;
  menuOpen?: boolean;
  foldExpanded?: boolean;
  group?: boolean;
  /** The extension's copy of Web's row, drawn in a project folder: Web's row key is renamed. */
  copy?: boolean;
}): HTMLElement {
  const {
    rowKey,
    selected = false,
    menuOpen = false,
    foldExpanded = false,
    group = true,
    copy = false,
  } = options;
  const row = document.createElement("div");
  row.setAttribute("role", "treeitem");
  row.setAttribute("tabindex", "-1");
  if (copy) {
    row.setAttribute("data-cxh-row-key", rowKey);
    row.setAttribute("data-cxh-group-row", "");
  } else row.setAttribute("data-row-key", rowKey);
  if (group) row.setAttribute("data-group-room-id", "room-1");
  row.setAttribute("aria-selected", String(selected));
  row.className = [
    group ? "row" : "sessionRow",
    selected ? "selected" : "",
    menuOpen ? "menuOpen" : "",
  ]
    .filter(Boolean)
    .join(" ");
  row.innerHTML =
    `<span class="avatarSlot">` +
    `<div data-cx-web-ext-mount="sidebar-thread-tree" class="cxh-group-toggle-mount">` +
    `<button type="button" class="cxh-group-toggle" aria-expanded="${String(foldExpanded)}"></button>` +
    `</div>` +
    `</span>` +
    `<span class="title">Team Room</span>` +
    `<span class="trailing"><span>` +
    `<button type="button" class="menuTrigger" aria-expanded="${String(menuOpen)}"></button>` +
    `</span></span>`;
  document.body.append(row);
  return row;
}

function surfaceOf(row: HTMLElement): string {
  return normCss(getComputedStyle(row).getPropertyValue("--dsh-row-surface"));
}

function ringOf(row: HTMLElement): string {
  return normCss(getComputedStyle(row).getPropertyValue("--dsh-group-avatar-ring"));
}

function mixTransparent(percent: number): string {
  return normCss(`color-mix(in srgb, var(--dsw-alias-label-primary) ${percent}%, transparent)`);
}

function mixOpaque(percent: number): string {
  return normCss(
    `color-mix(in srgb, var(--dsw-alias-label-primary) ${percent}%, var(--dsw-specific-sidebar-fill))`,
  );
}

/** jsdom matches :hover from the latest mouse event, and refreshes styles on a DOM mutation. */
function pointAt(target: Element, type: "mouseover" | "mouseout" = "mouseover"): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  document.body.toggleAttribute("data-pointer-moved");
}

/** Focus via Tab so :focus-visible matches in jsdom. */
function tabTo(target: HTMLElement): void {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  target.focus();
  document.body.toggleAttribute("data-focus-moved");
}

describe("group row wallpaper surface rules in web.css", () => {
  it("applies the 9% translucent surface to selected group rows in wallpaper mode and leaves rest untouched", () => {
    useStyles(true);
    document.body.setAttribute("data-codexhost-wallpaper", "");

    for (const prefix of ["recent-group:", "group:", "pinned-group:"]) {
      const selected = makeRow({ rowKey: `${prefix}r1`, selected: true });
      expect(surfaceOf(selected), `${prefix} selected`).toBe(mixTransparent(9));

      // Expanding the extension's own group fold toggle must not count as an open menu.
      const selectedExpanded = makeRow({
        rowKey: `${prefix}r2`,
        selected: true,
        foldExpanded: true,
      });
      expect(surfaceOf(selectedExpanded), `${prefix} selected + expanded fold`).toBe(
        mixTransparent(9),
      );

      // At rest (unselected, unhovered, menu closed), the row keeps codexhost's default surface.
      const rest = makeRow({ rowKey: `${prefix}r3` });
      expect(surfaceOf(rest), `${prefix} rest`).toBe("var(--dsw-specific-sidebar-fill)");

      const restExpanded = makeRow({ rowKey: `${prefix}r4`, foldExpanded: true });
      expect(surfaceOf(restExpanded), `${prefix} rest + expanded fold`).toBe(
        "var(--dsw-specific-sidebar-fill)",
      );
    }

    // Ordinary session rows are not targeted by the group wallpaper rules.
    const session = makeRow({ rowKey: "recent:t1", selected: true, group: false });
    expect(surfaceOf(session)).toBe("");
  });

  it("applies 6% on hover, focus or open menu, and 12% when combined with selected", () => {
    useStyles(true);
    document.body.setAttribute("data-codexhost-wallpaper", "");

    const row = makeRow({ rowKey: "recent-group:r1" });
    pointAt(row);
    expect(surfaceOf(row), "hover").toBe(mixTransparent(6));
    pointAt(document.body, "mouseout");
    expect(surfaceOf(row), "after mouseout").toBe("var(--dsw-specific-sidebar-fill)");

    // Keyboard focus on the row itself and on a descendant button.
    tabTo(row);
    expect(row.matches(":focus-visible")).toBe(true);
    expect(surfaceOf(row), "focus-visible").toBe(mixTransparent(6));
    const trigger = row.querySelector<HTMLElement>(".menuTrigger")!;
    tabTo(trigger);
    expect(surfaceOf(row), "descendant focus-visible").toBe(mixTransparent(6));
    trigger.blur();
    document.body.toggleAttribute("data-focus-moved");
    expect(surfaceOf(row), "after blur").toBe("var(--dsw-specific-sidebar-fill)");

    // Menu open (native button with aria-expanded="true").
    const menuRow = makeRow({ rowKey: "group:r2", menuOpen: true });
    expect(surfaceOf(menuRow), "menu open").toBe(mixTransparent(6));

    // Selected + hover -> 12%.
    const selected = makeRow({ rowKey: "pinned-group:r3", selected: true });
    expect(surfaceOf(selected)).toBe(mixTransparent(9));
    pointAt(selected);
    expect(surfaceOf(selected), "selected + hover").toBe(mixTransparent(12));
    pointAt(document.body, "mouseout");
    expect(surfaceOf(selected), "selected after mouseout").toBe(mixTransparent(9));

    // Selected + keyboard focus on row or descendant -> 12%.
    tabTo(selected);
    expect(surfaceOf(selected), "selected + focus-visible").toBe(mixTransparent(12));
    const selectedTrigger = selected.querySelector<HTMLElement>(".menuTrigger")!;
    tabTo(selectedTrigger);
    expect(surfaceOf(selected), "selected + descendant focus-visible").toBe(mixTransparent(12));
    selectedTrigger.blur();
    document.body.toggleAttribute("data-focus-moved");
    expect(surfaceOf(selected)).toBe(mixTransparent(9));

    // Selected + menu open -> 12%.
    const selectedMenu = makeRow({ rowKey: "recent-group:r4", selected: true, menuOpen: true });
    expect(surfaceOf(selectedMenu), "selected + menu open").toBe(mixTransparent(12));
  });

  it("only applies hover rules when @media (hover: hover) matches", () => {
    useStyles(false);
    document.body.setAttribute("data-codexhost-wallpaper", "");

    const row = makeRow({ rowKey: "recent-group:r1" });
    pointAt(row);
    // Without (hover: hover), our wallpaper hover rule stays off (codexhost's plain .row:hover applies).
    expect(surfaceOf(row)).toBe(mixOpaque(4));
    pointAt(document.body, "mouseout");

    const selected = makeRow({ rowKey: "group:r2", selected: true });
    expect(surfaceOf(selected)).toBe(mixTransparent(9));
    pointAt(selected);
    // Selected 9% (0,4,1) still beats codexhost's .row.selected:hover (0,3,0), and 12% hover does not fire.
    expect(surfaceOf(selected)).toBe(mixTransparent(9));
  });

  it("matches none of the wallpaper rules when data-codexhost-wallpaper is absent", () => {
    useStyles(true);

    const rules = webCss(
      (selector, body) =>
        selector.includes("data-codexhost-wallpaper") ||
        body.includes("--dsh-row-surface") ||
        body.includes("--dsh-group-avatar-ring"),
    );
    expect(rules.length).toBeGreaterThan(0);

    const selected = makeRow({ rowKey: "recent-group:r1", selected: true });
    const menuOpen = makeRow({ rowKey: "group:r2", menuOpen: true });
    const selectedMenu = makeRow({ rowKey: "pinned-group:r3", selected: true, menuOpen: true });
    const rest = makeRow({ rowKey: "group:r4" });

    for (const row of [selected, menuOpen, selectedMenu, rest]) {
      for (const { selector } of rules) {
        expect(row.matches(selector), `${row.dataset.rowKey} should not match ${selector}`).toBe(
          false,
        );
      }
    }

    // Codexhost's original opaque surfaces and ring binding remain intact without wallpaper mode.
    expect(surfaceOf(rest)).toBe("var(--dsw-specific-sidebar-fill)");
    expect(surfaceOf(selected)).toBe(mixOpaque(6));
    expect(surfaceOf(menuOpen)).toBe(mixOpaque(4));
    expect(ringOf(rest)).toBe("var(--dsh-row-surface)");
    expect(ringOf(selected)).toBe("var(--dsh-row-surface)");
    expect(ringOf(menuOpen)).toBe("var(--dsh-row-surface)");
    expect(ringOf(selectedMenu)).toBe("var(--dsh-row-surface)");
    pointAt(rest);
    expect(surfaceOf(rest)).toBe(mixOpaque(4));
    expect(ringOf(rest)).toBe("var(--dsh-row-surface)");
    pointAt(selected);
    expect(surfaceOf(selected)).toBe(mixOpaque(8));
    expect(ringOf(selected)).toBe("var(--dsh-row-surface)");
  });

  it("sets --dsh-group-avatar-ring to var(--dsw-alias-border-l2) on resting group rows in wallpaper mode and leaves session rows untouched", () => {
    useStyles(true);
    document.body.setAttribute("data-codexhost-wallpaper", "");

    for (const prefix of ["recent-group:", "group:", "pinned-group:"]) {
      const rest = makeRow({ rowKey: `${prefix}r1` });
      expect(ringOf(rest), `${prefix} rest`).toBe("var(--dsw-alias-border-l2)");

      const restExpanded = makeRow({ rowKey: `${prefix}r2`, foldExpanded: true });
      expect(ringOf(restExpanded), `${prefix} rest + expanded fold`).toBe(
        "var(--dsw-alias-border-l2)",
      );
    }

    for (const rowKey of ["recent:t1", "workspace:t2", "pinned:t3"]) {
      const session = makeRow({ rowKey, group: false });
      expect(ringOf(session), `${rowKey} rest`).toBe("");
      const selectedSession = makeRow({ rowKey, selected: true, group: false });
      expect(ringOf(selectedSession), `${rowKey} selected`).toBe("");
    }
  });

  it("keeps --dsh-group-avatar-ring at var(--dsw-alias-border-l2) across selected, hover, focus and open-menu states", () => {
    useStyles(true);
    document.body.setAttribute("data-codexhost-wallpaper", "");

    for (const prefix of ["recent-group:", "group:", "pinned-group:"]) {
      const row = makeRow({ rowKey: `${prefix}r1` });
      pointAt(row);
      expect(ringOf(row), `${prefix} hover`).toBe("var(--dsw-alias-border-l2)");
      pointAt(document.body, "mouseout");
      expect(ringOf(row), `${prefix} after mouseout`).toBe("var(--dsw-alias-border-l2)");

      tabTo(row);
      expect(ringOf(row), `${prefix} focus-visible`).toBe("var(--dsw-alias-border-l2)");
      const trigger = row.querySelector<HTMLElement>(".menuTrigger")!;
      tabTo(trigger);
      expect(ringOf(row), `${prefix} descendant focus-visible`).toBe("var(--dsw-alias-border-l2)");
      trigger.blur();
      document.body.toggleAttribute("data-focus-moved");
      expect(ringOf(row), `${prefix} after blur`).toBe("var(--dsw-alias-border-l2)");

      const menuRow = makeRow({ rowKey: `${prefix}r2`, menuOpen: true });
      expect(ringOf(menuRow), `${prefix} menu open`).toBe("var(--dsw-alias-border-l2)");

      const selected = makeRow({ rowKey: `${prefix}r3`, selected: true });
      expect(ringOf(selected), `${prefix} selected`).toBe("var(--dsw-alias-border-l2)");
      pointAt(selected);
      expect(ringOf(selected), `${prefix} selected + hover`).toBe("var(--dsw-alias-border-l2)");
      pointAt(document.body, "mouseout");

      tabTo(selected);
      expect(ringOf(selected), `${prefix} selected + focus-visible`).toBe(
        "var(--dsw-alias-border-l2)",
      );
      const selectedTrigger = selected.querySelector<HTMLElement>(".menuTrigger")!;
      tabTo(selectedTrigger);
      expect(ringOf(selected), `${prefix} selected + descendant focus-visible`).toBe(
        "var(--dsw-alias-border-l2)",
      );
      selectedTrigger.blur();
      document.body.toggleAttribute("data-focus-moved");

      const selectedMenu = makeRow({ rowKey: `${prefix}r4`, selected: true, menuOpen: true });
      expect(ringOf(selectedMenu), `${prefix} selected + menu open`).toBe(
        "var(--dsw-alias-border-l2)",
      );
    }
  });

  it("paints the extension's copy of a group's row in a project folder as Web paints its own rows", () => {
    useStyles(true);
    document.body.setAttribute("data-codexhost-wallpaper", "");

    for (const prefix of ["recent-group:", "group:", "pinned-group:"]) {
      const rest = makeRow({ rowKey: `${prefix}r1`, copy: true });
      expect(surfaceOf(rest), `${prefix} rest`).toBe("var(--dsw-specific-sidebar-fill)");
      expect(ringOf(rest), `${prefix} ring`).toBe("var(--dsw-alias-border-l2)");

      const selected = makeRow({ rowKey: `${prefix}r2`, selected: true, copy: true });
      expect(surfaceOf(selected), `${prefix} selected`).toBe(mixTransparent(9));
      pointAt(selected);
      expect(surfaceOf(selected), `${prefix} selected + hover`).toBe(mixTransparent(12));
      pointAt(document.body, "mouseout");

      const hovered = makeRow({ rowKey: `${prefix}r3`, copy: true });
      pointAt(hovered);
      expect(surfaceOf(hovered), `${prefix} hover`).toBe(mixTransparent(6));
      pointAt(document.body, "mouseout");

      tabTo(hovered);
      expect(surfaceOf(hovered), `${prefix} focus-visible`).toBe(mixTransparent(6));
      const trigger = hovered.querySelector<HTMLElement>(".menuTrigger")!;
      tabTo(trigger);
      expect(surfaceOf(hovered), `${prefix} descendant focus-visible`).toBe(mixTransparent(6));
      trigger.blur();
      document.body.toggleAttribute("data-focus-moved");

      const selectedMenu = makeRow({ rowKey: `${prefix}r4`, selected: true, menuOpen: true, copy: true });
      expect(surfaceOf(selectedMenu), `${prefix} selected + menu open`).toBe(mixTransparent(12));
    }
  });

  it("hooks only data and ARIA attributes without generated class names or !important", () => {
    const rules = webCss((selector) => selector.includes("data-codexhost-wallpaper"));
    expect(rules.length).toBeGreaterThanOrEqual(6);
    for (const { selector, body, media } of rules) {
      expect(selector, selector).not.toMatch(/\.[a-zA-Z_]/u);
      expect(body, selector).toMatch(
        /^(?:--dsh-row-surface:\s*color-mix\(|--dsh-group-avatar-ring:\s*var\(--dsw-alias-border-l2\);?$)/u,
      );
      expect(body, selector).not.toContain("!important");
      if (selector.includes(":hover")) {
        expect(media, selector).toBe("@media (hover: hover)");
      }
    }
  });
});
