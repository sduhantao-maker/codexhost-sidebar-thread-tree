/**
 * Remembered Role portraits of group chat seats for codexhost Web's sidebar.
 *
 * A seat is `(roomId, memberId)` and outlives the Thread that holds it. Whenever codexhost's own row
 * of a seat's Thread shows a Role portrait, this records the portrait's image address and ring
 * color as structured data (never HTML) in browser local storage, per seat. A row the extension
 * draws for a seat whose Thread has no row on the page (a seat lifted beside a folded delegator, an
 * absent member in Activity view) shows that portrait in place of the Agent icon, even after the seat
 * moved to a new Thread. A seat never seen with a portrait keeps the Agent icon.
 */
import {
  createGroupAvatarStore,
  isSafeAvatarSrc,
  type RememberedGroupAvatarItem,
} from "./group-avatars.js";
import { MOUNT_SELECTOR } from "./mirror.js";
import { seatKeyOf } from "./seat-history.js";

/** Browser local storage key for remembered `roomId NUL memberId -> { items, seenAt }` portraits. */
export const SEAT_AVATARS_KEY = "codexhost.sidebar-thread-tree.web-seat-avatars.v1";

/** Maximum number of seat portraits kept in local storage (oldest evicted first). */
export const MAX_REMEMBERED_SEAT_AVATARS = 200;

/** The size of codexhost's Role avatar in a sidebar row. */
export const SEAT_PORTRAIT_PX = 22;

/** The attribute that marks a portrait the extension drew (web.css gives it Web's avatar look). */
export const SEAT_PORTRAIT_ATTRIBUTE = "data-cxh-seat-portrait";

export interface SeatAvatarStore {
  /** The portrait remembered for a seat, or null when none was ever observed. */
  get(roomId: string, memberId: string): RememberedGroupAvatarItem | null;
  /** Records observed `seatAvatarKey -> portrait` pairs at `seenAt` and persists on change. */
  record(observed: ReadonlyMap<string, RememberedGroupAvatarItem>, seenAt: number): boolean;
  /** Reloads records from storage (for example after another tab updates it). */
  reload(): boolean;
}

/** What a seat's portrait is remembered under. */
export const seatAvatarKey = seatKeyOf;

export function createSeatAvatarStore(storage: Storage | null): SeatAvatarStore {
  const store = createGroupAvatarStore(
    storage,
    MAX_REMEMBERED_SEAT_AVATARS,
    undefined,
    SEAT_AVATARS_KEY,
  );
  return {
    get: (roomId, memberId) => store.get(seatAvatarKey(roomId, memberId))?.[0] ?? null,
    record: (observed, seenAt) =>
      store.record(new Map([...observed].map(([key, item]) => [key, [item]])), seenAt),
    reload: () => store.reload(),
  };
}

/**
 * The Role portrait of a native row, or null when the row shows none (an Agent icon, or an image
 * address the store would refuse). Only the image address and the ring color are read.
 */
export function extractSeatAvatar(row: Element): RememberedGroupAvatarItem | null {
  const role = [...row.querySelectorAll<HTMLElement>("[data-role-avatar]")].find(
    (element) => !element.closest(MOUNT_SELECTOR),
  );
  if (!role) return null;
  // RoleAvatar shows its Harness icon, not the portrait, when the portrait cannot load.
  const image = [...role.children].find(
    (child) => child.tagName.toLowerCase() === "img" && !child.hasAttribute("data-native-codex-icon"),
  );
  const src = image?.getAttribute("src")?.trim();
  if (!isSafeAvatarSrc(src)) return null;
  const ring = role.style.getPropertyValue("--role-avatar-ring").trim();
  return { kind: "role", src, ...(ring ? { accent: ring } : {}) };
}

/** A drawn Role portrait, built with DOM methods only, in the size of Web's own. */
export function seatPortraitElement(root: Document, item: RememberedGroupAvatarItem): HTMLElement {
  const portrait = root.createElement("span");
  portrait.setAttribute("data-role-avatar", "");
  portrait.setAttribute(SEAT_PORTRAIT_ATTRIBUTE, "");
  portrait.setAttribute("aria-hidden", "true");
  portrait.style.width = `${String(SEAT_PORTRAIT_PX)}px`;
  portrait.style.height = `${String(SEAT_PORTRAIT_PX)}px`;
  if (item.accent) portrait.style.setProperty("--role-avatar-ring", item.accent);
  const image = root.createElement("img");
  image.setAttribute("src", item.src ?? "");
  image.width = SEAT_PORTRAIT_PX;
  image.height = SEAT_PORTRAIT_PX;
  image.alt = "";
  image.draggable = false;
  portrait.append(image);
  return portrait;
}
