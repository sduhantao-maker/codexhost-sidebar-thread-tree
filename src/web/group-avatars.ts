/**
 * Remembered group chat avatar stacks for codexhost Web's sidebar.
 *
 * When codexhost renders a native group row (`recent-group:`, `group:`, `pinned-group:`), this
 * records each item in its avatar stack as structured data (never HTML) in browser local storage.
 * When the extension draws a group row on its own (Activity view, or folders/sections while all
 * native group lists are collapsed), it reconstructs the group's own avatars from this store via
 * DOM methods and falls back to member rows if no record exists or an image fails to load.
 */
import { MOUNT_SELECTOR } from "./mirror.js";

/** Browser local storage key for remembered `roomId -> { items, seenAt }` group avatar stacks. */
export const GROUP_AVATARS_KEY = "codexhost.sidebar-thread-tree.web-group-avatars.v1";

/** Maximum number of group avatar records kept in local storage (oldest evicted first). */
export const MAX_REMEMBERED_GROUP_AVATARS = 50;

/** Minimum age before refreshing an unchanged group's `seenAt` timestamp (1 day). */
export const AVATAR_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

const MAX_ITEMS_PER_GROUP = 6;
const MAX_SRC_LENGTH = 2048;
const MAX_ACCENT_LENGTH = 64;
const MAX_VECTOR_PATHS = 32;
const MAX_PATH_D_LENGTH = 4096;

const ROLE_AVATAR_SELECTOR = "[data-role-avatar]";
const SAFE_ACCENT_PATTERN = /^[#A-Za-z0-9(),.% /+-]+$/u;
const SAFE_VIEWBOX_PATTERN = /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/u;
const SAFE_PATH_D_PATTERN = /^[A-Za-z0-9.,+\-\s]+$/u;
const SCHEME_PREFIX_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/u;
const DATA_IMAGE_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|svg\+xml)[;,]/iu;

export type RememberedAvatarKind = "role" | "harness";

export interface RememberedVectorPath {
  readonly d: string;
  readonly fill?: string;
  readonly fillRule?: "nonzero" | "evenodd";
}

export interface RememberedVectorIcon {
  readonly viewBox: string;
  readonly fill?: string;
  readonly paths: readonly RememberedVectorPath[];
}

export interface RememberedGroupAvatarItem {
  readonly kind: RememberedAvatarKind;
  readonly src?: string;
  readonly accent?: string;
  readonly vector?: RememberedVectorIcon;
}

export interface RememberedGroupAvatarRecord {
  readonly items: readonly RememberedGroupAvatarItem[];
  readonly seenAt: number;
}

export interface GroupAvatarStore {
  /** Remembered avatar items for `roomId`, or null when never observed. */
  get(roomId: string): readonly RememberedGroupAvatarItem[] | null;
  /** Records observed `roomId -> items` at `seenAt` (ms since epoch) and persists on change. */
  record(observed: ReadonlyMap<string, readonly RememberedGroupAvatarItem[]>, seenAt: number): boolean;
  /** Reloads records from storage (for example after another tab updates it). */
  reload(): boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates an image URL for avatar reconstruction, blocking unsafe schemes and markup. */
export function isSafeAvatarSrc(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_SRC_LENGTH) return false;
  if (/[\u0000-\u001f\u007f<>]/u.test(trimmed)) return false;
  if (trimmed.startsWith("//")) return false;
  const scheme = SCHEME_PREFIX_PATTERN.exec(trimmed);
  if (!scheme) return true;
  const protocol = (scheme[1] ?? "").toLowerCase();
  if (protocol === "http" || protocol === "https") return true;
  if (protocol === "data") return DATA_IMAGE_PATTERN.test(trimmed);
  return false;
}

