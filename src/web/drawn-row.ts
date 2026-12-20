import type { WebExtensionApi } from "@codexhost/shared-contracts";
import type { HandoffThreadInfo } from "../handoff.js";
import type { RememberedGroupAvatarItem } from "./group-avatars.js";
import { MIRROR_KEY_ATTRIBUTE, MOUNT_SELECTOR, mirrorOf } from "./mirror.js";
import { seatPortraitElement } from "./seat-avatars.js";

/**
 * Shared drawing and indent alignment for Threads that codexhost Web shows nowhere in the sidebar,
 * used by both handoff groups (`handoff-web.ts`) and orphan former-seat drawers (`group-web.ts`).
 */

const BRANCH_SELECTOR = "[data-thread-branch]";
const ROW_SELECTOR = "[data-row-key]";
const ICON_SELECTOR = "[data-harness-id]";
const TITLE_SELECTOR = "[data-session-title]";
const SUMMARY_SELECTOR = "[data-thread-summary]";
const IDENTITY_SLOT_SELECTOR = '[data-slot="sidebar.session.row.identity"]';
const LEADING_SLOT_SELECTOR = '[data-slot="sidebar.session.row.leading"]';
const TITLE_PREFIX_SLOT_SELECTOR = '[data-slot="sidebar.session.row.titlePrefix"]';
const NON_PLAIN_ROW_SELECTOR = "[data-group-prefix], [data-role-badge], [data-role-avatar]";
const GROUP_ROOM_ATTRIBUTE = "data-group-room-id";
const ROW_ACTIONS_SELECTOR = "[data-row-actions]";
const PINNED_ROW_ATTRIBUTE = "data-thread-pinned";
const DRAWN_TIME_ATTRIBUTE = "data-cxh-time";
const THREAD_INDENT_PROPERTY = "--dsh-thread-indent";
const GUIDE_INDENT_PROPERTY = "--dsh-thread-guide-indent";
const GUIDE_SELECTOR = '[role="group"][data-thread-guide]';
const ICON_PX = 14;
const SVG_NS = "http://www.w3.org/2000/svg";

/** Marks a former-seat placeholder row whose Thread is absent from both the sidebar and `watchTree`. */
export const PLACEHOLDER_ROW_ATTRIBUTE = "data-cxh-placeholder";
/** Marks the generic session icon rendered on a placeholder row. */
export const PLACEHOLDER_ICON_ATTRIBUTE = "data-cxh-placeholder-icon";

/** Localized label for a former-seat placeholder row when no title is available yet. */
export function placeholderTitle(chinese: boolean): string {
  return chinese ? "一个旧会话（暂时拿不到标题）" : "An earlier session (title not available yet)";
}

/** Generic 14px chat-bubble icon used when a former seat has no harness identity yet. */
function genericSessionIcon(root: Document): HTMLElement {
  const host = root.createElement("span");
  host.setAttribute(PLACEHOLDER_ICON_ATTRIBUTE, "");
  host.setAttribute("data-cxh-icon", "");
  host.setAttribute("aria-hidden", "true");
  const svg = root.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(ICON_PX));
  svg.setAttribute("height", String(ICON_PX));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const bubble = root.createElementNS(SVG_NS, "path");
  bubble.setAttribute(
    "d",
    "M3 4.5A2.25 2.25 0 0 1 5.25 2.25h5.5A2.25 2.25 0 0 1 13 4.5v4.25A2.25 2.25 0 0 1 10.75 11H6.6L3.6 13.4c-.36.28-.85.03-.85-.42V4.5Z",
  );
  svg.append(bubble);
  host.append(svg);
  return host;
}

/** Web's own relative time: "刚刚", "5分钟", "3小时"… or "now", "5min", "3h"… */
export function webTimeLabel(at: number, now: number, chinese: boolean): string {
  const MIN = 60_000;
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const diff = Math.max(0, now - at);
  const unit = (n: number, zh: string, en: string) =>
    chinese ? `${String(n)}${zh}` : `${String(n)}${en}`;
  if (diff < MIN) return chinese ? "刚刚" : "now";
  if (diff < HOUR) return unit(Math.floor(diff / MIN), "分钟", "min");
  if (diff < DAY) return unit(Math.floor(diff / HOUR), "小时", "h");
  if (diff < 30 * DAY) return unit(Math.floor(diff / DAY), "天", "d");
  if (diff < 365 * DAY) return unit(Math.floor(diff / (30 * DAY)), "个月", "mo");
  return unit(Math.floor(diff / (365 * DAY)), "年", "y");
}

