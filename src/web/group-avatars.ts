/**
 * Remembered group chat avatars for codexhost Web's sidebar.
 *
 * When codexhost renders a native group row (`recent-group:`, `group:`, `pinned-group:`), this
 * records each item of its avatar as structured data (never HTML) in browser local storage, with the
 * look codexhost drew it in: the overlapping stack (every version), the mosaic of up to four tiles
 * (the default of 0.51) or a built-in preset picture (0.51 marks the look with
 * `data-group-avatar-mode`). When the extension draws a group row on its own (Activity view, or
 * folders/sections while all native group lists are collapsed), it reconstructs the group's own
 * avatar from this store via DOM methods, in the same look, and falls back to member rows if no
 * record exists or an image fails to load.
 */
import { MOUNT_SELECTOR } from "./mirror.js";

/** Browser local storage key for remembered `roomId -> { items, seenAt }` group avatar stacks. */
export const GROUP_AVATARS_KEY = "codexhost.sidebar-thread-tree.web-group-avatars.v1";

/** Maximum number of group avatar records kept in local storage (oldest evicted first). */
export const MAX_REMEMBERED_GROUP_AVATARS = 50;

/** Minimum age before refreshing an unchanged group's `seenAt` timestamp (1 day). */
export const AVATAR_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

const MAX_ITEMS_PER_GROUP = 6;
/** A mosaic shows at most four members (codexhost's `partitionGroupMosaicRows`). */
const MAX_MOSAIC_TILES = 4;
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

/** `preset` is the one picture of a built-in group avatar; a member's avatar is `role` or `harness`. */
export type RememberedAvatarKind = "role" | "harness" | "preset";

/** The look of a group's avatar: its overlapping stack, a mosaic of tiles, or one preset picture. */
export type RememberedGroupAvatarLayout = "stack" | "mosaic" | "preset";

/** A group's avatar as codexhost drew it: its look, and the items of that look in reading order. */
export interface RememberedGroupAvatars {
  readonly layout: RememberedGroupAvatarLayout;
  readonly items: readonly RememberedGroupAvatarItem[];
}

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
  /** Named when not the stack: a record without a look is a stack, as every earlier version saved. */
  readonly layout?: "mosaic" | "preset";
  readonly seenAt: number;
}