function sanitizeAccent(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ACCENT_LENGTH) return undefined;
  if (!SAFE_ACCENT_PATTERN.test(trimmed)) return undefined;
  if (/url\s*\(/iu.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeVectorIcon(value: unknown): RememberedVectorIcon | undefined {
  if (!isPlainRecord(value)) return undefined;
  const viewBox = typeof value.viewBox === "string" ? value.viewBox.trim().replace(/\s+/gu, " ") : "";
  if (!SAFE_VIEWBOX_PATTERN.test(viewBox)) return undefined;
  if (!Array.isArray(value.paths) || value.paths.length === 0 || value.paths.length > MAX_VECTOR_PATHS)
    return undefined;
  const paths: RememberedVectorPath[] = [];
  for (const rawPath of value.paths) {
    if (!isPlainRecord(rawPath) || typeof rawPath.d !== "string") return undefined;
    const d = rawPath.d.trim();
    if (!d || d.length > MAX_PATH_D_LENGTH || !SAFE_PATH_D_PATTERN.test(d)) return undefined;
    const fill = sanitizeAccent(rawPath.fill);
    const fillRule =
      rawPath.fillRule === "nonzero" || rawPath.fillRule === "evenodd"
        ? rawPath.fillRule
        : undefined;
    paths.push({
      d,
      ...(fill !== undefined ? { fill } : {}),
      ...(fillRule !== undefined ? { fillRule } : {}),
    });
  }
  const fill = sanitizeAccent(value.fill);
  return {
    viewBox,
    ...(fill !== undefined ? { fill } : {}),
    paths,
  };
}

function sanitizeAvatarItem(value: unknown): RememberedGroupAvatarItem | null {
  if (!isPlainRecord(value)) return null;
  if (value.kind !== "role" && value.kind !== "harness") return null;
  const accent = sanitizeAccent(value.accent);
  const src = isSafeAvatarSrc(value.src) ? value.src.trim() : undefined;
  if (value.kind === "role") {
    if (src === undefined) return null;
    return {
      kind: "role",
      src,
      ...(accent !== undefined ? { accent } : {}),
    };
  }
  if (src !== undefined) {
    return {
      kind: "harness",
      src,
      ...(accent !== undefined ? { accent } : {}),
    };
  }
  const vector = sanitizeVectorIcon(value.vector);
  if (vector !== undefined) {
    return {
      kind: "harness",
      ...(accent !== undefined ? { accent } : {}),
      vector,
    };
  }
  return null;
}

function sanitizeItems(value: unknown): RememberedGroupAvatarItem[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: RememberedGroupAvatarItem[] = [];
  for (const entry of value.slice(0, MAX_ITEMS_PER_GROUP)) {
    const clean = sanitizeAvatarItem(entry);
    if (!clean) return null;
    out.push(clean);
  }
  return out.length > 0 ? out : null;
}

/** Stable serialization of a remembered avatar stack for equality and fallback tracking. */
export function groupAvatarsSignature(items: readonly RememberedGroupAvatarItem[]): string {
  return JSON.stringify(items);
}

function sameAvatarMapping(
  left: ReadonlyMap<string, RememberedGroupAvatarRecord>,
  right: ReadonlyMap<string, RememberedGroupAvatarRecord>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [roomId, record] of left) {
    const other = right.get(roomId);
    if (!other || groupAvatarsSignature(record.items) !== groupAvatarsSignature(other.items))
      return false;
  }
  return true;
}

function loadAvatars(storage: Storage | null, max: number): Map<string, RememberedGroupAvatarRecord> {
  const loaded: Array<[string, RememberedGroupAvatarRecord]> = [];
  try {
    const raw = storage?.getItem(GROUP_AVATARS_KEY);
    if (!raw) return new Map();
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return new Map();
    for (const [rawRoomId, value] of Object.entries(parsed)) {
      const roomId = rawRoomId.trim();
      if (!roomId || !isPlainRecord(value)) continue;
      const items = sanitizeItems(value.items);
      const seenAt = value.seenAt;
      if (!items || typeof seenAt !== "number" || !Number.isFinite(seenAt) || seenAt < 0) continue;
      loaded.push([roomId, { items, seenAt }]);
    }
  } catch {
    return new Map();
  }
  loaded.sort((left, right) => left[1].seenAt - right[1].seenAt);
  return new Map(loaded.slice(-max));
}

function saveAvatars(
  storage: Storage | null,
  entries: ReadonlyMap<string, RememberedGroupAvatarRecord>,
): void {
  if (!storage) return;
  try {
    const out: Record<string, RememberedGroupAvatarRecord> = Object.create(null) as Record<
      string,
      RememberedGroupAvatarRecord
    >;
    for (const [roomId, record] of entries) out[roomId] = record;
    storage.setItem(GROUP_AVATARS_KEY, JSON.stringify(out));
  } catch {
    // Quota or blocked storage skips persistence silently without affecting other features.
  }
}

export function createGroupAvatarStore(
  storage: Storage | null,
  max: number = MAX_REMEMBERED_GROUP_AVATARS,
  refreshIntervalMs: number = AVATAR_REFRESH_INTERVAL_MS,
): GroupAvatarStore {
  const limit = Math.max(1, Math.floor(max));
  const refreshAfter =
    Number.isFinite(refreshIntervalMs) && refreshIntervalMs > 0
      ? refreshIntervalMs
      : AVATAR_REFRESH_INTERVAL_MS;
  let entries = loadAvatars(storage, limit);

  return {
    get(roomId) {
      const key = roomId.trim();
      return key ? (entries.get(key)?.items ?? null) : null;
    },
    record(observed, seenAt) {
      if (observed.size === 0) return false;
      const at = Number.isFinite(seenAt) && seenAt >= 0 ? seenAt : 0;
      let dirty = false;
      let mappingChanged = false;
      for (const [rawRoomId, rawItems] of observed) {
        const roomId = rawRoomId.trim();
        const items = sanitizeItems(rawItems);
        if (!roomId || !items) continue;
        const current = entries.get(roomId);
        const same =
          current !== undefined &&
          groupAvatarsSignature(current.items) === groupAvatarsSignature(items);
        if (same && at - current.seenAt < refreshAfter) continue;
        // Re-insert so Map iteration order matches recency when timestamps tie.
        entries.delete(roomId);
        entries.set(roomId, { items, seenAt: at });
        dirty = true;
        if (!same) mappingChanged = true;
      }
      if (!dirty) return false;
      if (entries.size > limit) {
        const ordered = [...entries.entries()].sort((left, right) => left[1].seenAt - right[1].seenAt);
        const excess = entries.size - limit;
        for (let index = 0; index < excess; index += 1) {
          const evicted = ordered[index];
          if (evicted) entries.delete(evicted[0]);
        }
      }
      saveAvatars(storage, entries);
      return mappingChanged;
    },
    reload() {
      const next = loadAvatars(storage, limit);
      const changed = !sameAvatarMapping(entries, next);
      entries = next;
      return changed;
    },
  };
}

function extractVectorFromSvg(svg: Element): RememberedVectorIcon | undefined {
  const viewBox = svg.getAttribute("viewBox")?.trim().replace(/\s+/gu, " ") ?? "";
  if (!SAFE_VIEWBOX_PATTERN.test(viewBox)) return undefined;
  const pathEls = [...svg.querySelectorAll("path")];
  if (pathEls.length === 0 || pathEls.length > MAX_VECTOR_PATHS) return undefined;
  const paths: RememberedVectorPath[] = [];
  for (const pathEl of pathEls) {
    const d = pathEl.getAttribute("d")?.trim() ?? "";
    if (!d || d.length > MAX_PATH_D_LENGTH || !SAFE_PATH_D_PATTERN.test(d)) return undefined;
    const fill = sanitizeAccent(pathEl.getAttribute("fill"));
    const rawRule = pathEl.getAttribute("fill-rule")?.trim();
    const fillRule = rawRule === "nonzero" || rawRule === "evenodd" ? rawRule : undefined;
    paths.push({
      d,
      ...(fill !== undefined ? { fill } : {}),
      ...(fillRule !== undefined ? { fillRule } : {}),
    });
  }
  const svgStyle = (svg as { style?: { fill?: unknown } }).style;
  const styleFill = typeof svgStyle?.fill === "string" ? sanitizeAccent(svgStyle.fill) : undefined;
  const fill = styleFill ?? sanitizeAccent(svg.getAttribute("fill"));
  return {
    viewBox,
    ...(fill !== undefined ? { fill } : {}),
    paths,
  };
}

function accentOfItem(itemEl: Element, roleEl: Element | null): string | undefined {
  const readProp = (el: Element | null, prop: string): string | undefined => {
    const style = (el as { style?: { getPropertyValue?: (name: string) => string } } | null)?.style;
    if (!style || typeof style.getPropertyValue !== "function") return undefined;
    return sanitizeAccent(style.getPropertyValue(prop));
  };
  const direct = readProp(itemEl, "--group-accent");
  if (direct) return direct;
  const ring = readProp(roleEl, "--role-avatar-ring");
  if (ring) return ring;
  for (const child of itemEl.children) {
    if (child.matches(MOUNT_SELECTOR)) continue;
    const nested = readProp(child, "--group-accent") ?? readProp(child, "--role-avatar-ring");
    if (nested) return nested;
  }
  return undefined;
}

/**
 * Extracts structured avatar items from a native codexhost group row's avatar slot, preserving
 * exact count, order, kind (Role portrait vs Harness icon), image URL / vector primitives, and
 * `--group-accent`. Returns an empty array for empty placeholder stacks or unreadable markup.
 */
export function extractGroupAvatars(avatarsSlot: Element): RememberedGroupAvatarItem[] {
  const stack = [...avatarsSlot.children].find(
    (child) => !child.matches(MOUNT_SELECTOR) && child.getAttribute("aria-hidden") === "true",
  );
  if (!stack) return [];
  const itemEls = [...stack.children].filter(
    (child) => !child.matches(MOUNT_SELECTOR) && child.tagName.toLowerCase() !== "svg",
  );
  if (itemEls.length === 0) return [];
  const items: RememberedGroupAvatarItem[] = [];
  for (const itemEl of itemEls.slice(0, MAX_ITEMS_PER_GROUP)) {
    const roleEl =
      [...itemEl.querySelectorAll(ROLE_AVATAR_SELECTOR)].find(
        (el) => !el.closest(MOUNT_SELECTOR),
      ) ?? null;
    const accent = accentOfItem(itemEl, roleEl);
    if (roleEl) {
      const directImg = [...roleEl.children].find(
        (child) => child.tagName.toLowerCase() === "img",
      );
      const directSrc = directImg?.getAttribute("src")?.trim();
      if (isSafeAvatarSrc(directSrc)) {
        items.push({
          kind: "role",
          src: directSrc,
          ...(accent !== undefined ? { accent } : {}),
        });
        continue;
      }
      // RoleAvatar fell back to its inner harness icon (or nested image/vector).
      const fallbackImg = [...roleEl.querySelectorAll("img")].find(
        (el) => !el.closest(MOUNT_SELECTOR),
      );
      const fallbackSrc = fallbackImg?.getAttribute("src")?.trim();
      if (isSafeAvatarSrc(fallbackSrc)) {
        items.push({
          kind: "harness",
          src: fallbackSrc,
          ...(accent !== undefined ? { accent } : {}),
        });
        continue;
      }
      const fallbackSvg = [...roleEl.querySelectorAll("svg")].find(
        (el) => !el.closest(MOUNT_SELECTOR),
      );
      const vector = fallbackSvg ? extractVectorFromSvg(fallbackSvg) : undefined;
      if (vector) {
        items.push({
          kind: "harness",
          ...(accent !== undefined ? { accent } : {}),
          vector,
        });
      }
      continue;
    }

    const harnessImg = [...itemEl.querySelectorAll("img")].find(
      (el) => !el.closest(MOUNT_SELECTOR),
    );
    const harnessSrc = harnessImg?.getAttribute("src")?.trim();
    if (isSafeAvatarSrc(harnessSrc)) {
      items.push({
        kind: "harness",
        src: harnessSrc,
        ...(accent !== undefined ? { accent } : {}),
      });
      continue;
    }
    const harnessSvg = [...itemEl.querySelectorAll("svg")].find(
      (el) => !el.closest(MOUNT_SELECTOR),
    );
    const vector = harnessSvg ? extractVectorFromSvg(harnessSvg) : undefined;
    if (vector) {
      items.push({
        kind: "harness",
        ...(accent !== undefined ? { accent } : {}),
        vector,
      });
    }
  }
  return items;
}
