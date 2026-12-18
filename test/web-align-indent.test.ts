// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { alignBranchThreadIndent } from "../src/web/drawn-row.js";

const INDENT = "--dsh-thread-indent";
const GUIDE = "--dsh-thread-guide-indent";

/**
 * A copied branch as codexhost 0.48/0.49 renders an expanded parent: its row, a guide container
 * holding a child (itself expanded with one grandchild) and a "Show more" button.
 */
function copiedBranch(rootIndentPx: number): HTMLElement {
  const px = (depth: number) => `${String(rootIndentPx + depth * 24)}px`;
  const wrap = document.createElement("div");
  wrap.innerHTML = `<div class="branch" data-thread-branch="atlas">
    <span class="hoverCard"><div data-cxh-row-key="recent:atlas" style="${INDENT}: ${px(0)};"></div></span>
    <div role="group" data-thread-guide="" data-level="child" style="${GUIDE}: ${px(0)};">
      <div class="branch" data-thread-branch="birch">
        <span class="hoverCard"><div data-cxh-row-key="recent:birch" style="${INDENT}: ${px(1)};"></div></span>
        <div role="group" data-thread-guide="" data-level="grandchild" style="${GUIDE}: ${px(1)};">
          <div class="branch" data-thread-branch="cedar">
            <span class="hoverCard"><div data-cxh-row-key="recent:cedar" style="${INDENT}: ${px(2)};"></div></span>
          </div>
        </div>
      </div>
      <button type="button" data-cxh-row-key="recent:overflow-children:atlas" data-thread-children-more="atlas" style="${INDENT}: ${px(1)};">Show 2 more</button>
    </div>
  </div>`;
  const branch = wrap.firstElementChild as HTMLElement;
  document.body.append(branch);
  return branch;
}

function indentOf(branch: HTMLElement, key: string): string {
  const row = branch.querySelector<HTMLElement>(`[data-cxh-row-key="${key}"]`);
  return row?.style.getPropertyValue(INDENT) ?? "";
}

function guideOf(branch: HTMLElement, level: string): string {
  const group = branch.querySelector<HTMLElement>(`[role="group"][data-level="${level}"]`);
  return group?.style.getPropertyValue(GUIDE) ?? "";
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("alignBranchThreadIndent", () => {
  it("shifts the copy's guide containers by the same delta as its rows (0px -> 24px)", () => {
    const branch = copiedBranch(0);
    alignBranchThreadIndent(branch, "24px");
    expect(indentOf(branch, "recent:atlas")).toBe("24px");
    expect(indentOf(branch, "recent:birch")).toBe("48px");
    expect(indentOf(branch, "recent:cedar")).toBe("72px");
    expect(guideOf(branch, "child")).toBe("24px");
    expect(guideOf(branch, "grandchild")).toBe("48px");
  });

  it("shifts guide containers down with a negative delta, never below 0px", () => {
    const branch = copiedBranch(24);
    alignBranchThreadIndent(branch, "0px");
    expect(indentOf(branch, "recent:atlas")).toBe("0px");
    expect(guideOf(branch, "child")).toBe("0px");
    expect(guideOf(branch, "grandchild")).toBe("24px");

    const deeper = copiedBranch(0);
    deeper
      .querySelector<HTMLElement>('[data-level="child"]')
      ?.style.setProperty(GUIDE, "0px");
    deeper.querySelector<HTMLElement>('[data-cxh-row-key="recent:atlas"]')?.style.setProperty(INDENT, "48px");
    alignBranchThreadIndent(deeper, "0px");
    expect(guideOf(deeper, "child")).toBe("0px");
    expect(guideOf(deeper, "grandchild")).toBe("0px");
  });

  it("changes nothing when the target equals the copy's own indent", () => {
    const branch = copiedBranch(24);
    const before = branch.outerHTML;
    alignBranchThreadIndent(branch, "24px");
    expect(branch.outerHTML).toBe(before);
  });

  it("does not stack when the same copy is aligned twice", () => {
    const once = copiedBranch(0);
    alignBranchThreadIndent(once, "24px");
    const twice = copiedBranch(0);
    alignBranchThreadIndent(twice, "24px");
    alignBranchThreadIndent(twice, "24px");
    expect(twice.outerHTML).toBe(once.outerHTML);
    expect(guideOf(twice, "child")).toBe("24px");
    expect(guideOf(twice, "grandchild")).toBe("48px");
  });

  it("keeps the copy's Show more button at its child rows' indent", () => {
    const branch = copiedBranch(0);
    alignBranchThreadIndent(branch, "24px");
    expect(indentOf(branch, "recent:overflow-children:atlas")).toBe(indentOf(branch, "recent:birch"));
    expect(indentOf(branch, "recent:overflow-children:atlas")).toBe("48px");
  });

  it("leaves a guide container without an inline guide indent untouched", () => {
    const branch = copiedBranch(0);
    branch.querySelector<HTMLElement>('[data-level="grandchild"]')?.style.removeProperty(GUIDE);
    alignBranchThreadIndent(branch, "24px");
    expect(guideOf(branch, "child")).toBe("24px");
    expect(guideOf(branch, "grandchild")).toBe("");
  });
});