export interface GroupAvatarStore {
  /** Remembered avatar items for `roomId`, or null when never observed. */
  get(roomId: string): readonly RememberedGroupAvatarItem[] | null;
  /** Remembered avatar of `roomId` with the look it was drawn in, or null when never observed. */
  getAvatars(roomId: string): RememberedGroupAvatars | null;
  /**
   * Records observed `roomId -> avatar` at `seenAt` (ms since epoch) and persists on change. A bare
   * list of items is a stack.
   */
  record(
    observed: ReadonlyMap<string, readonly RememberedGroupAvatarItem[] | RememberedGroupAvatars>,
    seenAt: number,
  ): boolean;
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

function sanitizeAvatarItem(
  value: unknown,
  layout: RememberedGroupAvatarLayout,
): RememberedGroupAvatarItem | null {
  if (!isPlainRecord(value)) return null;
  const src = isSafeAvatarSrc(value.src) ? value.src.trim() : undefined;
  // A preset's one picture is no member's avatar, and a member's avatar is no preset picture.
  if (layout === "preset") return value.kind === "preset" && src !== undefined ? { kind: "preset", src } : null;
  if (value.kind !== "role" && value.kind !== "harness") return null;
  const accent = sanitizeAccent(value.accent);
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

/** The look a record names: none is a stack; one that is not known makes the record unreadable. */
function sanitizeLayout(value: unknown): RememberedGroupAvatarLayout | null {
  if (value === undefined || value === "stack") return "stack";
  return value === "mosaic" || value === "preset" ? value : null;
}

function sanitizeItems(
  value: unknown,
  layout: RememberedGroupAvatarLayout = "stack",
): RememberedGroupAvatarItem[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  // A preset is one picture, and a mosaic holds no more than four tiles.
  if (layout === "preset" && value.length !== 1) return null;
  const limit = layout === "mosaic" ? MAX_MOSAIC_TILES : MAX_ITEMS_PER_GROUP;
  const out: RememberedGroupAvatarItem[] = [];
  for (const entry of value.slice(0, limit)) {
    const clean = sanitizeAvatarItem(entry, layout);
    if (!clean) return null;
    out.push(clean);
  }
  return out.length > 0 ? out : null;
}

/**
 * The rows a mosaic puts its tiles in, as codexhost's `partitionGroupMosaicRows` does: one or two
 * tiles in a row, three as one over two, four as two over two.
 */
export function mosaicRows<T>(tiles: readonly T[]): T[][] {
  const [a, b, c, d] = tiles;
  if (a === undefined) return [];
  if (b === undefined) return [[a]];
  if (c === undefined) return [[a, b]];
  return d === undefined ? [[a], [b, c]] : [[a, b], [c, d]];
}

/** Stable serialization of a remembered avatar, its look included, for equality and fallback tracking. */
export function groupAvatarsSignature(avatars: RememberedGroupAvatars): string {
  return JSON.stringify([avatars.layout, avatars.items]);
}

function avatarsOfRecord(record: RememberedGroupAvatarRecord): RememberedGroupAvatars {
  return { layout: record.layout ?? "stack", items: record.items };
}

function isAvatarsWithLayout(
  value: readonly RememberedGroupAvatarItem[] | RememberedGroupAvatars,
): value is RememberedGroupAvatars {
  return !Array.isArray(value);
}

function sameAvatarMapping(
  left: ReadonlyMap<string, RememberedGroupAvatarRecord>,
  right: ReadonlyMap<string, RememberedGroupAvatarRecord>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [roomId, record] of left) {
    const other = right.get(roomId);
    if (
      !other ||
      groupAvatarsSignature(avatarsOfRecord(record)) !== groupAvatarsSignature(avatarsOfRecord(other))
    )
      return false;
  }
  return true;
}

function loadAvatars(
  storage: Storage | null,
  max: number,
  storageKey: string,
): Map<string, RememberedGroupAvatarRecord> {
  const loaded: Array<[string, RememberedGroupAvatarRecord]> = [];
  try {
    const raw = storage?.getItem(storageKey);
    if (!raw) return new Map();
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return new Map();
    for (const [rawRoomId, value] of Object.entries(parsed)) {
      const roomId = rawRoomId.trim();
      if (!roomId || !isPlainRecord(value)) continue;
      const layout = sanitizeLayout(value.layout);
      const items = layout === null ? null : sanitizeItems(value.items, layout);
      const seenAt = value.seenAt;
      if (!layout || !items || typeof seenAt !== "number" || !Number.isFinite(seenAt) || seenAt < 0)
        continue;
      loaded.push([roomId, { items, ...(layout !== "stack" ? { layout } : {}), seenAt }]);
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
  storageKey: string,
): void {
  if (!storage) return;
  try {
    const out: Record<string, RememberedGroupAvatarRecord> = Object.create(null) as Record<
      string,
      RememberedGroupAvatarRecord
    >;
    for (const [roomId, record] of entries) out[roomId] = record;
    storage.setItem(storageKey, JSON.stringify(out));
  } catch {
    // Quota or blocked storage skips persistence silently without affecting other features.
  }
}

/**
 * The store of remembered avatars. `storageKey` names the local storage entry; seat portraits
 * (seat-avatars.ts) keep their own entry in the same shape, every one a stack of a single item.
 */
export function createGroupAvatarStore(
  storage: Storage | null,
  max: number = MAX_REMEMBERED_GROUP_AVATARS,
  refreshIntervalMs: number = AVATAR_REFRESH_INTERVAL_MS,
  storageKey: string = GROUP_AVATARS_KEY,
): GroupAvatarStore {
  const limit = Math.max(1, Math.floor(max));
  const refreshAfter =
    Number.isFinite(refreshIntervalMs) && refreshIntervalMs > 0
      ? refreshIntervalMs
      : AVATAR_REFRESH_INTERVAL_MS;
  let entries = loadAvatars(storage, limit, storageKey);

  return {
    get(roomId) {
      const key = roomId.trim();
      return key ? (entries.get(key)?.items ?? null) : null;
    },
    getAvatars(roomId) {
      const key = roomId.trim();
      const record = key ? entries.get(key) : undefined;
      return record ? avatarsOfRecord(record) : null;
    },
    record(observed, seenAt) {
      if (observed.size === 0) return false;
      const at = Number.isFinite(seenAt) && seenAt >= 0 ? seenAt : 0;
      let dirty = false;
      let mappingChanged = false;
      for (const [rawRoomId, rawAvatars] of observed) {
        const roomId = rawRoomId.trim();
        const layout = isAvatarsWithLayout(rawAvatars) ? rawAvatars.layout : "stack";
        const items = sanitizeItems(isAvatarsWithLayout(rawAvatars) ? rawAvatars.items : rawAvatars, layout);
        if (!roomId || !items) continue;
        const current = entries.get(roomId);
        const same =
          current !== undefined &&
          groupAvatarsSignature(avatarsOfRecord(current)) === groupAvatarsSignature({ layout, items });
        if (same && at - current.seenAt < refreshAfter) continue;
        // Re-insert so Map iteration order matches recency when timestamps tie.
        entries.delete(roomId);
        entries.set(roomId, { items, ...(layout !== "stack" ? { layout } : {}), seenAt: at });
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
      saveAvatars(storage, entries, storageKey);
      return mappingChanged;
    },
    reload() {
      const next = loadAvatars(storage, limit, storageKey);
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
 * The item the extension keeps of one avatar of a stack, or one tile of a mosaic: a Role portrait,
 * or the Harness icon (an image or a vector) with its `--group-accent`. Null when it shows none.
 */
function avatarItemOf(itemEl: Element): RememberedGroupAvatarItem | null {
  const roleEl =
    [...itemEl.querySelectorAll(ROLE_AVATAR_SELECTOR)].find((el) => !el.closest(MOUNT_SELECTOR)) ??
    null;
  const accent = accentOfItem(itemEl, roleEl);
  if (roleEl) {
    const directImg = [...roleEl.children].find((child) => child.tagName.toLowerCase() === "img");
    const directSrc = directImg?.getAttribute("src")?.trim();
    if (isSafeAvatarSrc(directSrc)) {
      return { kind: "role", src: directSrc, ...(accent !== undefined ? { accent } : {}) };
    }
    // RoleAvatar fell back to its inner harness icon (or nested image/vector).
    const fallbackImg = [...roleEl.querySelectorAll("img")].find((el) => !el.closest(MOUNT_SELECTOR));
    const fallbackSrc = fallbackImg?.getAttribute("src")?.trim();
    if (isSafeAvatarSrc(fallbackSrc)) {
      return { kind: "harness", src: fallbackSrc, ...(accent !== undefined ? { accent } : {}) };
    }
    const fallbackSvg = [...roleEl.querySelectorAll("svg")].find((el) => !el.closest(MOUNT_SELECTOR));
    const vector = fallbackSvg ? extractVectorFromSvg(fallbackSvg) : undefined;
    return vector ? { kind: "harness", ...(accent !== undefined ? { accent } : {}), vector } : null;
  }

  const harnessImg = [...itemEl.querySelectorAll("img")].find((el) => !el.closest(MOUNT_SELECTOR));
  const harnessSrc = harnessImg?.getAttribute("src")?.trim();
  if (isSafeAvatarSrc(harnessSrc)) {
    return { kind: "harness", src: harnessSrc, ...(accent !== undefined ? { accent } : {}) };
  }
  const harnessSvg = [...itemEl.querySelectorAll("svg")].find((el) => !el.closest(MOUNT_SELECTOR));
  const vector = harnessSvg ? extractVectorFromSvg(harnessSvg) : undefined;
  return vector ? { kind: "harness", ...(accent !== undefined ? { accent } : {}), vector } : null;
}

/** What an avatar holds, ignoring the extension's own mounts and the empty placeholder's icon. */
function partsOf(parent: Element): Element[] {
  return [...parent.children].filter(
    (child) => !child.matches(MOUNT_SELECTOR) && child.tagName.toLowerCase() !== "svg",
  );
}

/**
 * Extracts a group's avatar from a native codexhost group row's avatar slot as structured data: the
 * look codexhost drew it in (`data-group-avatar-mode` from 0.51 on; the stack before) and its items
 * in reading order, each with its kind (Role portrait vs Harness icon), image URL / vector
 * primitives, and `--group-accent`. A mosaic's tiles are read row by row; a preset's one picture is
 * the avatar. No items for an empty placeholder, a look this version does not know, or markup it
 * cannot read.
 */
export function extractGroupAvatars(avatarsSlot: Element): RememberedGroupAvatars {
  const nothing: RememberedGroupAvatars = { layout: "stack", items: [] };
  const look = [...avatarsSlot.children].find(
    (child) => !child.matches(MOUNT_SELECTOR) && child.getAttribute("aria-hidden") === "true",
  );
  if (!look) return nothing;
  const mode = look.getAttribute("data-group-avatar-mode");
  const itemsOf = (itemEls: readonly Element[]): RememberedGroupAvatarItem[] =>
    itemEls.flatMap((itemEl) => avatarItemOf(itemEl) ?? []);
  if (mode === "preset") {
    const picture = [...look.querySelectorAll("img")].find((img) => !img.closest(MOUNT_SELECTOR));
    const src = picture?.getAttribute("src")?.trim();
    return isSafeAvatarSrc(src) ? { layout: "preset", items: [{ kind: "preset", src }] } : nothing;
  }
  if (mode === "mosaic") {
    const tiles = partsOf(look).flatMap(partsOf).slice(0, MAX_MOSAIC_TILES);
    return { layout: "mosaic", items: itemsOf(tiles) };
  }
  // No look is marked before 0.51, and 0.51 marks its overlapping stack: both are read as a stack.
  if (mode !== null && mode !== "stack") return nothing;
  return { layout: "stack", items: itemsOf(partsOf(look).slice(0, MAX_ITEMS_PER_GROUP)) };
}
