import { MOUNT_SELECTOR, type View } from "./mirror.js";

/** Set on a seat badge that adds no gap of its own before the title (web.css). */
export const SEAT_BADGE_FLUSH_ATTRIBUTE = "data-cxh-flush";

/**
 * Set on a seat badge: how much more than the title's own gap after a badge (5px, web.css) codexhost's
 * Role labels leave before their titles (web.css makes it the badge's end margin).
 */
export const SEAT_BADGE_EXTRA_PROPERTY = "--cxh-seat-badge-extra";

/** The gap web.css gives the title after a seat badge. */
const TITLE_GAP_PX = 5;

/**
 * What the extension has read of codexhost's own Role labels. The gap stays once read, so that a
 * title does not move by a pixel each time the last label scrolls out of the sidebar or folds away.
 */
export interface SeatBadgeMemory {
  /** What a Role label of codexhost's leaves between itself and the title, in px; null before one was seen. */
  labelGap: number | null;
}

/**
 * What one of codexhost's own Role labels in the sidebar leaves between itself and the title, as the
 * layout says: 0.51 sets the label before the title with 6px after it; 0.50 sent it to the title's
 * trailing edge, and earlier versions gave the title a margin instead, so those leave none of their
 * own. Null when the sidebar shows no such label.
 */
function nativeLabelGap(badge: HTMLElement, view: View): number | null {
  const scope = badge.closest('[data-cx-region="sidebar"]') ?? badge.ownerDocument;
  for (const label of scope.querySelectorAll<HTMLElement>('[role="treeitem"] [data-role-badge]')) {
    if (label.closest(MOUNT_SELECTOR)) continue;
    const gap = Number.parseFloat(view.getComputedStyle(label).marginInlineEnd);
    if (Number.isFinite(gap)) return gap;
  }
  return null;
}

/**
 * A seat badge sits before the title and, where Web's title group stands right against the icon
 * (codexhost 0.49 and earlier), supplies the gap to the icon itself. Where the title group already
 * stands a margin away from it (0.50 gives it 8px), the badge adds none, so it keeps the distance
 * the title has. After the badge, the title stands as it does after codexhost's own Role label, once
 * the sidebar has shown one to read that from. Judged from the layout the badge is in, not from a
 * version.
 */
export function syncSeatBadgeInset(
  badge: HTMLElement,
  view: View,
  memory: SeatBadgeMemory = { labelGap: null },
): void {
  let group = badge.parentElement;
  while (group && view.getComputedStyle(group).display === "contents") group = group.parentElement;
  const style = group ? view.getComputedStyle(group) : null;
  const inset = style ? Number.parseFloat(style.marginInlineStart || style.marginLeft) : 0;
  const flush = Number.isFinite(inset) && inset > 0;
  if (badge.hasAttribute(SEAT_BADGE_FLUSH_ATTRIBUTE) !== flush)
    badge.toggleAttribute(SEAT_BADGE_FLUSH_ATTRIBUTE, flush);
  const seen = nativeLabelGap(badge, view);
  if (seen !== null) memory.labelGap = seen;
  const extra = Math.max(0, (memory.labelGap ?? 0) - TITLE_GAP_PX);
  const value = extra > 0 ? `${String(extra)}px` : "";
  if (badge.style.getPropertyValue(SEAT_BADGE_EXTRA_PROPERTY) === value) return;
  if (value) badge.style.setProperty(SEAT_BADGE_EXTRA_PROPERTY, value);
  else badge.style.removeProperty(SEAT_BADGE_EXTRA_PROPERTY);
}