function sampledIcon(root: Document, agent: string | undefined): Element | null {
  if (!agent) return null;
  for (const icon of root.querySelectorAll(ICON_SELECTOR)) {
    if (icon.getAttribute("data-harness-id") === agent && !icon.closest(MOUNT_SELECTOR))
      return icon;
  }
  return null;
}

function isCleanTemplate(row: HTMLElement): boolean {
  return (
    row.querySelector(ICON_SELECTOR) !== null &&
    !row.hasAttribute(GROUP_ROOM_ATTRIBUTE) &&
    row.querySelector(NON_PLAIN_ROW_SELECTOR) === null
  );
}

/**
 * A plain top-level row of Web's to copy the look of a row from: neither open nor a parent,
 * preferring an unpinned clean row, then a pinned clean row, then any other unselected
 * unexpanded row, and finally any row as a fallback.
 */
function templateRow(root: Document): HTMLElement | null {
  let pinned: HTMLElement | null = null;
  let other: HTMLElement | null = null;
  let fallbackClean: HTMLElement | null = null;
  let fallback: HTMLElement | null = null;
  for (const row of root.querySelectorAll<HTMLElement>(
    `${ROW_SELECTOR}[data-thread-depth="0"]`,
  )) {
    if (row.closest(MOUNT_SELECTOR) || !row.closest(BRANCH_SELECTOR)) continue;
    const clean = isCleanTemplate(row);
    if (clean) fallbackClean ??= row;
    fallback ??= row;
    if (row.getAttribute("aria-selected") === "true" || row.hasAttribute("aria-expanded")) continue;
    if (clean) {
      if (row.getAttribute(PINNED_ROW_ATTRIBUTE) !== "true") return row;
      pinned ??= row;
    } else {
      other ??= row;
    }
  }
  return pinned ?? other ?? fallbackClean ?? fallback;
}

/** Minimal Web-like row used when the sidebar currently lists zero `[data-thread-branch]` rows. */
function synthesizeTemplateBranch(root: Document): { branch: HTMLElement; row: HTMLElement } {
  const branch = root.createElement("div");
  branch.setAttribute("data-thread-branch", "");
  const row = root.createElement("div");
  row.className = "cxh-drawn-row";
  row.setAttribute("role", "treeitem");
  row.setAttribute("tabindex", "-1");
  row.setAttribute("data-row-key", "handoff:template");
  row.setAttribute("data-thread-depth", "0");
  row.setAttribute("aria-selected", "false");
  const main = root.createElement("div");
  main.className = "cxh-drawn-main";
  const identity = root.createElement("span");
  identity.className = "cxh-drawn-identity";
  identity.setAttribute("data-slot", "sidebar.session.row.identity");
  const title = root.createElement("span");
  title.setAttribute("data-session-title", "true");
  title.className = "cxh-drawn-title";
  const titleText = root.createElement("span");
  titleText.className = "titleText";
  title.append(titleText);
  const trailing = root.createElement("span");
  trailing.className = "cxh-drawn-trailing";
  const time = root.createElement("span");
  time.setAttribute(DRAWN_TIME_ATTRIBUTE, "");
  trailing.append(time);
  main.append(identity, title, trailing);
  row.append(main);
  branch.append(row);
  return { branch, row };
}

/**
 * A row for a Thread Web shows nowhere in the sidebar, in the look of Web's rows. A `portrait`, the
 * Role portrait remembered for the seat the Thread holds, takes the Agent icon's place.
 */
export function drawThreadBranch(
  root: Document,
  api: WebExtensionApi,
  nowMs: number,
  chinese: boolean,
  threadId: string,
  info: HandoffThreadInfo,
  options?: { readonly placeholder?: boolean; readonly portrait?: RememberedGroupAvatarItem | null },
): HTMLElement | null {
  const placeholder = options?.placeholder === true;
  const template = templateRow(root);
  const templateBranch = template?.closest<HTMLElement>(BRANCH_SELECTOR);
  let branch: HTMLElement;
  if (template && templateBranch) {
    branch = templateBranch.cloneNode(false) as HTMLElement;
    let holder: HTMLElement = branch;
    const chain: HTMLElement[] = [];
    for (
      let node = template.parentElement;
      node && node !== templateBranch;
      node = node.parentElement
    )
      chain.unshift(node);
    for (const wrapper of chain) {
      const copy = wrapper.cloneNode(false) as HTMLElement;
      holder.append(copy);
      holder = copy;
    }
    holder.append(template.cloneNode(true));
  } else {
    branch = synthesizeTemplateBranch(root).branch;
  }
  for (const element of [branch, ...branch.querySelectorAll("*")]) {
    for (const name of [...element.getAttributeNames()]) {
      if (name.startsWith("data-cxh-") || name === GROUP_ROOM_ATTRIBUTE) {
        element.removeAttribute(name);
      }
    }
  }
  const mirror = mirrorOf(branch);
  const row = mirror.querySelector<HTMLElement>(`[${MIRROR_KEY_ATTRIBUTE}]`);
  if (!row) return null;
  mirror.setAttribute("data-thread-branch", threadId);
  row.setAttribute(MIRROR_KEY_ATTRIBUTE, `handoff:${threadId}`);
  row.setAttribute("aria-selected", "false");
  row.removeAttribute("aria-current");
  row.removeAttribute("aria-expanded");
  if (placeholder) {
    row.setAttribute(PLACEHOLDER_ROW_ATTRIBUTE, "");
    row.setAttribute("tabindex", "0");
  }
  for (const element of row.querySelectorAll(SUMMARY_SELECTOR)) element.remove();
  for (const element of row.querySelectorAll(LEADING_SLOT_SELECTOR)) element.replaceChildren();
  for (const element of row.querySelectorAll(TITLE_PREFIX_SLOT_SELECTOR))
    element.replaceChildren();
  for (const element of mirror.querySelectorAll(NON_PLAIN_ROW_SELECTOR))
    if (element !== row) element.remove();
  const icon = row.querySelector(ICON_SELECTOR);
  if (placeholder) {
    const generic = genericSessionIcon(root);
    if (icon) {
      icon.replaceWith(generic);
    } else {
      const identity = row.querySelector(IDENTITY_SLOT_SELECTOR);
      if (identity) identity.replaceChildren(generic);
    }
  } else {
    const agent = info.agent ?? "codex";
    const sample = sampledIcon(root, agent);
    let describedHarness: { name: string; icon?: string } | undefined;
    const describeAgent = () => (describedHarness ??= api.harnesses?.describe(agent));
    const fillFallbackIcon = (target: Element): void => {
      const described = describeAgent();
      const name = described?.name ?? agent;
      target.setAttribute("data-harness-id", agent);
      target.setAttribute("role", "img");
      target.setAttribute("aria-label", name);
      target.setAttribute("title", name);
      const image = root.createElement("img");
      image.src =
        described?.icon ??
        new URL(`harness-icons/${encodeURIComponent(agent)}`, root.baseURI).href;
      image.width = ICON_PX;
      image.height = ICON_PX;
      image.alt = "";
      image.draggable = false;
      target.replaceChildren(image);
    };
    if (icon) {
      if (sample) icon.replaceWith(sample.cloneNode(true));
      else fillFallbackIcon(icon);
    } else {
      const identity = row.querySelector(IDENTITY_SLOT_SELECTOR);
      if (identity) {
        if (sample) identity.replaceChildren(sample.cloneNode(true));
        else {
          const badge = root.createElement("span");
          badge.style.display = "inline-flex";
          badge.style.alignItems = "center";
          badge.style.justifyContent = "center";
          badge.style.width = `${String(ICON_PX)}px`;
          badge.style.height = `${String(ICON_PX)}px`;
          badge.style.flexShrink = "0";
          badge.style.color = "inherit";
          fillFallbackIcon(badge);
          identity.replaceChildren(badge);
        }
      }
    }
    const agentIcon = options?.portrait ? row.querySelector(ICON_SELECTOR) : null;
    if (options?.portrait && agentIcon) {
      const portrait = seatPortraitElement(root, options.portrait);
      // A portrait that cannot load gives way to the Agent icon, as Web's own does.
      portrait
        .querySelector("img")
        ?.addEventListener("error", () => portrait.replaceWith(agentIcon), { once: true });
      agentIcon.replaceWith(portrait);
    }
  }
  const title = row.querySelector<HTMLElement>(TITLE_SELECTOR);
  const titleText = title?.firstElementChild ?? title;
  if (titleText) {
    if (placeholder) {
      titleText.textContent = placeholderTitle(chinese);
    } else {
      const agent = info.agent ?? "codex";
      const fallbackTitle =
        info.title ?? api.harnesses?.describe(agent)?.name ?? (agent === "codex" ? "Codex" : agent);
      titleText.textContent = fallbackTitle;
    }
  }
  const actions = row.querySelector(ROW_ACTIONS_SELECTOR);
  const lead = actions?.parentElement?.firstElementChild;
  let time = lead && lead !== actions ? lead : null;
  if (!time) {
    const trailing = title?.nextElementSibling;
    time = trailing?.firstElementChild ?? null;
    if (trailing && time)
      for (const sibling of [...trailing.children]) if (sibling !== time) sibling.remove();
  }
  for (const element of row.querySelectorAll(ROW_ACTIONS_SELECTOR)) element.remove();
  if (time) {
    if (placeholder) {
      time.textContent = "";
      time.remove();
    } else {
      time.removeAttribute("data-session-status");
      time.setAttribute(DRAWN_TIME_ATTRIBUTE, "");
      time.textContent =
        info.updatedAt === undefined ? "" : webTimeLabel(info.updatedAt, nowMs, chinese);
    }
  }
  row.removeAttribute(PINNED_ROW_ATTRIBUTE);
  row.removeAttribute("data-thread-sortable");
  row.setAttribute("draggable", "false");
  return mirror;
}

function parsePx(value: string): number | null {
  const match = /^(-?\d+(?:\.\d+)?)px$/u.exec(value.trim());
  return match ? Number(match[1]) : null;
}

/**
 * Aligns a mirrored or drawn branch's own `--dsh-thread-indent` to `targetIndent` (shifting any
 * nested descendant rows and child guide containers by the same delta) so cross-level former seats
 * align with their seat host. The delta comes from the branch's own row, so aligning again is a no-op.
 */
export function alignBranchThreadIndent(branch: HTMLElement, targetIndent: string | null): void {
  if (!targetIndent) return;
  const targetPx = parsePx(targetIndent);
  if (targetPx === null) return;
  const rows = [...branch.querySelectorAll<HTMLElement>(`[${MIRROR_KEY_ATTRIBUTE}]`)];
  const ownRow = rows[0];
  if (!ownRow) return;
  const ownRaw = ownRow.style.getPropertyValue(THREAD_INDENT_PROPERTY).trim();
  const ownPx = ownRaw ? parsePx(ownRaw) : 0;
  if (ownPx === null || ownPx === targetPx) return;
  const delta = targetPx - ownPx;
  for (const row of rows) {
    const currentRaw = row.style.getPropertyValue(THREAD_INDENT_PROPERTY).trim();
    const currentPx = currentRaw ? parsePx(currentRaw) : ownPx;
    if (currentPx === null) continue;
    row.style.setProperty(THREAD_INDENT_PROPERTY, `${String(Math.max(0, currentPx + delta))}px`);
  }
  // Web draws each child guide from its container's own indent, so move those with the rows.
  // codexhost 0.48.1 and 0.49.1 always write it inline; a container without one is left alone.
  for (const guide of branch.querySelectorAll<HTMLElement>(GUIDE_SELECTOR)) {
    const currentPx = parsePx(guide.style.getPropertyValue(GUIDE_INDENT_PROPERTY));
    if (currentPx === null) continue;
    guide.style.setProperty(GUIDE_INDENT_PROPERTY, `${String(Math.max(0, currentPx + delta))}px`);
  }
}
