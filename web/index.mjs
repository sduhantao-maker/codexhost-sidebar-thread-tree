// src/web/mirror.ts
var MOUNT_ATTRIBUTE = "data-cx-web-ext-mount";
var MOUNT_SELECTOR = `[${MOUNT_ATTRIBUTE}]`;
var MIRROR_KEY_ATTRIBUTE = "data-cxh-row-key";
var ROW_SELECTOR = "[data-row-key]";
function closestElement(target, selector) {
  const node = target;
  const element = node?.nodeType === 1 ? node : node?.parentElement ?? null;
  return element?.closest(selector) ?? null;
}
function mirrorOf(native) {
  const copy = native.cloneNode(true);
  for (const mount of copy.querySelectorAll(MOUNT_SELECTOR)) mount.remove();
  for (const element of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of [...element.getAttributeNames()]) {
      if (name.startsWith("data-cx-ext-")) element.removeAttribute(name);
    }
    element.removeAttribute("id");
    element.removeAttribute("aria-controls");
    element.removeAttribute("draggable");
    if (element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
    const key = element.getAttribute("data-row-key");
    if (key !== null) {
      element.removeAttribute("data-row-key");
      element.setAttribute(MIRROR_KEY_ATTRIBUTE, key);
    }
  }
  return copy;
}
function pathFrom(ancestor, node) {
  const path = [];
  for (let current = node; current !== ancestor; current = current.parentElement) {
    if (!current?.parentElement) return null;
    path.unshift([...current.parentElement.children].indexOf(current));
  }
  return path;
}
function follow(root, path) {
  let current = root;
  for (const index of path) {
    current = current?.children[index];
    if (!current) return null;
  }
  return current ?? null;
}
function counterpart(copy, native, target) {
  if (!copy) return null;
  const path = pathFrom(copy, target);
  return path ? follow(native, path) : null;
}
function clickable(view, element) {
  for (let current = element; current; current = current.parentElement) {
    if (current instanceof view.HTMLElement) return current;
  }
  return null;
}
function openMenuAt(view, row, x, y) {
  row.dispatchEvent(
    new view.MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      button: 2
    })
  );
}
function forwardPress(view, scope, copy, native, target) {
  const menu = closestElement(target, '[aria-haspopup="menu"]');
  if (menu && scope.contains(menu)) {
    const row = counterpart(copy, native, menu)?.closest(ROW_SELECTOR);
    const rect = menu.getBoundingClientRect();
    if (row) openMenuAt(view, row, rect.left, rect.bottom);
    return;
  }
  clickable(view, counterpart(copy, native, target))?.click();
}
function forwardMenu(view, copy, native, target, x, y) {
  const row = counterpart(copy, native, target)?.closest(ROW_SELECTOR);
  if (row) openMenuAt(view, row, x, y);
}
function watchMirrors(view, onChange) {
  let nextId = 0;
  const watched = /* @__PURE__ */ new Map();
  return {
    signature(native) {
      let state = watched.get(native);
      if (!state) {
        const created = {
          // Unique per element of Web's: Web may replace a branch with a new element.
          id: nextId += 1,
          version: 0,
          observer: new view.MutationObserver((mutations) => {
            for (const mutation of mutations) {
              if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
                continue;
              const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
              if (target?.closest(MOUNT_SELECTOR)) continue;
              if (mutation.type === "childList" && [...mutation.addedNodes, ...mutation.removedNodes].every(
                (node) => node.nodeType === 1 && node.matches(MOUNT_SELECTOR)
              ))
                continue;
              created.version += 1;
              onChange();
              return;
            }
          })
        };
        created.observer.observe(native, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true
        });
        watched.set(native, created);
        state = created;
      }
      return `${String(state.id)}.${String(state.version)}`;
    },
    release(keep) {
      for (const [native, state] of watched) {
        if (keep.has(native)) continue;
        state.observer.disconnect();
        watched.delete(native);
      }
    },
    dispose() {
      for (const state of watched.values()) state.observer.disconnect();
      watched.clear();
    }
  };
}

// src/web/group-avatars.ts
var GROUP_AVATARS_KEY = "codexhost.sidebar-thread-tree.web-group-avatars.v1";
var MAX_REMEMBERED_GROUP_AVATARS = 50;
var AVATAR_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1e3;
var MAX_ITEMS_PER_GROUP = 6;
var MAX_MOSAIC_TILES = 4;
var MAX_SRC_LENGTH = 2048;
var MAX_ACCENT_LENGTH = 64;
var MAX_VECTOR_PATHS = 32;
var MAX_PATH_D_LENGTH = 4096;
var ROLE_AVATAR_SELECTOR = "[data-role-avatar]";
var SAFE_ACCENT_PATTERN = /^[#A-Za-z0-9(),.% /+-]+$/u;
var SAFE_VIEWBOX_PATTERN = /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/u;
var SAFE_PATH_D_PATTERN = /^[A-Za-z0-9.,+\-\s]+$/u;
var SCHEME_PREFIX_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/u;
var DATA_IMAGE_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|svg\+xml)[;,]/iu;
function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isSafeAvatarSrc(value) {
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
function sanitizeAccent(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ACCENT_LENGTH) return void 0;
  if (!SAFE_ACCENT_PATTERN.test(trimmed)) return void 0;
  if (/url\s*\(/iu.test(trimmed)) return void 0;
  return trimmed;
}
function sanitizeVectorIcon(value) {
  if (!isPlainRecord(value)) return void 0;
  const viewBox = typeof value.viewBox === "string" ? value.viewBox.trim().replace(/\s+/gu, " ") : "";
  if (!SAFE_VIEWBOX_PATTERN.test(viewBox)) return void 0;
  if (!Array.isArray(value.paths) || value.paths.length === 0 || value.paths.length > MAX_VECTOR_PATHS)
    return void 0;
  const paths = [];
  for (const rawPath of value.paths) {
    if (!isPlainRecord(rawPath) || typeof rawPath.d !== "string") return void 0;
    const d = rawPath.d.trim();
    if (!d || d.length > MAX_PATH_D_LENGTH || !SAFE_PATH_D_PATTERN.test(d)) return void 0;
    const fill2 = sanitizeAccent(rawPath.fill);
    const fillRule = rawPath.fillRule === "nonzero" || rawPath.fillRule === "evenodd" ? rawPath.fillRule : void 0;
    paths.push({
      d,
      ...fill2 !== void 0 ? { fill: fill2 } : {},
      ...fillRule !== void 0 ? { fillRule } : {}
    });
  }
  const fill = sanitizeAccent(value.fill);
  return {
    viewBox,
    ...fill !== void 0 ? { fill } : {},
    paths
  };
}
function sanitizeAvatarItem(value, layout) {
  if (!isPlainRecord(value)) return null;
  const src = isSafeAvatarSrc(value.src) ? value.src.trim() : void 0;
  if (layout === "preset") return value.kind === "preset" && src !== void 0 ? { kind: "preset", src } : null;
  if (value.kind !== "role" && value.kind !== "harness") return null;
  const accent = sanitizeAccent(value.accent);
  if (value.kind === "role") {
    if (src === void 0) return null;
    return {
      kind: "role",
      src,
      ...accent !== void 0 ? { accent } : {}
    };
  }
  if (src !== void 0) {
    return {
      kind: "harness",
      src,
      ...accent !== void 0 ? { accent } : {}
    };
  }
  const vector = sanitizeVectorIcon(value.vector);
  if (vector !== void 0) {
    return {
      kind: "harness",
      ...accent !== void 0 ? { accent } : {},
      vector
    };
  }
  return null;
}
function sanitizeLayout(value) {
  if (value === void 0 || value === "stack") return "stack";
  return value === "mosaic" || value === "preset" ? value : null;
}
function sanitizeItems(value, layout = "stack") {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (layout === "preset" && value.length !== 1) return null;
  const limit = layout === "mosaic" ? MAX_MOSAIC_TILES : MAX_ITEMS_PER_GROUP;
  const out = [];
  for (const entry of value.slice(0, limit)) {
    const clean = sanitizeAvatarItem(entry, layout);
    if (!clean) return null;
    out.push(clean);
  }
  return out.length > 0 ? out : null;
}
function mosaicRows(tiles) {
  const [a, b, c, d] = tiles;
  if (a === void 0) return [];
  if (b === void 0) return [[a]];
  if (c === void 0) return [[a, b]];
  return d === void 0 ? [[a], [b, c]] : [[a, b], [c, d]];
}
function groupAvatarsSignature(avatars) {
  return JSON.stringify([avatars.layout, avatars.items]);
}
function avatarsOfRecord(record) {
  return { layout: record.layout ?? "stack", items: record.items };
}
function isAvatarsWithLayout(value) {
  return !Array.isArray(value);
}
function sameAvatarMapping(left, right) {
  if (left.size !== right.size) return false;
  for (const [roomId, record] of left) {
    const other = right.get(roomId);
    if (!other || groupAvatarsSignature(avatarsOfRecord(record)) !== groupAvatarsSignature(avatarsOfRecord(other)))
      return false;
  }
  return true;
}
function loadAvatars(storage, max, storageKey) {
  const loaded = [];
  try {
    const raw = storage?.getItem(storageKey);
    if (!raw) return /* @__PURE__ */ new Map();
    const parsed = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return /* @__PURE__ */ new Map();
    for (const [rawRoomId, value] of Object.entries(parsed)) {
      const roomId = rawRoomId.trim();
      if (!roomId || !isPlainRecord(value)) continue;
      const layout = sanitizeLayout(value.layout);
      const items = layout === null ? null : sanitizeItems(value.items, layout);
      const seenAt = value.seenAt;
      if (!layout || !items || typeof seenAt !== "number" || !Number.isFinite(seenAt) || seenAt < 0)
        continue;
      loaded.push([roomId, { items, ...layout !== "stack" ? { layout } : {}, seenAt }]);
    }
  } catch {
    return /* @__PURE__ */ new Map();
  }
  loaded.sort((left, right) => left[1].seenAt - right[1].seenAt);
  return new Map(loaded.slice(-max));
}
function saveAvatars(storage, entries, storageKey) {
  if (!storage) return;
  try {
    const out = /* @__PURE__ */ Object.create(null);
    for (const [roomId, record] of entries) out[roomId] = record;
    storage.setItem(storageKey, JSON.stringify(out));
  } catch {
  }
}
function createGroupAvatarStore(storage, max = MAX_REMEMBERED_GROUP_AVATARS, refreshIntervalMs = AVATAR_REFRESH_INTERVAL_MS, storageKey = GROUP_AVATARS_KEY) {
  const limit = Math.max(1, Math.floor(max));
  const refreshAfter = Number.isFinite(refreshIntervalMs) && refreshIntervalMs > 0 ? refreshIntervalMs : AVATAR_REFRESH_INTERVAL_MS;
  let entries = loadAvatars(storage, limit, storageKey);
  return {
    get(roomId) {
      const key = roomId.trim();
      return key ? entries.get(key)?.items ?? null : null;
    },
    getAvatars(roomId) {
      const key = roomId.trim();
      const record = key ? entries.get(key) : void 0;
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
        const same = current !== void 0 && groupAvatarsSignature(avatarsOfRecord(current)) === groupAvatarsSignature({ layout, items });
        if (same && at - current.seenAt < refreshAfter) continue;
        entries.delete(roomId);
        entries.set(roomId, { items, ...layout !== "stack" ? { layout } : {}, seenAt: at });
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
    }
  };
}
function extractVectorFromSvg(svg) {
  const viewBox = svg.getAttribute("viewBox")?.trim().replace(/\s+/gu, " ") ?? "";
  if (!SAFE_VIEWBOX_PATTERN.test(viewBox)) return void 0;
  const pathEls = [...svg.querySelectorAll("path")];
  if (pathEls.length === 0 || pathEls.length > MAX_VECTOR_PATHS) return void 0;
  const paths = [];
  for (const pathEl of pathEls) {
    const d = pathEl.getAttribute("d")?.trim() ?? "";
    if (!d || d.length > MAX_PATH_D_LENGTH || !SAFE_PATH_D_PATTERN.test(d)) return void 0;
    const fill2 = sanitizeAccent(pathEl.getAttribute("fill"));
    const rawRule = pathEl.getAttribute("fill-rule")?.trim();
    const fillRule = rawRule === "nonzero" || rawRule === "evenodd" ? rawRule : void 0;
    paths.push({
      d,
      ...fill2 !== void 0 ? { fill: fill2 } : {},
      ...fillRule !== void 0 ? { fillRule } : {}
    });
  }
  const svgStyle = svg.style;
  const styleFill = typeof svgStyle?.fill === "string" ? sanitizeAccent(svgStyle.fill) : void 0;
  const fill = styleFill ?? sanitizeAccent(svg.getAttribute("fill"));
  return {
    viewBox,
    ...fill !== void 0 ? { fill } : {},
    paths
  };
}
function accentOfItem(itemEl, roleEl) {
  const readProp = (el, prop) => {
    const style = el?.style;
    if (!style || typeof style.getPropertyValue !== "function") return void 0;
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
  return void 0;
}
function avatarItemOf(itemEl) {
  const roleEl = [...itemEl.querySelectorAll(ROLE_AVATAR_SELECTOR)].find((el) => !el.closest(MOUNT_SELECTOR)) ?? null;
  const accent = accentOfItem(itemEl, roleEl);
  if (roleEl) {
    const directImg = [...roleEl.children].find((child) => child.tagName.toLowerCase() === "img");
    const directSrc = directImg?.getAttribute("src")?.trim();
    if (isSafeAvatarSrc(directSrc)) {
      return { kind: "role", src: directSrc, ...accent !== void 0 ? { accent } : {} };
    }
    const fallbackImg = [...roleEl.querySelectorAll("img")].find((el) => !el.closest(MOUNT_SELECTOR));
    const fallbackSrc = fallbackImg?.getAttribute("src")?.trim();
    if (isSafeAvatarSrc(fallbackSrc)) {
      return { kind: "harness", src: fallbackSrc, ...accent !== void 0 ? { accent } : {} };
    }
    const fallbackSvg = [...roleEl.querySelectorAll("svg")].find((el) => !el.closest(MOUNT_SELECTOR));
    const vector2 = fallbackSvg ? extractVectorFromSvg(fallbackSvg) : void 0;
    return vector2 ? { kind: "harness", ...accent !== void 0 ? { accent } : {}, vector: vector2 } : null;
  }
  const harnessImg = [...itemEl.querySelectorAll("img")].find((el) => !el.closest(MOUNT_SELECTOR));
  const harnessSrc = harnessImg?.getAttribute("src")?.trim();
  if (isSafeAvatarSrc(harnessSrc)) {
    return { kind: "harness", src: harnessSrc, ...accent !== void 0 ? { accent } : {} };
  }
  const harnessSvg = [...itemEl.querySelectorAll("svg")].find((el) => !el.closest(MOUNT_SELECTOR));
  const vector = harnessSvg ? extractVectorFromSvg(harnessSvg) : void 0;
  return vector ? { kind: "harness", ...accent !== void 0 ? { accent } : {}, vector } : null;
}
function partsOf(parent) {
  return [...parent.children].filter(
    (child) => !child.matches(MOUNT_SELECTOR) && child.tagName.toLowerCase() !== "svg"
  );
}
function extractGroupAvatars(avatarsSlot) {
  const nothing = { layout: "stack", items: [] };
  const look = [...avatarsSlot.children].find(
    (child) => !child.matches(MOUNT_SELECTOR) && child.getAttribute("aria-hidden") === "true"
  );
  if (!look) return nothing;
  const mode = look.getAttribute("data-group-avatar-mode");
  const itemsOf = (itemEls) => itemEls.flatMap((itemEl) => avatarItemOf(itemEl) ?? []);
  if (mode === "preset") {
    const picture = [...look.querySelectorAll("img")].find((img) => !img.closest(MOUNT_SELECTOR));
    const src = picture?.getAttribute("src")?.trim();
    return isSafeAvatarSrc(src) ? { layout: "preset", items: [{ kind: "preset", src }] } : nothing;
  }
  if (mode === "mosaic") {
    const tiles = partsOf(look).flatMap(partsOf).slice(0, MAX_MOSAIC_TILES);
    return { layout: "mosaic", items: itemsOf(tiles) };
  }
  if (mode !== null && mode !== "stack") return nothing;
  return { layout: "stack", items: itemsOf(partsOf(look).slice(0, MAX_ITEMS_PER_GROUP)) };
}

// src/web/group-seats.ts
var FORMER_ROOM_ATTRIBUTE = "data-former-group-room-id";
var FORMER_MEMBER_ATTRIBUTE = "data-former-group-member-id";
var FORMER_SEAT_SELECTOR = `[${FORMER_ROOM_ATTRIBUTE}][${FORMER_MEMBER_ATTRIBUTE}]`;
var GROUP_SEATS_KEY = "codexhost.sidebar-thread-tree.web-group-seats.v1";
var MAX_REMEMBERED_SEATS = 500;
var SEAT_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1e3;
function sameRoomMapping(left, right) {
  if (left.size !== right.size) return false;
  for (const [threadId, record] of left) {
    if (right.get(threadId)?.roomId !== record.roomId) return false;
  }
  return true;
}
function isPlainRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function loadSeats(storage, max) {
  const loaded = [];
  try {
    const raw = storage?.getItem(GROUP_SEATS_KEY);
    if (!raw) return /* @__PURE__ */ new Map();
    const parsed = JSON.parse(raw);
    if (!isPlainRecord2(parsed)) return /* @__PURE__ */ new Map();
    for (const [rawThreadId, value] of Object.entries(parsed)) {
      const threadId = rawThreadId.trim();
      if (!threadId || !isPlainRecord2(value)) continue;
      const roomId = typeof value.roomId === "string" ? value.roomId.trim() : "";
      const seenAt = value.seenAt;
      if (!roomId || typeof seenAt !== "number" || !Number.isFinite(seenAt) || seenAt < 0) continue;
      loaded.push([threadId, { roomId, seenAt }]);
    }
  } catch {
    return /* @__PURE__ */ new Map();
  }
  loaded.sort((left, right) => left[1].seenAt - right[1].seenAt);
  return new Map(loaded.slice(-max));
}
function saveSeats(storage, entries) {
  if (!storage) return;
  try {
    const out = /* @__PURE__ */ Object.create(null);
    for (const [threadId, record] of entries) out[threadId] = record;
    storage.setItem(GROUP_SEATS_KEY, JSON.stringify(out));
  } catch {
  }
}
function createGroupSeatHistory(storage, max = MAX_REMEMBERED_SEATS, refreshIntervalMs = SEAT_REFRESH_INTERVAL_MS) {
  const limit = Math.max(1, Math.floor(max));
  const refreshAfter = Number.isFinite(refreshIntervalMs) && refreshIntervalMs > 0 ? refreshIntervalMs : SEAT_REFRESH_INTERVAL_MS;
  let entries = loadSeats(storage, limit);
  return {
    roomOf(threadId) {
      const key = threadId.trim();
      return key ? entries.get(key)?.roomId ?? null : null;
    },
    record(observed, seenAt) {
      if (observed.size === 0) return;
      const at = Number.isFinite(seenAt) && seenAt >= 0 ? seenAt : 0;
      let dirty = false;
      for (const [rawThreadId, rawRoomId] of observed) {
        const threadId = rawThreadId.trim();
        const roomId = rawRoomId.trim();
        if (!threadId || !roomId) continue;
        const current = entries.get(threadId);
        if (current && current.roomId === roomId && at - current.seenAt < refreshAfter) continue;
        entries.delete(threadId);
        entries.set(threadId, { roomId, seenAt: at });
        dirty = true;
      }
      if (!dirty) return;
      if (entries.size > limit) {
        const ordered = [...entries.entries()].sort((left, right) => left[1].seenAt - right[1].seenAt);
        const excess = entries.size - limit;
        for (let index = 0; index < excess; index += 1) {
          const evicted = ordered[index];
          if (evicted) entries.delete(evicted[0]);
        }
      }
      saveSeats(storage, entries);
    },
    reload() {
      const next = loadSeats(storage, limit);
      const changed = !sameRoomMapping(entries, next);
      entries = next;
      return changed;
    }
  };
}
function formerGroupOf(threadId, seats, context) {
  if (context) {
    const markedRooms = /* @__PURE__ */ new Set();
    for (const marker of context.row.querySelectorAll(FORMER_SEAT_SELECTOR)) {
      if (marker.closest(MOUNT_SELECTOR)) continue;
      const roomId = marker.getAttribute(FORMER_ROOM_ATTRIBUTE)?.trim();
      if (roomId && marker.getAttribute(FORMER_MEMBER_ATTRIBUTE)?.trim()) markedRooms.add(roomId);
    }
    if (markedRooms.size > 0) {
      const eligible = [...markedRooms].filter((roomId) => context.rooms.has(roomId));
      if (eligible.length > 1) {
        const remembered = seats.roomOf(threadId);
        if (remembered && eligible.includes(remembered)) return remembered;
      }
      return eligible[0] ?? null;
    }
  }
  return seats.roomOf(threadId);
}

// src/web/seat-history.ts
function isPlainRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonEmptyId(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
function seatKeyOf(roomId, memberId) {
  return `${roomId}\0${memberId}`;
}
function seatFoldKey(roomId, memberId) {
  return `group-seat:${roomId}:${memberId}`;
}
function parseGroupSeats(snapshot) {
  const activeMemberThreads = /* @__PURE__ */ new Set();
  const incumbentsBySeat = /* @__PURE__ */ new Map();
  const seatsOfIncumbent = /* @__PURE__ */ new Map();
  const memberships = snapshot.memberships;
  if (isPlainRecord3(memberships)) {
    for (const [rawThreadId, list] of Object.entries(memberships)) {
      const threadId = nonEmptyId(rawThreadId);
      if (!threadId || !Array.isArray(list)) continue;
      for (const entry of list) {
        if (!isPlainRecord3(entry)) continue;
        const roomId = nonEmptyId(entry.roomId);
        const memberId = nonEmptyId(entry.memberId);
        const status = entry.status;
        if (!roomId || !memberId) continue;
        if (status !== "active" && status !== "muted") continue;
        activeMemberThreads.add(threadId);
        const key = seatKeyOf(roomId, memberId);
        let incumbents = incumbentsBySeat.get(key);
        if (!incumbents) incumbentsBySeat.set(key, incumbents = []);
        if (!incumbents.includes(threadId)) incumbents.push(threadId);
        let seats = seatsOfIncumbent.get(threadId);
        if (!seats) seatsOfIncumbent.set(threadId, seats = []);
        if (!seats.some((seat) => seat.roomId === roomId && seat.memberId === memberId)) {
          seats.push({ roomId, memberId });
        }
      }
    }
  }
  const formerRefsByThread = /* @__PURE__ */ new Map();
  const addFormer = (threadId, roomId, memberId, historyOrder) => {
    let refs = formerRefsByThread.get(threadId);
    if (!refs) formerRefsByThread.set(threadId, refs = []);
    if (refs.some((ref) => ref.roomId === roomId && ref.memberId === memberId)) return;
    refs.push({ roomId, memberId, historyOrder });
  };
  let order = 0;
  const formerMemberships = snapshot.formerMemberships;
  if (isPlainRecord3(formerMemberships)) {
    for (const [rawThreadId, list] of Object.entries(formerMemberships)) {
      const threadId = nonEmptyId(rawThreadId);
      if (!threadId || !Array.isArray(list)) continue;
      order += 1;
      if (activeMemberThreads.has(threadId)) continue;
      for (const entry of list) {
        if (!isPlainRecord3(entry)) continue;
        const roomId = nonEmptyId(entry.roomId);
        const memberId = nonEmptyId(entry.memberId);
        if (!roomId || !memberId) continue;
        addFormer(threadId, roomId, memberId, order);
      }
    }
  }
  if (isPlainRecord3(memberships)) {
    for (const [rawThreadId, list] of Object.entries(memberships)) {
      const threadId = nonEmptyId(rawThreadId);
      if (!threadId || !Array.isArray(list)) continue;
      let hadRemoved = false;
      for (const entry of list) {
        if (!isPlainRecord3(entry) || entry.status !== "removed") continue;
        const roomId = nonEmptyId(entry.roomId);
        const memberId = nonEmptyId(entry.memberId);
        if (!roomId || !memberId) continue;
        if (!hadRemoved) {
          order += 1;
          hadRemoved = true;
        }
        if (activeMemberThreads.has(threadId)) continue;
        addFormer(threadId, roomId, memberId, order);
      }
    }
  }
  return {
    activeMemberThreads,
    incumbentsBySeat,
    seatsOfIncumbent,
    formerRefsByThread,
    maxHistoryOrder: order
  };
}
function resolveFormerSeatForList(refs, foldingRoomIds, hasVisibleIncumbent, rememberedRoomId) {
  if (refs.length === 0) return null;
  const inFolding = refs.filter((ref) => foldingRoomIds.has(ref.roomId));
  const candidates = inFolding.length > 0 ? inFolding : refs.filter((ref) => hasVisibleIncumbent(ref.roomId, ref.memberId));
  if (candidates.length === 0) return null;
  const roomIds = [];
  for (const ref of candidates) {
    if (!roomIds.includes(ref.roomId)) roomIds.push(ref.roomId);
  }
  const winningRoomId = roomIds.length > 1 && rememberedRoomId !== null && roomIds.includes(rememberedRoomId) ? rememberedRoomId : roomIds[0];
  if (!winningRoomId) return null;
  const inRoom = candidates.filter((ref) => ref.roomId === winningRoomId);
  return inRoom.find((ref) => hasVisibleIncumbent(ref.roomId, ref.memberId)) ?? inRoom[0] ?? null;
}
function compareSeatOlder(left, right) {
  const leftPlaceholder = left.placeholder === true;
  const rightPlaceholder = right.placeholder === true;
  if (leftPlaceholder !== rightPlaceholder) return leftPlaceholder ? 1 : -1;
  if (left.updatedAtMs !== right.updatedAtMs) {
    if (left.updatedAtMs === void 0) return 1;
    if (right.updatedAtMs === void 0) return -1;
    return right.updatedAtMs - left.updatedAtMs;
  }
  if (left.historyOrder !== right.historyOrder) return right.historyOrder - left.historyOrder;
  if (left.chainOrder !== right.chainOrder) return left.chainOrder - right.chainOrder;
  return left.threadId < right.threadId ? -1 : left.threadId > right.threadId ? 1 : 0;
}
function referencedSeatThreads(snapshot) {
  if (!snapshot) return [];
  const ids = /* @__PURE__ */ new Set();
  const former = snapshot.formerMemberships;
  if (isPlainRecord3(former)) {
    for (const rawId of Object.keys(former)) {
      const id = nonEmptyId(rawId);
      if (id) ids.add(id);
    }
  }
  const memberships = snapshot.memberships;
  if (isPlainRecord3(memberships)) {
    for (const [rawId, list] of Object.entries(memberships)) {
      const id = nonEmptyId(rawId);
      if (!id || !Array.isArray(list)) continue;
      if (list.some((entry) => isPlainRecord3(entry) && entry.status === "removed")) ids.add(id);
    }
  }
  return [...ids].sort();
}

// src/web/seat-avatars.ts
var SEAT_AVATARS_KEY = "codexhost.sidebar-thread-tree.web-seat-avatars.v1";
var MAX_REMEMBERED_SEAT_AVATARS = 200;
var SEAT_PORTRAIT_PX = 22;
var SEAT_PORTRAIT_ATTRIBUTE = "data-cxh-seat-portrait";
var seatAvatarKey = seatKeyOf;
function createSeatAvatarStore(storage) {
  const store = createGroupAvatarStore(
    storage,
    MAX_REMEMBERED_SEAT_AVATARS,
    void 0,
    SEAT_AVATARS_KEY
  );
  return {
    get: (roomId, memberId) => store.get(seatAvatarKey(roomId, memberId))?.[0] ?? null,
    record: (observed, seenAt) => store.record(new Map([...observed].map(([key, item]) => [key, [item]])), seenAt),
    reload: () => store.reload()
  };
}
function extractSeatAvatar(row) {
  const role = [...row.querySelectorAll("[data-role-avatar]")].find(
    (element) => !element.closest(MOUNT_SELECTOR)
  );
  if (!role) return null;
  const image = [...role.children].find(
    (child) => child.tagName.toLowerCase() === "img" && !child.hasAttribute("data-native-codex-icon")
  );
  const src = image?.getAttribute("src")?.trim();
  if (!isSafeAvatarSrc(src)) return null;
  const ring = role.style.getPropertyValue("--role-avatar-ring").trim();
  return { kind: "role", src, ...ring ? { accent: ring } : {} };
}
function seatPortraitElement(root, item) {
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

// src/web/drawn-row.ts
var BRANCH_SELECTOR = "[data-thread-branch]";
var ROW_SELECTOR2 = "[data-row-key]";
var ICON_SELECTOR = "[data-harness-id]";
var TITLE_SELECTOR = "[data-session-title]";
var SUMMARY_SELECTOR = "[data-thread-summary]";
var IDENTITY_SLOT_SELECTOR = '[data-slot="sidebar.session.row.identity"]';
var LEADING_SLOT_SELECTOR = '[data-slot="sidebar.session.row.leading"]';
var TITLE_PREFIX_SLOT_SELECTOR = '[data-slot="sidebar.session.row.titlePrefix"]';
var NON_PLAIN_ROW_SELECTOR = "[data-group-prefix], [data-role-badge], [data-role-avatar]";
var GROUP_ROOM_ATTRIBUTE = "data-group-room-id";
var ROW_ACTIONS_SELECTOR = "[data-row-actions]";
var PINNED_ROW_ATTRIBUTE = "data-thread-pinned";
var DRAWN_TIME_ATTRIBUTE = "data-cxh-time";
var THREAD_INDENT_PROPERTY = "--dsh-thread-indent";
var GUIDE_INDENT_PROPERTY = "--dsh-thread-guide-indent";
var GUIDE_SELECTOR = '[role="group"][data-thread-guide]';
var ICON_PX = 14;
var SVG_NS = "http://www.w3.org/2000/svg";
var PLACEHOLDER_ROW_ATTRIBUTE = "data-cxh-placeholder";
var PLACEHOLDER_ICON_ATTRIBUTE = "data-cxh-placeholder-icon";
function placeholderTitle(chinese) {
  return chinese ? "\u4E00\u4E2A\u65E7\u4F1A\u8BDD\uFF08\u6682\u65F6\u62FF\u4E0D\u5230\u6807\u9898\uFF09" : "An earlier session (title not available yet)";
}
function genericSessionIcon(root) {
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
    "M3 4.5A2.25 2.25 0 0 1 5.25 2.25h5.5A2.25 2.25 0 0 1 13 4.5v4.25A2.25 2.25 0 0 1 10.75 11H6.6L3.6 13.4c-.36.28-.85.03-.85-.42V4.5Z"
  );
  svg.append(bubble);
  host.append(svg);
  return host;
}
function webTimeLabel(at, now, chinese) {
  const MIN = 6e4;
  const HOUR = 36e5;
  const DAY = 864e5;
  const diff = Math.max(0, now - at);
  const unit = (n, zh, en) => chinese ? `${String(n)}${zh}` : `${String(n)}${en}`;
  if (diff < MIN) return chinese ? "\u521A\u521A" : "now";
  if (diff < HOUR) return unit(Math.floor(diff / MIN), "\u5206\u949F", "min");
  if (diff < DAY) return unit(Math.floor(diff / HOUR), "\u5C0F\u65F6", "h");
  if (diff < 30 * DAY) return unit(Math.floor(diff / DAY), "\u5929", "d");
  if (diff < 365 * DAY) return unit(Math.floor(diff / (30 * DAY)), "\u4E2A\u6708", "mo");
  return unit(Math.floor(diff / (365 * DAY)), "\u5E74", "y");
}
function sampledIcon(root, agent) {
  if (!agent) return null;
  for (const icon of root.querySelectorAll(ICON_SELECTOR)) {
    if (icon.getAttribute("data-harness-id") === agent && !icon.closest(MOUNT_SELECTOR))
      return icon;
  }
  return null;
}
function isCleanTemplate(row) {
  return row.querySelector(ICON_SELECTOR) !== null && !row.hasAttribute(GROUP_ROOM_ATTRIBUTE) && row.querySelector(NON_PLAIN_ROW_SELECTOR) === null;
}
function templateRow(root) {
  let pinned = null;
  let other = null;
  let fallbackClean = null;
  let fallback = null;
  for (const row of root.querySelectorAll(
    `${ROW_SELECTOR2}[data-thread-depth="0"]`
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
function synthesizeTemplateBranch(root) {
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
function drawThreadBranch(root, api, nowMs, chinese, threadId, info, options) {
  const placeholder = options?.placeholder === true;
  const template = templateRow(root);
  const templateBranch = template?.closest(BRANCH_SELECTOR);
  let branch;
  if (template && templateBranch) {
    branch = templateBranch.cloneNode(false);
    let holder = branch;
    const chain = [];
    for (let node = template.parentElement; node && node !== templateBranch; node = node.parentElement)
      chain.unshift(node);
    for (const wrapper of chain) {
      const copy = wrapper.cloneNode(false);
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
  const row = mirror.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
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
    let describedHarness;
    const describeAgent = () => describedHarness ??= api.harnesses?.describe(agent);
    const fillFallbackIcon = (target) => {
      const described = describeAgent();
      const name = described?.name ?? agent;
      target.setAttribute("data-harness-id", agent);
      target.setAttribute("role", "img");
      target.setAttribute("aria-label", name);
      target.setAttribute("title", name);
      const image = root.createElement("img");
      image.src = described?.icon ?? new URL(`harness-icons/${encodeURIComponent(agent)}`, root.baseURI).href;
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
      portrait.querySelector("img")?.addEventListener("error", () => portrait.replaceWith(agentIcon), { once: true });
      agentIcon.replaceWith(portrait);
    }
  }
  const title = row.querySelector(TITLE_SELECTOR);
  const titleText = title?.firstElementChild ?? title;
  if (titleText) {
    if (placeholder) {
      titleText.textContent = placeholderTitle(chinese);
    } else {
      const agent = info.agent ?? "codex";
      const fallbackTitle = info.title ?? api.harnesses?.describe(agent)?.name ?? (agent === "codex" ? "Codex" : agent);
      titleText.textContent = fallbackTitle;
    }
  }
  const actions = row.querySelector(ROW_ACTIONS_SELECTOR);
  const lead = actions?.parentElement?.firstElementChild;
  let time = lead && lead !== actions ? lead : null;
  if (!time) {
    const trailing = title?.nextElementSibling;
    time = trailing?.firstElementChild ?? null;
    if (trailing && time) {
      for (const sibling of [...trailing.children]) if (sibling !== time) sibling.remove();
    }
  }
  for (const element of row.querySelectorAll(ROW_ACTIONS_SELECTOR)) element.remove();
  if (time) {
    if (placeholder) {
      time.textContent = "";
      time.remove();
    } else {
      time.removeAttribute("data-session-status");
      time.setAttribute(DRAWN_TIME_ATTRIBUTE, "");
      time.textContent = info.updatedAt === void 0 ? "" : webTimeLabel(info.updatedAt, nowMs, chinese);
    }
  }
  row.removeAttribute(PINNED_ROW_ATTRIBUTE);
  row.removeAttribute("data-thread-sortable");
  row.setAttribute("draggable", "false");
  return mirror;
}
function parsePx(value) {
  const match = /^(-?\d+(?:\.\d+)?)px$/u.exec(value.trim());
  return match ? Number(match[1]) : null;
}
function alignBranchThreadIndent(branch, targetIndent) {
  if (!targetIndent) return;
  const targetPx = parsePx(targetIndent);
  if (targetPx === null) return;
  const rows = [...branch.querySelectorAll(`[${MIRROR_KEY_ATTRIBUTE}]`)];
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
  for (const guide of branch.querySelectorAll(GUIDE_SELECTOR)) {
    const currentPx = parsePx(guide.style.getPropertyValue(GUIDE_INDENT_PROPERTY));
    if (currentPx === null) continue;
    guide.style.setProperty(GUIDE_INDENT_PROPERTY, `${String(Math.max(0, currentPx + delta))}px`);
  }
}

// src/thread-links.ts
var THREAD_LINKS_EVENT = "codexhost:thread-links";
var THREAD_LINKS_REQUEST_EVENT = "codexhost:thread-links:request";
var THREAD_LINKS_VERSION = 1;
var THREAD_LINKS_KIND = "handoff";
var MAX_THREAD_LINKS = 256;
var MAX_THREAD_LINK_ENDPOINTS = 512;
var MAX_THREAD_LINKS_PROVIDERS = 32;
var MAX_LINK_THREAD_ID_CODE_UNITS = 256;
var MAX_LINK_HARNESS_ID_CODE_UNITS = 128;
var MAX_LINK_TITLE_CODE_UNITS = 160;
var PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
function createEmptyThreadLinks(provider) {
  return {
    version: THREAD_LINKS_VERSION,
    provider,
    kind: THREAD_LINKS_KIND,
    links: [],
    endpoints: {}
  };
}
function isPlainRecord4(value) {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function compareIds(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function isThreadLinksProvider(value) {
  return typeof value === "string" && PROVIDER_PATTERN.test(value);
}
function isLinkThreadId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_LINK_THREAD_ID_CODE_UNITS && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}
function isLinkTimestamp(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function preferThreadLink(candidate, current) {
  return candidate.createdAtMs > current.createdAtMs || candidate.createdAtMs === current.createdAtMs && candidate.source < current.source;
}
function compareThreadLinkPriority(left, right) {
  return right.createdAtMs - left.createdAtMs || compareIds(left.target, right.target);
}
function parseEndpoint(value) {
  if (!isPlainRecord4(value)) return void 0;
  const { status, harnessId, title, updatedAtMs } = value;
  if (status !== "running" && status !== "waiting" && status !== "idle" && status !== "unknown")
    return void 0;
  if (harnessId !== void 0 && (typeof harnessId !== "string" || harnessId.length > MAX_LINK_HARNESS_ID_CODE_UNITS))
    return void 0;
  if (title !== void 0 && (typeof title !== "string" || title.length > MAX_LINK_TITLE_CODE_UNITS))
    return void 0;
  if (updatedAtMs !== void 0 && !isLinkTimestamp(updatedAtMs)) return void 0;
  const endpoint = { status };
  if (harnessId !== void 0) endpoint.harnessId = harnessId;
  if (title !== void 0) endpoint.title = title;
  if (updatedAtMs !== void 0) endpoint.updatedAtMs = updatedAtMs;
  return endpoint;
}
function validateThreadLinks(value) {
  if (!isPlainRecord4(value) || value.version !== THREAD_LINKS_VERSION || !isThreadLinksProvider(value.provider) || value.kind !== THREAD_LINKS_KIND)
    return void 0;
  const { provider, links, endpoints } = value;
  if (!Array.isArray(links) || links.length > MAX_THREAD_LINKS || !isPlainRecord4(endpoints))
    return void 0;
  const endpointCount = Object.keys(endpoints).length;
  if (endpointCount > MAX_THREAD_LINK_ENDPOINTS) return void 0;
  if (links.length === 0) return endpointCount === 0 ? createEmptyThreadLinks(provider) : void 0;
  const linksByTarget = /* @__PURE__ */ new Map();
  const validEndpoints = /* @__PURE__ */ new Map();
  for (const entry of links) {
    if (!isPlainRecord4(entry)) continue;
    const { target, source, createdAtMs } = entry;
    if (!isLinkThreadId(target) || !isLinkThreadId(source) || target === source || !isLinkTimestamp(createdAtMs))
      continue;
    if (!Object.hasOwn(endpoints, source) || !Object.hasOwn(endpoints, target)) continue;
    const sourceEndpoint = parseEndpoint(endpoints[source]);
    const targetEndpoint = parseEndpoint(endpoints[target]);
    if (!sourceEndpoint || !targetEndpoint) continue;
    const link = { target, source, createdAtMs };
    const current = linksByTarget.get(target);
    if (current && !preferThreadLink(link, current)) continue;
    linksByTarget.set(target, link);
    validEndpoints.set(source, sourceEndpoint);
    validEndpoints.set(target, targetEndpoint);
  }
  if (linksByTarget.size === 0) return void 0;
  const snapshot = createEmptyThreadLinks(provider);
  snapshot.links = Array.from(linksByTarget.values()).sort(compareThreadLinkPriority);
  const endpointIds = new Set(snapshot.links.flatMap(({ source, target }) => [source, target]));
  snapshot.endpoints = Object.fromEntries(
    Array.from(validEndpoints).filter(([id]) => endpointIds.has(id)).sort(([left], [right]) => compareIds(left, right))
  );
  return snapshot;
}
function applyThreadLinksSnapshot(byProvider, snapshot) {
  if (snapshot.links.length === 0) return byProvider.delete(snapshot.provider);
  const previous = byProvider.get(snapshot.provider);
  if (previous !== void 0) {
    const unchanged = JSON.stringify(previous) === JSON.stringify(snapshot);
    byProvider.delete(snapshot.provider);
    byProvider.set(snapshot.provider, unchanged ? previous : snapshot);
    return !unchanged;
  }
  while (byProvider.size >= MAX_THREAD_LINKS_PROVIDERS) {
    const oldest = byProvider.keys().next().value;
    if (oldest === void 0) break;
    byProvider.delete(oldest);
  }
  byProvider.set(snapshot.provider, snapshot);
  return true;
}
function subscribeThreadLinks(doc, onSnapshot) {
  let active = true;
  const onEvent = (event) => {
    if (!active) return;
    const detail = "detail" in event ? event.detail : void 0;
    const snapshot = validateThreadLinks(detail);
    if (!snapshot) return;
    onSnapshot(snapshot);
  };
  doc.addEventListener(THREAD_LINKS_EVENT, onEvent);
  const CustomEventCtor = doc.defaultView?.CustomEvent ?? globalThis.CustomEvent;
  if (typeof CustomEventCtor === "function") {
    const request = { version: THREAD_LINKS_VERSION };
    doc.dispatchEvent(new CustomEventCtor(THREAD_LINKS_REQUEST_EVENT, { detail: request }));
  }
  return () => {
    if (!active) return;
    active = false;
    doc.removeEventListener(THREAD_LINKS_EVENT, onEvent);
  };
}

// src/handoff.ts
var EMPTY_MERGED_HANDOFFS = {
  links: [],
  threads: {},
  statuses: {},
  corroborated: []
};
var MAX_HANDOFF_CHAIN = 16;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonEmpty(value, max = 512) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max ? value : void 0;
}
function treeStatus(value) {
  return value === "running" || value === "waiting" || value === "idle" || value === "unknown" ? value : void 0;
}
function compareIds2(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function pairKey(target, source) {
  return `${target}\0${source}`;
}
function recordedLinks(edges, kind) {
  if (!isRecord(edges)) return [];
  const links = [];
  for (const target of Object.keys(edges).sort()) {
    const entry = edges[target];
    if (!nonEmpty(target, 256) || !isRecord(entry)) continue;
    const source = nonEmpty(entry.sourceThreadId, 256);
    if (!source || source === target) continue;
    const at = entry.createdAtMs;
    links.push({
      target,
      source,
      at: typeof at === "number" && Number.isFinite(at) ? at : 0,
      ...kind ? { kind } : {}
    });
  }
  return links;
}
function hostLinksOfTree(tree) {
  if (!tree) return [];
  return [...recordedLinks(tree.handoffs), ...recordedLinks(tree.handoffReturns, "return")];
}
function infoOfNode(node) {
  const info = {};
  const title = nonEmpty(node.title, 4096);
  const agent = nonEmpty(node.harnessId, 128);
  if (title) info.title = title;
  if (agent) info.agent = agent;
  if (typeof node.updatedAtMs === "number" && Number.isFinite(node.updatedAtMs))
    info.updatedAt = node.updatedAtMs;
  if (node.archived === true) info.archived = true;
  return info;
}
function infoOfEndpoint(endpoint) {
  const info = {};
  const title = nonEmpty(endpoint.title, 4096);
  const agent = nonEmpty(endpoint.harnessId, 128);
  if (title) info.title = title;
  if (agent) info.agent = agent;
  if (typeof endpoint.updatedAtMs === "number" && Number.isFinite(endpoint.updatedAtMs))
    info.updatedAt = endpoint.updatedAtMs;
  return info;
}
function parentInTree(tree, threadId) {
  const parents = tree?.parents;
  if (!isRecord(parents) || !Object.hasOwn(parents, threadId)) return void 0;
  const parent = parents[threadId];
  return typeof parent === "string" && parent.trim().length > 0 ? parent : void 0;
}
function sameLevel(tree, left, right) {
  return parentInTree(tree, left) === parentInTree(tree, right);
}
function isArchivedInTree(tree, threadId) {
  const nodes = tree?.nodes;
  if (!isRecord(nodes) || !Object.hasOwn(nodes, threadId)) return false;
  const node = nodes[threadId];
  return isRecord(node) && node.archived === true;
}
function externalSnapshotsOf(external) {
  if (!external) return [];
  const list = Symbol.iterator in external ? Array.from(external) : [external];
  return list.filter((snapshot) => isThreadLinksProvider(snapshot.provider)).sort((left, right) => compareIds2(left.provider, right.provider));
}
function preferEndpoint(candidate, current) {
  const candidateUpdated = typeof candidate.endpoint.updatedAtMs === "number" && Number.isFinite(candidate.endpoint.updatedAtMs) ? candidate.endpoint.updatedAtMs : -1;
  const currentUpdated = typeof current.endpoint.updatedAtMs === "number" && Number.isFinite(current.endpoint.updatedAtMs) ? current.endpoint.updatedAtMs : -1;
  if (candidateUpdated !== currentUpdated) return candidateUpdated > currentUpdated;
  if (candidate.linkAt !== current.linkAt) return candidate.linkAt > current.linkAt;
  return candidate.provider < current.provider;
}
function mergeHandoffs(tree, external) {
  const hostTargets = /* @__PURE__ */ new Set();
  const hostReturns = /* @__PURE__ */ new Set();
  const links = [];
  for (const link of hostLinksOfTree(tree)) {
    if (link.kind === void 0) hostTargets.add(link.target);
    if (!sameLevel(tree, link.target, link.source)) continue;
    if (link.kind === "return") hostReturns.add(pairKey(link.target, link.source));
    links.push(link);
  }
  const snapshots = externalSnapshotsOf(external);
  const winningEndpoints = /* @__PURE__ */ new Map();
  const recordEndpoint = (threadId, endpoint, linkAt, provider) => {
    const candidate = { endpoint, linkAt, provider };
    const current = winningEndpoints.get(threadId);
    if (!current || preferEndpoint(candidate, current)) winningEndpoints.set(threadId, candidate);
  };
  if (snapshots.length > 0) {
    const deduped = /* @__PURE__ */ new Map();
    for (const snapshot of snapshots) {
      const endpoints = snapshot.endpoints;
      if (!Array.isArray(snapshot.links) || !isRecord(endpoints)) continue;
      for (const entry of snapshot.links) {
        if (!isLinkThreadId(entry.target) || !isLinkThreadId(entry.source) || entry.target === entry.source || !isLinkTimestamp(entry.createdAtMs))
          continue;
        if (!Object.hasOwn(endpoints, entry.source) || !Object.hasOwn(endpoints, entry.target))
          continue;
        const sourceEndpoint = endpoints[entry.source];
        const targetEndpoint = endpoints[entry.target];
        if (!isRecord(sourceEndpoint) || !isRecord(targetEndpoint)) continue;
        const link = {
          target: entry.target,
          source: entry.source,
          createdAtMs: entry.createdAtMs
        };
        const current = deduped.get(link.target);
        if (current && !preferThreadLink(link, current.link)) continue;
        deduped.set(link.target, {
          link,
          provider: snapshot.provider,
          sourceEndpoint,
          targetEndpoint
        });
      }
    }
    const ordered = Array.from(deduped.values()).sort(
      (left, right) => compareThreadLinkPriority(left.link, right.link) || compareIds2(left.provider, right.provider)
    );
    for (const { link, provider, sourceEndpoint, targetEndpoint } of ordered) {
      const { target, source, createdAtMs } = link;
      if (hostTargets.has(target) || hostReturns.has(pairKey(target, source))) continue;
      if (!sameLevel(tree, target, source)) continue;
      if (isArchivedInTree(tree, target) || isArchivedInTree(tree, source)) continue;
      links.push({ target, source, at: createdAtMs });
      recordEndpoint(source, sourceEndpoint, createdAtMs, provider);
      recordEndpoint(target, targetEndpoint, createdAtMs, provider);
    }
  }
  if (links.length === 0) return EMPTY_MERGED_HANDOFFS;
  links.sort(
    (left, right) => compareIds2(left.target, right.target) || Number(left.kind === "return") - Number(right.kind === "return") || compareIds2(left.source, right.source)
  );
  const threadEntries = [];
  const statusEntries = [];
  const corroborated = [];
  const nodes = tree?.nodes;
  const anySnapshotEndpoint = (threadId) => {
    for (const snapshot of snapshots) {
      const endpoints = snapshot.endpoints;
      if (isRecord(endpoints) && Object.hasOwn(endpoints, threadId) && isRecord(endpoints[threadId]))
        return endpoints[threadId];
    }
    return void 0;
  };
  for (const threadId of [...handoffMembers(links)].sort()) {
    const node = isRecord(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : void 0;
    const winning = winningEndpoints.get(threadId)?.endpoint;
    const fallbackEndpoint = winning ?? anySnapshotEndpoint(threadId);
    if (isRecord(fallbackEndpoint)) corroborated.push(threadId);
    if (isRecord(node)) {
      threadEntries.push([threadId, infoOfNode(node)]);
      const status = treeStatus(node.status);
      if (status) statusEntries.push([threadId, status]);
    } else if (isRecord(fallbackEndpoint)) {
      threadEntries.push([threadId, infoOfEndpoint(fallbackEndpoint)]);
      const status = treeStatus(fallbackEndpoint.status);
      if (status) statusEntries.push([threadId, status]);
    }
  }
  return {
    links,
    threads: Object.fromEntries(threadEntries),
    statuses: Object.fromEntries(statusEntries),
    corroborated
  };
}
function sameHandoffs(left, right) {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}
function handoffMembers(links) {
  const members = /* @__PURE__ */ new Set();
  for (const { target, source } of links) members.add(target).add(source);
  return members;
}
var chainOrigins = /* @__PURE__ */ new WeakMap();
function handoffChains(links, include, scopeOf) {
  const parent = /* @__PURE__ */ new Map();
  const find = (id) => {
    let root = id;
    for (let next = parent.get(root); next !== void 0 && next !== root; next = parent.get(root))
      root = next;
    for (let node = id; node !== root; ) {
      const next = parent.get(node) ?? root;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  const received = /* @__PURE__ */ new Map();
  const handed = /* @__PURE__ */ new Set();
  for (const { target, source, at, kind } of links) {
    if (scopeOf && scopeOf(target) !== scopeOf(source)) continue;
    if (!parent.has(target)) parent.set(target, target);
    if (!parent.has(source)) parent.set(source, source);
    const a = find(target);
    const b = find(source);
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
    const back = kind === "return";
    if (!back) handed.add(target);
    const current = received.get(target);
    if (!current || at > current.at || at === current.at && back && !current.back)
      received.set(target, { at, back });
  }
  const groups = /* @__PURE__ */ new Map();
  for (const id of parent.keys()) {
    if (!include(id)) continue;
    const root = find(id);
    let members = groups.get(root);
    if (!members) groups.set(root, members = []);
    members.push(id);
  }
  const receivedAt = (threadId) => received.get(threadId)?.at ?? Number.NEGATIVE_INFINITY;
  const gotBack = (threadId) => received.get(threadId)?.back === true;
  const chains = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort(
      (left, right) => (
        // Newest first; a Thread that never received context sorts last.
        (receivedAt(left) < receivedAt(right) ? 1 : receivedAt(left) > receivedAt(right) ? -1 : 0) || Number(gotBack(right)) - Number(gotBack(left)) || compareIds2(left, right)
      )
    );
    const chain = members.slice(0, MAX_HANDOFF_CHAIN);
    let started;
    for (let index = chain.length - 1; index >= 0 && started === void 0; index -= 1) {
      const threadId = chain[index];
      if (threadId !== void 0 && !handed.has(threadId)) started = threadId;
    }
    if (started !== void 0 && started !== chain[chain.length - 1])
      chainOrigins.set(chain, started);
    chains.push(chain);
  }
  return chains.sort((left, right) => compareIds2(left[0] ?? "", right[0] ?? ""));
}
function handoffChainKey(chain) {
  return chainOrigins.get(chain) ?? chain[chain.length - 1] ?? "";
}
function handoffChainKeyAmong(chain, kept) {
  const key = handoffChainKey(chain);
  return kept.includes(key) ? key : kept[kept.length - 1] ?? "";
}
var HANDED_OFF_SEPARATOR = " \xB7 ";
function handedOffCount(count, chinese) {
  return chinese ? `${String(count)} \u4E2A\u5DF2\u8F6C\u63A5\u4F1A\u8BDD` : `${String(count)} handed-off session${count === 1 ? "" : "s"}`;
}
function handedOffParts(fold, chinese) {
  if (fold.expanded) return [{ text: chinese ? "\u6536\u8D77\u5DF2\u8F6C\u63A5\u4F1A\u8BDD" : "Collapse handed-off sessions" }];
  const parts = [{ text: handedOffCount(fold.count, chinese) }];
  if (fold.running > 0)
    parts.push({
      text: chinese ? `${String(fold.running)} \u8FD0\u884C\u4E2D` : `${String(fold.running)} running`,
      activity: "running"
    });
  if (fold.pending > 0)
    parts.push({
      text: chinese ? `${String(fold.pending)} \u5F85\u5904\u7406` : `${String(fold.pending)} waiting`,
      activity: "pending"
    });
  if (fold.unread > 0)
    parts.push({
      text: chinese ? `${String(fold.unread)} \u672A\u8BFB` : `${String(fold.unread)} unread`,
      activity: "unread"
    });
  const below = [];
  const { pending, running } = fold.children;
  if (pending > 0)
    below.push({
      text: chinese ? `${String(pending)} \u5F85\u5904\u7406` : `${String(pending)} waiting`,
      activity: "pending"
    });
  if (running > 0)
    below.push({
      text: chinese ? `${String(running)} \u8FD0\u884C\u4E2D` : `${String(running)} running`,
      activity: "running"
    });
  const [first, ...rest] = below;
  if (first) parts.push({ lead: chinese ? "\u5B50\u4F1A\u8BDD " : "children: ", ...first }, ...rest);
  return parts;
}
function handedOffLabel(title, fold, chinese) {
  const said = fold.expanded ? handedOffCount(fold.count, chinese) : handedOffParts(fold, chinese).map((part) => `${part.lead ?? ""}${part.text}`).join(HANDED_OFF_SEPARATOR);
  return chinese ? `${title}\uFF0C${said}\uFF0C${fold.expanded ? "\u6536\u8D77" : "\u5C55\u5F00"}` : `${title}, ${said}, ${fold.expanded ? "collapse" : "expand"}`;
}

// src/path-color.ts
var PATH_COLOR_SETTING = "pathColor";
var PATH_COLORS = [
  "neutral",
  "accent",
  "purple",
  "blue",
  "cyan",
  "green",
  "amber",
  "rose"
];
var PATH_COLOR_VALUES = {
  purple: ["#751ed9", "#b377f8"],
  blue: ["#2563eb", "#60a5fa"],
  cyan: ["#0e7490", "#22d3ee"],
  green: ["#15803d", "#4ade80"],
  amber: ["#b45309", "#fbbf24"],
  rose: ["#e11d48", "#fb7185"]
};
var PATH_DIM_SHARE = 35;
function pathColorOf(values) {
  const value = typeof values === "object" && values !== null ? values[PATH_COLOR_SETTING] : void 0;
  return PATH_COLORS.find((color) => color === value) ?? "neutral";
}
function pathColorStyle(attribute, accent) {
  return [
    `:root {
  --cxh-path-dim-share: ${String(PATH_DIM_SHARE)}%;
}
`,
    ...PATH_COLORS.flatMap((color) => {
      if (color === "neutral") return [];
      const value = color === "accent" ? accent : `light-dark(${PATH_COLOR_VALUES[color][0]}, ${PATH_COLOR_VALUES[color][1]})`;
      return [`[${attribute(color)}] {
  --cxh-path-color: ${value};
}
`];
    })
  ].join("\n");
}

// src/web/sidebar-observer.ts
var SIDEBAR_REGION_SELECTOR = '[data-cx-region="sidebar"]';
var SIDEBAR_REGION_ATTRIBUTE = "data-cx-region";
function createSidebarObserver(root, view, options) {
  const ObserverCtor = view.MutationObserver ?? globalThis.MutationObserver;
  const contentFilter = options.attributeFilter ? [...options.attributeFilter] : void 0;
  const waitingFilter = contentFilter ? [.../* @__PURE__ */ new Set([...contentFilter, SIDEBAR_REGION_ATTRIBUTE])] : [SIDEBAR_REGION_ATTRIBUTE];
  const sidebarObserveOptions = contentFilter ? { subtree: true, childList: true, attributes: true, attributeFilter: contentFilter } : { subtree: true, childList: true };
  const waitingObserveOptions = {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: waitingFilter
  };
  let running = false;
  let sidebar = null;
  let observedParent = null;
  const contentObserver = ObserverCtor ? new ObserverCtor((mutations) => {
    if (!running) return;
    if (sidebar === null) {
      const found = root.querySelector(SIDEBAR_REGION_SELECTOR);
      if (found) {
        attach(found);
        options.onSidebarChange?.(found);
        return;
      }
      options.onMutations(mutations, false);
      return;
    }
    options.onMutations(mutations, true);
  }) : null;
  const lifecycleObserver = ObserverCtor ? new ObserverCtor(() => {
    if (!running) return;
    if (sidebar && sidebar.isConnected && sidebar.matches(SIDEBAR_REGION_SELECTOR)) {
      if (sidebar.parentElement !== observedParent) attach(sidebar);
      return;
    }
    const next = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (next) {
      attach(next);
      options.onSidebarChange?.(next);
    } else {
      enterWaiting();
      options.onSidebarChange?.(null);
    }
  }) : null;
  const attach = (element) => {
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
    sidebar = element;
    observedParent = element.parentElement;
    contentObserver?.observe(element, sidebarObserveOptions);
    if (lifecycleObserver) {
      lifecycleObserver.observe(element, {
        attributes: true,
        attributeFilter: [SIDEBAR_REGION_ATTRIBUTE],
        subtree: false
      });
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        lifecycleObserver.observe(parent, { childList: true, subtree: false });
      }
    }
  };
  const enterWaiting = () => {
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
    sidebar = null;
    observedParent = null;
    if (root.documentElement) contentObserver?.observe(root.documentElement, waitingObserveOptions);
  };
  const start = () => {
    if (running) return;
    running = true;
    const found = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (found) attach(found);
    else enterWaiting();
  };
  const stop = () => {
    if (!running) return;
    running = false;
    sidebar = null;
    observedParent = null;
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
  };
  const current = () => sidebar && sidebar.isConnected && sidebar.matches(SIDEBAR_REGION_SELECTOR) ? sidebar : null;
  if (options.active !== false) start();
  return { start, stop, current };
}

// src/web/path-web.ts
var BRANCH_ATTRIBUTE = "data-thread-branch";
var GUIDE_ATTRIBUTE = "data-thread-guide";
var GUIDE_GROUP_SELECTOR = `[role="group"][${GUIDE_ATTRIBUTE}]`;
var MOUNT_ATTRIBUTE2 = "data-cx-web-ext-mount";
var MOUNT_SELECTOR2 = `[${MOUNT_ATTRIBUTE2}]`;
var SIDEBAR_REGION_SELECTOR2 = '[data-cx-region="sidebar"]';
var SIBLINGS_SELECTOR = ':is([data-cxh-level="child"], [data-cxh-level="group"])';
var SIBLING_ATTRIBUTE = "data-cxh-sibling";
var GROUP_ROOT_ATTRIBUTE = "data-group-thread-branch";
var RAISED_ATTRIBUTE = "data-cxh-raised-seat";
var WRAPPER_ATTRIBUTE = "data-thread";
var FOLD_CLASS = "cxh-group-fold";
var FOOTER_CLASS = "cxh-native-group-former";
var MEMBERS_CLASS = "cxh-group-members";
var FORMER_CLASS = "cxh-group-former";
var FORMER_LINE_CLASS = "cxh-group-former-fold";
var GROUP_ROW_SELECTOR = '[role="treeitem"][data-group-room-id]';
var MIRROR_PLACE_ATTRIBUTE = "data-cxh-path";
var MIRROR_TONE_ATTRIBUTE = "data-cxh-tone";
var WEB_ACCENT = "var(--dsw-alias-state-business-primary, #0285ff)";
var MAX_ANCESTRY = 64;
var PLACE_MARKS = { group: "path", pass: "path-pass", turn: "path-turn" };
var TONE_MARKS = { dim: "tone-dim", full: "tone-full" };
function siblingUnitOf(branch) {
  const unit = branch.parentElement;
  return unit?.hasAttribute(SIBLING_ATTRIBUTE) && unit.parentElement?.matches(SIBLINGS_SELECTOR) ? unit : null;
}
var holdsGroup = (element) => element.hasAttribute(GROUP_ROOT_ATTRIBUTE) || element.classList.contains(FOLD_CLASS);
var isDrawnGroup = (element) => element.classList.contains(FOLD_CLASS) && !element.classList.contains(FOOTER_CLASS);
var isGroupRoot = (element) => element.hasAttribute(GROUP_ROOT_ATTRIBUTE) || isDrawnGroup(element);
function slotOf(branch) {
  const wrapper = branch.parentElement;
  return wrapper?.hasAttribute(WRAPPER_ATTRIBUTE) || wrapper?.hasAttribute(RAISED_ATTRIBUTE) ? wrapper : branch;
}
var isSlot = (element) => element.hasAttribute(BRANCH_ATTRIBUTE) || element.hasAttribute(WRAPPER_ATTRIBUTE) || element.hasAttribute(RAISED_ATTRIBUTE);
var drawsGuides = (group) => group.hasAttribute(GUIDE_ATTRIBUTE) || group.classList.contains(MEMBERS_CLASS) || group.classList.contains(FORMER_CLASS);
function* slotsAbove(anchor) {
  for (let above = anchor.previousElementSibling; above; above = above.previousElementSibling) {
    if (isSlot(above) || above.classList.contains(FORMER_LINE_CLASS)) yield above;
    else if (above.classList.contains(MEMBERS_CLASS)) yield* [...above.children].filter(isSlot);
  }
  const section = anchor.parentElement;
  if (section?.classList.contains(FORMER_CLASS)) yield* slotsAbove(section);
}
function parentBranch(branch) {
  const host = siblingUnitOf(branch)?.parentElement?.parentElement;
  if (host) return parentBranch(host);
  const group = slotOf(branch).parentElement;
  const parent = group?.parentElement;
  if (!group || !parent || group.getAttribute("role") !== "group") return null;
  return parent.hasAttribute(BRANCH_ATTRIBUTE) || holdsGroup(parent) ? parent : null;
}
function isBelow(branch, group, inGroup) {
  if (!branch.contains(group)) return false;
  if (!inGroup) return true;
  const unit = group.closest(`[${SIBLING_ATTRIBUTE}="older"]`);
  if (unit === null || !branch.contains(unit)) return true;
  return unit.parentElement?.parentElement !== branch;
}
function pass(way, slot) {
  way.set(slot, "pass");
  const siblings = slot.querySelector(`:scope > ${SIBLINGS_SELECTOR}`);
  if (!siblings) return;
  way.set(siblings, "pass");
  for (const unit of siblings.children)
    if (unit.getAttribute(SIBLING_ATTRIBUTE) === "older") way.set(unit, "pass");
}
function wayFrom(branch) {
  const way = /* @__PURE__ */ new Map();
  for (let current = branch, parent = parentBranch(current); parent; ) {
    const unit = siblingUnitOf(current);
    const siblings = unit?.parentElement ?? null;
    const host = siblings?.parentElement ?? null;
    const anchor = unit && host ? host : slotOf(current);
    const group = anchor.parentElement;
    if (group && drawsGuides(group)) {
      if (group.hasAttribute(GUIDE_ATTRIBUTE)) way.set(group, "group");
      for (const above of slotsAbove(anchor)) pass(way, above);
      if (isSlot(anchor)) {
        if (!unit || !siblings || unit.getAttribute(SIBLING_ATTRIBUTE) !== "older") {
          way.set(anchor, "turn");
        } else {
          way.set(anchor, "pass");
          way.set(siblings, "pass");
          for (let before = unit.previousElementSibling; before; before = before.previousElementSibling)
            if (before.getAttribute(SIBLING_ATTRIBUTE) === "older") way.set(before, "pass");
          way.set(unit, "turn");
        }
      }
    }
    current = parent;
    parent = parentBranch(current);
  }
  return way;
}
function repaintsGuide(branch, view) {
  const guide = view.getComputedStyle(branch, "::before");
  const read = (name) => (guide.getPropertyValue(name) || guide.getPropertyValue(`-webkit-${name}`)).trim();
  const content = guide.getPropertyValue("content").trim();
  const mask = read("mask-image");
  return content !== "" && content !== "none" && content !== "normal" && /^linear-gradient\(/u.test(mask) && /\burl\(/u.test(mask) && /^1px\b/u.test(read("mask-size")) && view.getComputedStyle(branch).getPropertyValue("--dsh-thread-icon-center-y").trim() !== "";
}
var elementOf = (node) => node?.nodeType === 1 ? node : node?.parentElement ?? null;
function marking(api, names, mirrorAttribute) {
  const marked = /* @__PURE__ */ new Map();
  const tagged = /* @__PURE__ */ new Map();
  const mark = (element, value) => {
    const current = marked.get(element);
    if (current === value) return;
    if (current) api.dom.unmark(element, names[current]);
    if (value) {
      api.dom.mark(element, names[value]);
      marked.set(element, value);
    } else {
      marked.delete(element);
    }
  };
  const tag = (element, value) => {
    if (value) {
      if (element.getAttribute(mirrorAttribute) !== value)
        element.setAttribute(mirrorAttribute, value);
      tagged.set(element, value);
    } else {
      element.removeAttribute(mirrorAttribute);
      tagged.delete(element);
    }
  };
  return {
    /** Gives every element of `next` its value, and takes it away from every other one. */
    show(next) {
      for (const element of [...marked.keys()]) if (!next.has(element)) mark(element, null);
      for (const element of [...tagged.keys()]) if (!next.has(element)) tag(element, null);
      for (const [element, value] of next) {
        if (element.closest(MOUNT_SELECTOR2)) tag(element, value);
        else mark(element, value);
      }
    },
    /** Takes every mark away; after an abort, the host has taken its own away itself. */
    clear(aborted) {
      if (!aborted) for (const element of [...marked.keys()]) mark(element, null);
      marked.clear();
      for (const element of [...tagged.keys()]) tag(element, null);
    }
  };
}
function activateWebPath(api, options = {}) {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const { session, storage } = api;
  let disposed = false;
  let openThreadId = null;
  let parents = {};
  let color = "neutral";
  let scheduled = false;
  let rafId;
  let palette;
  const places = marking(api, PLACE_MARKS, MIRROR_PLACE_ATTRIBUTE);
  const tones = marking(api, TONE_MARKS, MIRROR_TONE_ATTRIBUTE);
  const stops = [];
  const warn = (message, error) => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };
  const lineage = (branch) => {
    const ids = [];
    for (let current = branch; current; current = parentBranch(current)) {
      const id = current.getAttribute(BRANCH_ATTRIBUTE);
      if (id !== null) ids.push(id);
    }
    return ids;
  };
  const parentOf = (threadId) => {
    const parent = Object.hasOwn(parents, threadId) ? parents[threadId] : void 0;
    return typeof parent === "string" ? parent : void 0;
  };
  const reportedWay = (threadId) => {
    const way = [threadId];
    for (let parent = parentOf(threadId); parent !== void 0 && !way.includes(parent) && way.length <= MAX_ANCESTRY; parent = parentOf(parent))
      way.push(parent);
    return way;
  };
  const endsAt = (branch, way) => {
    const threadId = branch.getAttribute(BRANCH_ATTRIBUTE);
    if (threadId === openThreadId) return true;
    const at = threadId === null ? -1 : way.indexOf(threadId);
    const shown = `:scope > [role="group"] > :is([${BRANCH_ATTRIBUTE}], [${WRAPPER_ATTRIBUTE}])`;
    if (at <= 0 || branch.querySelector(shown)) return false;
    return lineage(branch).every((id, index) => way[at + index] === id);
  };
  const guidesOf = (top) => {
    const mount = top.closest(MOUNT_SELECTOR2);
    const inGroup = isGroupRoot(top);
    const groups = [...top.querySelectorAll(GUIDE_GROUP_SELECTOR)].filter((group) => {
      const own = group.closest(MOUNT_SELECTOR2);
      if (inGroup) return own === null || own.getAttribute(MOUNT_ATTRIBUTE2) === api.id;
      return own === mount || own !== null && own.matches(SIBLINGS_SELECTOR) && top !== own;
    });
    return isDrawnGroup(top) ? [top, ...groups] : groups;
  };
  const groupRowOf = (root2) => {
    if (root2.hasAttribute(GROUP_ROOT_ATTRIBUTE)) return root2.querySelector(GROUP_ROW_SELECTOR);
    const rows = root2.parentElement?.querySelectorAll(GROUP_ROW_SELECTOR) ?? [];
    return [...rows].find((row) => !root2.contains(row)) ?? null;
  };
  const apply = () => {
    scheduled = false;
    rafId = void 0;
    if (disposed || api.signal.aborted) return;
    const way = /* @__PURE__ */ new Map();
    const toned = /* @__PURE__ */ new Map();
    if (palette) {
      const scope = root.querySelector(SIDEBAR_REGION_SELECTOR2) ?? root;
      if (openThreadId !== null) {
        const hidden = `[data-cx-ext-${api.id}-hidden], [data-cx-ext-${api.id}-grouped], [data-cxh-hidden]`;
        const branches = [...scope.querySelectorAll(`[${BRANCH_ATTRIBUTE}]`)].filter((branch) => {
          const mount = branch.closest(MOUNT_SELECTOR2);
          if (mount && mount.getAttribute(MOUNT_ATTRIBUTE2) !== api.id) return false;
          const hiddenBranch = branch.closest(hidden);
          return !hiddenBranch || parentBranch(hiddenBranch) === null;
        });
        const shown = branches.filter((branch) => branch.getAttribute(BRANCH_ATTRIBUTE) === openThreadId).map(lineage).reduce((deepest, ids) => ids.length > deepest.length ? ids : deepest, []);
        const up = shown.length > 0 ? shown : reportedWay(openThreadId);
        for (const branch of branches) {
          if (!endsAt(branch, up)) continue;
          for (const [element, place] of wayFrom(branch)) way.set(element, place);
          let top = branch;
          for (let parent = parentBranch(top); parent; parent = parentBranch(top)) top = parent;
          const open = branch.getAttribute(BRANCH_ATTRIBUTE) === openThreadId;
          const inGroup = isGroupRoot(top);
          for (const group of guidesOf(top)) {
            if (open && isBelow(branch, group, inGroup)) toned.set(group, "full");
            else if (toned.get(group) !== "full") toned.set(group, "dim");
          }
        }
      } else {
        for (const candidate of scope.querySelectorAll(
          `[${GROUP_ROOT_ATTRIBUTE}], .${FOLD_CLASS}`
        )) {
          if (!isGroupRoot(candidate) || groupRowOf(candidate)?.getAttribute("aria-selected") !== "true")
            continue;
          for (const group of guidesOf(candidate)) toned.set(group, "full");
        }
      }
      const sample = [...toned.keys()].map((group) => group.querySelector(`:scope > [${BRANCH_ATTRIBUTE}]`)).find((branch) => branch !== null);
      if (sample && !repaintsGuide(sample, view)) {
        way.clear();
        toned.clear();
      }
    }
    places.show(way);
    tones.show(toned);
  };
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(apply);
    else queueMicrotask(apply);
  };
  const touchesTreeFallback = (mutation) => {
    if (mutation.type === "attributes") return mutation.attributeName !== "data-cx-region";
    if (elementOf(mutation.target)?.closest(SIDEBAR_REGION_SELECTOR2)) return true;
    return [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) => node.nodeType === 1 && (node.matches(`[${BRANCH_ATTRIBUTE}], ${SIDEBAR_REGION_SELECTOR2}`) || node.querySelector(`[${BRANCH_ATTRIBUTE}]`) !== null)
    );
  };
  const sidebarObserver = createSidebarObserver(root, view, {
    // The group's row says whether the group chat is open.
    attributeFilter: [BRANCH_ATTRIBUTE, GUIDE_ATTRIBUTE, "data-cxh-hidden", "aria-selected"],
    onMutations(mutations, attached) {
      if (disposed) return;
      if (attached ? mutations.length > 0 : mutations.some(touchesTreeFallback)) schedule();
    },
    onSidebarChange() {
      if (!disposed) schedule();
    }
  });
  const showThread = (threadId) => {
    if (threadId === openThreadId) return;
    openThreadId = threadId;
    schedule();
  };
  const showColor = (next) => {
    if (disposed || api.signal.aborted || next === color) return;
    const previous = color;
    color = next;
    if (previous !== "neutral") api.dom.unmark(root.documentElement, `path-${previous}`);
    if (next !== "neutral") api.dom.mark(root.documentElement, `path-${next}`);
  };
  const mountPalette = () => {
    try {
      palette = api.dom.mount(root.head ?? root.documentElement);
    } catch (error) {
      warn("codexhost could not add the extension's path colors", error);
    }
    if (!palette) return;
    const style = root.createElement("style");
    style.textContent = pathColorStyle(
      (picked) => `data-cx-ext-${api.id}-path-${picked}`,
      WEB_ACCENT
    );
    palette.container.append(style);
  };
  mountPalette();
  if (typeof session?.getActive === "function" && typeof session.onChange === "function") {
    try {
      stops.push(session.onChange((active) => showThread(active?.id ?? null)));
      showThread(session.getActive()?.id ?? null);
    } catch (error) {
      warn("codexhost could not report the open Thread", error);
    }
  }
  if (typeof api.threads?.watchTree === "function") {
    try {
      stops.push(
        api.threads.watchTree((tree) => {
          const reported = tree?.parents;
          parents = typeof reported === "object" && reported !== null ? reported : {};
          schedule();
        })
      );
    } catch (error) {
      warn("codexhost could not report the Thread tree", error);
    }
  }
  if (typeof storage?.get === "function" && typeof storage.onChange === "function") {
    let saved = false;
    try {
      stops.push(
        storage.onChange((values) => {
          saved = true;
          showColor(pathColorOf(values));
        })
      );
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = storage.get;
    new Promise((resolve) => resolve(read.call(storage))).then(
      (values) => {
        if (!saved) showColor(pathColorOf(values));
      },
      (error) => warn("codexhost could not read the extension's settings", error)
    );
  }
  schedule();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    sidebarObserver.stop();
    if (rafId !== void 0) view.cancelAnimationFrame?.(rafId);
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
      }
    }
    places.clear(api.signal.aborted);
    tones.clear(api.signal.aborted);
    if (!api.signal.aborted && color !== "neutral")
      api.dom.unmark(root.documentElement, `path-${color}`);
    color = "neutral";
    palette?.dispose();
  };
  api.track(dispose);
  return dispose;
}

// src/web/handoff-web.ts
var BRANCH_SELECTOR2 = "[data-thread-branch]";
var ROW_SELECTOR3 = "[data-row-key]";
var ICON_SELECTOR2 = "[data-harness-id]";
var ICON_STAND_INS = [
  `[${PLACEHOLDER_ICON_ATTRIBUTE}]`,
  "[data-thread-icon-toggle]",
  "[data-role-avatar]",
  "[data-group-prefix]",
  "[data-role-badge]"
];
var ICON_MARK_ATTRIBUTE = "data-cxh-icon";
var TITLE_PREFIXES = ["[data-group-prefix]", "[data-role-badge]", "[data-cxh-seat-badge]"];
var TITLE_SELECTOR2 = "[data-session-title]";
var SUMMARY_SELECTOR2 = "[data-thread-summary]";
var PREFIX_ATTRIBUTE = "data-group-prefix";
var PREFIX_SELECTOR = `[${PREFIX_ATTRIBUTE}]`;
var MIRROR_PREFIX_ATTRIBUTE = "data-cxh-group-prefix";
var PINNED_ROW_ATTRIBUTE2 = "data-thread-pinned";
var PINNED_LIST_SELECTOR = '[data-sidebar-pinned="true"]';
var PINNED_MARK_SELECTOR = "[data-sidebar-pinned]";
var SIDEBAR_REGION_SELECTOR3 = '[data-cx-region="sidebar"]';
var GROUP_CLASS = "cxh-handoff";
var UNIT_CLASS = "cxh-handoff-unit";
var ADOPTED_CHILDREN_CLASS = "cxh-adopted-children";
var ADOPTED_CHILD_CLASS = "cxh-adopted-child";
var FOLD_CLASS2 = "cxh-handoff-fold";
var SUMMARY_CLASS = "cxh-handoff-summary";
var FOLD_ATTRIBUTE = "data-handoff-fold";
var HANDED_OFF_ATTRIBUTE = "data-cxh-handed-off";
var MIRROR_HIDDEN_ATTRIBUTE = "data-cxh-hidden";
var MIRROR_GUIDE_END_ATTRIBUTE = "data-cxh-guide-end";
var RAISED_SEAT_ATTRIBUTE = "data-cxh-raised-seat";
var GROUPED_MARK_ATTRIBUTE = "data-cx-ext-sidebar-thread-tree-grouped";
var WORKSPACE_INDENT_PROPERTY = "--dsh-workspace-indent";
var THREAD_INDENT_PROPERTY2 = "--dsh-thread-indent";
var GROUP_AXIS_PROPERTY = "--cxh-group-axis";
var NATIVE_MEMBERS_ATTRIBUTE = "data-group-members-of";
var NATIVE_MEMBER_ID_ATTRIBUTE = "data-group-member-id";
var NATIVE_DELEGATED_ATTRIBUTE = "data-group-delegated-thread-id";
var NATIVE_DELEGATED_GUIDE_ATTRIBUTE = "data-delegated-guide";
var NATIVE_THREAD_BRANCH_ATTRIBUTE = "data-group-thread-branch";
var ACTIVITY_GROUP_KEY = "activity-group:";
var NATIVE_MEMBER_INDENT = "48px";
var LEVEL_ATTRIBUTE = "data-cxh-level";
var SIBLING_ATTRIBUTE2 = "data-cxh-sibling";
var GUIDES_ATTRIBUTE = "data-cxh-guides";
var LEAD_ATTRIBUTE = "data-cxh-lead";
var GUIDE_END_ATTRIBUTE = "data-cxh-guide";
var GUIDE_SELECTOR2 = '[role="group"][data-thread-guide]';
var ELBOW_LEAVES_PX = 5;
var DRAWN_STATE_ATTRIBUTE = "data-cxh-thread-status";
var ROW_GAP_PX = 2;
var ICON_PX2 = 14;
var MAX_ANCESTRY2 = 64;
var WEB_HANDOFF_FOLDS_KEY = "codexhost.sidebar-thread-tree.web-handoff-folds.v1";
var MAX_REMEMBERED_FOLDS = 200;
function threadIdOfRowKey(key) {
  if (!key) return null;
  const colon = key.indexOf(":");
  if (colon <= 0) return null;
  const kind = key.slice(0, colon);
  if (kind === "workspace" || kind === "section" || kind === "host" || kind === "overflow" || kind === "search") {
    return null;
  }
  if (kind === "group" || kind === "recent-group" || kind === "pinned-group" || kind === "activity-group") {
    const secondColon = key.indexOf(":", colon + 1);
    if (secondColon <= colon + 1) return null;
    const roomId = key.slice(colon + 1, secondColon);
    const tail = key.slice(secondColon + 1);
    if (!roomId.trim() || !tail.trim() || tail.startsWith("overflow-children:") || tail.startsWith("member:") || tail.startsWith("more:") || tail.startsWith("delegated:")) {
      return null;
    }
    return tail;
  }
  if (kind === "linked") {
    const lastColon = key.lastIndexOf(":");
    if (lastColon <= colon + 1) return null;
    const scope = key.slice(colon + 1, lastColon);
    if (!scope.trim() || scope === "overflow-children" || scope.endsWith(":overflow-children")) {
      return null;
    }
    const id2 = key.slice(lastColon + 1);
    return id2.trim() ? id2 : null;
  }
  const id = key.slice(colon + 1);
  if (id.startsWith("overflow-children:")) return null;
  return id.trim() ? id : null;
}
function threadIdOfRow(row, branch) {
  const key = row?.getAttribute("data-row-key") ?? row?.getAttribute(MIRROR_KEY_ATTRIBUTE) ?? null;
  const parsed = threadIdOfRowKey(key);
  if (key !== null && parsed === null) return null;
  const owner = branch ?? (row ? (() => {
    const closest = row.closest(`[role="group"], ${BRANCH_SELECTOR2}`);
    return closest?.hasAttribute("data-thread-branch") ? closest : null;
  })() : null);
  const branchId = owner?.getAttribute("data-thread-branch")?.trim() ?? "";
  if (branchId && branchId !== "true") return branchId;
  return parsed;
}
function layoutOffset(element) {
  let x = 0;
  let y = 0;
  for (let node = element; node; node = node.offsetParent) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return { x, y };
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function busyThreads(handoffs) {
  const busy = /* @__PURE__ */ new Map();
  for (const [threadId, status] of Object.entries(handoffs.statuses)) {
    if (status === "running" || status === "waiting") busy.set(threadId, status);
  }
  return busy;
}
function setAttribute(element, name, value) {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
function activateWebHandoffs(api, options = {}) {
  const threads = api.threads;
  if (!threads) return () => void 0;
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const now = options.now ?? Date.now;
  let disposed = false;
  let applyScheduled = false;
  let rafId;
  const groups = /* @__PURE__ */ new Map();
  const mirrors = watchMirrors(view, () => {
    scheduleApply();
  });
  const marks = /* @__PURE__ */ new Map();
  const resizeObserver = typeof view.ResizeObserver === "function" ? new view.ResizeObserver(() => {
    scheduleApply();
  }) : null;
  const observedHosts = /* @__PURE__ */ new Set();
  const guideEnds = /* @__PURE__ */ new Set();
  const setGuideEnds = (next) => {
    for (const element of [...guideEnds]) {
      if (next.has(element)) continue;
      api.dom.unmark(element, "guide-end");
      guideEnds.delete(element);
    }
    for (const element of next) {
      if (guideEnds.has(element)) continue;
      api.dom.mark(element, "guide-end");
      guideEnds.add(element);
    }
  };
  const mirrorHidden = /* @__PURE__ */ new Set();
  const setMirrorHidden = (next) => {
    for (const element of [...mirrorHidden]) {
      if (next.has(element)) continue;
      element.removeAttribute(MIRROR_HIDDEN_ATTRIBUTE);
      mirrorHidden.delete(element);
    }
    for (const element of next) {
      if (mirrorHidden.has(element)) continue;
      element.setAttribute(MIRROR_HIDDEN_ATTRIBUTE, "");
      mirrorHidden.add(element);
    }
  };
  const mirrorGuideEnds = /* @__PURE__ */ new Set();
  const setMirrorGuideEnds = (next) => {
    for (const element of [...mirrorGuideEnds]) {
      if (next.has(element)) continue;
      element.removeAttribute(MIRROR_GUIDE_END_ATTRIBUTE);
      mirrorGuideEnds.delete(element);
    }
    for (const element of next) {
      if (mirrorGuideEnds.has(element)) continue;
      element.setAttribute(MIRROR_GUIDE_END_ATTRIBUTE, "");
      mirrorGuideEnds.add(element);
    }
  };
  const setMark = (element, mark) => {
    const current = marks.get(element);
    if (current === mark) return;
    if (current) api.dom.unmark(element, current);
    if (mark) {
      api.dom.mark(element, mark);
      marks.set(element, mark);
    } else {
      marks.delete(element);
    }
  };
  let latestTree;
  const parentOf = (threadId) => {
    const parents = latestTree?.parents;
    if (!isRecord2(parents) || !Object.hasOwn(parents, threadId)) return void 0;
    const parent = parents[threadId];
    return typeof parent === "string" && parent.trim() ? parent : void 0;
  };
  let treeChildren;
  const treeChildrenOf = (threadId) => {
    let index = treeChildren;
    if (!index || index.tree !== latestTree) {
      const of = /* @__PURE__ */ new Map();
      const nodes = latestTree?.nodes;
      const parents = latestTree?.parents;
      if (isRecord2(nodes) && isRecord2(parents))
        for (const [childId, parentId] of Object.entries(parents)) {
          const node = Object.hasOwn(nodes, childId) ? nodes[childId] : void 0;
          if (typeof parentId !== "string" || !isRecord2(node) || node.archived === true) continue;
          let siblings = of.get(parentId);
          if (!siblings) of.set(parentId, siblings = []);
          siblings.push(childId);
        }
      index = treeChildren = { tree: latestTree, of };
    }
    return index.of.get(threadId) ?? [];
  };
  const busyBelow = (threadIds) => {
    const counts = { pending: 0, running: 0 };
    const nodes = latestTree?.nodes;
    if (!isRecord2(nodes)) return counts;
    const seen = new Set(threadIds);
    const queue = threadIds.flatMap(treeChildrenOf);
    for (let next = queue.shift(); next !== void 0; next = queue.shift()) {
      if (seen.has(next)) continue;
      seen.add(next);
      const node = nodes[next];
      const status = isRecord2(node) ? node.status : void 0;
      if (status === "waiting") counts.pending += 1;
      else if (status === "running") counts.running += 1;
      queue.push(...treeChildrenOf(next));
    }
    return counts;
  };
  const externalLinks = /* @__PURE__ */ new Map();
  let handoffs = EMPTY_MERGED_HANDOFFS;
  let busy = /* @__PURE__ */ new Map();
  let activeThreadId = null;
  const local = (() => {
    try {
      return view.localStorage;
    } catch {
      return null;
    }
  })();
  const rememberedFolds = (() => {
    try {
      const saved = JSON.parse(local?.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "[]");
      if (Array.isArray(saved))
        return new Set(saved.filter((id) => typeof id === "string" && id !== ""));
    } catch {
    }
    return /* @__PURE__ */ new Set();
  })();
  const revealedFolds = /* @__PURE__ */ new Set();
  const foldsRevealedFor = /* @__PURE__ */ new Map();
  const activityRevealedFolds = /* @__PURE__ */ new Set();
  const foldsRevealedForActivity = /* @__PURE__ */ new Map();
  const isFoldExpanded = (chainKey, isActivity = false) => rememberedFolds.has(chainKey) || revealedFolds.has(chainKey) || isActivity && activityRevealedFolds.has(chainKey);
  const saveFolds = () => {
    try {
      local?.setItem(
        WEB_HANDOFF_FOLDS_KEY,
        JSON.stringify([...rememberedFolds].slice(-MAX_REMEMBERED_FOLDS))
      );
    } catch {
    }
  };
  let claimed = /* @__PURE__ */ new Set();
  const tellClaims = (next) => {
    if (next.size === claimed.size && [...next].every((threadId) => claimed.has(threadId))) return;
    claimed = next;
    options.onClaims?.(new Set(next));
  };
  const openThread = (threadId) => {
    void api.navigate?.openThread(threadId).catch((error) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the Thread", error);
    });
  };
  const ownRowOfBranch = (branch) => {
    for (const row of branch.querySelectorAll(ROW_SELECTOR3)) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      if (row.closest(`[role="group"], ${BRANCH_SELECTOR2}`) === branch) return row;
    }
    return null;
  };
  const ownRowOfAnyBranch = (branch) => {
    const lifted = branch.hasAttribute(RAISED_SEAT_ATTRIBUTE) ? branch.querySelector(`:scope > ${BRANCH_SELECTOR2}`) : null;
    if (lifted) return ownRowOfAnyBranch(lifted);
    for (const row of branch.querySelectorAll(
      `${ROW_SELECTOR3}, [${MIRROR_KEY_ATTRIBUTE}]`
    )) {
      if (row.closest(`.${GROUP_CLASS}`)) continue;
      if (row.closest(`[role="group"], ${BRANCH_SELECTOR2}`) === branch) return row;
    }
    return null;
  };
  const threadOfBranch = (branch) => threadIdOfRow(ownRowOfBranch(branch), branch);
  const nativeBranches = () => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR3) ?? root;
    const lists = /* @__PURE__ */ new Map();
    for (const branch of scope.querySelectorAll(BRANCH_SELECTOR2)) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      if (branch.closest(`[${NATIVE_THREAD_BRANCH_ATTRIBUTE}]`)) continue;
      const list = branch.parentElement;
      if (!list || list.closest(BRANCH_SELECTOR2)) continue;
      const row = ownRowOfBranch(branch);
      const rowKey = row?.getAttribute("data-row-key") ?? "";
      if (rowKey.startsWith("group:") || rowKey.startsWith("recent-group:") || rowKey.startsWith("pinned-group:"))
        continue;
      const threadId = row ? threadIdOfRow(row, branch) : null;
      if (!row || !threadId) continue;
      let entries = lists.get(list);
      if (!entries) lists.set(list, entries = []);
      entries.push({ branch, threadId });
    }
    return lists;
  };
  const pinnedLists = (lists) => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR3) ?? root;
    const marked = scope.querySelector(PINNED_MARK_SELECTOR) !== null;
    const pinned = /* @__PURE__ */ new Set();
    for (const [list, entries] of lists) {
      if (list.getAttribute("role") === "tree") continue;
      if (marked ? list.closest(PINNED_LIST_SELECTOR) !== null : entries.every(
        ({ branch }) => branch.querySelector(ROW_SELECTOR3)?.getAttribute(PINNED_ROW_ATTRIBUTE2) === "true"
      ))
        pinned.add(list);
    }
    return pinned;
  };
  const chineseLocale = () => /^zh\b/iu.test(root.documentElement.lang || view.navigator.language || "");
  const drawnBranch = (threadId, info, placeholder = false) => drawThreadBranch(root, api, now(), chineseLocale(), threadId, info, { placeholder });
  const unitOf = (group, wrapper) => group.units.find((unit) => group.wrappers.get(unit.threadId) === wrapper);
  const groupOf = (container) => {
    for (const group of groups.values()) if (group.mount.container === container) return group;
    return void 0;
  };
  const toggleHandoff = (chainKey, container) => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && container.contains(root.activeElement) && closestElement(root.activeElement, `[${FOLD_ATTRIBUTE}]`) !== null;
    const group = groupOf(container);
    const isActivity = group?.isActivity === true;
    if (isFoldExpanded(chainKey, isActivity)) {
      rememberedFolds.delete(chainKey);
      revealedFolds.delete(chainKey);
      if (isActivity) activityRevealedFolds.delete(chainKey);
    } else {
      rememberedFolds.add(chainKey);
    }
    saveFolds();
    apply();
    if (focused) {
      const button = [...container.querySelectorAll(`[${FOLD_ATTRIBUTE}]`)].find(
        (element) => element.getAttribute(FOLD_ATTRIBUTE) === chainKey
      );
      button?.focus({ preventScroll: true });
    }
  };
  const wire = (container) => {
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"]) {
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    }
    container.addEventListener(
      "click",
      (event) => {
        const fold = closestElement(event.target, `[${FOLD_ATTRIBUTE}]`);
        if (fold && container.contains(fold)) {
          event.preventDefault();
          event.stopPropagation();
          const chainKey = fold.getAttribute(FOLD_ATTRIBUTE);
          if (chainKey) toggleHandoff(chainKey, container);
          return;
        }
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : void 0;
        if (!wrapper || !unit) return;
        const adopted = closestElement(event.target, `.${ADOPTED_CHILD_CLASS}`);
        if (adopted && group && wrapper.contains(adopted)) {
          const nativeAdopted = group.adoptedNatives.get(adopted);
          if (nativeAdopted) {
            event.preventDefault();
            event.stopPropagation();
            forwardPress(
              view,
              adopted,
              adopted.firstElementChild,
              nativeAdopted,
              event.target
            );
            return;
          }
        }
        event.preventDefault();
        event.stopPropagation();
        if (!unit.native) {
          openThread(unit.threadId);
          return;
        }
        forwardPress(
          view,
          wrapper,
          wrapper.firstElementChild,
          unit.native,
          event.target
        );
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat) return;
        const fold = closestElement(event.target, `[${FOLD_ATTRIBUTE}]`);
        if (fold && container.contains(fold)) {
          event.preventDefault();
          event.stopPropagation();
          const chainKey = fold.getAttribute(FOLD_ATTRIBUTE);
          if (chainKey) toggleHandoff(chainKey, container);
          return;
        }
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : void 0;
        if (!wrapper || !unit || unit.native) return;
        if (closestElement(event.target, `.${ADOPTED_CHILD_CLASS}`)) return;
        event.preventDefault();
        event.stopPropagation();
        openThread(unit.threadId);
      },
      { signal }
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : void 0;
        if (!wrapper || !unit) return;
        const adopted = closestElement(event.target, `.${ADOPTED_CHILD_CLASS}`);
        if (adopted && group && wrapper.contains(adopted)) {
          const nativeAdopted = group.adoptedNatives.get(adopted);
          if (nativeAdopted) {
            event.preventDefault();
            event.stopPropagation();
            forwardMenu(
              view,
              adopted.firstElementChild,
              nativeAdopted,
              event.target,
              event.clientX,
              event.clientY
            );
            return;
          }
        }
        event.preventDefault();
        event.stopPropagation();
        if (!unit.native) return;
        forwardMenu(
          view,
          wrapper.firstElementChild,
          unit.native,
          event.target,
          event.clientX,
          event.clientY
        );
      },
      { signal }
    );
  };
  const disposeGroup = (key) => {
    const group = groups.get(key);
    if (!group) return;
    groups.delete(key);
    if (group.level === "group") group.host.style.removeProperty("--cxh-stem-end");
    group.mount.dispose();
  };
  const shows = (element) => element.offsetWidth > 0 && element.offsetHeight > 0 && view.getComputedStyle(element).visibility !== "hidden";
  const agentIconOf = (row) => {
    const icon = row.querySelector(ICON_SELECTOR2);
    if (icon) return icon;
    for (const selector of ICON_STAND_INS)
      for (const candidate of row.querySelectorAll(selector))
        if (shows(candidate)) return candidate;
    return null;
  };
  const summaryStartOf = (row) => {
    const summary = row.querySelector(SUMMARY_SELECTOR2);
    if (summary && shows(summary)) {
      const padding = Number.parseFloat(view.getComputedStyle(summary).paddingLeft);
      return layoutOffset(summary).x + (Number.isFinite(padding) ? padding : 0);
    }
    for (const selector of TITLE_PREFIXES)
      for (const prefix of row.querySelectorAll(selector))
        if (shows(prefix)) return layoutOffset(prefix).x;
    const title = row.querySelector(TITLE_SELECTOR2);
    return title ? layoutOffset(title).x : null;
  };
  const markStandIns = (group) => {
    for (const wrapper of group.wrappers.values()) {
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (!row) continue;
      const standIn = row.hasAttribute(HANDED_OFF_ATTRIBUTE) && !row.querySelector(ICON_SELECTOR2) ? agentIconOf(row) : null;
      for (const marked of row.querySelectorAll(`[${ICON_MARK_ATTRIBUTE}]`))
        if (marked !== standIn) marked.removeAttribute(ICON_MARK_ATTRIBUTE);
      if (standIn && !standIn.hasAttribute(ICON_MARK_ATTRIBUTE))
        standIn.setAttribute(ICON_MARK_ATTRIBUTE, "");
    }
  };
  const measure = (group) => {
    const container = group.mount.container;
    if (container.offsetHeight === 0) return;
    markStandIns(group);
    const iconOrRow = (row) => agentIconOf(row) ?? row;
    const px = (value) => `${String(Math.round(value * 2) / 2)}px`;
    const set = (element, name, value) => {
      if (value === null) element.style.removeProperty(name);
      else if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
    };
    const box = layoutOffset(container);
    if (group.level === "native-member") {
      const roleName = group.memberRow?.querySelector(":scope > span:nth-of-type(2)");
      if (roleName && shows(roleName))
        set(container, "--cxh-title-x", px(layoutOffset(roleName).x - box.x));
      setAttribute(container, GUIDES_ATTRIBUTE, null);
      setAttribute(container, LEAD_ATTRIBUTE, null);
      return;
    }
    const headRow = group.mode === "root" ? group.level === "group" ? group.host.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`) ?? null : ownRowOfAnyBranch(group.host) : container.querySelector(`.${UNIT_CLASS} [${MIRROR_KEY_ATTRIBUTE}]`);
    const start = headRow ? summaryStartOf(headRow) : null;
    if (start !== null) set(container, "--cxh-title-x", px(start - box.x));
    const headIcon = headRow ? iconOrRow(headRow) : null;
    const iconMiddle = (icon) => layoutOffset(icon).y + (icon.offsetHeight || ICON_PX2) / 2;
    const olderUnits = [...container.children].filter(
      (child) => child instanceof view.HTMLElement && child.getAttribute(SIBLING_ATTRIBUTE2) === "older"
    );
    if (group.level === "group") {
      const axis = Number.parseFloat(
        group.foldContainer?.style.getPropertyValue(GROUP_AXIS_PROPERTY) ?? ""
      );
      setAttribute(container, LEAD_ATTRIBUTE, null);
      if (!group.guides || !headRow || !headIcon || !Number.isFinite(axis)) {
        setAttribute(container, GUIDES_ATTRIBUTE, null);
        set(group.host, "--cxh-stem-end", null);
        return;
      }
      setAttribute(container, GUIDES_ATTRIBUTE, "");
      const guideX2 = layoutOffset(group.host).x + axis - box.x;
      set(container, "--cxh-guide-x", px(guideX2));
      let lastEnd = null;
      olderUnits.forEach((unit, index) => {
        const row = unit.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        const last = index === olderUnits.length - 1 && !group.followed;
        if (row) {
          const unitIcon = iconOrRow(row);
          const midY = iconMiddle(unitIcon);
          set(unit, "--cxh-icon-cy", px(midY - layoutOffset(unit).y));
          set(unit, "--cxh-elbow-w", px(Math.max(4, layoutOffset(unitIcon).x - box.x - guideX2 - 3)));
          if (last) lastEnd = midY - layoutOffset(group.host).y - 8;
        }
        setAttribute(unit, GUIDE_END_ATTRIBUTE, last ? "end" : null);
      });
      set(group.host, "--cxh-stem-end", lastEnd !== null ? px(Math.max(0, lastEnd)) : null);
      return;
    }
    setAttribute(container, GUIDES_ATTRIBUTE, group.level === "child" && group.guides ? "" : null);
    if (group.level !== "child" || !group.guides || !headRow || !headIcon) {
      setAttribute(container, LEAD_ATTRIBUTE, null);
      return;
    }
    const drawn = view.getComputedStyle(group.host, "::before");
    let guideX = Number.parseFloat(drawn.getPropertyValue("left"));
    let elbow = Number.parseFloat(drawn.getPropertyValue("width"));
    if (Number.isFinite(guideX)) guideX += layoutOffset(group.host).x - box.x;
    if (!Number.isFinite(guideX) || !Number.isFinite(elbow) || elbow <= 0) {
      const parentRow = group.host.parentElement?.parentElement?.querySelector(
        `${ROW_SELECTOR3}, [${MIRROR_KEY_ATTRIBUTE}]`
      );
      const parentIcon = parentRow ? agentIconOf(parentRow) : null;
      const ownIcon = agentIconOf(headRow);
      if (!parentIcon || !ownIcon) return;
      guideX = layoutOffset(parentIcon).x + (parentIcon.offsetWidth || ICON_PX2) / 2 + 0.5 - box.x;
      elbow = layoutOffset(ownIcon).x - box.x - guideX - 6;
    }
    set(container, "--cxh-guide-x", px(guideX));
    set(container, "--cxh-elbow-w", px(Math.max(4, elbow)));
    const leadTop = iconMiddle(headIcon) - box.y - ELBOW_LEAVES_PX;
    const first = olderUnits[0];
    const leadEnd = first ? layoutOffset(first).y - box.y : group.followed ? container.offsetHeight + ROW_GAP_PX : null;
    setAttribute(container, LEAD_ATTRIBUTE, leadEnd === null ? null : "");
    set(container, "--cxh-lead-top", leadEnd === null ? null : px(leadTop));
    set(container, "--cxh-lead-h", leadEnd === null ? null : px(leadEnd - leadTop));
    olderUnits.forEach((unit, index) => {
      const row = unit.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (row) set(unit, "--cxh-icon-cy", px(iconMiddle(iconOrRow(row)) - layoutOffset(unit).y));
      const last = index === olderUnits.length - 1 && !group.followed;
      setAttribute(unit, GUIDE_END_ATTRIBUTE, last ? "end" : null);
    });
  };
  const listIds = /* @__PURE__ */ new WeakMap();
  let nextListId = 0;
  const listKey = (list) => {
    let id = listIds.get(list);
    if (id === void 0) listIds.set(list, id = String(nextListId += 1));
    return id;
  };
  const renderFold = (group) => {
    const { fold } = group;
    const chinese = chineseLocale();
    let line = group.foldLine;
    if (!line) {
      line = root.createElement("div");
      line.className = FOLD_CLASS2;
      const button2 = root.createElement("button");
      button2.type = "button";
      button2.className = SUMMARY_CLASS;
      line.append(button2);
      group.foldLine = line;
    }
    const signature = JSON.stringify([chinese, fold]);
    const button = line.firstElementChild;
    if (line.dataset.signature !== signature && button) {
      button.setAttribute(FOLD_ATTRIBUTE, fold.chainKey);
      button.setAttribute("aria-expanded", String(fold.expanded));
      button.setAttribute("aria-label", handedOffLabel(fold.title, fold, chinese));
      button.replaceChildren(
        ...handedOffParts(fold, chinese).flatMap((part, index) => {
          const before = `${index > 0 ? HANDED_OFF_SEPARATOR : ""}${part.lead ?? ""}`;
          if (!part.activity) return [root.createTextNode(`${before}${part.text}`)];
          const span = root.createElement("span");
          span.setAttribute("data-cxh-activity", part.activity);
          span.textContent = part.lead ? part.text : `${before}${part.text}`;
          return part.lead ? [root.createTextNode(before), span] : [span];
        })
      );
      line.dataset.signature = signature;
    }
    return line;
  };
  const renderUnits = (group, info, mirrored) => {
    const container = group.mount.container;
    const wrappers = [];
    const next = /* @__PURE__ */ new Map();
    group.adoptedNatives = /* @__PURE__ */ new Map();
    group.units.forEach((unit) => {
      let wrapper = group.wrappers.get(unit.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = UNIT_CLASS;
      }
      let signature;
      const indentTag = group.threadIndent ?? "";
      if (unit.native) {
        mirrored.add(unit.native);
        signature = `mirror:${mirrors.signature(unit.native)}:${indentTag}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "1") {
          const copy = mirrorOf(unit.native);
          if (group.level === "group" || group.level === "native-member" || group.stripGroupPrefix) {
            const copyRow = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
            for (const prefix of copyRow?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
              prefix.removeAttribute(PREFIX_ATTRIBUTE);
              prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
            }
          }
          alignBranchThreadIndent(copy, group.threadIndent);
          wrapper.replaceChildren(copy);
          wrapper.dataset.native = "1";
        }
      } else if (unit.placeholder) {
        signature = `placeholder:${chineseLocale() ? "zh" : "en"}:${indentTag}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "0") {
          const drawn = drawnBranch(unit.threadId, {}, true);
          if (drawn) alignBranchThreadIndent(drawn, group.threadIndent);
          wrapper.replaceChildren(...drawn ? [drawn] : []);
          wrapper.dataset.native = "0";
        }
        const row2 = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        if (row2) {
          const open = unit.threadId === activeThreadId;
          setAttribute(row2, "aria-selected", String(open));
          setAttribute(row2, "aria-current", open ? "page" : null);
          setAttribute(row2, DRAWN_STATE_ATTRIBUTE, null);
        }
      } else {
        const described = info(unit.threadId) ?? {};
        const adopted = unit.adoptedChildren ?? [];
        for (const childBranch of adopted) mirrored.add(childBranch);
        const adoptedSig = adopted.map((childBranch) => mirrors.signature(childBranch)).join("|");
        signature = `drawn:${JSON.stringify(described)}:${chineseLocale() ? "zh" : "en"}:${String(
          Math.floor(now() / 6e4)
        )}:${indentTag}:${adoptedSig}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "0") {
          const drawn = drawnBranch(unit.threadId, described);
          if (drawn) alignBranchThreadIndent(drawn, group.threadIndent);
          const nodes = drawn ? [drawn] : [];
          if (adopted.length > 0) {
            const childrenWrap = root.createElement("div");
            childrenWrap.className = ADOPTED_CHILDREN_CLASS;
            childrenWrap.setAttribute("role", "group");
            for (const childBranch of adopted) {
              const childWrap = root.createElement("div");
              childWrap.className = ADOPTED_CHILD_CLASS;
              const copy = mirrorOf(childBranch);
              const copyRow = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
              for (const prefix of copyRow?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
                prefix.removeAttribute(PREFIX_ATTRIBUTE);
                prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
              }
              childWrap.append(copy);
              childrenWrap.append(childWrap);
            }
            nodes.push(childrenWrap);
          }
          wrapper.replaceChildren(...nodes);
          wrapper.dataset.native = "0";
        }
        if (adopted.length > 0) {
          const childWraps = wrapper.querySelectorAll(
            `:scope > .${ADOPTED_CHILDREN_CLASS} > .${ADOPTED_CHILD_CLASS}`
          );
          adopted.forEach((childBranch, idx) => {
            const childWrap = childWraps[idx];
            if (childWrap) group.adoptedNatives.set(childWrap, childBranch);
          });
        }
        const row2 = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        if (row2) {
          const open = unit.threadId === activeThreadId;
          setAttribute(row2, "aria-selected", String(open));
          setAttribute(row2, "aria-current", open ? "page" : null);
          setAttribute(row2, DRAWN_STATE_ATTRIBUTE, busyStateOf(unit.threadId) ?? null);
        }
      }
      wrapper.dataset.signature = signature;
      if (group.level === "group" || group.level === "native-member") {
        const branch = wrapper.firstElementChild;
        if (branch instanceof view.HTMLElement) {
          if (group.indent) branch.style.setProperty(WORKSPACE_INDENT_PROPERTY, group.indent);
          else branch.style.removeProperty(WORKSPACE_INDENT_PROPERTY);
        }
      }
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (row) setAttribute(row, HANDED_OFF_ATTRIBUTE, unit.older ? "" : null);
      setAttribute(
        wrapper,
        SIBLING_ATTRIBUTE2,
        group.level === "child" || group.level === "group" ? unit.older ? "older" : "head" : null
      );
      wrappers.push(wrapper);
      next.set(unit.threadId, wrapper);
    });
    group.wrappers = next;
    const line = renderFold(group);
    const [head, ...rest] = wrappers;
    const children = group.mode === "virtual" && head ? [head, line, ...rest] : [line, ...wrappers];
    const current = [...container.children];
    if (current.length !== children.length || children.some((child, index) => current[index] !== child))
      container.replaceChildren(...children);
    const gap = `${String(ROW_GAP_PX)}px`;
    if (container.style.getPropertyValue("--cxh-gap") !== gap)
      container.style.setProperty("--cxh-gap", gap);
  };
  const busyStateOf = (threadId) => {
    const fromHandoffs = busy.get(threadId);
    if (fromHandoffs) return fromHandoffs;
    const nodes = latestTree?.nodes;
    const node = isRecord2(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : void 0;
    const status = isRecord2(node) ? node.status : void 0;
    return status === "running" || status === "waiting" ? status : void 0;
  };
  const stateOf = (threadId, native) => {
    const state = busyStateOf(threadId);
    if (state === "running") return "running";
    if (state === "waiting") return "pending";
    const status = native?.querySelector(ROW_SELECTOR3)?.querySelector("[data-session-status]")?.getAttribute("data-session-status");
    if (status === "ongoing") return "running";
    if (status === "warning") return "pending";
    return status === "done" ? "unread" : null;
  };
  const readNodeInfo = (node) => {
    if (!isRecord2(node)) return void 0;
    const result = {};
    if (typeof node.title === "string" && node.title.trim().length > 0) result.title = node.title;
    if (typeof node.harnessId === "string" && node.harnessId.trim().length > 0)
      result.agent = node.harnessId;
    if (typeof node.updatedAtMs === "number" && Number.isFinite(node.updatedAtMs) && node.updatedAtMs >= 0)
      result.updatedAt = node.updatedAtMs;
    if (node.archived === true) result.archived = true;
    return result;
  };
  const groupThreadSummaryOf = (snapshot, threadId) => {
    const groupThreads = snapshot?.threads;
    if (!isRecord2(groupThreads) || !Object.hasOwn(groupThreads, threadId)) return void 0;
    const summary = groupThreads[threadId];
    return isRecord2(summary) ? summary : void 0;
  };
  const treeNodeInfo = (threadId, groupSnapshot) => {
    if (Object.hasOwn(handoffs.threads, threadId)) return handoffs.threads[threadId];
    const nodes = latestTree?.nodes;
    if (isRecord2(nodes) && Object.hasOwn(nodes, threadId) && isRecord2(nodes[threadId])) {
      return readNodeInfo(nodes[threadId]);
    }
    return readNodeInfo(groupThreadSummaryOf(groupSnapshot, threadId));
  };
  const updatedAtOf = (threadId, groupSnapshot) => {
    const nodes = latestTree?.nodes;
    const hasTreeNode = isRecord2(nodes) && Object.hasOwn(nodes, threadId) && isRecord2(nodes[threadId]);
    if (hasTreeNode) {
      const node = nodes[threadId];
      if (typeof node.updatedAtMs === "number" && Number.isFinite(node.updatedAtMs))
        return node.updatedAtMs;
    }
    const fromHandoffs = Object.hasOwn(handoffs.threads, threadId) ? handoffs.threads[threadId]?.updatedAt : void 0;
    if (typeof fromHandoffs === "number" && Number.isFinite(fromHandoffs)) return fromHandoffs;
    if (hasTreeNode) return void 0;
    const summary = groupThreadSummaryOf(groupSnapshot, threadId);
    return summary && typeof summary.updatedAtMs === "number" && Number.isFinite(summary.updatedAtMs) && summary.updatedAtMs >= 0 ? summary.updatedAtMs : void 0;
  };
  const titleOf = (threadId, native, info) => {
    const described = info(threadId);
    const agentId = native?.querySelector(ICON_SELECTOR2)?.getAttribute("data-harness-id")?.trim() || described?.agent || "codex";
    return native?.querySelector(ROW_SELECTOR3)?.querySelector(TITLE_SELECTOR2)?.textContent?.trim() || described?.title?.trim() || api.harnesses?.describe(agentId)?.name || (agentId === "codex" ? "Codex" : agentId);
  };
  const wayUpFrom = (threadId) => {
    const way = /* @__PURE__ */ new Set();
    for (let current = threadId ?? void 0; current !== void 0 && !way.has(current) && way.size <= MAX_ANCESTRY2; current = parentOf(current))
      way.add(current);
    return way;
  };
  const openOnPage = () => {
    for (const row of root.querySelectorAll('[data-row-key][aria-current="page"]')) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      const threadId = threadIdOfRow(row);
      if (threadId) return threadId;
    }
    for (const row of root.querySelectorAll(`[${NATIVE_DELEGATED_ATTRIBUTE}][aria-selected="true"]`)) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      const threadId = row.getAttribute(NATIVE_DELEGATED_ATTRIBUTE)?.trim();
      if (threadId) return threadId;
    }
    return null;
  };
  const apply = () => {
    applyScheduled = false;
    if (rafId !== void 0) {
      view.cancelAnimationFrame?.(rafId);
      rafId = void 0;
    }
    if (disposed || api.signal.aborted) return;
    const lists = nativeBranches();
    const groupContext = options.groupHandoffs?.groupContext();
    const seatHistoryActive = Boolean(
      groupContext?.hasWatchGroups && groupContext.enabled && groupContext.snapshot !== null
    );
    const groupSnapshot = seatHistoryActive ? groupContext?.snapshot ?? null : null;
    const info = (threadId) => seatHistoryActive ? treeNodeInfo(threadId, groupSnapshot) : Object.hasOwn(handoffs.threads, threadId) ? handoffs.threads[threadId] : void 0;
    const seatUpdatedAtOf = (threadId) => updatedAtOf(threadId, groupSnapshot);
    const corroborated = new Set(handoffs.corroborated);
    const describable = (threadId) => {
      const described = info(threadId);
      return described?.archived !== true && (Boolean(described?.title) || corroborated.has(threadId));
    };
    const opened = activeThreadId ?? openOnPage();
    const openWay = wayUpFrom(opened);
    const reveal = (chainKey, older) => {
      if (opened === null || !older.some((threadId) => openWay.has(threadId))) {
        foldsRevealedFor.delete(chainKey);
        return;
      }
      if (foldsRevealedFor.get(chainKey) === opened) return;
      foldsRevealedFor.set(chainKey, opened);
      if (!isFoldExpanded(chainKey)) revealedFolds.add(chainKey);
    };
    const liveActivityFoldKeys = /* @__PURE__ */ new Set();
    const revealActivity = (chainKey, activeSig) => {
      if (activeSig === null) {
        foldsRevealedForActivity.delete(chainKey);
        activityRevealedFolds.delete(chainKey);
        return;
      }
      liveActivityFoldKeys.add(chainKey);
      if (foldsRevealedForActivity.get(chainKey) === activeSig) return;
      foldsRevealedForActivity.set(chainKey, activeSig);
      if (!isFoldExpanded(chainKey, true)) activityRevealedFolds.add(chainKey);
    };
    const allChains = handoffChains(handoffs.links, () => true, parentOf);
    const chains = allChains.filter(([newest]) => newest !== void 0 && parentOf(newest) === void 0);
    const childChains = allChains.filter(
      ([newest]) => newest !== void 0 && parentOf(newest) !== void 0
    );
    const nextMarks = /* @__PURE__ */ new Map();
    const nextMirrorHidden = /* @__PURE__ */ new Set();
    const nextGuideEnds = /* @__PURE__ */ new Set();
    const nextMirrorGuideEnds = /* @__PURE__ */ new Set();
    const liveGroups = /* @__PURE__ */ new Set();
    const mirrored = /* @__PURE__ */ new Set();
    const hosts = /* @__PURE__ */ new Set();
    const holding = /* @__PURE__ */ new Set();
    const seatFolded = /* @__PURE__ */ new Set();
    const groupHostedHeads = /* @__PURE__ */ new Set();
    const openInFolds = /* @__PURE__ */ new Map();
    const nextOrphanFormer = /* @__PURE__ */ new Map();
    const childGroups = /* @__PURE__ */ new Map();
    const touchChildGroup = (children, group) => {
      let placed = childGroups.get(children);
      if (!placed) childGroups.set(children, placed = []);
      if (group && !placed.includes(group)) placed.push(group);
    };
    const placeChain = (key, level, chain, drawable, branchOf, position, copyOf = (threadId) => branchOf.get(threadId) ?? null, atHead = false) => {
      const present = drawable.filter((threadId) => branchOf.has(threadId));
      const [head] = drawable;
      if (present.length === 0 || drawable.length < 2 || head === void 0) return void 0;
      const topmost = atHead && branchOf.has(head) ? head : present.reduce(
        (best, threadId) => (position.get(threadId) ?? 0) < (position.get(best) ?? 0) ? threadId : best
      );
      const mode = topmost === head ? "root" : "virtual";
      const host = branchOf.get(topmost);
      if (!host) return void 0;
      const groupKey = `${key}\0${head}`;
      liveGroups.add(groupKey);
      hosts.add(host);
      const chainKey = handoffChainKeyAmong(chain, drawable);
      const older = drawable.slice(1);
      reveal(chainKey, older);
      const counts = { running: 0, pending: 0, unread: 0 };
      for (const threadId of older) {
        const state = stateOf(threadId, copyOf(threadId));
        if (state) counts[state] += 1;
      }
      const fold = {
        chainKey,
        expanded: isFoldExpanded(chainKey),
        count: older.length,
        ...counts,
        children: busyBelow(older),
        title: titleOf(head, copyOf(head), info)
      };
      const units = [
        ...mode === "virtual" ? [head] : [],
        ...fold.expanded ? older : []
      ].map((threadId) => ({
        threadId,
        native: copyOf(threadId),
        older: threadId !== head
      }));
      for (const threadId of present) {
        const branch = branchOf.get(threadId);
        if (!branch) continue;
        if (branch === host) {
          if (mode === "virtual") nextMarks.set(branch, "anchor");
        } else {
          nextMarks.set(branch, "hidden");
        }
      }
      let group = groups.get(groupKey);
      if (group && (group.host !== host || group.mode !== mode || !group.mount.container.isConnected)) {
        disposeGroup(groupKey);
        group = void 0;
      }
      if (!group) {
        const mount = api.dom.mount(host, "append");
        if (!mount) return void 0;
        mount.container.classList.add(GROUP_CLASS);
        mount.container.setAttribute("role", "group");
        mount.container.setAttribute("data-mode", mode);
        if (level === "child") mount.container.setAttribute(LEVEL_ATTRIBUTE, "child");
        wire(mount.container);
        group = {
          key: groupKey,
          host,
          mode,
          level,
          anchor: null,
          memberRow: null,
          guides: false,
          followed: false,
          foldContainer: null,
          indent: null,
          threadIndent: null,
          stripGroupPrefix: false,
          isActivity: false,
          mount,
          wrappers: /* @__PURE__ */ new Map(),
          adoptedNatives: /* @__PURE__ */ new Map(),
          units,
          foldLine: null,
          fold
        };
        groups.set(groupKey, group);
      }
      group.units = units;
      group.fold = fold;
      for (const threadId of drawable) holding.add(threadId);
      renderUnits(group, info, mirrored);
      if (host.lastElementChild !== group.mount.container) host.append(group.mount.container);
      return group;
    };
    const placeGroupChain = (list, slot, chain, drawable, branchOf, copyOf = (threadId) => branchOf.get(threadId) ?? null) => {
      const [head, ...older] = drawable;
      if (head === void 0 || older.length === 0) return;
      groupHostedHeads.add(head);
      for (const threadId of older) {
        const branch = branchOf.get(threadId);
        if (branch) nextMarks.set(branch, "hidden");
        holding.add(threadId);
      }
      const chainKey = handoffChainKeyAmong(chain, drawable);
      reveal(chainKey, older);
      if (opened !== null && drawable.some((threadId) => openWay.has(threadId))) {
        if (!openInFolds.has(slot.foldKey))
          openInFolds.set(slot.foldKey, { threadId: opened, former: slot.kind === "former" });
      }
      const host = slot.wrapper;
      if (!host || !host.isConnected) return;
      const groupKey = `group\0${listKey(list)}\0${slot.roomId}\0${head}`;
      liveGroups.add(groupKey);
      hosts.add(host);
      const counts = { running: 0, pending: 0, unread: 0 };
      for (const threadId of older) {
        const state = stateOf(threadId, copyOf(threadId));
        if (state) counts[state] += 1;
      }
      const fold = {
        chainKey,
        expanded: isFoldExpanded(chainKey),
        count: older.length,
        ...counts,
        children: busyBelow(older),
        title: titleOf(head, copyOf(head), info)
      };
      const units = (fold.expanded ? older : []).map((threadId) => ({
        threadId,
        native: copyOf(threadId),
        older: true
      }));
      let group = groups.get(groupKey);
      if (group && (group.host !== host || !group.mount.container.isConnected)) {
        disposeGroup(groupKey);
        group = void 0;
      }
      if (!group) {
        const container = root.createElement("div");
        host.append(container);
        const mount = { container, dispose: () => container.remove() };
        container.classList.add(GROUP_CLASS);
        container.setAttribute("role", "group");
        container.setAttribute("data-mode", "root");
        container.setAttribute(LEVEL_ATTRIBUTE, "group");
        wire(container);
        group = {
          key: groupKey,
          host,
          mode: "root",
          level: "group",
          anchor: null,
          memberRow: null,
          guides: true,
          followed: slot.followed,
          foldContainer: slot.foldContainer,
          indent: slot.indent,
          threadIndent: "0px",
          stripGroupPrefix: true,
          isActivity: false,
          mount,
          wrappers: /* @__PURE__ */ new Map(),
          adoptedNatives: /* @__PURE__ */ new Map(),
          units,
          foldLine: null,
          fold
        };
        groups.set(groupKey, group);
      }
      group.guides = true;
      group.followed = slot.followed;
      group.foldContainer = slot.foldContainer;
      group.indent = slot.indent;
      group.threadIndent = "0px";
      group.units = units;
      group.fold = fold;
      renderUnits(group, info, mirrored);
      if (host.lastElementChild !== group.mount.container) host.append(group.mount.container);
    };
    const pinned = pinnedLists(lists);
    const listed = [...lists].map(([list, entries]) => {
      const position = /* @__PURE__ */ new Map();
      const branchOf = /* @__PURE__ */ new Map();
      const nestedNative = /* @__PURE__ */ new Map();
      entries.forEach(({ branch, threadId }, index) => {
        if (branchOf.has(threadId)) return;
        branchOf.set(threadId, branch);
        position.set(threadId, index);
        for (const nested of branch.querySelectorAll(BRANCH_SELECTOR2)) {
          if (nested.closest(MOUNT_SELECTOR)) continue;
          const nestedId = threadOfBranch(nested);
          const parentGroup = nested.parentElement;
          if (!nestedId || nestedNative.has(nestedId) || !parentGroup || parentGroup.getAttribute("role") !== "group")
            continue;
          nestedNative.set(nestedId, { branch: nested, topAncestor: threadId, parentGroup });
        }
      });
      const mirroredNested = /* @__PURE__ */ new Map();
      const roomsInList = groupContext?.foldingRooms.get(list);
      if (roomsInList) {
        for (const roomState of roomsInList.values()) {
          if (!roomState.expanded) continue;
          for (const wrapper of roomState.memberWrappers.values()) {
            const copy = wrapper.firstElementChild;
            if (!(copy instanceof view.HTMLElement) || !copy.hasAttribute("data-thread-branch"))
              continue;
            for (const nested of copy.querySelectorAll(BRANCH_SELECTOR2)) {
              if (nested.closest(`.${GROUP_CLASS}`)) continue;
              const nestedRow = ownRowOfAnyBranch(nested);
              const nestedId = nestedRow ? threadIdOfRow(nestedRow, nested) : null;
              const parentGroup = nested.parentElement;
              if (!nestedId || mirroredNested.has(nestedId) || !parentGroup || parentGroup.getAttribute("role") !== "group")
                continue;
              mirroredNested.set(nestedId, {
                branch: nested,
                roomId: roomState.roomId,
                foldKey: roomState.foldKey,
                parentGroup
              });
            }
          }
        }
      }
      return {
        list,
        position,
        branchOf,
        nestedNative,
        mirroredNested,
        inPinned: pinned.has(list)
      };
    });
    const listedAnywhere = new Set(listed.flatMap(({ branchOf }) => [...branchOf.keys()]));
    const branchElsewhere = (threadId, except) => {
      for (const { list, branchOf } of listed) {
        if (list === except) continue;
        const branch = branchOf.get(threadId);
        if (branch) return branch;
      }
      for (const { list, nestedNative } of listed) {
        if (list === except) continue;
        const nested = nestedNative.get(threadId);
        if (nested) return nested.branch;
      }
      return null;
    };
    const suppressedChainsByList = /* @__PURE__ */ new Map();
    const consumedByList = /* @__PURE__ */ new Map();
    const seatSuppressedByContainer = /* @__PURE__ */ new Map();
    const nativeFooterContainers = /* @__PURE__ */ new Set();
    const listedByList = new Map(listed.map((entry) => [entry.list, entry]));
    const emptyBranchMap = /* @__PURE__ */ new Map();
    const emptyNestedNative = /* @__PURE__ */ new Map();
    const emptyMirroredNested = /* @__PURE__ */ new Map();
    const addSuppressed = (list, headId) => {
      let set = suppressedChainsByList.get(list);
      if (!set) suppressedChainsByList.set(list, set = /* @__PURE__ */ new Set());
      set.add(headId);
    };
    const addContainerSuppressed = (container, threadId) => {
      let set = seatSuppressedByContainer.get(container);
      if (!set) seatSuppressedByContainer.set(container, set = /* @__PURE__ */ new Set());
      set.add(threadId);
    };
    const addConsumed = (list, threadId) => {
      let set = consumedByList.get(list);
      if (!set) consumedByList.set(list, set = /* @__PURE__ */ new Set());
      set.add(threadId);
    };
    if (groupContext?.enabled && groupContext.hasWatchGroups && !seatHistoryActive) {
      for (const [list, memberIds] of groupContext.nativeRecentMemberIds) {
        const entry = listedByList.get(list);
        for (const chain of allChains) {
          const [head, ...older] = chain;
          if (!head || !memberIds.has(head)) continue;
          addSuppressed(list, head);
          if (!entry) continue;
          for (const id of older) {
            const top = entry.branchOf.get(id);
            if (top) nextMarks.set(top, "hidden");
            const nested = entry.nestedNative.get(id);
            if (nested) {
              nextMarks.set(nested.branch, "hidden");
              touchChildGroup(nested.parentGroup);
            }
          }
        }
      }
    }
    const mountSeatFold = (groupKey, host, level, chainKey, head, headNative, older, copyOf, layout) => {
      const resolveInfo = layout.infoOverride ?? info;
      const resolveState = layout.stateOverride ?? stateOf;
      const placeholders = layout.placeholders;
      const isActivity = layout.isActivity === true;
      const counts = { running: 0, pending: 0, unread: 0 };
      const countable = [];
      for (const threadId of older) {
        if (placeholders?.has(threadId)) continue;
        countable.push(threadId);
        const state = resolveState(threadId, copyOf(threadId));
        if (state) counts[state] += 1;
      }
      const fold = {
        chainKey,
        expanded: isFoldExpanded(chainKey, isActivity),
        count: older.length,
        ...counts,
        children: busyBelow(countable),
        title: layout.titleOverride?.trim() || titleOf(head, headNative, resolveInfo)
      };
      const units = (fold.expanded ? older : []).map((threadId) => {
        const isPlaceholder = placeholders?.has(threadId) === true;
        const native = isPlaceholder ? null : copyOf(threadId);
        const adoptedChildren = native === null && !isPlaceholder ? layout.adoptedByAncestor?.get(threadId) : void 0;
        return {
          threadId,
          native,
          older: true,
          placeholder: isPlaceholder,
          ...adoptedChildren && adoptedChildren.length > 0 ? { adoptedChildren } : {}
        };
      });
      let group = groups.get(groupKey);
      if (group && (group.host !== host || group.level !== level || !group.mount.container.isConnected)) {
        disposeGroup(groupKey);
        group = void 0;
      }
      if (!group) {
        const mount = host.closest(MOUNT_SELECTOR) ? (() => {
          const container = root.createElement("div");
          host.append(container);
          return { container, dispose: () => container.remove() };
        })() : api.dom.mount(host, "append");
        if (!mount) return void 0;
        mount.container.classList.add(GROUP_CLASS);
        mount.container.setAttribute("role", "group");
        mount.container.setAttribute("data-mode", "root");
        if (level !== "top") mount.container.setAttribute(LEVEL_ATTRIBUTE, level);
        wire(mount.container);
        group = {
          key: groupKey,
          host,
          mode: "root",
          level,
          anchor: layout.anchor ?? null,
          memberRow: layout.memberRow ?? null,
          guides: layout.guides,
          followed: layout.followed,
          foldContainer: layout.foldContainer,
          indent: layout.indent,
          threadIndent: layout.threadIndent,
          stripGroupPrefix: layout.stripGroupPrefix ?? false,
          isActivity,
          mount,
          wrappers: /* @__PURE__ */ new Map(),
          adoptedNatives: /* @__PURE__ */ new Map(),
          units,
          foldLine: null,
          fold
        };
        groups.set(groupKey, group);
      }
      liveGroups.add(groupKey);
      hosts.add(level === "native-member" ? layout.memberRow ?? host : host);
      group.anchor = layout.anchor ?? null;
      group.memberRow = layout.memberRow ?? null;
      group.guides = layout.guides;
      group.followed = layout.followed;
      group.foldContainer = layout.foldContainer;
      group.indent = layout.indent;
      group.threadIndent = layout.threadIndent;
      group.stripGroupPrefix = layout.stripGroupPrefix ?? false;
      group.isActivity = isActivity;
      group.units = units;
      group.fold = fold;
      renderUnits(group, resolveInfo, mirrored);
      if (level === "native-member" && layout.anchor) {
        if (layout.anchor.nextElementSibling !== group.mount.container)
          layout.anchor.after(group.mount.container);
      } else if (host.lastElementChild !== group.mount.container) {
        host.append(group.mount.container);
      }
      return group;
    };
    if (seatHistoryActive && groupContext?.snapshot) {
      const parsed = parseGroupSeats(groupContext.snapshot);
      const chainByHead = /* @__PURE__ */ new Map();
      const chainByMember = /* @__PURE__ */ new Map();
      for (const chain of allChains) {
        const [head] = chain;
        if (!head) continue;
        chainByHead.set(head, chain);
        for (const member of chain) chainByMember.set(member, chain);
      }
      const nativeGroupsByList = /* @__PURE__ */ new Map();
      const unknownNativeRoomsByList = /* @__PURE__ */ new Map();
      const emptyStringSet = /* @__PURE__ */ new Set();
      for (const nativeGroup of groupContext.nativeGroups) {
        if (nativeGroup.layout === "unknown") {
          let unknownRooms = unknownNativeRoomsByList.get(nativeGroup.list);
          if (!unknownRooms)
            unknownNativeRoomsByList.set(nativeGroup.list, unknownRooms = /* @__PURE__ */ new Set());
          unknownRooms.add(nativeGroup.roomId);
          continue;
        }
        let byRoom = nativeGroupsByList.get(nativeGroup.list);
        if (!byRoom) nativeGroupsByList.set(nativeGroup.list, byRoom = /* @__PURE__ */ new Map());
        byRoom.set(nativeGroup.roomId, nativeGroup);
      }
      const sectionLists = [];
      const seenLists = /* @__PURE__ */ new Set();
      for (const entry of listed) {
        if (entry.inPinned && !nativeGroupsByList.has(entry.list)) continue;
        seenLists.add(entry.list);
        sectionLists.push(entry.list);
      }
      for (const list of nativeGroupsByList.keys()) {
        if (seenLists.has(list)) continue;
        seenLists.add(list);
        sectionLists.push(list);
      }
      for (const list of sectionLists) {
        const entry = listedByList.get(list);
        const isPinnedSection = entry?.inPinned ?? false;
        const branchOf = entry?.branchOf ?? emptyBranchMap;
        const nestedNative = entry?.nestedNative ?? emptyNestedNative;
        const mirroredNested = entry?.mirroredNested ?? emptyMirroredNested;
        const foldingRooms = isPinnedSection ? /* @__PURE__ */ new Map() : groupContext.foldingRooms.get(list) ?? /* @__PURE__ */ new Map();
        const nativeRooms = nativeGroupsByList.get(list) ?? /* @__PURE__ */ new Map();
        const unknownNativeRooms = unknownNativeRoomsByList.get(list) ?? emptyStringSet;
        const sectionRoomIds = /* @__PURE__ */ new Set([...foldingRooms.keys(), ...nativeRooms.keys()]);
        const groupHostBranches = /* @__PURE__ */ new Set();
        const adoptedByAncestor = /* @__PURE__ */ new Map();
        for (const roomState of foldingRooms.values()) {
          if (roomState.hostBranch) groupHostBranches.add(roomState.hostBranch);
          for (const [ancestorId, branches] of roomState.adoptedByAncestor) {
            if (branches.length > 0) adoptedByAncestor.set(ancestorId, branches);
          }
        }
        const nativeRoleRowBySeat = /* @__PURE__ */ new Map();
        const delegatedRowById = /* @__PURE__ */ new Map();
        const treeBranchesByRoom = /* @__PURE__ */ new Map();
        for (const nativeGroup of nativeRooms.values()) {
          const membersEl = nativeGroup.membersContainer;
          if (!nativeGroup.expanded || !membersEl || !membersEl.isConnected) continue;
          if (nativeGroup.layout === "role-rows") {
            for (const child of membersEl.children) {
              if (!(child instanceof view.HTMLElement) || child.matches(MOUNT_SELECTOR)) continue;
              const memberId = child.getAttribute(NATIVE_MEMBER_ID_ATTRIBUTE)?.trim();
              if (memberId) nativeRoleRowBySeat.set(seatKeyOf(nativeGroup.roomId, memberId), child);
            }
            for (const delegatedRow of membersEl.querySelectorAll(
              `[${NATIVE_DELEGATED_ATTRIBUTE}]`
            )) {
              if (delegatedRow.closest(MOUNT_SELECTOR)) continue;
              const threadId = delegatedRow.getAttribute(NATIVE_DELEGATED_ATTRIBUTE)?.trim();
              if (threadId && !delegatedRowById.has(threadId))
                delegatedRowById.set(threadId, delegatedRow);
            }
          } else if (nativeGroup.layout === "thread-tree") {
            const byId = /* @__PURE__ */ new Map();
            for (const branch of membersEl.querySelectorAll(BRANCH_SELECTOR2)) {
              if (branch.closest(MOUNT_SELECTOR)) continue;
              const row = ownRowOfBranch(branch);
              const threadId = row ? threadIdOfRow(row, branch) : null;
              const parentGroup = branch.parentElement;
              if (!row || !threadId || byId.has(threadId) || !parentGroup || parentGroup.getAttribute("role") !== "group")
                continue;
              byId.set(threadId, { branch, row, parentGroup });
            }
            for (const [threadId, wrapper] of groupContext.raisedSeats.get(membersEl) ?? []) {
              const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
              if (row && wrapper.isConnected) byId.set(threadId, { branch: wrapper, row, parentGroup: membersEl });
            }
            treeBranchesByRoom.set(nativeGroup.roomId, byId);
          }
        }
        const treeBranchInSection = (threadId) => {
          for (const byId of treeBranchesByRoom.values()) {
            const found = byId.get(threadId);
            if (found) return found.branch;
          }
          return null;
        };
        const nativeInList = (threadId) => branchOf.get(threadId) ?? nestedNative.get(threadId)?.branch ?? null;
        const copyOf = (threadId) => isPinnedSection ? branchElsewhere(threadId, list) ?? treeBranchInSection(threadId) ?? nativeInList(threadId) : nativeInList(threadId) ?? treeBranchInSection(threadId) ?? branchElsewhere(threadId, list);
        const sectionInfo = (threadId) => {
          const base = info(threadId);
          const delegatedRow = delegatedRowById.get(threadId);
          if (!delegatedRow) return base;
          const title = base?.title ?? delegatedRow.getAttribute("aria-label")?.trim();
          const agent = base?.agent ?? delegatedRow.querySelector(ICON_SELECTOR2)?.getAttribute("data-harness-id")?.trim();
          if (!title && !agent) return base;
          return {
            ...base,
            ...title ? { title } : {},
            ...agent ? { agent } : {}
          };
        };
        const sectionDescribable = (threadId) => {
          const described = sectionInfo(threadId);
          return described?.archived !== true && (Boolean(described?.title) || corroborated.has(threadId));
        };
        const sectionStateOf = (threadId, native) => {
          const base = stateOf(threadId, native);
          if (base !== null) return base;
          const status = delegatedRowById.get(threadId)?.querySelector("[data-group-status]")?.getAttribute("data-group-status");
          if (status === "ongoing") return "running";
          if (status === "warning") return "pending";
          return null;
        };
        const isReachableInTreeGroup = (threadId, treeBranches) => {
          if (treeBranches.has(threadId)) return true;
          const nodes = latestTree?.nodes;
          const node = isRecord2(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : void 0;
          if (isRecord2(node) && node.archived === true) return false;
          const seen = /* @__PURE__ */ new Set([threadId]);
          let current = parentOf(threadId);
          while (current !== void 0 && !seen.has(current) && seen.size <= MAX_ANCESTRY2) {
            seen.add(current);
            const anc = treeBranches.get(current);
            if (anc) {
              if (anc.row.getAttribute("aria-expanded") === "false") return true;
              if ([...anc.branch.querySelectorAll("[data-thread-children-more]")].some(
                (btn) => !btn.closest(MOUNT_SELECTOR)
              ))
                return true;
              return false;
            }
            const ancNode = isRecord2(nodes) && Object.hasOwn(nodes, current) ? nodes[current] : void 0;
            if (isRecord2(ancNode) && ancNode.archived === true) return false;
            current = parentOf(current);
          }
          return false;
        };
        const containsActiveIncumbent = (branch, roomId) => {
          for (const desc of branch.querySelectorAll(BRANCH_SELECTOR2)) {
            if (desc.closest(MOUNT_SELECTOR)) continue;
            const descId = threadOfBranch(desc);
            if (!descId) continue;
            const seats = parsed.seatsOfIncumbent.get(descId);
            if (seats?.some((seat) => seat.roomId === roomId)) return true;
          }
          return false;
        };
        const findIncumbentInList = (roomId, memberId) => {
          if (isPinnedSection) return null;
          const incumbents = parsed.incumbentsBySeat.get(seatKeyOf(roomId, memberId)) ?? [];
          for (const inc of incumbents) {
            const slot = options.groupHandoffs?.slot(list, inc);
            if (slot && slot.kind === "member" && slot.roomId === roomId) return inc;
          }
          for (const inc of incumbents) {
            if (nestedNative.has(inc)) return inc;
          }
          for (const inc of incumbents) {
            if (branchOf.has(inc)) return inc;
          }
          return null;
        };
        const hasNativeSeatIncumbent = (roomId, memberId) => {
          const nativeGroup = nativeRooms.get(roomId);
          if (!nativeGroup) return false;
          const incumbents = parsed.incumbentsBySeat.get(seatKeyOf(roomId, memberId)) ?? [];
          if (!nativeGroup.expanded || !nativeGroup.membersContainer?.isConnected) {
            return incumbents.length > 0;
          }
          if (nativeGroup.layout === "role-rows") {
            return nativeRoleRowBySeat.has(seatKeyOf(roomId, memberId));
          }
          if (nativeGroup.layout === "thread-tree") {
            const treeBranches = treeBranchesByRoom.get(roomId);
            if (!treeBranches) return false;
            return incumbents.some((inc) => isReachableInTreeGroup(inc, treeBranches));
          }
          return false;
        };
        const hasVisibleIncumbent = (roomId, memberId) => {
          if (unknownNativeRooms.has(roomId)) return false;
          return nativeRooms.has(roomId) ? hasNativeSeatIncumbent(roomId, memberId) : findIncumbentInList(roomId, memberId) !== null;
        };
        const ownedByPlainChain = /* @__PURE__ */ new Set();
        if (!isPinnedSection) {
          for (const chain of allChains) {
            const [head, ...rest] = chain;
            if (!head || rest.length === 0) continue;
            if (parsed.activeMemberThreads.has(head) || parsed.formerRefsByThread.has(head))
              continue;
            const activeHere = parentOf(head) === void 0 ? branchOf.has(head) || !listedAnywhere.has(head) && describable(head) && rest.some((id) => branchOf.has(id)) : nestedNative.has(head) && rest.some((id) => nestedNative.has(id));
            if (activeHere) for (const id of rest) ownedByPlainChain.add(id);
          }
        }
        const consumed = /* @__PURE__ */ new Set();
        const placedConsumed = /* @__PURE__ */ new Set();
        const seatOlderByIncumbent = /* @__PURE__ */ new Map();
        const nativeSeatOlderBySeat = /* @__PURE__ */ new Map();
        const orphanByRoom = /* @__PURE__ */ new Map();
        const nativeOrphanByRoom = /* @__PURE__ */ new Map();
        const nativeOrphanSuppressedByRoom = /* @__PURE__ */ new Map();
        const historyOrderFor = (threadId, fallbackOrder, roomId) => {
          const refs = parsed.formerRefsByThread.get(threadId);
          const matching = refs?.find((ref) => ref.roomId === roomId);
          return matching?.historyOrder ?? refs?.[0]?.historyOrder ?? fallbackOrder;
        };
        for (const [threadId, refs] of parsed.formerRefsByThread) {
          if (consumed.has(threadId) || ownedByPlainChain.has(threadId)) continue;
          const memberChain = chainByMember.get(threadId);
          const memberChainHead = memberChain?.[0];
          if (memberChain && memberChainHead && memberChainHead !== threadId) {
            if (parsed.formerRefsByThread.has(memberChainHead)) continue;
            if (parsed.activeMemberThreads.has(memberChainHead)) {
              const resolved = resolveFormerSeatForList(
                refs,
                sectionRoomIds,
                hasVisibleIncumbent,
                groupContext.rememberedRoomOf(threadId)
              );
              if (!resolved) continue;
              const matchesHead = nativeRooms.has(resolved.roomId) ? parsed.incumbentsBySeat.get(seatKeyOf(resolved.roomId, resolved.memberId))?.includes(memberChainHead) ?? false : findIncumbentInList(resolved.roomId, resolved.memberId) === memberChainHead;
              if (!matchesHead) continue;
            }
          }
          const target = resolveFormerSeatForList(
            refs,
            sectionRoomIds,
            hasVisibleIncumbent,
            groupContext.rememberedRoomOf(threadId)
          );
          if (!target || unknownNativeRooms.has(target.roomId)) continue;
          const chain = chainByHead.get(threadId);
          const rawPull = chain ?? [threadId];
          const candidates = rawPull.filter(
            (id) => !parsed.activeMemberThreads.has(id) && !consumed.has(id)
          );
          if (candidates.length === 0) continue;
          const nativeGroup = nativeRooms.get(target.roomId);
          if (nativeGroup) {
            const showable = candidates.map((id) => {
              const normal = copyOf(id) !== null || sectionDescribable(id);
              const placeholder = !normal && parsed.formerRefsByThread.has(id) && sectionInfo(id)?.archived !== true;
              return normal || placeholder ? { id, placeholder } : null;
            }).filter((item) => item !== null);
            if (showable.length === 0) continue;
            if (hasNativeSeatIncumbent(target.roomId, target.memberId)) {
              const seatKey = seatKeyOf(target.roomId, target.memberId);
              let bucket = nativeSeatOlderBySeat.get(seatKey);
              if (!bucket) {
                const incumbent2 = parsed.incumbentsBySeat.get(seatKey)?.[0] ?? null;
                bucket = {
                  roomId: target.roomId,
                  memberId: target.memberId,
                  incumbent: incumbent2,
                  entries: [],
                  suppressedHeads: /* @__PURE__ */ new Set()
                };
                nativeSeatOlderBySeat.set(seatKey, bucket);
              }
              if (chain) bucket.suppressedHeads.add(threadId);
              showable.forEach(({ id, placeholder }, idx) => {
                consumed.add(id);
                bucket.entries.push({
                  threadId: id,
                  updatedAtMs: placeholder ? void 0 : seatUpdatedAtOf(id),
                  historyOrder: historyOrderFor(id, target.historyOrder, target.roomId),
                  chainOrder: idx,
                  placeholder
                });
              });
            } else {
              let listForRoom = nativeOrphanByRoom.get(target.roomId);
              if (!listForRoom) nativeOrphanByRoom.set(target.roomId, listForRoom = []);
              if (chain) {
                let heads = nativeOrphanSuppressedByRoom.get(target.roomId);
                if (!heads) nativeOrphanSuppressedByRoom.set(target.roomId, heads = /* @__PURE__ */ new Set());
                heads.add(threadId);
              }
              showable.forEach(({ id, placeholder }, idx) => {
                consumed.add(id);
                listForRoom.push({
                  threadId: id,
                  updatedAtMs: placeholder ? void 0 : seatUpdatedAtOf(id),
                  historyOrder: historyOrderFor(id, target.historyOrder, target.roomId),
                  chainOrder: idx,
                  placeholder
                });
              });
            }
            continue;
          }
          if (isPinnedSection) continue;
          const incumbent = findIncumbentInList(target.roomId, target.memberId);
          if (incumbent !== null) {
            const showable = candidates.map((id) => {
              const normal = copyOf(id) !== null || describable(id);
              const placeholder = !normal && parsed.formerRefsByThread.has(id) && info(id)?.archived !== true;
              return normal || placeholder ? { id, placeholder } : null;
            }).filter((item) => item !== null);
            if (showable.length === 0) continue;
            let bucket = seatOlderByIncumbent.get(incumbent);
            if (!bucket) {
              bucket = {
                roomId: target.roomId,
                memberId: target.memberId,
                entries: [],
                suppressedHeads: /* @__PURE__ */ new Set()
              };
              seatOlderByIncumbent.set(incumbent, bucket);
            }
            if (chain) bucket.suppressedHeads.add(threadId);
            showable.forEach(({ id, placeholder }, idx) => {
              consumed.add(id);
              bucket.entries.push({
                threadId: id,
                updatedAtMs: placeholder ? void 0 : seatUpdatedAtOf(id),
                historyOrder: historyOrderFor(id, target.historyOrder, target.roomId),
                chainOrder: idx,
                placeholder
              });
            });
          } else {
            const roomState = foldingRooms.get(target.roomId);
            if (!roomState) continue;
            const hasAnyIncumbent = (parsed.incumbentsBySeat.get(seatKeyOf(target.roomId, target.memberId))?.length ?? 0) > 0;
            const hasBranchInList = candidates.some(
              (id) => nativeInList(id) !== null || (adoptedByAncestor.get(id)?.length ?? 0) > 0
            );
            if (!roomState.isRecent) {
              if (!hasBranchInList) continue;
              const headBranch = nativeInList(threadId);
              const headRowKey = headBranch ? ownRowOfBranch(headBranch)?.getAttribute("data-row-key") ?? "" : "";
              if (headRowKey.startsWith("linked:")) continue;
            }
            if (hasAnyIncumbent && !hasBranchInList) continue;
            const showable = candidates.map((id) => {
              const normal = copyOf(id) !== null || describable(id);
              const placeholder = !normal && parsed.formerRefsByThread.has(id) && info(id)?.archived !== true;
              return normal || placeholder ? { id, placeholder } : null;
            }).filter((item) => item !== null);
            if (showable.length === 0) continue;
            if (chain) addSuppressed(list, threadId);
            let listForRoom = orphanByRoom.get(target.roomId);
            if (!listForRoom) orphanByRoom.set(target.roomId, listForRoom = []);
            showable.forEach(({ id, placeholder }, idx) => {
              consumed.add(id);
              placedConsumed.add(id);
              listForRoom.push({
                threadId: id,
                updatedAtMs: placeholder ? void 0 : seatUpdatedAtOf(id),
                historyOrder: historyOrderFor(id, target.historyOrder, target.roomId),
                chainOrder: idx,
                placeholder
              });
            });
          }
        }
        for (const [seatKey, incumbents] of parsed.incumbentsBySeat) {
          const sep = seatKey.indexOf("\0");
          if (sep <= 0) continue;
          const roomId = seatKey.slice(0, sep);
          const memberId = seatKey.slice(sep + 1);
          const nativeGroup = nativeRooms.get(roomId);
          if (!nativeGroup || !hasNativeSeatIncumbent(roomId, memberId)) continue;
          for (const incumbent of incumbents) {
            const ownChain = chainByHead.get(incumbent);
            if (!ownChain) continue;
            const ownOlder = ownChain.slice(1).filter(
              (id) => !parsed.activeMemberThreads.has(id) && !consumed.has(id) && (copyOf(id) !== null || sectionDescribable(id))
            );
            if (ownOlder.length === 0) {
              const existing = nativeSeatOlderBySeat.get(seatKey);
              if (existing) existing.suppressedHeads.add(incumbent);
              continue;
            }
            let bucket = nativeSeatOlderBySeat.get(seatKey);
            if (!bucket) {
              bucket = {
                roomId,
                memberId,
                incumbent,
                entries: [],
                suppressedHeads: /* @__PURE__ */ new Set()
              };
              nativeSeatOlderBySeat.set(seatKey, bucket);
            }
            bucket.suppressedHeads.add(incumbent);
            ownOlder.forEach((id, idx) => {
              consumed.add(id);
              bucket.entries.push({
                threadId: id,
                updatedAtMs: seatUpdatedAtOf(id),
                historyOrder: parsed.maxHistoryOrder + 1,
                chainOrder: idx
              });
            });
          }
        }
        if (!isPinnedSection) {
          for (const [seatKey, incumbents] of parsed.incumbentsBySeat) {
            const sep = seatKey.indexOf("\0");
            if (sep <= 0) continue;
            const roomId = seatKey.slice(0, sep);
            const memberId = seatKey.slice(sep + 1);
            if (nativeRooms.has(roomId) || unknownNativeRooms.has(roomId)) continue;
            if (!foldingRooms.has(roomId)) continue;
            const incumbent = findIncumbentInList(roomId, memberId);
            if (incumbent === null || !incumbents.includes(incumbent)) continue;
            const ownChain = chainByHead.get(incumbent);
            if (!ownChain) continue;
            const ownOlder = ownChain.slice(1).filter(
              (id) => !parsed.activeMemberThreads.has(id) && !consumed.has(id) && (copyOf(id) !== null || describable(id))
            );
            if (ownOlder.length === 0) {
              const existing = seatOlderByIncumbent.get(incumbent);
              if (existing) existing.suppressedHeads.add(incumbent);
              continue;
            }
            let bucket = seatOlderByIncumbent.get(incumbent);
            if (!bucket) {
              bucket = {
                roomId,
                memberId,
                entries: [],
                suppressedHeads: /* @__PURE__ */ new Set()
              };
              seatOlderByIncumbent.set(incumbent, bucket);
            }
            bucket.suppressedHeads.add(incumbent);
            ownOlder.forEach((id, idx) => {
              consumed.add(id);
              bucket.entries.push({
                threadId: id,
                updatedAtMs: seatUpdatedAtOf(id),
                historyOrder: parsed.maxHistoryOrder + 1,
                chainOrder: idx
              });
            });
          }
        }
        for (const [incumbent, bucket] of seatOlderByIncumbent) {
          const ownChain = chainByHead.get(incumbent);
          if (!ownChain) continue;
          bucket.suppressedHeads.add(incumbent);
          const ownOlder = ownChain.slice(1).filter(
            (id) => !parsed.activeMemberThreads.has(id) && !consumed.has(id) && (copyOf(id) !== null || describable(id))
          );
          ownOlder.forEach((id, idx) => {
            consumed.add(id);
            bucket.entries.push({
              threadId: id,
              updatedAtMs: seatUpdatedAtOf(id),
              historyOrder: parsed.maxHistoryOrder + 1,
              chainOrder: idx
            });
          });
        }
        const activeOlderIds = (older, placeholders) => older.filter((id) => {
          if (placeholders.has(id)) return false;
          if (nativeInList(id) !== null) return true;
          if ((adoptedByAncestor.get(id)?.length ?? 0) > 0) return true;
          if (stateOf(id, copyOf(id)) !== null) return true;
          const sub = busyBelow([id]);
          return sub.running > 0 || sub.pending > 0;
        });
        const hideStandalone = (threadId) => {
          const top = branchOf.get(threadId);
          if (top && !groupHostBranches.has(top)) nextMarks.set(top, "hidden");
          const nested = nestedNative.get(threadId);
          if (nested) {
            nextMarks.set(nested.branch, "hidden");
            touchChildGroup(nested.parentGroup);
          }
        };
        const hideThreadInList = (threadId) => {
          const top = branchOf.get(threadId);
          if (top && !groupHostBranches.has(top)) nextMarks.set(top, "hidden");
          const nested = nestedNative.get(threadId);
          if (nested) {
            nextMarks.set(nested.branch, "hidden");
            touchChildGroup(nested.parentGroup);
          }
          const mirroredEntry = mirroredNested.get(threadId);
          if (mirroredEntry) {
            nextMirrorHidden.add(mirroredEntry.branch);
            touchChildGroup(mirroredEntry.parentGroup);
          }
          holding.add(threadId);
        };
        for (const nativeGroup of nativeRooms.values()) {
          const { roomId, rowKey, isRecent, layout, expanded, membersContainer } = nativeGroup;
          const hiddenInGroup = /* @__PURE__ */ new Set();
          const commitSeatHide = (older, suppressedHeads) => {
            for (const threadId of older) {
              placedConsumed.add(threadId);
              hiddenInGroup.add(threadId);
              seatFolded.add(threadId);
              if (isRecent) hideThreadInList(threadId);
            }
            if (isRecent) {
              for (const head of suppressedHeads) addSuppressed(list, head);
            }
            if (membersContainer) {
              for (const head of suppressedHeads) addContainerSuppressed(membersContainer, head);
              for (const threadId of older) addContainerSuppressed(membersContainer, threadId);
            }
          };
          const inActivityGroup = rowKey.startsWith(ACTIVITY_GROUP_KEY);
          const revealActiveFormer = (chainKey, older, placeholders) => {
            if (!inActivityGroup) return;
            const activeIds = activeOlderIds(older, placeholders);
            revealActivity(chainKey, activeIds.length > 0 ? activeIds.join(",") : null);
          };
          if (!expanded || !membersContainer || !membersContainer.isConnected) {
            for (const bucket of nativeSeatOlderBySeat.values()) {
              if (bucket.roomId !== roomId) continue;
              const sorted = [...bucket.entries].sort(compareSeatOlder);
              const older = sorted.map((item) => item.threadId);
              if (older.length === 0) continue;
              const placeholders = new Set(
                sorted.filter((item) => item.placeholder === true).map((item) => item.threadId)
              );
              reveal(seatFoldKey(roomId, bucket.memberId), older);
              revealActiveFormer(seatFoldKey(roomId, bucket.memberId), older, placeholders);
              commitSeatHide(older, bucket.suppressedHeads);
            }
          } else if (layout === "role-rows") {
            for (const child of [...membersContainer.children]) {
              if (!(child instanceof view.HTMLElement) || child.matches(MOUNT_SELECTOR)) continue;
              const memberId = child.getAttribute(NATIVE_MEMBER_ID_ATTRIBUTE)?.trim();
              if (!memberId) continue;
              const bucket = nativeSeatOlderBySeat.get(seatKeyOf(roomId, memberId));
              if (!bucket || bucket.entries.length === 0) continue;
              const sorted = [...bucket.entries].sort(compareSeatOlder);
              const older = sorted.map((item) => item.threadId);
              const placeholders = new Set(
                sorted.filter((item) => item.placeholder === true).map((item) => item.threadId)
              );
              if (older.length === 0) continue;
              const chainKey = seatFoldKey(roomId, memberId);
              reveal(chainKey, older);
              let anchor = child;
              for (let next = child.nextElementSibling; next; next = next.nextElementSibling) {
                if (next.matches(MOUNT_SELECTOR)) continue;
                if (next.hasAttribute(NATIVE_MEMBER_ID_ATTRIBUTE)) break;
                if (next instanceof view.HTMLElement) anchor = next;
              }
              const roleTitle = child.getAttribute("aria-label")?.trim() || child.querySelector(":scope > span:nth-of-type(2)")?.textContent?.trim() || null;
              const mounted = mountSeatFold(
                `native-member\0${rowKey}\0${memberId}`,
                membersContainer,
                "native-member",
                chainKey,
                bucket.incumbent ?? memberId,
                bucket.incumbent ? copyOf(bucket.incumbent) : null,
                older,
                copyOf,
                {
                  guides: false,
                  followed: false,
                  foldContainer: null,
                  indent: NATIVE_MEMBER_INDENT,
                  threadIndent: "0px",
                  stripGroupPrefix: true,
                  anchor,
                  memberRow: child,
                  titleOverride: roleTitle,
                  infoOverride: sectionInfo,
                  stateOverride: sectionStateOf,
                  placeholders
                }
              );
              if (mounted) commitSeatHide(older, bucket.suppressedHeads);
            }
          } else if (layout === "thread-tree") {
            const treeBranches = treeBranchesByRoom.get(roomId) ?? /* @__PURE__ */ new Map();
            for (const bucket of nativeSeatOlderBySeat.values()) {
              if (bucket.roomId !== roomId) continue;
              const sorted = [...bucket.entries].sort(compareSeatOlder);
              const older = sorted.map((item) => item.threadId);
              const placeholders = new Set(
                sorted.filter((item) => item.placeholder === true).map((item) => item.threadId)
              );
              if (older.length === 0) continue;
              const chainKey = seatFoldKey(roomId, bucket.memberId);
              reveal(chainKey, older);
              revealActiveFormer(chainKey, older, placeholders);
              const incumbents = parsed.incumbentsBySeat.get(seatKeyOf(roomId, bucket.memberId)) ?? [];
              const matchedIncumbent = incumbents.find((id) => treeBranches.has(id)) ?? null;
              const hostEntry = matchedIncumbent ? treeBranches.get(matchedIncumbent) : void 0;
              if (hostEntry && matchedIncumbent) {
                const threadIndent = hostEntry.row.style.getPropertyValue(THREAD_INDENT_PROPERTY2).trim() || null;
                const mounted = mountSeatFold(
                  `native-tree\0${rowKey}\0${bucket.memberId}`,
                  hostEntry.branch,
                  "child",
                  chainKey,
                  matchedIncumbent,
                  hostEntry.branch,
                  older,
                  copyOf,
                  {
                    guides: false,
                    followed: false,
                    foldContainer: null,
                    indent: null,
                    threadIndent,
                    stripGroupPrefix: true,
                    infoOverride: sectionInfo,
                    stateOverride: sectionStateOf,
                    placeholders,
                    isActivity: inActivityGroup
                  }
                );
                if (mounted) {
                  touchChildGroup(hostEntry.parentGroup, mounted);
                  addContainerSuppressed(membersContainer, matchedIncumbent);
                  commitSeatHide(older, bucket.suppressedHeads);
                  if (inActivityGroup && mounted.fold.expanded) {
                    for (const threadId of older)
                      if (!placeholders.has(threadId)) hideStandalone(threadId);
                  }
                }
              } else if (incumbents.some((inc) => isReachableInTreeGroup(inc, treeBranches))) {
                commitSeatHide(older, bucket.suppressedHeads);
              }
            }
          }
          if (inActivityGroup) {
            for (const threadId of treeBranchesByRoom.get(roomId)?.keys() ?? []) {
              if (parsed.seatsOfIncumbent.get(threadId)?.some((seat) => seat.roomId === roomId))
                hideStandalone(threadId);
            }
          }
          const roomOrphans = nativeOrphanByRoom.get(roomId) ?? [];
          const footerFailed = groupContext.failedNativeFooters.has(rowKey);
          if (roomOrphans.length > 0 && !footerFailed) {
            const sorted = [...roomOrphans].sort(compareSeatOlder);
            const orphanSuppressed = nativeOrphanSuppressedByRoom.get(roomId) ?? /* @__PURE__ */ new Set();
            commitSeatHide(
              sorted.map((item) => item.threadId),
              orphanSuppressed
            );
            const mapped = sorted.map((item) => {
              const isPlaceholder = item.placeholder === true;
              const native = isPlaceholder ? null : copyOf(item.threadId);
              const state = isPlaceholder ? null : sectionStateOf(item.threadId, native);
              const status = state === "running" ? "ongoing" : state === "pending" ? "warning" : state === "unread" ? "done" : null;
              return {
                threadId: item.threadId,
                native,
                ownTopBranch: isRecent && !isPlaceholder ? branchOf.get(item.threadId) ?? null : null,
                status,
                drawn: native === null ? {
                  info: isPlaceholder ? {} : sectionInfo(item.threadId) ?? {},
                  busy: isPlaceholder ? null : busyStateOf(item.threadId) ?? (state === "running" || state === "pending" ? state === "running" ? "running" : "waiting" : null),
                  open: item.threadId === opened,
                  ...isPlaceholder ? { placeholder: true } : {}
                } : null
              };
            });
            if (opened !== null && sorted.some((item) => openWay.has(item.threadId))) {
              if (!openInFolds.has(rowKey))
                openInFolds.set(rowKey, { threadId: opened, former: true });
            }
            let byRoom = nextOrphanFormer.get(list);
            if (!byRoom) nextOrphanFormer.set(list, byRoom = /* @__PURE__ */ new Map());
            byRoom.set(roomId, mapped);
            if (layout === "thread-tree" && expanded && membersContainer?.isConnected) {
              nativeFooterContainers.add(membersContainer);
              touchChildGroup(membersContainer);
            }
          }
          if (!expanded || !membersContainer || !membersContainer.isConnected) continue;
          if (layout === "role-rows") {
            const touchedGuides = /* @__PURE__ */ new Set();
            for (const delegatedRow of membersContainer.querySelectorAll(
              `[${NATIVE_DELEGATED_ATTRIBUTE}]`
            )) {
              if (delegatedRow.closest(MOUNT_SELECTOR)) continue;
              const threadId = delegatedRow.getAttribute(NATIVE_DELEGATED_ATTRIBUTE)?.trim();
              if (!threadId || !hiddenInGroup.has(threadId)) continue;
              const branch = delegatedRow.parentElement;
              const guide = branch?.parentElement;
              if (branch && guide && guide.hasAttribute(NATIVE_DELEGATED_GUIDE_ATTRIBUTE)) {
                nextMarks.set(branch, "hidden");
                touchedGuides.add(guide);
              } else {
                nextMarks.set(delegatedRow, "hidden");
              }
            }
            const orderedGuides = [...touchedGuides].sort((a, b) => {
              const aNested = a.getAttribute(NATIVE_DELEGATED_GUIDE_ATTRIBUTE) === "nested" ? 0 : 1;
              const bNested = b.getAttribute(NATIVE_DELEGATED_GUIDE_ATTRIBUTE) === "nested" ? 0 : 1;
              return aNested - bNested;
            });
            for (const guide of orderedGuides) {
              const directBranches = [...guide.children].filter(
                (el) => el instanceof view.HTMLElement && !el.matches(MOUNT_SELECTOR)
              );
              const visibleBranches = directBranches.filter((b) => nextMarks.get(b) !== "hidden");
              if (visibleBranches.length === 0 && directBranches.length > 0) {
                nextMarks.set(guide, "hidden");
              } else if (visibleBranches.length > 0) {
                const lastVisible = visibleBranches.at(-1);
                if (lastVisible && lastVisible !== directBranches.at(-1))
                  nextGuideEnds.add(lastVisible);
              }
            }
          } else if (layout === "thread-tree") {
            const treeBranches = treeBranchesByRoom.get(roomId) ?? /* @__PURE__ */ new Map();
            for (const threadId of hiddenInGroup) {
              const target = treeBranches.get(threadId);
              if (!target || containsActiveIncumbent(target.branch, roomId)) continue;
              nextMarks.set(target.branch, "hidden");
              touchChildGroup(target.parentGroup);
            }
          }
        }
        for (const [incumbent, bucket] of seatOlderByIncumbent) {
          const sorted = [...bucket.entries].sort(compareSeatOlder);
          const older = sorted.map((item) => item.threadId);
          const placeholders = new Set(
            sorted.filter((item) => item.placeholder === true).map((item) => item.threadId)
          );
          if (older.length === 0) continue;
          const chainKey = seatFoldKey(bucket.roomId, bucket.memberId);
          reveal(chainKey, older);
          const roomState = foldingRooms.get(bucket.roomId);
          const inActivity = roomState?.isActivity === true;
          if (inActivity) {
            const activeIds = activeOlderIds(older, placeholders);
            revealActivity(chainKey, activeIds.length > 0 ? activeIds.join(",") : null);
          }
          const commitPluginSeat = () => {
            for (const head of bucket.suppressedHeads) addSuppressed(list, head);
            for (const threadId of older) {
              placedConsumed.add(threadId);
              hideThreadInList(threadId);
            }
          };
          const slot = options.groupHandoffs?.slot(list, incumbent);
          if (slot && slot.kind === "member") {
            groupHostedHeads.add(incumbent);
            if (opened !== null && (openWay.has(incumbent) || older.some((threadId) => openWay.has(threadId)))) {
              if (!openInFolds.has(slot.foldKey))
                openInFolds.set(slot.foldKey, { threadId: opened, former: false });
            }
            if (slot.wrapper && slot.wrapper.isConnected) {
              const mounted = mountSeatFold(
                `group\0${listKey(list)}\0${slot.roomId}\0${incumbent}`,
                slot.wrapper,
                "group",
                chainKey,
                incumbent,
                copyOf(incumbent),
                older,
                copyOf,
                {
                  guides: true,
                  followed: slot.followed,
                  foldContainer: slot.foldContainer,
                  indent: slot.indent,
                  threadIndent: "0px",
                  stripGroupPrefix: true,
                  placeholders,
                  isActivity: inActivity,
                  adoptedByAncestor
                }
              );
              if (mounted) commitPluginSeat();
            } else {
              commitPluginSeat();
            }
            continue;
          }
          const nested = nestedNative.get(incumbent);
          if (nested) {
            const ancestorSlot = options.groupHandoffs?.slot(list, nested.topAncestor);
            if (ancestorSlot && ancestorSlot.kind === "member") {
              if (opened !== null && (openWay.has(incumbent) || older.some((threadId) => openWay.has(threadId)))) {
                if (!openInFolds.has(ancestorSlot.foldKey))
                  openInFolds.set(ancestorSlot.foldKey, { threadId: opened, former: false });
              }
              const mirroredHost = mirroredNested.get(incumbent);
              if (mirroredHost && mirroredHost.branch.isConnected) {
                const headRow = ownRowOfAnyBranch(mirroredHost.branch);
                const threadIndent = headRow?.style.getPropertyValue(THREAD_INDENT_PROPERTY2).trim() || null;
                const group = mountSeatFold(
                  `seat-child\0${listKey(list)}\0${incumbent}`,
                  mirroredHost.branch,
                  "child",
                  chainKey,
                  incumbent,
                  nested.branch,
                  older,
                  copyOf,
                  {
                    guides: false,
                    followed: false,
                    foldContainer: null,
                    indent: null,
                    threadIndent,
                    stripGroupPrefix: true,
                    placeholders
                  }
                );
                if (group) {
                  touchChildGroup(mirroredHost.parentGroup, group);
                  commitPluginSeat();
                }
              } else {
                commitPluginSeat();
              }
            } else if (nested.branch.isConnected) {
              const headRow = ownRowOfBranch(nested.branch);
              const threadIndent = headRow?.style.getPropertyValue(THREAD_INDENT_PROPERTY2).trim() || null;
              const group = mountSeatFold(
                `seat-child\0${listKey(list)}\0${incumbent}`,
                nested.branch,
                "child",
                chainKey,
                incumbent,
                nested.branch,
                older,
                copyOf,
                {
                  guides: false,
                  followed: false,
                  foldContainer: null,
                  indent: null,
                  threadIndent,
                  placeholders
                }
              );
              if (group) {
                touchChildGroup(nested.parentGroup, group);
                commitPluginSeat();
              }
            }
            continue;
          }
          const topBranch = branchOf.get(incumbent);
          if (topBranch && topBranch.isConnected) {
            const mounted = mountSeatFold(
              `seat-top\0${listKey(list)}\0${incumbent}`,
              topBranch,
              "top",
              chainKey,
              incumbent,
              topBranch,
              older,
              copyOf,
              {
                guides: false,
                followed: false,
                foldContainer: null,
                indent: null,
                threadIndent: "0px",
                placeholders
              }
            );
            if (mounted) commitPluginSeat();
          }
        }
        for (const [roomId, entries] of orphanByRoom) {
          const roomState = foldingRooms.get(roomId);
          if (!roomState || entries.length === 0) continue;
          const sorted = [...entries].sort(compareSeatOlder);
          const mapped = sorted.map((item) => {
            const isPlaceholder = item.placeholder === true;
            const native = isPlaceholder ? null : copyOf(item.threadId);
            const ownTopBranch = isPlaceholder ? null : branchOf.get(item.threadId) ?? null;
            const nested = isPlaceholder ? void 0 : nestedNative.get(item.threadId);
            if (nested) {
              nextMarks.set(nested.branch, "hidden");
              touchChildGroup(nested.parentGroup);
            }
            const mirroredEntry = isPlaceholder ? void 0 : mirroredNested.get(item.threadId);
            if (mirroredEntry) {
              nextMirrorHidden.add(mirroredEntry.branch);
              touchChildGroup(mirroredEntry.parentGroup);
            }
            const state = isPlaceholder ? null : stateOf(item.threadId, native);
            const status = state === "running" ? "ongoing" : state === "pending" ? "warning" : state === "unread" ? "done" : null;
            return {
              threadId: item.threadId,
              native,
              ownTopBranch,
              status,
              drawn: native === null ? {
                info: isPlaceholder ? {} : info(item.threadId) ?? {},
                busy: isPlaceholder ? null : busyStateOf(item.threadId) ?? null,
                open: item.threadId === opened,
                ...isPlaceholder ? { placeholder: true } : {}
              } : null
            };
          });
          if (opened !== null && sorted.some((item) => openWay.has(item.threadId))) {
            if (!openInFolds.has(roomState.foldKey))
              openInFolds.set(roomState.foldKey, { threadId: opened, former: true });
          }
          let byRoom = nextOrphanFormer.get(list);
          if (!byRoom) nextOrphanFormer.set(list, byRoom = /* @__PURE__ */ new Map());
          byRoom.set(roomId, mapped);
        }
        if (!isPinnedSection) {
          for (const id of placedConsumed) addConsumed(list, id);
        }
      }
    }
    for (const chain of chains) {
      const shown = chain.filter(
        (threadId) => listedAnywhere.has(threadId) || describable(threadId)
      );
      const [newest] = shown;
      if (newest === void 0 || shown.length < 2) continue;
      for (const { list, position, branchOf, inPinned } of listed) {
        if (suppressedChainsByList.get(list)?.has(chain[0] ?? "") || consumedByList.get(list)?.has(newest))
          continue;
        if (!shown.some((threadId) => branchOf.has(threadId))) continue;
        if (!branchOf.has(newest) && (inPinned || listedAnywhere.has(newest))) continue;
        const copyOf = (threadId) => branchOf.get(threadId) ?? branchElsewhere(threadId, list);
        const slot = !inPinned && branchOf.has(newest) ? options.groupHandoffs?.slot(list, newest) : void 0;
        if (slot) {
          const drawable = shown.filter(
            (threadId) => copyOf(threadId) !== null || describable(threadId)
          );
          placeGroupChain(list, slot, chain, drawable, branchOf, copyOf);
        } else {
          const drawable = shown.filter(
            (threadId) => copyOf(threadId) !== null || describable(threadId)
          );
          placeChain(listKey(list), "top", chain, drawable, branchOf, position, copyOf, inPinned);
        }
      }
    }
    const branchesOf = /* @__PURE__ */ new Map();
    for (const branch of (root.querySelector(SIDEBAR_REGION_SELECTOR3) ?? root).querySelectorAll(
      BRANCH_SELECTOR2
    )) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      const threadId = threadOfBranch(branch);
      if (threadId === null) continue;
      let list = branchesOf.get(threadId);
      if (!list) branchesOf.set(threadId, list = []);
      list.push(branch);
    }
    const ownerListOf = (branch) => {
      for (const list of lists.keys()) if (list.contains(branch)) return list;
      return null;
    };
    for (const chain of childChains) {
      const parentId = parentOf(chain[0] ?? "");
      if (parentId === void 0) continue;
      for (const parentBranch2 of branchesOf.get(parentId) ?? []) {
        const chainHead = chain[0] ?? "";
        const ownerList = ownerListOf(parentBranch2);
        if (ownerList && (suppressedChainsByList.get(ownerList)?.has(chainHead) || consumedByList.get(ownerList)?.has(chainHead)))
          continue;
        let suppressedInNativeGroup = false;
        for (const [container, suppressed] of seatSuppressedByContainer) {
          if (container.contains(parentBranch2) && suppressed.has(chainHead)) {
            suppressedInNativeGroup = true;
            break;
          }
        }
        if (suppressedInNativeGroup) continue;
        const children = parentBranch2.querySelector(':scope > [role="group"]');
        if (!children) continue;
        const position = /* @__PURE__ */ new Map();
        const branchOf = /* @__PURE__ */ new Map();
        [...children.children].forEach((child, index) => {
          if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch")) return;
          const threadId = threadOfBranch(child);
          if (threadId === null || branchOf.has(threadId)) return;
          branchOf.set(threadId, child);
          position.set(threadId, index);
        });
        const drawable = chain.filter((threadId) => branchOf.has(threadId));
        const group = placeChain(
          `child\0${listKey(children)}`,
          "child",
          chain,
          drawable,
          branchOf,
          position
        );
        if (!group) continue;
        touchChildGroup(children, group);
      }
    }
    for (const [children, placed] of childGroups) {
      const isMirroredGroup = children.closest(MOUNT_SELECTOR) !== null;
      const isChildHidden = (child) => isMirroredGroup ? nextMirrorHidden.has(child) : nextMarks.get(child) === "hidden" || child.hasAttribute(GROUPED_MARK_ATTRIBUTE);
      const allChildren = [...children.children];
      const shown = allChildren.filter(
        (child) => child instanceof view.HTMLElement && (child.hasAttribute("data-thread-branch") || child.hasAttribute(RAISED_SEAT_ATTRIBUTE)) && !isChildHidden(child)
      );
      if (shown.length === 0 && allChildren.length > 0 && allChildren.every(
        (child) => child instanceof view.HTMLElement && child.hasAttribute("data-thread-branch") && isChildHidden(child)
      )) {
        if (isMirroredGroup) nextMirrorHidden.add(children);
        else nextMarks.set(children, "hidden");
        continue;
      }
      const sample = shown[0];
      const guides = children.matches(GUIDE_SELECTOR2) && sample !== void 0 && repaintsGuide(sample, view);
      const last = shown.at(-1);
      const addGuideEnd = (element) => {
        if (isMirroredGroup) nextMirrorGuideEnds.add(element);
        else nextGuideEnds.add(element);
      };
      if (guides && last && (last !== children.lastElementChild || nativeFooterContainers.has(children)))
        addGuideEnd(last);
      for (const group of placed) {
        group.guides = guides;
        group.followed = shown.indexOf(group.host) < shown.length - 1;
        if (guides) addGuideEnd(group.host);
      }
    }
    for (const key of [...activityRevealedFolds]) {
      if (!liveActivityFoldKeys.has(key)) activityRevealedFolds.delete(key);
    }
    for (const key of [...foldsRevealedForActivity.keys()]) {
      if (!liveActivityFoldKeys.has(key)) foldsRevealedForActivity.delete(key);
    }
    for (const key of [...groups.keys()]) if (!liveGroups.has(key)) disposeGroup(key);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    setGuideEnds(nextGuideEnds);
    setMirrorHidden(nextMirrorHidden);
    setMirrorGuideEnds(nextMirrorGuideEnds);
    mirrors.release(mirrored);
    for (const host of observedHosts) {
      if (hosts.has(host)) continue;
      resizeObserver?.unobserve(host);
      observedHosts.delete(host);
    }
    for (const host of hosts) {
      if (observedHosts.has(host)) continue;
      resizeObserver?.observe(host);
      observedHosts.add(host);
    }
    for (const group of groups.values()) measure(group);
    for (const head of groupHostedHeads) holding.delete(head);
    tellClaims(holding);
    options.groupHandoffs?.publishFolded(/* @__PURE__ */ new Set([...holding, ...seatFolded]));
    options.groupHandoffs?.publishOpens(openInFolds);
    options.groupHandoffs?.publishOrphanFormer(nextOrphanFormer);
  };
  const scheduleApply = () => {
    if (disposed || applyScheduled) return;
    applyScheduled = true;
    if (typeof view.requestAnimationFrame === "function") {
      rafId = view.requestAnimationFrame(() => {
        rafId = void 0;
        apply();
      });
    } else {
      queueMicrotask(apply);
    }
  };
  const touchesSidebarFallback = (mutation, target) => target.closest(SIDEBAR_REGION_SELECTOR3) !== null || [...mutation.addedNodes, ...mutation.removedNodes].some(
    (node) => node.nodeType === 1 && (node.matches(SIDEBAR_REGION_SELECTOR3) || node.querySelector(`${SIDEBAR_REGION_SELECTOR3}, ${BRANCH_SELECTOR2}`) !== null)
  );
  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [
      "data-row-key",
      "data-thread-branch",
      "data-session-status",
      "aria-selected",
      "aria-current",
      "aria-expanded",
      NATIVE_MEMBERS_ATTRIBUTE,
      NATIVE_MEMBER_ID_ATTRIBUTE,
      NATIVE_DELEGATED_ATTRIBUTE,
      NATIVE_THREAD_BRANCH_ATTRIBUTE,
      "hidden",
      "data-thread-parent",
      "data-thread-depth",
      "data-thread-children-more",
      "data-role-badge",
      "data-cxh-seat-badge",
      "data-group-status"
    ],
    onMutations(mutations, attached) {
      if (disposed) return;
      for (const mutation of mutations) {
        const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
        if (!target || target.closest(MOUNT_SELECTOR)) continue;
        if (!attached && !touchesSidebarFallback(mutation, target)) continue;
        if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
          continue;
        if (mutation.type === "childList" && [...mutation.addedNodes, ...mutation.removedNodes].every(
          (node) => node.nodeType === 1 && node.matches(MOUNT_SELECTOR)
        ))
          continue;
        scheduleApply();
        return;
      }
    },
    onSidebarChange() {
      if (!disposed) scheduleApply();
    }
  });
  const langObserver = new view.MutationObserver(() => {
    if (!disposed) scheduleApply();
  });
  langObserver.observe(root.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
    subtree: false
  });
  let below = "[]";
  let seatTreeDigest = "";
  const computeSeatTreeDigest = () => {
    const ctx = options.groupHandoffs?.groupContext();
    if (!ctx?.hasWatchGroups || !ctx.enabled || !ctx.snapshot) return "";
    const ids = referencedSeatThreads(ctx.snapshot);
    if (ids.length === 0) return "";
    const nodes = latestTree?.nodes;
    return JSON.stringify(
      ids.map((id) => {
        const node = isRecord2(nodes) && Object.hasOwn(nodes, id) ? nodes[id] : void 0;
        return [
          id,
          isRecord2(node) ? [node.title, node.harnessId, node.status, node.archived, node.updatedAtMs] : null,
          busyBelow([id])
        ];
      })
    );
  };
  const syncHandoffs = () => {
    if (disposed) return;
    const next = mergeHandoffs(latestTree, externalLinks.values());
    const nextBusy = busyThreads(next);
    const nextBelow = JSON.stringify(
      [...new Set(next.links.flatMap(({ target, source }) => [target, source]))].map(
        (threadId) => busyBelow([threadId])
      )
    );
    const nextSeatTreeDigest = computeSeatTreeDigest();
    if (sameHandoffs(
      { links: next.links, threads: next.threads },
      { links: handoffs.links, threads: handoffs.threads }
    ) && JSON.stringify(next.corroborated) === JSON.stringify(handoffs.corroborated) && JSON.stringify([...nextBusy]) === JSON.stringify([...busy]) && nextBelow === below && nextSeatTreeDigest === seatTreeDigest)
      return;
    handoffs = next;
    busy = nextBusy;
    below = nextBelow;
    seatTreeDigest = nextSeatTreeDigest;
    options.groupHandoffs?.publishHandoffs(next);
    scheduleApply();
  };
  const stopWatching = typeof threads.watchTree === "function" ? threads.watchTree((tree) => {
    if (disposed) return;
    latestTree = tree;
    syncHandoffs();
  }) : () => void 0;
  const stopThreadLinks = api.signal.aborted ? () => void 0 : subscribeThreadLinks(root, (next) => {
    if (disposed) return;
    if (!applyThreadLinksSnapshot(externalLinks, next)) return;
    syncHandoffs();
  });
  let stopSession;
  const session = api.session;
  if (typeof session?.getActive === "function" && typeof session.onChange === "function") {
    try {
      activeThreadId = session.getActive()?.id ?? null;
      stopSession = session.onChange((active) => {
        const threadId = active?.id ?? null;
        if (disposed || threadId === activeThreadId) return;
        activeThreadId = threadId;
        scheduleApply();
      });
    } catch (error) {
      if (!api.signal.aborted) console.warn("codexhost did not tell the open Thread", error);
    }
  }
  const stopGroupSlots = options.groupHandoffs?.subscribeSlots(scheduleApply);
  const stopGroupContext = options.groupHandoffs?.subscribeContext(() => {
    seatTreeDigest = computeSeatTreeDigest();
    scheduleApply();
  });
  const timer = view.setInterval(scheduleApply, 6e4);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopGroupSlots?.();
    stopGroupContext?.();
    stopWatching();
    stopThreadLinks();
    stopSession?.();
    view.clearInterval(timer);
    if (rafId !== void 0) view.cancelAnimationFrame?.(rafId);
    sidebarObserver.stop();
    langObserver.disconnect();
    resizeObserver?.disconnect();
    mirrors.dispose();
    for (const key of [...groups.keys()]) disposeGroup(key);
    if (!api.signal.aborted) {
      for (const element of [...marks.keys()]) setMark(element, null);
      setGuideEnds(/* @__PURE__ */ new Set());
    }
    setMirrorHidden(/* @__PURE__ */ new Set());
    setMirrorGuideEnds(/* @__PURE__ */ new Set());
    marks.clear();
    guideEnds.clear();
    tellClaims(/* @__PURE__ */ new Set());
    options.groupHandoffs?.publishOpens(/* @__PURE__ */ new Map());
    options.groupHandoffs?.publishOrphanFormer(/* @__PURE__ */ new Map());
    options.groupHandoffs?.publishHandoffs(EMPTY_MERGED_HANDOFFS);
  };
  api.track(dispose);
  return dispose;
}

// src/web/seat-badge.ts
var SEAT_BADGE_FLUSH_ATTRIBUTE = "data-cxh-flush";
var SEAT_BADGE_EXTRA_PROPERTY = "--cxh-seat-badge-extra";
var TITLE_GAP_PX = 5;
function nativeLabelGap(badge, view) {
  const scope = badge.closest('[data-cx-region="sidebar"]') ?? badge.ownerDocument;
  for (const label of scope.querySelectorAll('[role="treeitem"] [data-role-badge]')) {
    if (label.closest(MOUNT_SELECTOR)) continue;
    const gap = Number.parseFloat(view.getComputedStyle(label).marginInlineEnd);
    if (Number.isFinite(gap)) return gap;
  }
  return null;
}
function syncSeatBadgeInset(badge, view, memory = { labelGap: null }) {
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

// src/web/nested-summary.ts
function paintChildSummary(button, count, running, waiting, unread, chinese) {
  button.textContent = chinese ? `${count} \u4E2A\u5B50\u4F1A\u8BDD` : `${count} child sessions`;
  for (const [state, number, label] of [
    ["running", running, chinese ? "\u8FD0\u884C\u4E2D" : "running"],
    ["pending", waiting, chinese ? "\u5F85\u6279\u51C6" : "needs approval"],
    ["completed", unread, chinese ? "\u672A\u8BFB" : "unread"]
  ]) {
    if (number === 0) continue;
    const span = button.ownerDocument.createElement("span");
    span.setAttribute("data-thread-tree-activity", state);
    span.textContent = ` \xB7 ${number} ${label}`;
    button.append(span);
  }
}

// src/web/nested-seats.ts
var nodeOf = (tree, id) => tree?.nodes?.[id];
var rowSelector = '[role="treeitem"][data-row-key]';
var copySelector = `[${MIRROR_KEY_ATTRIBUTE}]`;
function indexSeatTree(scope, tree) {
  const parents = new Map(Object.entries(tree?.parents ?? {}));
  const branches = /* @__PURE__ */ new Map();
  const prefixLabels = /* @__PURE__ */ new Map();
  for (const row of scope.querySelectorAll(rowSelector)) {
    if (row.closest(MOUNT_SELECTOR)) continue;
    const branch = row.closest("[data-thread-branch]");
    if (!branch || row.closest('[role="group"], [data-thread-branch]') !== branch) continue;
    const id = threadIdOfRow(row, branch);
    if (!id) continue;
    const sources = branches.get(id) ?? [];
    sources.push(branch);
    branches.set(id, sources);
    if (!parents.has(id)) {
      const hint = row.getAttribute("data-thread-parent");
      const enclosing = branch.parentElement?.closest("[data-thread-branch]")?.getAttribute("data-thread-branch");
      const parent = enclosing || (hint && !/^(?:recent-group|pinned-group|group):/.test(hint) ? hint : null);
      if (parent && parent !== id) parents.set(id, parent);
    }
    const roomId = row.querySelector("[data-group-prefix]")?.getAttribute("data-group-room-id");
    if (roomId) {
      const members = prefixLabels.get(roomId) ?? /* @__PURE__ */ new Map();
      members.set(id, row.querySelector("[data-role-badge]")?.textContent?.trim() ?? "");
      prefixLabels.set(roomId, members);
    }
  }
  const children = /* @__PURE__ */ new Map();
  for (const [child, parent] of parents) {
    const siblings = children.get(parent) ?? [];
    siblings.push(child);
    children.set(parent, siblings);
  }
  return { parents, children, branches, prefixLabels };
}
function nestedSeatsIn(roomId, preferred, groups, index, hidden = /* @__PURE__ */ new Set()) {
  const labels = /* @__PURE__ */ new Map();
  let reliableOrder = groups !== null;
  if (groups) {
    for (const [id, entries] of Object.entries(groups.memberships)) {
      const seat = entries.find((entry) => entry.roomId === roomId && entry.status !== "removed");
      if (!seat) continue;
      labels.set(id, seat.displayName.trim());
      if (entries[0]?.roomId !== roomId || String(Number(id) >>> 0) === id && Number(id) < 4294967295)
        reliableOrder = false;
    }
  } else {
    for (const [id, label] of index.prefixLabels.get(roomId) ?? []) labels.set(id, label);
  }
  const nested = /* @__PURE__ */ new Set();
  for (const id of labels.keys()) {
    const seen = /* @__PURE__ */ new Set([id]);
    for (let parent = index.parents.get(id); parent; parent = index.parents.get(parent)) {
      if (seen.has(parent)) return null;
      seen.add(parent);
      if (labels.has(parent)) nested.add(id);
    }
  }
  const branches = /* @__PURE__ */ new Map();
  for (const [id, sources] of index.branches)
    branches.set(id, sources.find((branch) => preferred.contains(branch)) ?? sources[0]);
  return { parents: index.parents, children: index.children, branches, labels, nested, hidden, order: [...labels.keys()], reliableOrder };
}
function movedFrom(id, model) {
  const seen = /* @__PURE__ */ new Set([id]);
  const queue = [...model.children.get(id) ?? []];
  for (let i = 0; i < queue.length; i++) {
    const child = queue[i];
    if (seen.has(child)) continue;
    if (model.nested.has(child) || model.hidden.has(child)) return true;
    seen.add(child);
    queue.push(...model.children.get(child) ?? []);
  }
  return false;
}
function retainedDescendants(id, model) {
  const seen = /* @__PURE__ */ new Set([id]);
  const result = [];
  const queue = [...model.children.get(id) ?? []];
  for (let i = 0; i < queue.length; i++) {
    const child = queue[i];
    if (seen.has(child) || model.nested.has(child) || model.hidden.has(child)) continue;
    seen.add(child);
    result.push(child);
    queue.push(...model.children.get(child) ?? []);
  }
  return result;
}
function descendantActivity(ids, model, tree) {
  let running = 0, waiting = 0, unread = 0;
  for (const id of ids) {
    const branch = model.branches.get(id);
    const state = branch?.querySelector(rowSelector)?.querySelector("[data-session-status]")?.getAttribute("data-session-status");
    const status = nodeOf(tree, id)?.status;
    if (status === "waiting" || state === "warning") waiting++;
    else if (status === "running" || state === "ongoing") running++;
    else if (state === "done") unread++;
  }
  return { running, waiting, unread };
}
function drawNestedBranch(wrapper, id, model, foldKey, depth, ctx) {
  const { root, tree, mirrored, mirrors, chinese } = ctx;
  const key = JSON.stringify(["nested-seat", foldKey, id]);
  const expanded = ctx.remembered.has(key);
  const native = model.branches.get(id);
  const node = nodeOf(tree, id);
  const label = model.labels.get(id);
  const children = (model.children.get(id) ?? []).filter((child) => !model.nested.has(child) && !model.hidden.has(child));
  const retained = retainedDescendants(id, model);
  const activity = descendantActivity(retained, model, tree);
  const indent = Math.min(ctx.nativeDepth ? depth : depth - 1, 3) * 24;
  const portrait = native ? null : ctx.portraitOf?.(id) ?? null;
  const sig = JSON.stringify([
    id,
    label,
    depth,
    native ? mirrors.signature(native) : node,
    ctx.activeId === id,
    expanded,
    retained.length,
    activity,
    ctx.detailed,
    chinese,
    !native && Math.floor(ctx.now / 6e4),
    portrait
  ]);
  if (native) mirrored.add(native);
  let branch = wrapper.querySelector(":scope > [data-thread-branch]");
  if (!branch || wrapper.dataset.signature !== sig) {
    const source = native?.querySelector(rowSelector);
    const copy = native ? mirrorOf(native) : drawThreadBranch(root, ctx.api, ctx.now, chinese, id, {
      ...node?.title || label ? { title: node?.title || label } : {},
      ...node?.harnessId ? { agent: node.harnessId } : {},
      ...node?.updatedAtMs !== void 0 ? { updatedAt: node.updatedAtMs } : {}
    }, { portrait });
    const row = copy?.querySelector(copySelector);
    if (!copy || !row) return;
    for (const child of [...copy.children]) if (!child.contains(row)) child.remove();
    const sourceButtons = [...source?.querySelectorAll("button") ?? []].filter((b) => !b.closest(MOUNT_SELECTOR));
    const originals = new Map([...row.querySelectorAll("button")].map((b, i) => [b, sourceButtons[i]]));
    const summary = row.querySelector("[data-thread-summary]");
    const summaryClass = summary?.className;
    const roleLabel = expanded && children.length > 0 ? summary?.querySelector("[data-role-badge]") : null;
    if (roleLabel) row.querySelector("[data-session-title]")?.before(roleLabel);
    summary?.remove();
    row.querySelector("[data-thread-ring]")?.remove();
    for (const prefix of row.querySelectorAll("[data-group-prefix]")) {
      prefix.removeAttribute("data-group-prefix");
      prefix.setAttribute("data-cxh-group-prefix", "");
      prefix.hidden = true;
    }
    alignBranchThreadIndent(copy, indent + "px");
    row.setAttribute("data-thread-depth", String(depth));
    row.setAttribute("aria-level", String(depth + 1));
    row.tabIndex = 0;
    if (!native) {
      if (node?.status === "running" || node?.status === "waiting") row.dataset.cxhThreadStatus = node.status;
      if (ctx.activeId === id) {
        row.setAttribute("aria-current", "page");
        row.setAttribute("aria-selected", "true");
      }
    }
    if (label && !row.querySelector("[data-role-badge]")) {
      const badge = root.createElement("span");
      badge.className = "cxh-seat-badge";
      badge.dataset.cxhSeatBadge = "";
      badge.textContent = label;
      badge.title = label;
      const accent = row.querySelector("[data-role-avatar]")?.style.getPropertyValue("--role-avatar-ring");
      if (accent) badge.style.setProperty("--role-accent", accent);
      row.querySelector("[data-session-title]")?.before(badge);
    }
    const oldToggle = row.querySelector("button[data-thread-icon-toggle]");
    if (children.length) {
      row.setAttribute("aria-expanded", String(expanded));
      const toggle = oldToggle ?? root.createElement("button");
      if (!oldToggle) {
        const icon = row.querySelector("[data-role-avatar], [data-harness-id]");
        if (icon) {
          icon.replaceWith(toggle);
          toggle.append(icon);
        } else row.prepend(toggle);
        toggle.className = "cxh-nested-toggle";
        toggle.type = "button";
      }
      toggle.setAttribute("data-thread-icon-toggle", "true");
      toggle.dataset.cxhNestedToggle = "";
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.tabIndex = 0;
      toggle.setAttribute("aria-label", chinese ? `${expanded ? "\u6536\u8D77" : "\u5C55\u5F00"} ${retained.length} \u4E2A\u5B50\u4F1A\u8BDD` : `${expanded ? "Collapse" : "Expand"} ${retained.length} child sessions`);
      if (ctx.detailed && !expanded) {
        const line = root.createElement("button");
        line.type = "button";
        line.className = summaryClass || "cxh-nested-summary";
        line.dataset.cxhNestedToggle = "";
        line.setAttribute("data-thread-summary", "");
        line.setAttribute("aria-expanded", "false");
        paintChildSummary(line, retained.length, activity.running, activity.waiting, activity.unread, chinese);
        row.append(line);
      }
    } else {
      row.removeAttribute("aria-expanded");
      if (oldToggle) {
        const identity = root.createElement("span");
        identity.className = oldToggle.className;
        identity.append(...oldToggle.childNodes);
        identity.lastElementChild?.matches('[aria-hidden="true"]') && identity.lastElementChild.remove();
        oldToggle.replaceWith(identity);
      }
    }
    const toggleOrOpen = (event) => {
      const target = event.target;
      const button = target.closest("button");
      if (button?.hasAttribute("data-cxh-nested-toggle")) {
        if (expanded) ctx.remembered.delete(key);
        else ctx.remembered.add(key);
        ctx.onToggle();
      } else if (source) {
        if (button?.getAttribute("aria-haspopup") === "menu") {
          const rect = button.getBoundingClientRect();
          openMenuAt(ctx.view, source, rect.left, rect.bottom);
        } else (button && originals.get(button) || source).click();
      } else ctx.openThread(id);
    };
    row.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleOrOpen(event);
    });
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggleOrOpen(event);
    });
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (source) openMenuAt(ctx.view, source, event.clientX, event.clientY);
    });
    if (branch) branch.replaceWith(copy);
    else wrapper.prepend(copy);
    branch = copy;
    wrapper.dataset.signature = sig;
  }
  if (!expanded || !children.length) return;
  let group = branch.querySelector(":scope > [data-cxh-nested-children]");
  if (!group) {
    group = root.createElement("div");
    group.setAttribute("role", "group");
    group.setAttribute("data-cxh-nested-children", "");
    group.className = root.querySelector("[data-thread-guide]")?.className ?? "";
    if (depth < 3) group.setAttribute("data-thread-guide", "");
    group.style.setProperty("--dsh-thread-guide-indent", indent + "px");
    branch.append(group);
  }
  const previous = new Map([...group.children].map((el) => [el.dataset.thread, el]));
  const items = children.map((child) => {
    const item = previous.get(child) ?? root.createElement("div");
    item.dataset.thread = child;
    item.className = branch.className;
    drawNestedBranch(item, child, model, foldKey, depth + 1, ctx);
    return item;
  });
  if (items.length !== group.children.length || items.some((item, i) => group.children[i] !== item))
    group.replaceChildren(...items);
}

// src/web/group-web.ts
var ROOM_ATTRIBUTE = "data-group-room-id";
var ROW_KEY_ATTRIBUTE = "data-row-key";
var ROW_SELECTOR4 = `[${ROW_KEY_ATTRIBUTE}]`;
var RECENT_KEY = "recent-group:";
var COUNT_KEYS = ["group:", "pinned-group:"];
var COPY_KEYS = [RECENT_KEY, "group:", "pinned-group:"];
var FOLDER_ROW_KEY = "session:";
var PROJECT_ATTRIBUTE = "data-sidebar-group";
var SECTION_ATTRIBUTE = "data-sidebar-custom-section";
var PINNED_SELECTOR = '[data-sidebar-pinned="true"]';
var PINNED_MARK_SELECTOR2 = "[data-sidebar-pinned]";
var PINNED_ROW_ATTRIBUTE3 = "data-thread-pinned";
var GROUP_ROW_ATTRIBUTE = "data-cxh-group-row";
var GROUP_DRAWN_ATTRIBUTE = "data-cxh-group-drawn";
var SEAT_CLASS = "cxh-group-seat";
var DRAWN_AVATARS_CLASS = "cxh-group-drawn-avatars";
var DRAWN_STACK_CLASS = "cxh-group-drawn-stack";
var DRAWN_AVATAR_CLASS = "cxh-group-drawn-avatar";
var DRAWN_HARNESS_CLASS = "cxh-group-drawn-harness";
var DRAWN_EMPTY_CLASS = "cxh-group-drawn-empty";
var DRAWN_TITLE_CLASS = "cxh-group-drawn-title";
var DRAWN_MOSAIC_CLASS = "cxh-group-drawn-mosaic";
var DRAWN_MOSAIC_ROW_CLASS = "cxh-group-drawn-mosaic-row";
var DRAWN_MOSAIC_TILE_CLASS = "cxh-group-drawn-mosaic-tile";
var DRAWN_PRESET_CLASS = "cxh-group-drawn-preset";
var AVATAR_MODE_ATTRIBUTE = "data-group-avatar-mode";
var ROLE_AVATAR_SELECTOR2 = "[data-role-avatar]";
var MAX_STACKED_AVATARS = 3;
var DRAWN_AVATAR_PX = 18;
var DRAWN_HARNESS_ICON_PX = 11;
var MOSAIC_SINGLE_TILE_PX = 18;
var MOSAIC_GRID_TILE_PX = 9;
var PRESET_PX = 22;
var SVG_NS2 = "http://www.w3.org/2000/svg";
var PREFIX_ATTRIBUTE2 = "data-group-prefix";
var PREFIX_SELECTOR2 = `[${PREFIX_ATTRIBUTE2}]`;
var MIRROR_PREFIX_ATTRIBUTE2 = "data-cxh-group-prefix";
var BRANCH_SELECTOR3 = "[data-thread-branch]";
var STATUS_ATTRIBUTE = "data-session-status";
var ICON_SELECTOR3 = "[data-harness-id]";
var ICON_MARK_ATTRIBUTE2 = "data-cxh-icon";
var ICON_STAND_INS2 = [
  `[${PLACEHOLDER_ICON_ATTRIBUTE}]`,
  "[data-thread-icon-toggle]",
  "[data-role-avatar]",
  "[data-group-prefix]",
  "[data-role-badge]"
];
var TITLE_SELECTOR3 = "[data-session-title]";
var FORMER_SEAT_ATTRIBUTE = "data-cxh-former-seat";
var FORMER_FOLD_ATTRIBUTE = "data-group-former-fold";
var DRAWN_STATE_ATTRIBUTE2 = "data-cxh-thread-status";
var NATIVE_EXPAND_SELECTOR = "button[data-group-expand]";
var NATIVE_MEMBERS_ATTRIBUTE2 = "data-group-members-of";
var NATIVE_MEMBER_ID_ATTRIBUTE2 = "data-group-member-id";
var NATIVE_DELEGATED_ATTRIBUTE2 = "data-group-delegated-thread-id";
var NATIVE_THREAD_BRANCH_ATTRIBUTE2 = "data-group-thread-branch";
var NATIVE_FORMER_CLASS = "cxh-native-group-former";
var NATIVE_LAYOUT_ATTRIBUTE = "data-cxh-native-layout";
var NATIVE_FORMER_INDENT = "25px";
var NATIVE_TREE_FORMER_INDENT = "24px";
var SEAT_BADGE_ATTRIBUTE = "data-cxh-seat-badge";
var SEAT_BADGE_MOUNT_CLASS = "cxh-seat-badge-mount";
var SEAT_BADGE_CLASS = "cxh-seat-badge";
var STATUS_DOT_ATTRIBUTE = "data-cxh-group-status";
var RAISED_ATTRIBUTE2 = "data-cxh-raised-seat";
var GROUPED_MARK = "data-cx-ext-sidebar-thread-tree-grouped";
var HIDE_ROLE_AVATARS_ATTRIBUTE = "data-cx-ext-sidebar-thread-tree-hide-role-avatars";
var CHILD_SUMMARY_ATTRIBUTE = "data-cxh-child-summary";
var MIRROR_ROW_SELECTOR = `[${MIRROR_KEY_ATTRIBUTE}]`;
var STATUS_MOUNT_CLASS = "cxh-group-status-mount";
var STATUS_MOUNT_ATTRIBUTE = "data-cxh-group-status-mount";
var STATUS_CLASS = "cxh-group-status";
var ADOPTED_CHILDREN_CLASS2 = "cxh-adopted-children";
var ADOPTED_CHILD_CLASS2 = "cxh-adopted-child";
var MAX_ANCESTRY3 = 64;
var MEMBER_ANCHOR_SELECTORS = [
  "[data-harness-id]",
  `[${PLACEHOLDER_ICON_ATTRIBUTE}]`,
  "[data-cxh-role-agent]",
  "[data-role-avatar]",
  "[data-thread-icon-toggle]",
  "[data-role-badge]",
  "[data-session-title]"
];
var INDENT_PROPERTY = "--dsh-workspace-indent";
var LEVEL_PX = 24;
var GUIDE_GAP_PX = 10;
var SUMMARY_SELECTOR3 = "[data-thread-summary]";
var RING_SELECTOR = "[data-thread-ring]";
var WEB_PREFERENCES_KEY = "codexhost.web.preferences.v1:ui-workspace";
var FOLD_GROUP_MEMBERS_SETTING = "foldGroupMembers";
function foldGroupMembersOf(values) {
  return !(typeof values === "object" && values !== null && values[FOLD_GROUP_MEMBERS_SETTING] === false);
}
var GROUP_FOLDS_KEY = "codexhost.sidebar-thread-tree.web-group-folds.v1";
var MAX_REMEMBERED = 200;
var COUNT_PATTERN = /^(\d{1,4})(?:\s*(?:人|members?))?$/u;
function createThreadClaims() {
  let held = /* @__PURE__ */ new Set();
  const listeners = /* @__PURE__ */ new Set();
  return {
    current: () => held,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(threadIds) {
      held = new Set(threadIds);
      for (const listener of [...listeners]) listener();
    }
  };
}
var EMPTY_GROUP_CONTEXT = {
  hasWatchGroups: false,
  enabled: false,
  snapshot: null,
  snapshotVersion: 0,
  seatHistoryVersion: 0,
  foldingRooms: /* @__PURE__ */ new Map(),
  nativeGroups: [],
  nativeRecentMemberIds: /* @__PURE__ */ new Map(),
  failedNativeFooters: /* @__PURE__ */ new Set(),
  raisedSeats: /* @__PURE__ */ new Map(),
  raisedRevision: "",
  rememberedRoomOf: () => null
};
function sameSlot(a, b) {
  return a !== void 0 && a.roomId === b.roomId && a.foldKey === b.foldKey && a.kind === b.kind && a.wrapper === b.wrapper && a.foldContainer === b.foldContainer && a.followed === b.followed && a.indent === b.indent && a.revision === b.revision;
}
function sameFoldingRoom(a, b) {
  if (a === void 0 || a.roomId !== b.roomId || a.foldKey !== b.foldKey || a.name !== b.name || a.expanded !== b.expanded || a.isRecent !== b.isRecent || a.isActivity !== b.isActivity || a.hostBranch !== b.hostBranch || a.foldContainer !== b.foldContainer || a.indent !== b.indent || a.revision !== b.revision || a.memberWrappers.size !== b.memberWrappers.size || a.adoptedByAncestor.size !== b.adoptedByAncestor.size)
    return false;
  for (const [threadId, wrapper] of b.memberWrappers) {
    if (a.memberWrappers.get(threadId) !== wrapper) return false;
  }
  for (const [ancestorId, branches] of b.adoptedByAncestor) {
    const prev = a.adoptedByAncestor.get(ancestorId);
    if (!prev || prev.length !== branches.length) return false;
    for (let i = 0; i < branches.length; i += 1) {
      if (prev[i] !== branches[i]) return false;
    }
  }
  return true;
}
function sameContext(a, b) {
  if (a.hasWatchGroups !== b.hasWatchGroups || a.enabled !== b.enabled || a.snapshotVersion !== b.snapshotVersion || a.seatHistoryVersion !== b.seatHistoryVersion || a.foldingRooms.size !== b.foldingRooms.size || a.nativeGroups.length !== b.nativeGroups.length || a.nativeRecentMemberIds.size !== b.nativeRecentMemberIds.size || a.failedNativeFooters.size !== b.failedNativeFooters.size || a.raisedSeats.size !== b.raisedSeats.size || a.raisedRevision !== b.raisedRevision)
    return false;
  for (const [container, next] of b.raisedSeats) {
    const prev = a.raisedSeats.get(container);
    if (!prev || prev.size !== next.size) return false;
    for (const [threadId, wrapper] of next) if (prev.get(threadId) !== wrapper) return false;
  }
  for (const [list, nextRooms] of b.foldingRooms) {
    const prevRooms = a.foldingRooms.get(list);
    if (!prevRooms || prevRooms.size !== nextRooms.size) return false;
    for (const [roomId, room] of nextRooms) {
      if (!sameFoldingRoom(prevRooms.get(roomId), room)) return false;
    }
  }
  for (let i = 0; i < b.nativeGroups.length; i += 1) {
    const left = a.nativeGroups[i];
    const right = b.nativeGroups[i];
    if (!left || !right || left.roomId !== right.roomId || left.rowKey !== right.rowKey || left.name !== right.name || left.list !== right.list || left.isRecent !== right.isRecent || left.groupRow !== right.groupRow || left.layout !== right.layout || left.expanded !== right.expanded || left.membersContainer !== right.membersContainer)
      return false;
  }
  for (const [list, nextIds] of b.nativeRecentMemberIds) {
    const prevIds = a.nativeRecentMemberIds.get(list);
    if (!prevIds || prevIds.size !== nextIds.size) return false;
    for (const id of nextIds) if (!prevIds.has(id)) return false;
  }
  for (const key of b.failedNativeFooters) if (!a.failedNativeFooters.has(key)) return false;
  return true;
}
function sameOrphanList(a, b) {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (!left || !right || left.threadId !== right.threadId || left.native !== right.native || left.ownTopBranch !== right.ownTopBranch || left.status !== right.status || JSON.stringify(left.drawn) !== JSON.stringify(right.drawn))
      return false;
  }
  return true;
}
function createGroupHandoffBridge() {
  let slots = /* @__PURE__ */ new Map();
  let opens = /* @__PURE__ */ new Map();
  let context = EMPTY_GROUP_CONTEXT;
  let orphanFormer = /* @__PURE__ */ new Map();
  let mergedHandoffs = EMPTY_MERGED_HANDOFFS;
  const slotListeners = /* @__PURE__ */ new Set();
  const openListeners = /* @__PURE__ */ new Set();
  const contextListeners = /* @__PURE__ */ new Set();
  const orphanListeners = /* @__PURE__ */ new Set();
  const handoffListeners = /* @__PURE__ */ new Set();
  let folded = /* @__PURE__ */ new Set();
  const foldedListeners = /* @__PURE__ */ new Set();
  return {
    folded: () => folded,
    subscribeFolded(listener) {
      foldedListeners.add(listener);
      return () => {
        foldedListeners.delete(listener);
      };
    },
    publishFolded(next) {
      if (next.size === folded.size && [...next].every((id) => folded.has(id))) return;
      folded = new Set(next);
      for (const listener of [...foldedListeners]) listener();
    },
    slot: (list, threadId) => slots.get(list)?.get(threadId),
    subscribeSlots(listener) {
      slotListeners.add(listener);
      return () => {
        slotListeners.delete(listener);
      };
    },
    openInFold: (foldKey) => opens.get(foldKey) ?? null,
    subscribeOpens(listener) {
      openListeners.add(listener);
      return () => {
        openListeners.delete(listener);
      };
    },
    groupContext: () => context,
    subscribeContext(listener) {
      contextListeners.add(listener);
      return () => {
        contextListeners.delete(listener);
      };
    },
    orphanFormerOf: (list, roomId) => orphanFormer.get(list)?.get(roomId) ?? [],
    subscribeOrphanFormer(listener) {
      orphanListeners.add(listener);
      return () => {
        orphanListeners.delete(listener);
      };
    },
    handoffs: () => mergedHandoffs,
    subscribeHandoffs(listener) {
      handoffListeners.add(listener);
      return () => {
        handoffListeners.delete(listener);
      };
    },
    publishSlots(next) {
      let equal = next.size === slots.size;
      if (equal) {
        for (const [list, nextMembers] of next) {
          const prevMembers = slots.get(list);
          if (!prevMembers || prevMembers.size !== nextMembers.size) {
            equal = false;
            break;
          }
          for (const [threadId, slot] of nextMembers) {
            if (!sameSlot(prevMembers.get(threadId), slot)) {
              equal = false;
              break;
            }
          }
          if (!equal) break;
        }
      }
      if (equal) return;
      slots = new Map([...next].map(([list, members]) => [list, new Map(members)]));
      for (const listener of [...slotListeners]) listener();
    },
    publishOpens(next) {
      let equal = next.size === opens.size;
      if (equal) {
        for (const [foldKey, open] of next) {
          const prev = opens.get(foldKey);
          if (!prev || prev.threadId !== open.threadId || prev.former !== open.former) {
            equal = false;
            break;
          }
        }
      }
      if (equal) return;
      opens = new Map(next);
      for (const listener of [...openListeners]) listener();
    },
    publishContext(next) {
      if (sameContext(context, next)) return;
      context = {
        ...next,
        foldingRooms: new Map(
          [...next.foldingRooms].map(([list, rooms]) => [
            list,
            new Map(
              [...rooms].map(([roomId, room]) => [
                roomId,
                {
                  ...room,
                  memberWrappers: new Map(room.memberWrappers),
                  adoptedByAncestor: new Map(
                    [...room.adoptedByAncestor].map(([id, branches]) => [id, [...branches]])
                  )
                }
              ])
            )
          ])
        ),
        nativeGroups: [...next.nativeGroups],
        nativeRecentMemberIds: new Map(
          [...next.nativeRecentMemberIds].map(([list, ids]) => [list, new Set(ids)])
        ),
        failedNativeFooters: new Set(next.failedNativeFooters)
      };
      for (const listener of [...contextListeners]) listener();
    },
    publishOrphanFormer(next) {
      let equal = next.size === orphanFormer.size;
      if (equal) {
        for (const [list, nextRooms] of next) {
          const prevRooms = orphanFormer.get(list);
          if (!prevRooms || prevRooms.size !== nextRooms.size) {
            equal = false;
            break;
          }
          for (const [roomId, entries] of nextRooms) {
            if (!sameOrphanList(prevRooms.get(roomId), entries)) {
              equal = false;
              break;
            }
          }
          if (!equal) break;
        }
      }
      if (equal) return;
      orphanFormer = new Map(
        [...next].map(([list, rooms]) => [
          list,
          new Map([...rooms].map(([roomId, entries]) => [roomId, [...entries]]))
        ])
      );
      for (const listener of [...orphanListeners]) listener();
    },
    publishHandoffs(next) {
      if (sameHandoffs(
        { links: mergedHandoffs.links, threads: mergedHandoffs.threads },
        { links: next.links, threads: next.threads }
      ) && JSON.stringify(mergedHandoffs.statuses) === JSON.stringify(next.statuses))
        return;
      mergedHandoffs = next;
      for (const listener of [...handoffListeners]) listener();
    }
  };
}
function formerSeatCount(count, chinese) {
  return chinese ? `\u7FA4\u91CC\u8FD8\u6709 ${handedOffCount(count, true)}` : `${String(count)} more handed-off session${count === 1 ? "" : "s"} in this group`;
}
function formerSeatParts(fold, chinese) {
  const parts = handedOffParts(
    { ...fold, children: fold.children ?? { pending: 0, running: 0 } },
    chinese
  );
  if (!fold.expanded) parts[0] = { text: formerSeatCount(fold.count, chinese) };
  return parts;
}
function formerSeatLabel(name, fold, chinese) {
  const said = fold.expanded ? formerSeatCount(fold.count, chinese) : formerSeatParts(fold, chinese).map((part) => `${part.lead ?? ""}${part.text}`).join(HANDED_OFF_SEPARATOR);
  return chinese ? `${name}\uFF0C${said}\uFF0C${fold.expanded ? "\u6536\u8D77" : "\u5C55\u5F00"}` : `${name}, ${said}, ${fold.expanded ? "collapse" : "expand"}`;
}
function groupStatusDotLabel(state, count, chinese) {
  if (state === "warning")
    return chinese ? `${String(count)} \u5F85\u5904\u7406` : `${String(count)} needs you`;
  return chinese ? `${String(count)} \u5DE5\u4F5C\u4E2D` : `${String(count)} working`;
}
function groupFoldLabels(chinese) {
  const known = (total) => total !== null && total > 0 ? total : null;
  return {
    members: (total) => total === null ? chinese ? "\u6210\u5458\u4F1A\u8BDD" : "Member sessions" : chinese ? `${String(total)} \u4E2A\u6210\u5458\u4F1A\u8BDD` : `${String(total)} member session${total === 1 ? "" : "s"}`,
    running: (count) => chinese ? `${String(count)} \u8FD0\u884C\u4E2D` : `${String(count)} running`,
    waiting: (count) => chinese ? `${String(count)} \u5F85\u5904\u7406` : `${String(count)} waiting`,
    expandSummary: (name, summary) => chinese ? `${name}\uFF0C${summary}\uFF0C\u5C55\u5F00` : `${name}, ${summary}, expand`,
    expand: (total) => {
      const count = known(total);
      return chinese ? `\u5C55\u5F00${count === null ? "" : ` ${String(count)} \u4E2A`}\u6210\u5458\u4F1A\u8BDD` : `Expand ${count === null ? "member sessions" : groupFoldLabels(false).members(count)}`;
    },
    collapse: (total) => {
      const count = known(total);
      return chinese ? `\u6536\u8D77${count === null ? "" : ` ${String(count)} \u4E2A`}\u6210\u5458\u4F1A\u8BDD` : `Collapse ${count === null ? "member sessions" : groupFoldLabels(false).members(count)}`;
    },
    drawnRowTitle: (name, total, expanded) => {
      const count = known(total);
      const action = chinese ? `${expanded ? "\u70B9\u51FB\u6536\u8D77" : "\u70B9\u51FB\u5C55\u5F00"}${count === null ? "" : ` ${String(count)} \u4E2A`}\u6210\u5458\u4F1A\u8BDD` : `Click to ${expanded ? "collapse" : "expand"} ${count === null ? "member sessions" : groupFoldLabels(false).members(count)}`;
      return name ? `${name} \xB7 ${action}` : action;
    },
    drawnRowLabel: (name, total, expanded) => {
      const labels = groupFoldLabels(chinese);
      const count = known(total);
      const action = expanded ? labels.collapse(count) : labels.expand(count);
      return name ? chinese ? `${name}\uFF0C${action}` : `${name}, ${action}` : action;
    }
  };
}
function setAttribute2(element, name, value) {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
function itemOf(list, node) {
  let current = node;
  while (current && current.parentElement !== list) current = current.parentElement;
  return current;
}
function groupName(row) {
  const span = row.querySelector(":scope > span[title]");
  const text = span?.textContent?.trim();
  const title = span?.getAttribute("title")?.trim();
  if (!text || !title) return null;
  return title === text || title.startsWith(`${text} \xB7 `) ? text : null;
}
function avatarsOf(row) {
  const slot = row.querySelector(":scope > span[title]")?.previousElementSibling;
  return slot?.querySelector('[aria-hidden="true"]') ? slot : null;
}
function nativeExpandButtonOf(row) {
  for (const button of row.querySelectorAll(NATIVE_EXPAND_SELECTOR)) {
    if (!button.closest(MOUNT_SELECTOR)) return button;
  }
  return null;
}
function hasNativeGroupExpand(row) {
  return nativeExpandButtonOf(row) !== null;
}
function shownNumbers(row) {
  const numbers = [];
  for (const element of row.querySelectorAll("*")) {
    if (element.childElementCount > 0) continue;
    const titled = element.closest("button, [title]");
    if (titled && row.contains(titled)) continue;
    const match = COUNT_PATTERN.exec(element.textContent?.trim() ?? "");
    if (match) numbers.push(Number(match[1]));
  }
  return numbers;
}
function activateWebGroups(api, options = {}) {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const now = options.now ?? Date.now;
  let disposed = false;
  let scheduled = false;
  let rafId;
  const folds = /* @__PURE__ */ new Map();
  const seats = /* @__PURE__ */ new Map();
  const nativeFooters = /* @__PURE__ */ new Map();
  const nativeSummaries = /* @__PURE__ */ new Map();
  const statusDots = /* @__PURE__ */ new Map();
  const raisedSeats = /* @__PURE__ */ new Map();
  const childSummaries = /* @__PURE__ */ new Map();
  const seatBadges = /* @__PURE__ */ new Map();
  const failedRememberedAvatars = /* @__PURE__ */ new Map();
  const seatBadgeMemory = { labelGap: null };
  const marks = /* @__PURE__ */ new Map();
  const { storage: settings } = api;
  const readsSettings = typeof settings?.get === "function" && typeof settings.onChange === "function";
  let enabled = readsSettings ? null : true;
  const warn = (message, error) => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };
  const local = (() => {
    try {
      return view.localStorage;
    } catch {
      return null;
    }
  })();
  const remembered = (() => {
    try {
      const saved = JSON.parse(local?.getItem(GROUP_FOLDS_KEY) ?? "[]");
      if (Array.isArray(saved))
        return new Set(saved.filter((id) => typeof id === "string" && id !== ""));
    } catch {
    }
    return /* @__PURE__ */ new Set();
  })();
  const revealed = /* @__PURE__ */ new Set();
  const revealedFor = /* @__PURE__ */ new Map();
  const activityRevealedFor = /* @__PURE__ */ new Map();
  const formerExpanded = /* @__PURE__ */ new Set();
  const formerRevealed = /* @__PURE__ */ new Set();
  const formerRevealedFor = /* @__PURE__ */ new Map();
  const formerActivityRevealedFor = /* @__PURE__ */ new Map();
  const seatHistory = createGroupSeatHistory(local);
  const groupAvatars = createGroupAvatarStore(local);
  const seatAvatars = createSeatAvatarStore(local);
  let hasWatchGroups = false;
  let groupsSnapshot = null;
  let treeSnapshot = null;
  let activeThreadId = null;
  let snapshotVersion = 0;
  let seatHistoryVersion = 0;
  const openThread = (threadId) => {
    void api.navigate?.openThread(threadId).catch((error) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the Thread", error);
    });
  };
  const isExpanded = (key) => remembered.has(key) || revealed.has(key);
  const isFormerExpanded = (key) => formerExpanded.has(key) || formerRevealed.has(key);
  const save = () => {
    try {
      local?.setItem(GROUP_FOLDS_KEY, JSON.stringify([...remembered].slice(-MAX_REMEMBERED)));
    } catch {
    }
  };
  const mirrors = watchMirrors(view, () => {
    schedule();
  });
  const resizeObserver = typeof view.ResizeObserver === "function" ? new view.ResizeObserver(() => {
    schedule();
  }) : null;
  const resized = /* @__PURE__ */ new Set();
  const setMark = (element, mark) => {
    const current = marks.get(element);
    if (current === mark) return;
    if (current) api.dom.unmark(element, current);
    if (mark) {
      api.dom.mark(element, mark);
      marks.set(element, mark);
    } else {
      marks.delete(element);
    }
  };
  const chineseLocale = () => /^zh\b/iu.test(root.documentElement.lang || view.navigator.language || "");
  const collapseStyle = (scope) => {
    const shown = (selector) => [...scope.querySelectorAll(selector)].some((element) => !element.closest(MOUNT_SELECTOR));
    const ring = shown(RING_SELECTOR);
    const summary = shown(SUMMARY_SELECTOR3);
    if (ring !== summary) return ring ? "ring" : "summary";
    try {
      const saved = JSON.parse(view.localStorage.getItem(WEB_PREFERENCES_KEY) ?? "null");
      const style = saved?.user?.threadTreeCollapseStyle;
      if (style === "ring") return "ring";
    } catch {
    }
    return "summary";
  };
  const ownRowOfBranch = (branch) => {
    for (const row of branch.querySelectorAll(ROW_SELECTOR4)) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      if (row.closest(`[role="group"], ${BRANCH_SELECTOR3}`) === branch) return row;
    }
    return null;
  };
  const recordObservedSeats = (scope) => {
    const observed = /* @__PURE__ */ new Map();
    for (const prefix of scope.querySelectorAll(`${PREFIX_SELECTOR2}[${ROOM_ATTRIBUTE}]`)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const roomId = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      if (!roomId) continue;
      const row = prefix.closest(ROW_SELECTOR4);
      if (!row || row.getAttribute("role") !== "treeitem") continue;
      const branch = row.closest(BRANCH_SELECTOR3);
      if (!branch || ownRowOfBranch(branch) !== row) continue;
      const threadId = threadIdOfRow(row, branch);
      if (threadId) observed.set(threadId, roomId);
    }
    seatHistory.record(observed, now());
  };
  const openInBranch = (branch, row) => row.getAttribute("aria-current") === "page" || [...branch.querySelectorAll(`[${ROW_KEY_ATTRIBUTE}][aria-current="page"]`)].some(
    (element) => !element.closest(MOUNT_SELECTOR)
  );
  const collectFormerSeats = (list, rooms, folderOnly, claimed, hosted) => {
    const seen = /* @__PURE__ */ new Set();
    for (const child of list.children) {
      if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch"))
        continue;
      if (child.closest(MOUNT_SELECTOR)) continue;
      const row = ownRowOfBranch(child);
      if (!row || row.getAttribute("role") !== "treeitem") continue;
      const rowKey = row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
      if (folderOnly ? !rowKey.startsWith(FOLDER_ROW_KEY) : rowKey.startsWith("linked:")) continue;
      if (row.getAttribute(PINNED_ROW_ATTRIBUTE3) === "true") continue;
      if ([...row.querySelectorAll(PREFIX_SELECTOR2)].some(
        (prefix) => !prefix.closest(MOUNT_SELECTOR)
      ))
        continue;
      const threadId = threadIdOfRow(row, child);
      if (!threadId || seen.has(threadId)) continue;
      seen.add(threadId);
      const roomId = formerGroupOf(threadId, seatHistory, { row, rooms });
      const room = roomId ? rooms.get(roomId) : void 0;
      if (!room || room.members.some((member) => member.threadId === threadId)) continue;
      hosted.push({ list, key: room.key, roomId: room.roomId, threadId, kind: "former" });
      if (claimed.has(threadId)) continue;
      const status = row.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE) ?? null;
      room.former.push({
        threadId,
        branch: child,
        ownTopBranch: child,
        status,
        drawn: null
      });
      if (room.openFormer === null && openInBranch(child, row)) room.openFormer = threadId;
    }
  };
  const membersOf = (list) => {
    const members = [];
    for (const prefix of list.querySelectorAll(PREFIX_SELECTOR2)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const name = prefix.getAttribute("title")?.trim() ?? "";
      const roomId = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() || null;
      const row = prefix.closest(ROW_SELECTOR4);
      const branch = row?.closest(BRANCH_SELECTOR3);
      const threadId = threadIdOfRow(row);
      if (!name && !roomId || !row || row.getAttribute("role") !== "treeitem") return null;
      if (!branch || !threadId || !list.contains(branch)) return null;
      if (branch.parentElement !== list || branch.querySelector(ROW_SELECTOR4) !== row) continue;
      const status = row.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE);
      members.push({
        threadId,
        branch,
        ownTopBranch: branch,
        row,
        status: status ?? null,
        roomId,
        name,
        drawn: null
      });
    }
    return members;
  };
  const totalOf = (rows, shown) => {
    const counts = /* @__PURE__ */ new Set();
    for (const row of rows) {
      const key = row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
      if (!COUNT_KEYS.some((prefix) => key.startsWith(prefix))) continue;
      const numbers = shownNumbers(row);
      if (numbers.length > 1) return null;
      if (numbers[0] !== void 0) counts.add(numbers[0]);
    }
    const [total] = counts;
    return counts.size === 1 && total !== void 0 && total >= shown ? total : null;
  };
  const isActivityList = (list) => {
    if (list.getAttribute("role") !== "tree") return false;
    const label = list.getAttribute("aria-label")?.trim();
    const parent = list.parentElement;
    if (!label || !parent) return false;
    for (const sibling of parent.children) {
      if (sibling === list || sibling.matches(MOUNT_SELECTOR)) continue;
      if (sibling.getAttribute("role") === "region" && sibling.getAttribute("aria-label")?.trim() === label)
        return true;
    }
    return false;
  };
  const listsOfMembers = (scope) => {
    const lists = /* @__PURE__ */ new Set();
    for (const prefix of scope.querySelectorAll(PREFIX_SELECTOR2)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const list = prefix.closest(ROW_SELECTOR4)?.closest(BRANCH_SELECTOR3)?.parentElement;
      if (list && (list.getAttribute("role") === "group" || isActivityList(list)) && !list.closest(BRANCH_SELECTOR3))
        lists.add(list);
    }
    return [...lists];
  };
  const activityListsIn = (scope) => {
    const lists = [];
    for (const tree of scope.querySelectorAll('[role="tree"]')) {
      if (tree.closest(MOUNT_SELECTOR) || tree.closest(BRANCH_SELECTOR3)) continue;
      if (isActivityList(tree)) lists.push(tree);
    }
    return lists;
  };
  const branchElsewhereInScope = (scope, excludeList, threadId) => {
    let nestedFallback = null;
    for (const branch of scope.querySelectorAll(BRANCH_SELECTOR3)) {
      if (branch.closest(MOUNT_SELECTOR) || excludeList.contains(branch)) continue;
      const row = ownRowOfBranch(branch);
      if (!row || row.getAttribute("role") !== "treeitem") continue;
      if (threadIdOfRow(row, branch) !== threadId) continue;
      const isTopLevel = !branch.closest(`[${NATIVE_THREAD_BRANCH_ATTRIBUTE2}]`) && !branch.parentElement?.closest(BRANCH_SELECTOR3);
      if (isTopLevel) return branch;
      nestedFallback ??= branch;
    }
    return nestedFallback;
  };
  const currentMergedHandoffs = () => {
    const bridged = options.groupHandoffs?.handoffs();
    if (bridged && bridged.links.length > 0) return bridged;
    return treeSnapshot ? mergeHandoffs(treeSnapshot) : EMPTY_MERGED_HANDOFFS;
  };
  const busyBelowIds = (threadIds) => {
    const counts = { pending: 0, running: 0 };
    const nodes = treeSnapshot?.nodes;
    const parents = treeSnapshot?.parents;
    if (!nodes || typeof nodes !== "object" || !parents || typeof parents !== "object") return counts;
    const childrenOf = /* @__PURE__ */ new Map();
    for (const [childId, parentId] of Object.entries(parents)) {
      if (typeof parentId !== "string" || !parentId) continue;
      const node = Object.hasOwn(nodes, childId) ? nodes[childId] : void 0;
      if (!node || node.archived === true) continue;
      let siblings = childrenOf.get(parentId);
      if (!siblings) childrenOf.set(parentId, siblings = []);
      siblings.push(childId);
    }
    const seen = new Set(threadIds);
    const queue = [];
    for (const id of threadIds) {
      const kids = childrenOf.get(id);
      if (kids) queue.push(...kids);
    }
    for (let next = queue.shift(); next !== void 0; next = queue.shift()) {
      if (seen.has(next)) continue;
      seen.add(next);
      const node = Object.hasOwn(nodes, next) ? nodes[next] : void 0;
      if (node?.status === "waiting") counts.pending += 1;
      else if (node?.status === "running") counts.running += 1;
      const kids = childrenOf.get(next);
      if (kids) queue.push(...kids);
    }
    return counts;
  };
  const inPinned = (list, marked) => {
    if (marked) return list.closest(PINNED_SELECTOR) !== null;
    const rows = [...list.children].filter((child) => child.hasAttribute("data-thread-branch")).map((child) => child.querySelector(ROW_SELECTOR4));
    return rows.length > 0 && rows.every((row) => row?.getAttribute(PINNED_ROW_ATTRIBUTE3) === "true");
  };
  const sourceOf = (rows) => {
    for (const key of COPY_KEYS) {
      const row = rows.find(
        (candidate) => (candidate.getAttribute(ROW_KEY_ATTRIBUTE) ?? "").startsWith(key) && avatarsOf(candidate)
      );
      if (row) return row;
    }
    return void 0;
  };
  const seatKey = (list, roomId) => {
    if (isActivityList(list)) return JSON.stringify(["activity", roomId]);
    const holder = list.closest(`[${PROJECT_ATTRIBUTE}], [${SECTION_ATTRIBUTE}]`);
    const section = holder?.getAttribute(SECTION_ATTRIBUTE);
    const scope = section !== null && section !== void 0 ? `section:${section}` : `group:${holder?.getAttribute(PROJECT_ATTRIBUTE) ?? ""}`;
    return JSON.stringify([scope, roomId]);
  };
  const detectNativeGroup = (row, roomId, rowKey, expandButton) => {
    const expanded = row.getAttribute("aria-expanded") === "true" || expandButton.getAttribute("aria-expanded") === "true";
    const branchAncestor = row.closest(`[${NATIVE_THREAD_BRANCH_ATTRIBUTE2}]`);
    const groupBranch = branchAncestor && !branchAncestor.closest(MOUNT_SELECTOR) && branchAncestor.getAttribute(NATIVE_THREAD_BRANCH_ATTRIBUTE2) === rowKey ? branchAncestor : null;
    let treeGroup = null;
    if (groupBranch) {
      for (const child of groupBranch.children) {
        if (child instanceof view.HTMLElement && !child.matches(MOUNT_SELECTOR) && child.getAttribute("role") === "group" && !child.hasAttribute(NATIVE_MEMBERS_ATTRIBUTE2)) {
          treeGroup = child;
          break;
        }
      }
    } else if (expanded) {
      const slotOrRow = row.parentElement && row.parentElement.hasAttribute("data-slot") ? row.parentElement : row;
      const sibling = slotOrRow.nextElementSibling;
      if (sibling instanceof view.HTMLElement && !sibling.matches(MOUNT_SELECTOR) && sibling.getAttribute("role") === "group" && !sibling.hasAttribute(NATIVE_MEMBERS_ATTRIBUTE2) && !sibling.hasAttribute("hidden")) {
        treeGroup = sibling;
      }
    }
    if (treeGroup) {
      if (!expanded) {
        if (groupBranch !== null) {
          return { layout: "thread-tree", expanded: false, membersContainer: null };
        }
      } else if (!treeGroup.hasAttribute("hidden")) {
        const keyPrefix = `${rowKey}:`;
        const hasMemberBranch = [...treeGroup.children].some((child) => {
          if (!(child instanceof view.HTMLElement) || child.matches(MOUNT_SELECTOR) || !child.hasAttribute("data-thread-branch"))
            return false;
          const memberRow = ownRowOfBranch(child);
          if (!memberRow || memberRow.getAttribute("role") !== "treeitem") return false;
          const memberKey = memberRow.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
          return memberKey.startsWith(keyPrefix) || memberRow.getAttribute("data-thread-parent") === rowKey;
        });
        if (hasMemberBranch) {
          return { layout: "thread-tree", expanded: true, membersContainer: treeGroup };
        }
      }
    }
    const next = row.nextElementSibling;
    const roleContainer = next instanceof view.HTMLElement && next.getAttribute("role") === "group" && next.getAttribute(NATIVE_MEMBERS_ATTRIBUTE2) === roomId && !next.closest(MOUNT_SELECTOR) ? next : null;
    if (expanded) {
      if (roleContainer) {
        const hasRoleRow = [...roleContainer.children].some(
          (child) => child instanceof view.HTMLElement && !child.matches(MOUNT_SELECTOR) && Boolean(child.getAttribute(NATIVE_MEMBER_ID_ATTRIBUTE2)?.trim())
        );
        if (hasRoleRow) {
          return { layout: "role-rows", expanded: true, membersContainer: roleContainer };
        }
      }
      return { layout: "unknown", expanded: true, membersContainer: null };
    }
    const avatars = avatarsOf(row);
    const is047Collapsed = groupBranch === null && expandButton.parentElement === row && !expandButton.hasAttribute("data-thread-icon-toggle") && avatars !== null && (expandButton.compareDocumentPosition(avatars) & 4) !== 0;
    if (is047Collapsed) {
      return { layout: "role-rows", expanded: false, membersContainer: null };
    }
    return { layout: "unknown", expanded: false, membersContainer: null };
  };
  const sectionListOf = (row, isRecent) => {
    if (isRecent) {
      const container2 = row.parentElement?.closest('[role="group"], [role="tree"]');
      return container2 && (container2.getAttribute("role") === "group" || isActivityList(container2)) ? container2 : null;
    }
    const container = row.parentElement?.closest(
      '[role="group"], [role="tree"], [data-sidebar-pinned]'
    );
    return container ?? row.parentElement;
  };
  let parsedSeats = null;
  const seatsOfSnapshot = () => {
    if (!groupsSnapshot) return null;
    if (parsedSeats?.snapshot !== groupsSnapshot)
      parsedSeats = { snapshot: groupsSnapshot, parsed: parseGroupSeats(groupsSnapshot) };
    return parsedSeats.parsed;
  };
  const observedSeatAvatars = (scope) => {
    const found = /* @__PURE__ */ new Map();
    const seats2 = seatsOfSnapshot();
    if (!seats2) return found;
    for (const row of scope.querySelectorAll(
      `[role="treeitem"][${ROW_KEY_ATTRIBUTE}]:not([${ROOM_ATTRIBUTE}])`
    )) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      const threadId = threadIdOfRow(row, row.closest(BRANCH_SELECTOR3));
      const held = threadId ? seats2.seatsOfIncumbent.get(threadId) : void 0;
      if (!held) continue;
      const item = extractSeatAvatar(row);
      if (!item) continue;
      for (const seat of held) {
        const key = seatAvatarKey(seat.roomId, seat.memberId);
        if (!found.has(key)) found.set(key, item);
      }
    }
    return found;
  };
  const seatPortraitOf = (roomId, threadId) => {
    if (root.documentElement.hasAttribute(HIDE_ROLE_AVATARS_ATTRIBUTE)) return null;
    const seat = seatsOfSnapshot()?.seatsOfIncumbent.get(threadId)?.find((held) => held.roomId === roomId);
    return seat ? seatAvatars.get(roomId, seat.memberId) : null;
  };
  const plan = () => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (!scope) {
      return {
        rooms: [],
        hosted: [],
        nativeGroups: [],
        nativeHiddenBranches: [],
        nativeRecentMemberIds: /* @__PURE__ */ new Map(),
        seatIndex: null
      };
    }
    const groupRows = [
      ...scope.querySelectorAll(`[${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR2})`)
    ].filter((row) => !row.closest(MOUNT_SELECTOR));
    const rowsOfRoom = /* @__PURE__ */ new Map();
    const roomsNamed = /* @__PURE__ */ new Map();
    const nativeGroups = [];
    const nativeRecentRoomsByList = /* @__PURE__ */ new Map();
    for (const row of groupRows) {
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row);
      if (!roomId || name === null || row.getAttribute("role") !== "treeitem") return null;
      const rowKey = row.getAttribute(ROW_KEY_ATTRIBUTE);
      if (!rowKey) return null;
      let rows = rowsOfRoom.get(roomId);
      if (!rows) rowsOfRoom.set(roomId, rows = []);
      rows.push(row);
      let named = roomsNamed.get(name);
      if (!named) roomsNamed.set(name, named = /* @__PURE__ */ new Set());
      named.add(roomId);
      const expandButton = nativeExpandButtonOf(row);
      if (expandButton) {
        const isRecent = rowKey.startsWith(RECENT_KEY);
        const list = sectionListOf(row, isRecent);
        if (list) {
          const detected = detectNativeGroup(row, roomId, rowKey, expandButton);
          nativeGroups.push({
            roomId,
            rowKey,
            name,
            list,
            isRecent,
            groupRow: row,
            layout: detected.layout,
            expanded: detected.expanded,
            membersContainer: detected.membersContainer
          });
          if (isRecent && detected.layout !== "unknown") {
            let byRoom = nativeRecentRoomsByList.get(list);
            if (!byRoom) nativeRecentRoomsByList.set(list, byRoom = /* @__PURE__ */ new Map());
            byRoom.set(roomId, name);
          }
        }
      }
    }
    recordObservedSeats(scope);
    const observedAvatars = /* @__PURE__ */ new Map();
    for (const [roomId, rows] of rowsOfRoom) {
      for (const keyPrefix of COPY_KEYS) {
        const candidate = rows.find(
          (row) => (row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "").startsWith(keyPrefix)
        );
        const avatars = candidate ? avatarsOf(candidate) : null;
        if (!avatars) continue;
        const extracted = extractGroupAvatars(avatars);
        if (extracted.items.length > 0) {
          observedAvatars.set(roomId, extracted);
          break;
        }
      }
    }
    groupAvatars.record(observedAvatars, now());
    seatAvatars.record(observedSeatAvatars(scope), now());
    const members = /* @__PURE__ */ new Map();
    const nativeHiddenBranches = [];
    const nativeRecentMemberIds = /* @__PURE__ */ new Map();
    for (const [list, nativeRooms] of nativeRecentRoomsByList) {
      const found = membersOf(list);
      if (found) members.set(list, found);
      const memberIds = /* @__PURE__ */ new Set();
      const memberships = groupsSnapshot?.memberships;
      if (memberships && typeof memberships === "object") {
        for (const [threadId, entries] of Object.entries(memberships)) {
          if (!threadId || !Array.isArray(entries)) continue;
          if (entries.some(
            (entry) => entry && typeof entry === "object" && typeof entry.roomId === "string" && nativeRooms.has(entry.roomId) && (entry.status === "active" || entry.status === "muted")
          )) {
            memberIds.add(threadId);
          }
        }
      }
      for (const child of list.children) {
        if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch"))
          continue;
        if (child.closest(MOUNT_SELECTOR)) continue;
        const row = ownRowOfBranch(child);
        if (!row || row.getAttribute("role") !== "treeitem") continue;
        const rowKey = row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
        if (rowKey.startsWith("linked:") || row.getAttribute(PINNED_ROW_ATTRIBUTE3) === "true")
          continue;
        const threadId = threadIdOfRow(row, child);
        if (!threadId) continue;
        let matchesNative = memberIds.has(threadId);
        if (!matchesNative) {
          for (const prefix of row.querySelectorAll(PREFIX_SELECTOR2)) {
            if (prefix.closest(MOUNT_SELECTOR)) continue;
            const prefixRoom = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() || null;
            const prefixName = prefix.getAttribute("title")?.trim() ?? "";
            if (prefixRoom !== null) {
              if (nativeRooms.has(prefixRoom)) {
                matchesNative = true;
                break;
              }
            } else if (prefixName && (roomsNamed.get(prefixName)?.size ?? 0) === 1) {
              for (const roomName of nativeRooms.values()) {
                if (roomName === prefixName) {
                  matchesNative = true;
                  break;
                }
              }
              if (matchesNative) break;
            }
          }
        }
        if (matchesNative) {
          memberIds.add(threadId);
          nativeHiddenBranches.push(child);
        }
      }
      if (memberIds.size > 0) nativeRecentMemberIds.set(list, memberIds);
    }
    const claimed = options.claims?.current() ?? /* @__PURE__ */ new Set();
    const rooms = [];
    const hosted = [];
    const domInfoForActivity = hasWatchGroups && groupsSnapshot !== null ? collectDomThreadInfo(scope) : null;
    const activityCounts = (roomId, members2) => {
      const counts = domInfoForActivity && deriveNativeGroupCounts(roomId, domInfoForActivity.statuses, domInfoForActivity.parents);
      return counts ? { running: counts.running, waiting: counts.waiting } : {
        running: members2.filter((member) => member.status === "ongoing").length,
        waiting: members2.filter((member) => member.status === "warning").length
      };
    };
    for (const row of groupRows) {
      if (!row.getAttribute(ROW_KEY_ATTRIBUTE)?.startsWith(RECENT_KEY)) continue;
      if (hasNativeGroupExpand(row)) continue;
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row) ?? "";
      const container = row.parentElement?.closest('[role="group"], [role="tree"]');
      const list = container && (container.getAttribute("role") === "group" || isActivityList(container)) ? container : null;
      const item = list ? itemOf(list, row) : null;
      const avatars = avatarsOf(row);
      if (!list || !item || !avatars) return null;
      let listed = members.get(list);
      if (!listed) {
        const found = membersOf(list);
        if (!found) return null;
        members.set(list, listed = found);
      }
      const named = (roomsNamed.get(name)?.size ?? 0) === 1;
      const own = listed.filter(
        (member) => member.roomId !== null ? member.roomId === roomId : named && member.name === name
      );
      const key = isActivityList(list) ? seatKey(list, roomId) : roomId;
      for (const member of own) {
        if (member.roomId === roomId)
          hosted.push({ list, key, roomId, threadId: member.threadId, kind: "member" });
      }
      const folding = own.filter((member) => !claimed.has(member.threadId));
      if (folding.length === 0) continue;
      const byId = own.some((member) => member.roomId !== null);
      const handoffOpen = options.groupHandoffs?.openInFold(key) ?? null;
      rooms.push({
        key,
        roomId,
        name,
        list,
        own: { item, row, avatars },
        seat: null,
        members: folding,
        former: [],
        open: folding.find((member) => member.row?.getAttribute("aria-current") === "page")?.threadId ?? (handoffOpen && !handoffOpen.former ? handoffOpen.threadId : null),
        openFormer: null,
        total: byId ? own.length : totalOf(rowsOfRoom.get(roomId) ?? [], own.length),
        ...activityCounts(roomId, own)
      });
    }
    const pinnedMarked = scope.querySelector(PINNED_MARK_SELECTOR2) !== null;
    const candidateLists = new Set(listsOfMembers(scope));
    if (hasWatchGroups && groupsSnapshot !== null) {
      for (const activityList of activityListsIn(scope)) candidateLists.add(activityList);
    }
    const parsedForActivity = hasWatchGroups && groupsSnapshot !== null ? parseGroupSeats(groupsSnapshot) : null;
    const mergedForActivity = hasWatchGroups && groupsSnapshot !== null ? currentMergedHandoffs() : null;
    const parentsForActivity = (() => {
      const map = /* @__PURE__ */ new Map();
      const treeParents = treeSnapshot?.parents;
      if (treeParents && typeof treeParents === "object") {
        for (const [child, parent] of Object.entries(treeParents)) {
          if (child && typeof parent === "string" && parent) map.set(child, parent);
        }
      }
      if (domInfoForActivity) {
        for (const [child, parent] of domInfoForActivity.parents) {
          if (!map.has(child)) map.set(child, parent);
        }
      }
      return map;
    })();
    const chainsForActivity = mergedForActivity !== null ? handoffChains(mergedForActivity.links, () => true, (id) => parentsForActivity.get(id)) : [];
    const chainByMemberForActivity = /* @__PURE__ */ new Map();
    for (const chain of chainsForActivity) {
      for (const id of chain) chainByMemberForActivity.set(id, chain);
    }
    const buildDrawnMember = (threadId, roomId, merged) => {
      const nodes = treeSnapshot?.nodes;
      const node = nodes && typeof nodes === "object" && Object.hasOwn(nodes, threadId) ? nodes[threadId] : void 0;
      const extInfo = Object.hasOwn(merged.threads, threadId) ? merged.threads[threadId] : void 0;
      let seatDisplayName;
      const entries = groupsSnapshot?.memberships?.[threadId];
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (entry && typeof entry === "object" && entry.roomId === roomId && entry.status !== "removed" && typeof entry.displayName === "string" && entry.displayName.trim()) {
            seatDisplayName = entry.displayName.trim();
            break;
          }
        }
      }
      const info = {};
      const title = typeof node?.title === "string" && node.title.trim() || extInfo?.title?.trim() || seatDisplayName;
      if (title) info.title = title;
      const agent = typeof node?.harnessId === "string" && node.harnessId.trim() || extInfo?.agent?.trim();
      if (agent) info.agent = agent;
      if (typeof node?.updatedAtMs === "number" && Number.isFinite(node.updatedAtMs))
        info.updatedAt = node.updatedAtMs;
      else if (extInfo?.updatedAt !== void 0) info.updatedAt = extInfo.updatedAt;
      if (node?.archived === true) info.archived = true;
      const rawStatus = node?.status ?? (Object.hasOwn(merged.statuses, threadId) ? merged.statuses[threadId] : void 0);
      const busy = rawStatus === "running" || rawStatus === "waiting" ? rawStatus : null;
      const status = busy === "running" ? "ongoing" : busy === "waiting" ? "warning" : null;
      return {
        threadId,
        branch: null,
        ownTopBranch: null,
        row: null,
        status,
        roomId,
        name: groupsSnapshot?.groups?.[roomId]?.title?.trim() ?? "",
        drawn: { info, busy, open: threadId === activeThreadId }
      };
    };
    for (const list of candidateLists) {
      const activity = isActivityList(list);
      if (members.has(list) || !activity && inPinned(list, pinnedMarked)) continue;
      if (activity && parsedForActivity && domInfoForActivity && mergedForActivity) {
        const seenActivityRooms = /* @__PURE__ */ new Set();
        const pickRoomRef = (threadId, refs) => {
          if (refs.length === 0) return null;
          const inSeen = refs.find((ref) => seenActivityRooms.has(ref.roomId));
          if (inSeen) return inSeen;
          const rem = seatHistory.roomOf(threadId);
          if (rem) {
            const matched = refs.find((ref) => ref.roomId === rem);
            if (matched) return matched;
          }
          return refs[0] ?? null;
        };
        const directSeatResolution = (threadId, row) => {
          if (row) {
            for (const prefix of row.querySelectorAll(PREFIX_SELECTOR2)) {
              if (prefix.closest(MOUNT_SELECTOR)) continue;
              const prefixRoom = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() || null;
              if (!prefixRoom) continue;
              const prefixName = prefix.getAttribute("title")?.trim() ?? "";
              const seats2 = parsedForActivity.seatsOfIncumbent.get(threadId) ?? [];
              const seat = seats2.find((item) => item.roomId === prefixRoom);
              return {
                roomId: prefixRoom,
                memberId: seat?.memberId ?? null,
                kind: "member",
                prefixName
              };
            }
          }
          const activeSeats = parsedForActivity.seatsOfIncumbent.get(threadId);
          if (activeSeats && activeSeats.length > 0) {
            const chosen = pickRoomRef(threadId, activeSeats);
            if (chosen) {
              return { roomId: chosen.roomId, memberId: chosen.memberId, kind: "member" };
            }
          }
          const chain = chainByMemberForActivity.get(threadId);
          const chainHead = chain?.[0];
          const plainHeadOwns = chain !== void 0 && chainHead !== void 0 && chainHead !== threadId && !parsedForActivity.activeMemberThreads.has(chainHead) && !parsedForActivity.formerRefsByThread.has(chainHead);
          const formerRefs = parsedForActivity.formerRefsByThread.get(threadId);
          if (!plainHeadOwns && formerRefs && formerRefs.length > 0) {
            const chosen = pickRoomRef(threadId, formerRefs);
            if (chosen) {
              return { roomId: chosen.roomId, memberId: chosen.memberId, kind: "former" };
            }
          }
          if (chain) {
            const idx = chain.indexOf(threadId);
            for (let j = 0; j < idx; j += 1) {
              const newerId = chain[j];
              if (!newerId) continue;
              const newerActive = parsedForActivity.seatsOfIncumbent.get(newerId);
              if (newerActive && newerActive.length > 0) {
                const chosen = pickRoomRef(newerId, newerActive);
                if (chosen) {
                  return { roomId: chosen.roomId, memberId: chosen.memberId, kind: "former" };
                }
              }
              const newerFormer = parsedForActivity.formerRefsByThread.get(newerId);
              if (newerFormer && newerFormer.length > 0) {
                const chosen = pickRoomRef(newerId, newerFormer);
                if (chosen) {
                  return { roomId: chosen.roomId, memberId: chosen.memberId, kind: "former" };
                }
              }
            }
          }
          return null;
        };
        const resolveActivityThread = (threadId, row) => {
          const direct = directSeatResolution(threadId, row);
          if (direct) return direct;
          const visited = /* @__PURE__ */ new Set([threadId]);
          let cursor = parentsForActivity.get(threadId);
          while (cursor !== void 0 && !visited.has(cursor) && visited.size <= MAX_ANCESTRY3) {
            visited.add(cursor);
            const anc = directSeatResolution(cursor, null);
            if (anc) {
              return {
                roomId: anc.roomId,
                memberId: anc.memberId,
                kind: anc.kind === "member" ? "member-descendant" : "former-descendant",
                ancestorId: cursor
              };
            }
            cursor = parentsForActivity.get(cursor);
          }
          return null;
        };
        const byActivityRoom = /* @__PURE__ */ new Map();
        const seenThreadsInActivity = /* @__PURE__ */ new Set();
        for (const child of list.children) {
          if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch"))
            continue;
          if (child.closest(MOUNT_SELECTOR)) continue;
          const row = ownRowOfBranch(child);
          if (!row || row.getAttribute("role") !== "treeitem") continue;
          if (!row.getAttribute(ROW_KEY_ATTRIBUTE)?.startsWith(FOLDER_ROW_KEY)) continue;
          const threadId = threadIdOfRow(row, child);
          if (!threadId || seenThreadsInActivity.has(threadId)) continue;
          seenThreadsInActivity.add(threadId);
          const resolution = resolveActivityThread(threadId, row);
          if (!resolution) continue;
          seenActivityRooms.add(resolution.roomId);
          let bucket = byActivityRoom.get(resolution.roomId);
          if (!bucket) {
            bucket = {
              hostBranch: child,
              prefixName: resolution.prefixName ?? "",
              entries: []
            };
            byActivityRoom.set(resolution.roomId, bucket);
          } else if (!bucket.prefixName && resolution.prefixName) {
            bucket.prefixName = resolution.prefixName;
          }
          bucket.entries.push({ branch: child, row, threadId, resolution });
        }
        for (const [roomId, bucket] of byActivityRoom) {
          const rows = rowsOfRoom.get(roomId) ?? [];
          if (rows.some((row) => row.parentElement?.closest('[role="group"], [role="tree"]') === list))
            continue;
          const source = sourceOf(rows) ?? null;
          const name = (source ? groupName(source) : null) || bucket.prefixName || groupsSnapshot?.groups?.[roomId]?.title?.trim() || "";
          if (!source && !name) continue;
          const key = seatKey(list, roomId);
          const nativeMemberById = /* @__PURE__ */ new Map();
          for (const item of bucket.entries) {
            if (item.resolution.kind === "member") {
              nativeMemberById.set(item.threadId, { branch: item.branch, row: item.row });
            }
          }
          const roomMembers = [];
          const memberById = /* @__PURE__ */ new Map();
          const activeFormerIds = [];
          const activeOrphanIds = [];
          const adoptedBranches = [];
          const adoptedByAncestor = /* @__PURE__ */ new Map();
          const ensureMember = (incId) => {
            const existing = memberById.get(incId);
            if (existing) return existing;
            const inList = nativeMemberById.get(incId);
            let created;
            if (inList) {
              const status = inList.row.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE) ?? null;
              created = {
                threadId: incId,
                branch: inList.branch,
                ownTopBranch: inList.branch,
                row: inList.row,
                status,
                roomId,
                name,
                drawn: null
              };
            } else {
              const elsewhere = branchElsewhereInScope(scope, list, incId);
              if (elsewhere) {
                const elseRow = ownRowOfBranch(elsewhere);
                const status = elseRow?.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE) ?? null;
                created = {
                  threadId: incId,
                  branch: elsewhere,
                  ownTopBranch: null,
                  row: elseRow,
                  status,
                  roomId,
                  name,
                  drawn: null
                };
              } else {
                created = buildDrawnMember(incId, roomId, mergedForActivity);
              }
            }
            memberById.set(incId, created);
            roomMembers.push(created);
            hosted.push({ list, key, roomId, threadId: incId, kind: "member" });
            return created;
          };
          for (const item of bucket.entries) {
            const { resolution, threadId, branch } = item;
            if (resolution.kind === "member") {
              ensureMember(threadId);
            } else if (resolution.kind === "former" || resolution.kind === "former-descendant") {
              const incumbents = resolution.memberId !== null ? parsedForActivity.incumbentsBySeat.get(
                seatKeyOf(roomId, resolution.memberId)
              ) ?? [] : [];
              const incumbent = incumbents.find((id) => nativeMemberById.has(id)) ?? incumbents[0] ?? null;
              if (incumbent) {
                activeFormerIds.push(threadId);
                ensureMember(incumbent);
              } else {
                activeFormerIds.push(threadId);
                activeOrphanIds.push(threadId);
              }
              if (resolution.kind === "former-descendant" && resolution.ancestorId) {
                adoptedBranches.push(branch);
                let adopted = adoptedByAncestor.get(resolution.ancestorId);
                if (!adopted) adoptedByAncestor.set(resolution.ancestorId, adopted = []);
                adopted.push(branch);
              }
            } else if (resolution.kind === "member-descendant" && resolution.ancestorId) {
              const member = ensureMember(resolution.ancestorId);
              if (member.ownTopBranch === null) {
                adoptedBranches.push(branch);
                (member.adoptedChildren ??= []).push(branch);
              }
            }
          }
          if (roomMembers.length === 0 && activeOrphanIds.length === 0) continue;
          const handoffOpen = options.groupHandoffs?.openInFold(key) ?? null;
          const openMember = roomMembers.find(
            (member) => member.row?.getAttribute("aria-current") === "page" || member.drawn?.open === true
          )?.threadId ?? (handoffOpen && !handoffOpen.former ? handoffOpen.threadId : null);
          rooms.push({
            key,
            roomId,
            name,
            list,
            own: null,
            seat: { source, host: bucket.hostBranch },
            members: roomMembers,
            former: [],
            open: openMember,
            openFormer: null,
            activityActiveFormerKey: activeFormerIds.length > 0 ? [...new Set(activeFormerIds)].sort().join(",") : null,
            activityActiveOrphanKey: activeOrphanIds.length > 0 ? [...new Set(activeOrphanIds)].sort().join(",") : null,
            adoptedBranches,
            adoptedByAncestor,
            total: roomMembers.length,
            ...activityCounts(roomId, roomMembers)
          });
        }
        continue;
      }
      const listed = membersOf(list);
      if (!listed) continue;
      const byRoom = /* @__PURE__ */ new Map();
      for (const member of listed) {
        if (member.roomId === null) continue;
        if (!member.row?.getAttribute(ROW_KEY_ATTRIBUTE)?.startsWith(FOLDER_ROW_KEY)) continue;
        let own = byRoom.get(member.roomId);
        if (!own) byRoom.set(member.roomId, own = []);
        own.push(member);
      }
      for (const [roomId, own] of byRoom) {
        const rows = rowsOfRoom.get(roomId) ?? [];
        if (rows.some((row) => row.parentElement?.closest('[role="group"], [role="tree"]') === list))
          continue;
        const source = sourceOf(rows) ?? null;
        const name = source ? groupName(source) ?? "" : own.find((member) => member.name)?.name ?? "";
        if (!source && !name) continue;
        const key = seatKey(list, roomId);
        for (const member of own)
          hosted.push({ list, key, roomId, threadId: member.threadId, kind: "member" });
        const folding = own.filter((member) => !claimed.has(member.threadId));
        const [first] = folding;
        if (!first || !first.branch) continue;
        const handoffOpen = options.groupHandoffs?.openInFold(key) ?? null;
        rooms.push({
          key,
          roomId,
          name,
          list,
          own: null,
          seat: { source, host: first.branch },
          members: folding,
          former: [],
          open: folding.find((member) => member.row?.getAttribute("aria-current") === "page")?.threadId ?? (handoffOpen && !handoffOpen.former ? handoffOpen.threadId : null),
          openFormer: null,
          total: own.length,
          ...activityCounts(roomId, own)
        });
      }
    }
    const roomsByList = /* @__PURE__ */ new Map();
    for (const room of rooms) {
      let targets = roomsByList.get(room.list);
      if (!targets) roomsByList.set(room.list, targets = /* @__PURE__ */ new Map());
      targets.set(room.roomId, room);
    }
    for (const [list, targets] of roomsByList) {
      if (hasWatchGroups) {
        for (const room of targets.values()) {
          const orphans = options.groupHandoffs?.orphanFormerOf(list, room.roomId) ?? [];
          for (const entry of orphans) {
            room.former.push({
              threadId: entry.threadId,
              branch: entry.native,
              ownTopBranch: entry.ownTopBranch,
              status: entry.status,
              drawn: entry.drawn ? {
                info: entry.drawn.info,
                busy: entry.drawn.busy,
                open: entry.drawn.open,
                ...entry.drawn.placeholder ? { placeholder: true } : {}
              } : null
            });
            if (room.openFormer === null) {
              if (entry.drawn?.open) {
                room.openFormer = entry.threadId;
              } else if (entry.native) {
                const row = ownRowOfBranch(entry.native);
                if (row && openInBranch(entry.native, row)) room.openFormer = entry.threadId;
              }
            }
          }
        }
      } else {
        collectFormerSeats(list, targets, !members.has(list), claimed, hosted);
      }
      for (const room of targets.values()) {
        if (room.former.length > 0 && room.openFormer === null) {
          const handoffOpen = options.groupHandoffs?.openInFold(room.key);
          if (handoffOpen?.former) room.openFormer = handoffOpen.threadId;
        }
      }
    }
    const seatIndex = indexSeatTree(scope, treeSnapshot);
    const folded = options.groupHandoffs?.folded() ?? /* @__PURE__ */ new Set();
    for (const room of rooms) {
      const found = nestedSeatsIn(room.roomId, room.list, groupsSnapshot, seatIndex, folded);
      if (!found) continue;
      const present = new Set(room.members.map((member) => member.threadId));
      const shownBelow = (threadId) => {
        const seen = /* @__PURE__ */ new Set([threadId]);
        for (let parent = found.parents.get(threadId); parent && !seen.has(parent); parent = found.parents.get(parent)) {
          if (present.has(parent)) return true;
          seen.add(parent);
        }
        return false;
      };
      const nested = new Set([...found.nested].filter((id) => present.has(id) || shownBelow(id)));
      if (nested.size === 0 && ![...present].some((id) => movedFrom(id, found))) continue;
      const model = { ...found, nested };
      room.nested = model;
      for (const threadId of model.nested) {
        if (!present.has(threadId))
          hosted.push({ list: room.list, key: room.key, roomId: room.roomId, threadId, kind: "member" });
      }
    }
    return { rooms, hosted, nativeGroups, nativeHiddenBranches, nativeRecentMemberIds, seatIndex };
  };
  const indentOf = (list) => {
    const base = list.style.getPropertyValue(INDENT_PROPERTY).trim();
    return base ? `calc(${base} + ${String(LEVEL_PX)}px)` : null;
  };
  const disposeSummary = (fold) => {
    fold.summaryAbort?.abort();
    fold.summaryAbort = null;
    fold.summaryMount?.dispose();
    fold.summaryMount = null;
  };
  const nestedContext = (roomId, mirrored, nativeDepth, detailed) => ({
    root,
    view,
    api,
    tree: treeSnapshot,
    activeId: activeThreadId,
    mirrors,
    mirrored,
    remembered,
    onToggle: () => {
      save();
      schedule();
    },
    openThread,
    detailed,
    chinese: chineseLocale(),
    now: now(),
    nativeDepth,
    portraitOf: (threadId) => seatPortraitOf(roomId, threadId)
  });
  const pruneMoved = (copy, model) => {
    for (const branch of [...copy.querySelectorAll(BRANCH_SELECTOR3)]) {
      if (!model.nested.has(branch.getAttribute("data-thread-branch") ?? "")) continue;
      const gap = root.createElement("div");
      gap.hidden = true;
      branch.replaceWith(gap);
    }
    const chinese = chineseLocale();
    for (const summary of copy.querySelectorAll(SUMMARY_SELECTOR3)) {
      const id = summary.closest(BRANCH_SELECTOR3)?.getAttribute("data-thread-branch");
      if (!id || !movedFrom(id, model)) continue;
      const kept = retainedDescendants(id, model);
      const activity = descendantActivity(kept, model, treeSnapshot);
      if (kept.length === 0) {
        summary.hidden = true;
        summary.closest(MIRROR_ROW_SELECTOR)?.querySelector("button[data-thread-icon-toggle]")?.setAttribute("data-cxh-childless", "");
      } else paintChildSummary(summary, kept.length, activity.running, activity.waiting, activity.unread, chinese);
    }
  };
  const renderMembers = (fold, room, mirrored, style) => {
    disposeSummary(fold);
    const container = fold.mount.container;
    let list = container.querySelector(":scope > .cxh-group-members");
    if (!list) {
      list = root.createElement("div");
      list.className = "cxh-group-members";
      list.setAttribute("role", "group");
    }
    setAttribute2(list, "aria-label", room.name);
    const indent = indentOf(room.list);
    const chinese = chineseLocale();
    const wrappers = /* @__PURE__ */ new Map();
    fold.natives = /* @__PURE__ */ new Map();
    fold.adoptedNatives = /* @__PURE__ */ new Map();
    for (const member of room.members) {
      let wrapper = fold.wrappers.get(member.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = "cxh-group-member";
        wrapper.dataset.thread = member.threadId;
      }
      if (member.branch) {
        mirrored.add(member.branch);
        fold.natives.set(member.threadId, member.branch);
        const moved = room.nested ? `${[...room.nested.nested].join(",")}/${[...room.nested.hidden].join(",")}` : "";
        const signature = `mirror:${mirrors.signature(member.branch)}:${indent ?? "pad"}:${moved}`;
        if (wrapper.dataset.signature !== signature) {
          const copy = mirrorOf(member.branch);
          if (room.nested) pruneMoved(copy, room.nested);
          const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
          for (const prefix of row?.querySelectorAll(PREFIX_SELECTOR2) ?? []) {
            prefix.removeAttribute(PREFIX_ATTRIBUTE2);
            prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE2, "");
          }
          if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
          setAttribute2(wrapper, "data-indent", indent ? null : "pad");
          const previous = wrapper.querySelector(":scope > [data-thread-branch]");
          if (previous) previous.replaceWith(copy);
          else wrapper.prepend(copy);
          wrapper.dataset.signature = signature;
        }
      } else if (member.drawn) {
        const drawnInfo = member.drawn;
        const portrait = seatPortraitOf(room.roomId, member.threadId);
        const signature = `drawn:${JSON.stringify(drawnInfo.info)}:${chinese ? "zh" : "en"}:${String(
          Math.floor(now() / 6e4)
        )}:${indent ?? "pad"}:${JSON.stringify(portrait)}`;
        if (wrapper.dataset.signature !== signature) {
          const copy = drawThreadBranch(
            root,
            api,
            now(),
            chinese,
            member.threadId,
            drawnInfo.info,
            { portrait }
          );
          if (copy) {
            if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
            setAttribute2(wrapper, "data-indent", indent ? null : "pad");
            const previous = wrapper.querySelector(":scope > [data-thread-branch]");
            if (previous) previous.replaceWith(copy);
            else wrapper.prepend(copy);
          }
          wrapper.dataset.signature = signature;
        }
        const drawnRow = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        if (drawnRow) {
          setAttribute2(drawnRow, "aria-selected", String(drawnInfo.open));
          setAttribute2(drawnRow, "aria-current", drawnInfo.open ? "page" : null);
          setAttribute2(drawnRow, DRAWN_STATE_ATTRIBUTE2, drawnInfo.busy ?? null);
        }
      }
      const adopted = member.adoptedChildren ?? [];
      let adoptedBox = wrapper.querySelector(`:scope > .${ADOPTED_CHILDREN_CLASS2}`);
      if (adopted.length > 0) {
        if (!adoptedBox) {
          adoptedBox = root.createElement("div");
          adoptedBox.className = ADOPTED_CHILDREN_CLASS2;
          adoptedBox.setAttribute("role", "group");
          const branchCopy = wrapper.querySelector(":scope > [data-thread-branch]");
          if (branchCopy) branchCopy.after(adoptedBox);
          else wrapper.prepend(adoptedBox);
        }
        const adoptedSig = adopted.map((branch) => mirrors.signature(branch)).join("|");
        if (adoptedBox.dataset.signature !== adoptedSig) {
          const items = adopted.map((branch) => {
            const item = root.createElement("div");
            item.className = ADOPTED_CHILD_CLASS2;
            const copy = mirrorOf(branch);
            alignBranchThreadIndent(copy, "0px");
            item.append(copy);
            return item;
          });
          adoptedBox.replaceChildren(...items);
          adoptedBox.dataset.signature = adoptedSig;
        }
        const renderedItems = [...adoptedBox.children];
        adopted.forEach((branch, index) => {
          mirrored.add(branch);
          const item = renderedItems[index];
          if (item instanceof view.HTMLElement) fold.adoptedNatives.set(item, branch);
        });
      } else if (adoptedBox) {
        adoptedBox.remove();
      }
      wrappers.set(member.threadId, wrapper);
    }
    const model = room.nested;
    if (model) {
      const ctx = nestedContext(room.roomId, mirrored, false, style === "summary");
      for (const threadId of model.nested) {
        if (wrappers.has(threadId)) continue;
        let wrapper = fold.wrappers.get(threadId);
        if (!wrapper) {
          wrapper = root.createElement("div");
          wrapper.className = "cxh-group-member";
          wrapper.dataset.thread = threadId;
          wrapper.setAttribute(RAISED_ATTRIBUTE2, threadId);
        }
        drawNestedBranch(wrapper, threadId, model, room.key, 1, ctx);
        const copy = wrapper.querySelector(":scope > [data-thread-branch]");
        if (copy && indent) copy.style.setProperty(INDENT_PROPERTY, indent);
        setAttribute2(wrapper, "data-indent", indent ? null : "pad");
        wrappers.set(threadId, wrapper);
      }
      if (model.reliableOrder) {
        const rank = new Map(model.order.map((threadId, index) => [threadId, index]));
        const sorted = [...wrappers].sort(
          ([a], [b]) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER)
        );
        wrappers.clear();
        for (const [threadId, wrapper] of sorted) wrappers.set(threadId, wrapper);
      }
    }
    fold.wrappers = wrappers;
    const children = [...wrappers.values()];
    const current = [...list.children];
    if (current.length !== children.length || children.some((child, index) => current[index] !== child))
      list.replaceChildren(...children);
    if (room.former.length === 0) {
      fold.formerWrappers.clear();
      fold.formerNatives.clear();
      fold.formerSection = null;
      setAttribute2(list, "data-followed", null);
      if (container.firstElementChild !== list || container.childElementCount !== 1)
        container.replaceChildren(list);
      return;
    }
    const formerShown = isFormerExpanded(room.key);
    setAttribute2(list, "data-followed", formerShown ? "true" : null);
    let section = fold.formerSection;
    if (!section) {
      section = root.createElement("div");
      section.className = "cxh-group-former";
      section.setAttribute("role", "group");
      const line2 = root.createElement("div");
      line2.className = "cxh-group-former-fold";
      const button2 = root.createElement("button");
      button2.type = "button";
      button2.className = "cxh-group-former-summary";
      button2.setAttribute(FORMER_FOLD_ATTRIBUTE, "true");
      line2.append(button2);
      section.append(line2);
      fold.formerSection = section;
    }
    setAttribute2(section, "data-expanded", String(formerShown));
    const line = section.firstElementChild;
    const button = line.firstElementChild;
    const countableFormerIds = room.former.filter((item) => item.drawn?.placeholder !== true).map((item) => item.threadId);
    const counts = {
      count: room.former.length,
      running: room.former.filter((item) => item.status === "ongoing").length,
      pending: room.former.filter((item) => item.status === "warning").length,
      unread: room.former.filter((item) => item.status === "done").length,
      children: busyBelowIds(countableFormerIds),
      expanded: formerShown
    };
    const lineSignature = JSON.stringify([chinese, room.name, counts]);
    if (line.dataset.signature !== lineSignature) {
      button.setAttribute("aria-expanded", String(formerShown));
      button.setAttribute("aria-label", formerSeatLabel(room.name, counts, chinese));
      button.replaceChildren(
        ...formerSeatParts(counts, chinese).flatMap((part, index) => {
          const before = `${index > 0 ? HANDED_OFF_SEPARATOR : ""}${part.lead ?? ""}`;
          if (!part.activity) return [root.createTextNode(`${before}${part.text}`)];
          const span = root.createElement("span");
          span.setAttribute("data-cxh-activity", part.activity);
          span.textContent = part.lead ? part.text : `${before}${part.text}`;
          return part.lead ? [root.createTextNode(before), span] : [span];
        })
      );
      line.dataset.signature = lineSignature;
    }
    const nextFormerWrappers = /* @__PURE__ */ new Map();
    fold.formerNatives = /* @__PURE__ */ new Map();
    if (formerShown) {
      for (const former of room.former) {
        let wrapper = fold.formerWrappers.get(former.threadId);
        if (!wrapper) {
          wrapper = root.createElement("div");
          wrapper.className = "cxh-group-former-row";
          wrapper.dataset.thread = former.threadId;
        }
        if (former.branch) {
          mirrored.add(former.branch);
          fold.formerNatives.set(former.threadId, former.branch);
          const signature = `mirror:${mirrors.signature(former.branch)}:${indent ?? "pad"}`;
          if (wrapper.dataset.signature !== signature) {
            const copy = mirrorOf(former.branch);
            const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
            if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
            for (const prefix of row?.querySelectorAll(PREFIX_SELECTOR2) ?? []) {
              prefix.removeAttribute(PREFIX_ATTRIBUTE2);
              prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE2, "");
            }
            alignBranchThreadIndent(copy, "0px");
            if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
            setAttribute2(wrapper, "data-indent", indent ? null : "pad");
            const previous = wrapper.querySelector(":scope > [data-thread-branch]");
            if (previous) previous.replaceWith(copy);
            else wrapper.prepend(copy);
            wrapper.dataset.signature = signature;
          }
        } else if (former.drawn) {
          const drawnInfo = former.drawn;
          const isPlaceholder = drawnInfo.placeholder === true;
          const signature = isPlaceholder ? `placeholder:${chinese ? "zh" : "en"}:${indent ?? "pad"}` : `drawn:${JSON.stringify(drawnInfo.info)}:${chinese ? "zh" : "en"}:${String(
            Math.floor(now() / 6e4)
          )}:${indent ?? "pad"}`;
          if (wrapper.dataset.signature !== signature) {
            const copy = drawThreadBranch(
              root,
              api,
              now(),
              chinese,
              former.threadId,
              isPlaceholder ? {} : drawnInfo.info,
              { placeholder: isPlaceholder }
            );
            if (copy) {
              const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
              if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
              if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
              setAttribute2(wrapper, "data-indent", indent ? null : "pad");
              const previous = wrapper.querySelector(":scope > [data-thread-branch]");
              if (previous) previous.replaceWith(copy);
              else wrapper.prepend(copy);
            }
            wrapper.dataset.signature = signature;
          }
          const drawnRow = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
          if (drawnRow) {
            setAttribute2(drawnRow, "aria-selected", String(drawnInfo.open));
            setAttribute2(drawnRow, "aria-current", drawnInfo.open ? "page" : null);
            setAttribute2(drawnRow, DRAWN_STATE_ATTRIBUTE2, isPlaceholder ? null : drawnInfo.busy ?? null);
          }
        }
        const formerAdopted = former.branch === null && former.drawn?.placeholder !== true ? room.adoptedByAncestor?.get(former.threadId) ?? [] : [];
        let formerAdoptedBox = wrapper.querySelector(
          `:scope > .${ADOPTED_CHILDREN_CLASS2}`
        );
        if (formerAdopted.length > 0) {
          if (!formerAdoptedBox) {
            formerAdoptedBox = root.createElement("div");
            formerAdoptedBox.className = ADOPTED_CHILDREN_CLASS2;
            formerAdoptedBox.setAttribute("role", "group");
            const branchCopy = wrapper.querySelector(":scope > [data-thread-branch]");
            if (branchCopy) branchCopy.after(formerAdoptedBox);
            else wrapper.prepend(formerAdoptedBox);
          }
          const adoptedSig = formerAdopted.map((branch) => mirrors.signature(branch)).join("|");
          if (formerAdoptedBox.dataset.signature !== adoptedSig) {
            const items = formerAdopted.map((branch) => {
              const item = root.createElement("div");
              item.className = ADOPTED_CHILD_CLASS2;
              const copy = mirrorOf(branch);
              alignBranchThreadIndent(copy, "0px");
              item.append(copy);
              return item;
            });
            formerAdoptedBox.replaceChildren(...items);
            formerAdoptedBox.dataset.signature = adoptedSig;
          }
          const renderedItems = [...formerAdoptedBox.children];
          formerAdopted.forEach((branch, index) => {
            mirrored.add(branch);
            const item = renderedItems[index];
            if (item instanceof view.HTMLElement) fold.adoptedNatives.set(item, branch);
          });
        } else if (formerAdoptedBox) {
          formerAdoptedBox.remove();
        }
        nextFormerWrappers.set(former.threadId, wrapper);
      }
    }
    fold.formerWrappers = nextFormerWrappers;
    const sectionChildren = [line, ...nextFormerWrappers.values()];
    const currentSection = [...section.children];
    if (currentSection.length !== sectionChildren.length || sectionChildren.some((child, index) => currentSection[index] !== child))
      section.replaceChildren(...sectionChildren);
    if (container.childElementCount !== 2 || container.children[0] !== list || container.children[1] !== section)
      container.replaceChildren(list, section);
  };
  const renderSummary = (fold, room, style) => {
    fold.wrappers.clear();
    fold.natives.clear();
    fold.adoptedNatives.clear();
    fold.formerWrappers.clear();
    fold.formerNatives.clear();
    fold.formerSection = null;
    if (fold.mount.container.childElementCount > 0) fold.mount.container.replaceChildren();
    if (style !== "summary" || room.total === 0 && room.running === 0 && room.waiting === 0) {
      disposeSummary(fold);
      return;
    }
    if (fold.summaryMount && (!fold.summaryMount.container.isConnected || fold.summaryMount.container.parentElement !== fold.row)) {
      disposeSummary(fold);
    }
    if (!fold.summaryMount) {
      const summaryMount = api.dom.mount(fold.row, "append");
      if (!summaryMount) return;
      summaryMount.container.classList.add("cxh-group-summary-mount");
      summaryMount.container.setAttribute("data-cxh-group-summary", "");
      const summaryAbort = new AbortController();
      wireSummary(fold, summaryMount.container, summaryAbort.signal);
      fold.summaryMount = summaryMount;
      fold.summaryAbort = summaryAbort;
    }
    const container = fold.summaryMount.container;
    const chinese = chineseLocale();
    const labels = groupFoldLabels(chinese);
    const signature = JSON.stringify([chinese, room.name, room.total, room.running, room.waiting]);
    let summary = container.querySelector(":scope > .cxh-group-summary");
    if (!summary) {
      summary = root.createElement("button");
      summary.type = "button";
      summary.className = "cxh-group-summary";
      summary.setAttribute("aria-expanded", "false");
    }
    if (summary.dataset.signature !== signature) {
      const parts = [];
      if (room.total !== 0) parts.push(root.createTextNode(labels.members(room.total)));
      for (const [state, count, label] of [
        ["running", room.running, labels.running],
        ["waiting", room.waiting, labels.waiting]
      ]) {
        if (count === 0) continue;
        const span = root.createElement("span");
        span.setAttribute("data-cxh-activity", state);
        span.textContent = parts.length > 0 ? ` \xB7 ${label(count)}` : label(count);
        parts.push(span);
      }
      summary.replaceChildren(...parts);
      summary.setAttribute("aria-label", labels.expandSummary(room.name, summary.textContent ?? ""));
      summary.dataset.signature = signature;
    }
    if (container.firstElementChild !== summary || container.childElementCount !== 1)
      container.replaceChildren(summary);
    if (fold.row.lastElementChild !== container) fold.row.append(container);
  };
  const measure = (fold) => {
    const container = fold.mount.container;
    const name = fold.row.querySelector(":scope > span[title]");
    if (!name) return;
    const px = (value) => `${String(Math.round(value * 2) / 2)}px`;
    const set = (element, property, value) => {
      if (element.style.getPropertyValue(property) !== value)
        element.style.setProperty(property, value);
    };
    const summaryContainer = fold.summaryMount?.container;
    if (summaryContainer && summaryContainer.offsetParent !== null) {
      set(
        summaryContainer,
        "--cxh-group-title-x",
        px(layoutOffset(name).x - layoutOffset(summaryContainer).x)
      );
    }
    if (container.offsetParent === null) return;
    const box = layoutOffset(container);
    const stack = fold.avatars.querySelector(':scope > [aria-hidden="true"]');
    const look = stack?.getAttribute(AVATAR_MODE_ATTRIBUTE) ?? null;
    const first = look === null || look === "stack" ? stack?.firstElementChild : null;
    const avatar = first instanceof view.HTMLElement ? first : stack ?? fold.avatars;
    const avatarBox = layoutOffset(avatar);
    const slot = fold.arrowMount.container;
    set(slot, "--cxh-chevron-x", px(avatarBox.x - layoutOffset(fold.avatars).x));
    set(slot, "--cxh-chevron-w", px(avatar.offsetWidth));
    if (fold.wrappers.size === 0 && !fold.formerSection) return;
    const visible = (element) => element.offsetWidth > 0 && element.offsetHeight > 0 && view.getComputedStyle(element).visibility !== "hidden";
    const anchorOf = (row) => {
      for (const selector of MEMBER_ANCHOR_SELECTORS)
        for (const candidate of row.querySelectorAll(selector))
          if (visible(candidate)) return candidate;
      return null;
    };
    const axis = avatarBox.x - box.x + avatar.offsetWidth / 2 + 0.5;
    const avatarBottom = avatarBox.y - box.y + avatar.offsetHeight;
    set(container, "--cxh-group-axis", px(axis));
    let index = 0;
    for (const wrapper of fold.wrappers.values()) {
      const top = layoutOffset(wrapper).y - box.y;
      const row = wrapper.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      const icon = row ? anchorOf(row) : null;
      if (icon) {
        const iconBox = layoutOffset(icon);
        set(wrapper, "--cxh-icon-cy", px(iconBox.y - box.y - top + icon.offsetHeight / 2));
        set(wrapper, "--cxh-elbow-w", px(Math.max(4, iconBox.x - box.x - axis - 3)));
      }
      set(
        wrapper,
        "--cxh-stem-start",
        px(index === 0 ? Math.max(0, avatarBottom + GUIDE_GAP_PX - top) : 0)
      );
      index += 1;
    }
    const formerSection = fold.formerSection;
    if (!formerSection || !formerSection.isConnected) return;
    const summaryStartOf = (row) => {
      const summary = row.querySelector(SUMMARY_SELECTOR3);
      if (summary && visible(summary)) {
        const padding = Number.parseFloat(view.getComputedStyle(summary).paddingLeft);
        return layoutOffset(summary).x + (Number.isFinite(padding) ? padding : 0);
      }
      for (const badge of row.querySelectorAll("[data-role-badge]"))
        if (visible(badge)) return layoutOffset(badge).x;
      const title = row.querySelector(TITLE_SELECTOR3);
      return title ? layoutOffset(title).x : null;
    };
    const memberWrappers = [...fold.wrappers.values()];
    const referenceRow = memberWrappers.at(-1)?.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`) ?? memberWrappers[0]?.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`) ?? null;
    const formerStart = referenceRow ? summaryStartOf(referenceRow) : null;
    if (formerStart !== null)
      set(formerSection, "--cxh-former-title-x", px(formerStart - layoutOffset(formerSection).x));
    const standInOf = (row) => {
      for (const selector of ICON_STAND_INS2)
        for (const candidate of row.querySelectorAll(selector))
          if (visible(candidate)) return candidate;
      return null;
    };
    for (const wrapper of fold.formerWrappers.values()) {
      const top = layoutOffset(wrapper).y - box.y;
      const row = wrapper.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (!row) continue;
      const icon = anchorOf(row);
      if (icon) {
        const iconBox = layoutOffset(icon);
        set(wrapper, "--cxh-icon-cy", px(iconBox.y - box.y - top + icon.offsetHeight / 2));
        set(wrapper, "--cxh-elbow-w", px(Math.max(4, iconBox.x - box.x - axis - 3)));
      }
      const standIn = !row.querySelector(ICON_SELECTOR3) ? standInOf(row) : null;
      for (const marked of row.querySelectorAll(`[${ICON_MARK_ATTRIBUTE2}]`))
        if (marked !== standIn) marked.removeAttribute(ICON_MARK_ATTRIBUTE2);
      if (standIn && !standIn.hasAttribute(ICON_MARK_ATTRIBUTE2))
        standIn.setAttribute(ICON_MARK_ATTRIBUTE2, "");
    }
  };
  const toggleFormer = (key, source) => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && source.contains(root.activeElement);
    if (isFormerExpanded(key)) {
      formerExpanded.delete(key);
      formerRevealed.delete(key);
    } else {
      formerExpanded.add(key);
    }
    apply();
    if (focused) {
      const section = folds.get(key)?.formerSection ?? nativeFooters.get(key)?.formerSection;
      const button = section?.querySelector(".cxh-group-former-summary");
      button?.focus({ preventScroll: true });
    }
  };
  const toggle = (key, source) => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && source.contains(root.activeElement);
    if (isExpanded(key)) {
      remembered.delete(key);
      revealed.delete(key);
    } else {
      remembered.add(key);
    }
    save();
    apply();
    if (focused && !source.isConnected) folds.get(key)?.arrow.focus({ preventScroll: true });
  };
  const wireArrow = (fold) => {
    const arrow = fold.arrow;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick"])
      arrow.addEventListener(type, (event) => event.stopPropagation(), { signal });
    arrow.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggle(fold.key, arrow);
      },
      { signal }
    );
    arrow.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(fold.key, arrow);
      },
      { signal }
    );
  };
  const wireSummary = (fold, container, signal) => {
    const summaryAt = (target) => {
      const summary = closestElement(target, ".cxh-group-summary");
      return summary && container.contains(summary) ? summary : null;
    };
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"]) {
      container.addEventListener(
        type,
        (event) => {
          if (summaryAt(event.target)) event.stopPropagation();
        },
        { signal }
      );
    }
    container.addEventListener(
      "click",
      (event) => {
        const summary = summaryAt(event.target);
        if (!summary) return;
        event.preventDefault();
        event.stopPropagation();
        toggle(fold.key, summary);
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const summary = summaryAt(event.target);
        if (!summary) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(fold.key, summary);
      },
      { signal }
    );
  };
  const wire = (fold) => {
    const container = fold.mount.container;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"])
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    const adoptedAt = (target) => {
      if (closestElement(target, ".cxh-handoff")) return null;
      const item = closestElement(target, `.${ADOPTED_CHILD_CLASS2}`);
      const copy = item?.firstElementChild ?? null;
      const native = item ? fold.adoptedNatives.get(item) ?? null : null;
      return item && copy && native && container.contains(item) && copy.contains(target) ? { wrapper: item, copy, native } : null;
    };
    const memberAt = (target) => {
      if (closestElement(target, ".cxh-handoff")) return null;
      if (closestElement(target, `.${ADOPTED_CHILD_CLASS2}`)) return null;
      const wrapper = closestElement(target, ".cxh-group-member, .cxh-group-former-row");
      const copy = wrapper?.firstElementChild ?? null;
      const threadId = wrapper?.dataset.thread ?? "";
      const isFormer = wrapper?.classList.contains("cxh-group-former-row") ?? false;
      const native = wrapper ? isFormer ? fold.formerNatives.get(threadId) ?? null : fold.natives.get(threadId) ?? null : null;
      return wrapper && copy && threadId && container.contains(wrapper) && copy.contains(target) ? { wrapper, copy, native, threadId } : null;
    };
    const formerFoldAt = (target) => {
      const button = closestElement(target, `[${FORMER_FOLD_ATTRIBUTE}]`);
      return button && container.contains(button) ? button : null;
    };
    container.addEventListener(
      "click",
      (event) => {
        const formerButton = formerFoldAt(event.target);
        if (formerButton) {
          event.preventDefault();
          event.stopPropagation();
          toggleFormer(fold.key, formerButton);
          return;
        }
        const adopted = adoptedAt(event.target);
        if (adopted) {
          event.preventDefault();
          event.stopPropagation();
          forwardPress(
            view,
            adopted.wrapper,
            adopted.copy,
            adopted.native,
            event.target
          );
          return;
        }
        const member = memberAt(event.target);
        if (!member) return;
        event.preventDefault();
        event.stopPropagation();
        if (!member.native) {
          openThread(member.threadId);
          return;
        }
        forwardPress(
          view,
          member.wrapper,
          member.copy,
          member.native,
          event.target
        );
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const formerButton = formerFoldAt(event.target);
        if (formerButton) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) toggleFormer(fold.key, formerButton);
          return;
        }
        const member = memberAt(event.target);
        if (!member || member.native) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) openThread(member.threadId);
      },
      { signal }
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const adopted = adoptedAt(event.target);
        if (adopted) {
          event.preventDefault();
          event.stopPropagation();
          forwardMenu(
            view,
            adopted.copy,
            adopted.native,
            event.target,
            event.clientX,
            event.clientY
          );
          return;
        }
        const member = memberAt(event.target);
        if (!member) return;
        event.preventDefault();
        event.stopPropagation();
        if (!member.native) return;
        forwardMenu(
          view,
          member.copy,
          member.native,
          event.target,
          event.clientX,
          event.clientY
        );
      },
      { signal }
    );
  };
  const disposeFold = (fold) => {
    folds.delete(fold.key);
    disposeSummary(fold);
    fold.mount.dispose();
    fold.arrowMount.dispose();
  };
  const disposeNativeFooter = (footer) => {
    nativeFooters.delete(footer.key);
    footer.mount.dispose();
  };
  const disposeNativeSummary = (entry) => {
    nativeSummaries.delete(entry.key);
    entry.abort.abort();
    entry.mount.dispose();
  };
  const statusSlotOf = (row) => {
    const title = row.querySelector(":scope > span[title]");
    if (!title) return null;
    for (let sibling = title.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
      if (!(sibling instanceof view.HTMLElement) || sibling.matches(MOUNT_SELECTOR)) continue;
      const menu = sibling.querySelector("button:not([data-group-expand])");
      if (!menu) continue;
      for (let wrapper = menu; wrapper !== sibling; ) {
        const parent = wrapper.parentElement;
        if (!parent) break;
        if (wrapper.previousElementSibling) return parent;
        wrapper = parent;
      }
    }
    return row;
  };
  const pinSpinner = (svg) => {
    const animated = svg;
    try {
      for (const animation of animated.getAnimations?.({ subtree: true }) ?? []) {
        animation.startTime = 0;
      }
    } catch {
    }
  };
  const renderStatusDot = (row, counts, live) => {
    const state = counts.waiting > 0 ? "warning" : "ongoing";
    const count = counts.waiting || counts.running;
    if (count === 0 || row.querySelector('[data-group-status="warning"], [data-group-status="ongoing"]')) return;
    const slot = statusSlotOf(row);
    if (!slot) return;
    let mount = statusDots.get(row);
    if (mount && mount.container.parentElement !== slot) {
      mount.dispose();
      statusDots.delete(row);
      mount = void 0;
    }
    if (!mount) {
      const created = api.dom.mount(slot, "append");
      if (!created) return;
      statusDots.set(row, mount = created);
      mount.container.classList.add(STATUS_MOUNT_CLASS);
      mount.container.setAttribute(STATUS_MOUNT_ATTRIBUTE, "");
      if (row.querySelector(`:scope > ${NATIVE_EXPAND_SELECTOR}`))
        mount.container.setAttribute(NATIVE_LAYOUT_ATTRIBUTE, "role-rows");
    }
    live.add(row);
    const container = mount.container;
    const chinese = chineseLocale();
    const label = groupStatusDotLabel(state, count, chinese);
    const signature = `${state}:${label}`;
    if (container.dataset.signature !== signature) {
      let cluster = container.querySelector(`:scope > .${STATUS_CLASS}`);
      const stateChanged = !cluster || cluster.getAttribute(STATUS_DOT_ATTRIBUTE) !== state;
      if (!cluster) {
        cluster = root.createElement("span");
        cluster.className = STATUS_CLASS;
      }
      cluster.setAttribute(STATUS_DOT_ATTRIBUTE, state);
      cluster.setAttribute("title", label);
      cluster.setAttribute("aria-label", label);
      if (stateChanged) {
        if (state === "ongoing") {
          const svg = root.createElementNS(SVG_NS2, "svg");
          svg.setAttribute("class", "cxh-state-spinner");
          svg.setAttribute("data-state", "ongoing");
          svg.setAttribute("width", "16");
          svg.setAttribute("height", "16");
          svg.setAttribute("viewBox", "0 0 24 24");
          svg.setAttribute("aria-hidden", "true");
          const track = root.createElementNS(SVG_NS2, "circle");
          track.setAttribute("class", "cxh-state-spinner-track");
          track.setAttribute("cx", "12");
          track.setAttribute("cy", "12");
          track.setAttribute("r", "9.5");
          const arc = root.createElementNS(SVG_NS2, "circle");
          arc.setAttribute("class", "cxh-state-spinner-arc");
          arc.setAttribute("cx", "12");
          arc.setAttribute("cy", "12");
          arc.setAttribute("r", "9.5");
          svg.append(track, arc);
          cluster.replaceChildren(svg);
          if (container.firstElementChild !== cluster || container.childElementCount !== 1) {
            container.replaceChildren(cluster);
          }
          pinSpinner(svg);
        } else {
          const dot = root.createElement("span");
          dot.className = "cxh-state-dot";
          dot.setAttribute("data-state", "warning");
          dot.style.width = "10px";
          dot.style.height = "10px";
          dot.setAttribute("aria-hidden", "true");
          cluster.replaceChildren(dot);
          if (container.firstElementChild !== cluster || container.childElementCount !== 1) {
            container.replaceChildren(cluster);
          }
        }
      } else if (container.firstElementChild !== cluster || container.childElementCount !== 1) {
        container.replaceChildren(cluster);
      }
      container.dataset.signature = signature;
    }
    if (slot === row) {
      const title = row.querySelector(":scope > span[title]");
      if (title && title.nextElementSibling !== container) title.after(container);
    } else if (slot.lastElementChild !== container) slot.append(container);
  };
  const wireNativeSummary = (row, container, signal) => {
    const summaryAt = (target) => {
      const summary = closestElement(target, ".cxh-group-summary");
      return summary && container.contains(summary) ? summary : null;
    };
    const triggerExpand = (summary) => {
      if (disposed || api.signal.aborted) return;
      const expandButton = nativeExpandButtonOf(row);
      if (!expandButton) return;
      if (root.activeElement !== null && summary.contains(root.activeElement)) {
        expandButton.focus({ preventScroll: true });
      }
      expandButton.click();
    };
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"]) {
      container.addEventListener(
        type,
        (event) => {
          if (summaryAt(event.target)) event.stopPropagation();
        },
        { signal }
      );
    }
    container.addEventListener(
      "click",
      (event) => {
        const summary = summaryAt(event.target);
        if (!summary) return;
        event.preventDefault();
        event.stopPropagation();
        triggerExpand(summary);
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const summary = summaryAt(event.target);
        if (!summary) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) triggerExpand(summary);
      },
      { signal }
    );
  };
  const collectDomThreadInfo = (scope) => {
    const statuses = /* @__PURE__ */ new Map();
    const parents = /* @__PURE__ */ new Map();
    if (!scope) return { statuses, parents };
    const rank = (state) => state === "waiting" ? 2 : state === "running" ? 1 : 0;
    for (const row of scope.querySelectorAll(
      `[role="treeitem"][${ROW_KEY_ATTRIBUTE}]:not([${ROOM_ATTRIBUTE}])`
    )) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      const branch = row.closest(BRANCH_SELECTOR3);
      const threadId = threadIdOfRow(row, branch);
      if (!threadId) continue;
      let statusAttr = null;
      for (const node of row.querySelectorAll(`[${STATUS_ATTRIBUTE}]`)) {
        if (!node.closest(MOUNT_SELECTOR)) {
          statusAttr = node.getAttribute(STATUS_ATTRIBUTE);
          break;
        }
      }
      const nextState = statusAttr === "warning" ? "waiting" : statusAttr === "ongoing" ? "running" : "idle";
      const prevState = statuses.get(threadId);
      if (prevState === void 0 || rank(nextState) > rank(prevState)) {
        statuses.set(threadId, nextState);
      }
      const rawParent = row.getAttribute("data-thread-parent")?.trim() ?? "";
      if (rawParent && rawParent !== threadId && !COPY_KEYS.some((prefix) => rawParent.startsWith(prefix)) && !parents.has(threadId)) {
        parents.set(threadId, rawParent);
      }
    }
    return { statuses, parents };
  };
  const deriveNativeGroupCounts = (roomId, domStatuses, domParents) => {
    const memberships = groupsSnapshot?.memberships;
    if (!groupsSnapshot || !memberships || typeof memberships !== "object") return null;
    const currentThreads = /* @__PURE__ */ new Set();
    const activeThreads = /* @__PURE__ */ new Set();
    const seenMemberIds = /* @__PURE__ */ new Set();
    let activeCount = 0;
    for (const [threadId, entries] of Object.entries(memberships)) {
      if (!threadId || !Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!entry || typeof entry !== "object" || entry.roomId !== roomId) continue;
        if (entry.status === "removed") continue;
        const memberId = typeof entry.memberId === "string" ? entry.memberId.trim() : "";
        if (memberId) {
          if (seenMemberIds.has(memberId)) continue;
          seenMemberIds.add(memberId);
        }
        activeCount += 1;
        currentThreads.add(threadId);
        if (entry.status === "active") activeThreads.add(threadId);
      }
    }
    if (activeCount === 0 && !groupsSnapshot.groups?.[roomId]) return null;
    const owned = new Set(currentThreads);
    const formerMemberships = groupsSnapshot.formerMemberships;
    if (formerMemberships && typeof formerMemberships === "object") {
      for (const [threadId, entries] of Object.entries(formerMemberships)) {
        if (!threadId || !Array.isArray(entries)) continue;
        const ofLiveSeat = entries.some(
          (entry) => entry && typeof entry === "object" && entry.roomId === roomId && typeof entry.memberId === "string" && seenMemberIds.has(entry.memberId.trim())
        );
        if (ofLiveSeat) owned.add(threadId);
      }
    }
    const parents = /* @__PURE__ */ new Map();
    const treeParents = treeSnapshot?.parents;
    if (treeParents && typeof treeParents === "object") {
      for (const [child, parent] of Object.entries(treeParents)) {
        if (child && typeof parent === "string" && parent) parents.set(child, parent);
      }
    }
    for (const [child, parent] of domParents) {
      if (!parents.has(child)) parents.set(child, parent);
    }
    for (const candidateId of parents.keys()) {
      if (owned.has(candidateId)) continue;
      const visited = /* @__PURE__ */ new Set([candidateId]);
      let cursor = parents.get(candidateId);
      while (cursor !== void 0 && !visited.has(cursor)) {
        if (owned.has(cursor)) {
          owned.add(candidateId);
          break;
        }
        visited.add(cursor);
        cursor = parents.get(cursor);
      }
    }
    const nodes = treeSnapshot?.nodes;
    const mergedHandoffs = currentMergedHandoffs();
    const activityOf = (threadId) => {
      const node = nodes && typeof nodes === "object" && Object.hasOwn(nodes, threadId) ? nodes[threadId] : void 0;
      const isArchived = node?.archived === true;
      if (!isArchived && domStatuses.has(threadId)) return domStatuses.get(threadId);
      if (node?.status === "waiting") return "waiting";
      if (node?.status === "running") return "running";
      if (!node && Object.hasOwn(mergedHandoffs.statuses, threadId)) {
        const extStatus = mergedHandoffs.statuses[threadId];
        if (extStatus === "waiting") return "waiting";
        if (extStatus === "running") return "running";
      }
      return "idle";
    };
    let running = 0;
    let waiting = 0;
    for (const threadId of currentThreads) owned.delete(threadId);
    for (const threadId of [...activeThreads, ...owned]) {
      const state = activityOf(threadId);
      if (state === "waiting") waiting += 1;
      else if (state === "running") running += 1;
    }
    return { total: activeCount, running, waiting };
  };
  const renderNativeSummary = (nativeGroup, counts) => {
    let entry = nativeSummaries.get(nativeGroup.rowKey);
    if (entry && (entry.row !== nativeGroup.groupRow || !entry.mount.container.isConnected || entry.mount.container.parentElement !== nativeGroup.groupRow)) {
      disposeNativeSummary(entry);
      entry = void 0;
    }
    if (!entry) {
      const mount = api.dom.mount(nativeGroup.groupRow, "append");
      if (!mount) return null;
      mount.container.classList.add("cxh-group-summary-mount");
      mount.container.setAttribute("data-cxh-group-summary", "");
      const abort = new AbortController();
      wireNativeSummary(nativeGroup.groupRow, mount.container, abort.signal);
      entry = { key: nativeGroup.rowKey, row: nativeGroup.groupRow, mount, abort };
      nativeSummaries.set(nativeGroup.rowKey, entry);
    }
    const container = entry.mount.container;
    const chinese = chineseLocale();
    const labels = groupFoldLabels(chinese);
    const signature = JSON.stringify([chinese, counts.total, counts.running, counts.waiting]);
    let summary = container.querySelector(":scope > .cxh-group-summary");
    if (!summary) {
      summary = root.createElement("button");
      summary.type = "button";
      summary.className = "cxh-group-summary";
      summary.setAttribute("aria-expanded", "false");
    }
    if (summary.dataset.signature !== signature) {
      const parts = [root.createTextNode(labels.members(counts.total))];
      for (const [state, count, label] of [
        ["running", counts.running, labels.running],
        ["waiting", counts.waiting, labels.waiting]
      ]) {
        if (count === 0) continue;
        const span = root.createElement("span");
        span.setAttribute("data-cxh-activity", state);
        span.textContent = ` \xB7 ${label(count)}`;
        parts.push(span);
      }
      summary.replaceChildren(...parts);
      summary.setAttribute("aria-label", labels.expand(counts.total));
      summary.dataset.signature = signature;
    }
    if (container.firstElementChild !== summary || container.childElementCount !== 1) {
      container.replaceChildren(summary);
    }
    if (nativeGroup.groupRow.lastElementChild !== container) {
      nativeGroup.groupRow.append(container);
    }
    return entry;
  };
  const measureNativeSummary = (entry) => {
    const name = entry.row.querySelector(":scope > span[title]");
    const container = entry.mount.container;
    if (!name || container.offsetParent === null) return;
    const value = `${String(Math.round((layoutOffset(name).x - layoutOffset(container).x) * 2) / 2)}px`;
    if (container.style.getPropertyValue("--cxh-group-title-x") !== value) {
      container.style.setProperty("--cxh-group-title-x", value);
    }
  };
  const wireNativeFooter = (footer) => {
    const container = footer.mount.container;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"])
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    const formerRowAt = (target) => {
      const wrapper = closestElement(target, ".cxh-group-former-row");
      const copy = wrapper?.firstElementChild ?? null;
      const threadId = wrapper?.dataset.thread ?? "";
      const native = wrapper ? footer.formerNatives.get(threadId) ?? null : null;
      return wrapper && copy && threadId && container.contains(wrapper) && copy.contains(target) ? { wrapper, copy, native, threadId } : null;
    };
    const formerFoldAt = (target) => {
      const button = closestElement(target, `[${FORMER_FOLD_ATTRIBUTE}]`);
      return button && container.contains(button) ? button : null;
    };
    container.addEventListener(
      "click",
      (event) => {
        const formerButton = formerFoldAt(event.target);
        if (formerButton) {
          event.preventDefault();
          event.stopPropagation();
          toggleFormer(footer.key, formerButton);
          return;
        }
        const entry = formerRowAt(event.target);
        if (!entry) return;
        event.preventDefault();
        event.stopPropagation();
        if (!entry.native) {
          openThread(entry.threadId);
          return;
        }
        forwardPress(view, entry.wrapper, entry.copy, entry.native, event.target);
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const formerButton = formerFoldAt(event.target);
        if (formerButton) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) toggleFormer(footer.key, formerButton);
          return;
        }
        const entry = formerRowAt(event.target);
        if (!entry || entry.native) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) openThread(entry.threadId);
      },
      { signal }
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const entry = formerRowAt(event.target);
        if (!entry) return;
        event.preventDefault();
        event.stopPropagation();
        if (!entry.native) return;
        forwardMenu(
          view,
          entry.copy,
          entry.native,
          event.target,
          event.clientX,
          event.clientY
        );
      },
      { signal }
    );
  };
  const renderNativeFooter = (footer, nativeGroup, orphans, mirrored) => {
    const container = footer.mount.container;
    const formerShown = isFormerExpanded(footer.key);
    let section = footer.formerSection;
    if (!section) {
      section = root.createElement("div");
      section.className = "cxh-group-former";
      section.setAttribute("role", "group");
      const line2 = root.createElement("div");
      line2.className = "cxh-group-former-fold";
      const button2 = root.createElement("button");
      button2.type = "button";
      button2.className = "cxh-group-former-summary";
      button2.setAttribute(FORMER_FOLD_ATTRIBUTE, "true");
      line2.append(button2);
      section.append(line2);
      footer.formerSection = section;
    }
    setAttribute2(section, "data-expanded", String(formerShown));
    const line = section.firstElementChild;
    const button = line.firstElementChild;
    const chinese = chineseLocale();
    const countableOrphanIds = orphans.filter((item) => item.drawn?.placeholder !== true).map((item) => item.threadId);
    const counts = {
      count: orphans.length,
      running: orphans.filter((item) => item.status === "ongoing").length,
      pending: orphans.filter((item) => item.status === "warning").length,
      unread: orphans.filter((item) => item.status === "done").length,
      children: busyBelowIds(countableOrphanIds),
      expanded: formerShown
    };
    const lineSignature = JSON.stringify([chinese, nativeGroup.name, counts]);
    if (line.dataset.signature !== lineSignature) {
      button.setAttribute("aria-expanded", String(formerShown));
      button.setAttribute("aria-label", formerSeatLabel(nativeGroup.name, counts, chinese));
      button.replaceChildren(
        ...formerSeatParts(counts, chinese).flatMap((part, index) => {
          const before = `${index > 0 ? HANDED_OFF_SEPARATOR : ""}${part.lead ?? ""}`;
          if (!part.activity) return [root.createTextNode(`${before}${part.text}`)];
          const span = root.createElement("span");
          span.setAttribute("data-cxh-activity", part.activity);
          span.textContent = part.lead ? part.text : `${before}${part.text}`;
          return part.lead ? [root.createTextNode(before), span] : [span];
        })
      );
      line.dataset.signature = lineSignature;
    }
    const nextFormerWrappers = /* @__PURE__ */ new Map();
    footer.formerNatives = /* @__PURE__ */ new Map();
    if (formerShown) {
      for (const former of orphans) {
        let wrapper = footer.formerWrappers.get(former.threadId);
        if (!wrapper) {
          wrapper = root.createElement("div");
          wrapper.className = "cxh-group-former-row";
          wrapper.dataset.thread = former.threadId;
        }
        if (former.native) {
          mirrored.add(former.native);
          footer.formerNatives.set(former.threadId, former.native);
          const layoutIndent = footer.layout === "thread-tree" ? NATIVE_TREE_FORMER_INDENT : NATIVE_FORMER_INDENT;
          const signature = `mirror:${mirrors.signature(former.native)}:${footer.layout}:${layoutIndent}`;
          if (wrapper.dataset.signature !== signature) {
            const copy = mirrorOf(former.native);
            const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
            if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
            for (const prefix of row?.querySelectorAll(PREFIX_SELECTOR2) ?? []) {
              prefix.removeAttribute(PREFIX_ATTRIBUTE2);
              prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE2, "");
            }
            if (footer.layout === "thread-tree") {
              alignBranchThreadIndent(copy, NATIVE_TREE_FORMER_INDENT);
              copy.style.removeProperty(INDENT_PROPERTY);
            } else {
              alignBranchThreadIndent(copy, "0px");
              copy.style.setProperty(INDENT_PROPERTY, NATIVE_FORMER_INDENT);
            }
            const previous = wrapper.querySelector(":scope > [data-thread-branch]");
            if (previous) previous.replaceWith(copy);
            else wrapper.prepend(copy);
            wrapper.dataset.signature = signature;
          }
        } else if (former.drawn) {
          const drawnInfo = former.drawn;
          const isPlaceholder = drawnInfo.placeholder === true;
          const layoutIndent = footer.layout === "thread-tree" ? NATIVE_TREE_FORMER_INDENT : NATIVE_FORMER_INDENT;
          const signature = isPlaceholder ? `placeholder:${chinese ? "zh" : "en"}:${footer.layout}:${layoutIndent}` : `drawn:${JSON.stringify(drawnInfo.info)}:${chinese ? "zh" : "en"}:${String(
            Math.floor(now() / 6e4)
          )}:${footer.layout}:${layoutIndent}`;
          if (wrapper.dataset.signature !== signature) {
            const copy = drawThreadBranch(
              root,
              api,
              now(),
              chinese,
              former.threadId,
              isPlaceholder ? {} : drawnInfo.info,
              { placeholder: isPlaceholder }
            );
            if (copy) {
              const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
              if (row) row.setAttribute(FORMER_SEAT_ATTRIBUTE, "");
              if (footer.layout === "thread-tree") {
                alignBranchThreadIndent(copy, NATIVE_TREE_FORMER_INDENT);
                copy.style.removeProperty(INDENT_PROPERTY);
              } else {
                copy.style.setProperty(INDENT_PROPERTY, NATIVE_FORMER_INDENT);
              }
              const previous = wrapper.querySelector(":scope > [data-thread-branch]");
              if (previous) previous.replaceWith(copy);
              else wrapper.prepend(copy);
            }
            wrapper.dataset.signature = signature;
          }
          const drawnRow = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
          if (drawnRow) {
            setAttribute2(drawnRow, "aria-selected", String(drawnInfo.open));
            setAttribute2(drawnRow, "aria-current", drawnInfo.open ? "page" : null);
            setAttribute2(drawnRow, DRAWN_STATE_ATTRIBUTE2, isPlaceholder ? null : drawnInfo.busy ?? null);
          }
        }
        nextFormerWrappers.set(former.threadId, wrapper);
      }
    }
    footer.formerWrappers = nextFormerWrappers;
    const sectionChildren = [line, ...nextFormerWrappers.values()];
    const currentSection = [...section.children];
    if (currentSection.length !== sectionChildren.length || sectionChildren.some((child, index) => currentSection[index] !== child))
      section.replaceChildren(...sectionChildren);
    if (container.firstElementChild !== section || container.childElementCount !== 1)
      container.replaceChildren(section);
  };
  const measureNativeFooter = (footer) => {
    const section = footer.formerSection;
    if (!section || !section.isConnected) return;
    const visible = (element) => element.offsetWidth > 0 && element.offsetHeight > 0 && view.getComputedStyle(element).visibility !== "hidden";
    const px = (value) => `${String(Math.round(value * 2) / 2)}px`;
    if (footer.layout === "thread-tree") {
      const firstMemberBranch = [...footer.membersContainer.children].find(
        (child) => child instanceof view.HTMLElement && !child.matches(MOUNT_SELECTOR) && child.hasAttribute("data-thread-branch") && visible(child)
      );
      const memberRow = firstMemberBranch ? ownRowOfBranch(firstMemberBranch) : null;
      let startX = null;
      if (memberRow) {
        const summary = memberRow.querySelector(SUMMARY_SELECTOR3);
        if (summary && visible(summary)) {
          const padding = Number.parseFloat(view.getComputedStyle(summary).paddingLeft);
          startX = layoutOffset(summary).x + (Number.isFinite(padding) ? padding : 0);
        } else {
          for (const selector of [`[${SEAT_BADGE_ATTRIBUTE}]`, "[data-role-badge]"]) {
            for (const badge of memberRow.querySelectorAll(selector)) {
              if (visible(badge)) {
                startX = layoutOffset(badge).x;
                break;
              }
            }
            if (startX !== null) break;
          }
          if (startX === null) {
            const title = memberRow.querySelector(TITLE_SELECTOR3);
            if (title && visible(title)) startX = layoutOffset(title).x;
          }
        }
      }
      if (startX !== null) {
        const value = px(startX - layoutOffset(section).x);
        if (section.style.getPropertyValue("--cxh-former-title-x") !== value)
          section.style.setProperty("--cxh-former-title-x", value);
      }
    } else {
      const roleName = footer.membersContainer.querySelector(
        `:scope > [${NATIVE_MEMBER_ID_ATTRIBUTE2}] > span:nth-of-type(2)`
      );
      if (roleName && visible(roleName)) {
        const value = px(layoutOffset(roleName).x - layoutOffset(section).x);
        if (section.style.getPropertyValue("--cxh-former-title-x") !== value)
          section.style.setProperty("--cxh-former-title-x", value);
      }
    }
    const standInOf = (row) => {
      for (const selector of ICON_STAND_INS2)
        for (const candidate of row.querySelectorAll(selector))
          if (visible(candidate)) return candidate;
      return null;
    };
    for (const wrapper of footer.formerWrappers.values()) {
      const row = wrapper.firstElementChild?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (!row) continue;
      const standIn = !row.querySelector(ICON_SELECTOR3) ? standInOf(row) : null;
      for (const marked of row.querySelectorAll(`[${ICON_MARK_ATTRIBUTE2}]`))
        if (marked !== standIn) marked.removeAttribute(ICON_MARK_ATTRIBUTE2);
      if (standIn && !standIn.hasAttribute(ICON_MARK_ATTRIBUTE2))
        standIn.setAttribute(ICON_MARK_ATTRIBUTE2, "");
    }
  };
  const mountArrow = (avatars, arrow) => {
    const arrowMount = api.dom.mount(avatars, "append");
    if (!arrowMount) return null;
    arrowMount.container.classList.add("cxh-group-toggle-mount");
    arrowMount.container.append(arrow);
    return arrowMount;
  };
  const createFold = (room, place) => {
    const mount = api.dom.mount(place.item, "append");
    if (!mount) return null;
    const arrow = root.createElement("button");
    arrow.type = "button";
    arrow.className = "cxh-group-toggle";
    const chevron = root.createElement("span");
    chevron.className = "cxh-group-chevron";
    chevron.setAttribute("aria-hidden", "true");
    arrow.append(chevron);
    const arrowMount = mountArrow(place.avatars, arrow);
    if (!arrowMount) {
      mount.dispose();
      return null;
    }
    mount.container.classList.add("cxh-group-fold");
    const fold = {
      key: room.key,
      roomId: room.roomId,
      item: place.item,
      row: place.row,
      mount,
      summaryMount: null,
      summaryAbort: null,
      avatars: place.avatars,
      arrowMount,
      arrow,
      wrappers: /* @__PURE__ */ new Map(),
      natives: /* @__PURE__ */ new Map(),
      adoptedNatives: /* @__PURE__ */ new Map(),
      formerWrappers: /* @__PURE__ */ new Map(),
      formerNatives: /* @__PURE__ */ new Map(),
      formerSection: null
    };
    wire(fold);
    wireArrow(fold);
    return fold;
  };
  const disposeSeat = (seat) => {
    seats.delete(seat.key);
    seat.mount.dispose();
  };
  const wireSeat = (seat) => {
    const container = seat.mount.container;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"])
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    const rowAt = (target) => {
      const row = seat.place?.row ?? null;
      return row && target instanceof view.Node && row.contains(target) ? row : null;
    };
    const placeOf = (row, target) => {
      const mount = closestElement(target, MOUNT_SELECTOR);
      return mount && mount !== container && row.contains(mount) ? row : target;
    };
    container.addEventListener(
      "click",
      (event) => {
        const row = rowAt(event.target);
        if (!row) return;
        event.preventDefault();
        event.stopPropagation();
        if (seat.source) {
          forwardPress(view, row, row, seat.source, placeOf(row, event.target));
        } else {
          toggle(seat.key, row);
        }
      },
      { signal }
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const row = rowAt(event.target);
        if (!row) return;
        event.preventDefault();
        event.stopPropagation();
        if (!seat.source) return;
        forwardMenu(
          view,
          row,
          seat.source,
          placeOf(row, event.target),
          event.clientX,
          event.clientY
        );
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const row = seat.place?.row;
        if (!row || event.target !== row) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (seat.source) forwardPress(view, row, row, seat.source, row);
        else toggle(seat.key, row);
      },
      { signal }
    );
  };
  const templateClassForDrawn = (scope) => {
    if (!scope) return "";
    let groupFallback = null;
    for (const row of scope.querySelectorAll(
      `[${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR2})`
    )) {
      if (row.closest(MOUNT_SELECTOR)) continue;
      if (row.getAttribute("role") !== "treeitem" || !row.getAttribute(ROW_KEY_ATTRIBUTE)) continue;
      if (row.getAttribute("aria-selected") === "true") continue;
      if (row.querySelector('button[aria-expanded="true"]')) continue;
      if (!avatarsOf(row)) continue;
      if (row.classList.length === 1) return row.className;
      groupFallback ??= row;
    }
    if (groupFallback) return groupFallback.className;
    let singlePinned = null;
    let multiUnexpanded = null;
    let expandedFallback = null;
    for (const row of scope.querySelectorAll(
      `${ROW_SELECTOR4}[data-thread-depth="0"]`
    )) {
      if (row.closest(MOUNT_SELECTOR) || !row.closest(BRANCH_SELECTOR3)) continue;
      if (row.getAttribute("aria-selected") === "true") continue;
      if (row.querySelector('button[aria-expanded="true"]')) continue;
      const single = row.classList.length === 1;
      if (row.hasAttribute("aria-expanded")) {
        if (single) expandedFallback ??= row;
        continue;
      }
      const pinned = row.getAttribute(PINNED_ROW_ATTRIBUTE3) === "true";
      if (single && !pinned) return row.className;
      if (single) singlePinned ??= row;
      else if (row.classList.length > 0) multiUnexpanded ??= row;
    }
    return (singlePinned ?? multiUnexpanded ?? expandedFallback)?.className ?? "";
  };
  const cleanAvatarClone = (element) => {
    const clone = element.cloneNode(true);
    for (const node of [clone, ...clone.querySelectorAll("*")]) {
      for (const name of [...node.getAttributeNames()]) {
        if (name.startsWith("data-cx-ext-") || name.startsWith("data-cxh-"))
          node.removeAttribute(name);
      }
      node.removeAttribute("id");
    }
    clone.removeAttribute("title");
    clone.removeAttribute("role");
    clone.removeAttribute("aria-label");
    clone.setAttribute("aria-hidden", "true");
    return clone;
  };
  const memberAvatarSource = (row) => {
    for (const avatar of row.querySelectorAll(ROLE_AVATAR_SELECTOR2)) {
      if (avatar.closest(MOUNT_SELECTOR)) continue;
      const imgSrc = avatar.querySelector("img")?.getAttribute("src") ?? "";
      const ring = avatar.style.getPropertyValue("--role-avatar-ring").trim();
      return {
        kind: "role",
        element: avatar,
        sig: `r:${avatar.className}:${ring}:${imgSrc}`
      };
    }
    for (const icon of row.querySelectorAll(ICON_SELECTOR3)) {
      if (icon.closest(MOUNT_SELECTOR)) continue;
      const harnessId = icon.getAttribute("data-harness-id") ?? "";
      const imgSrc = icon.querySelector("img")?.getAttribute("src") ?? "";
      const hasSvg = icon.querySelector("svg") ? "1" : "0";
      return {
        kind: "harness",
        element: icon,
        sig: `h:${harnessId}:${imgSrc}:${hasSvg}`
      };
    }
    return null;
  };
  const emptyGroupIcon = () => {
    const empty = root.createElement("span");
    empty.className = DRAWN_EMPTY_CLASS;
    empty.setAttribute("aria-hidden", "true");
    const svg = root.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "17");
    svg.setAttribute("height", "17");
    svg.setAttribute("fill", "none");
    const c1 = root.createElementNS("http://www.w3.org/2000/svg", "circle");
    c1.setAttribute("cx", "5.5");
    c1.setAttribute("cy", "6");
    c1.setAttribute("r", "2.2");
    c1.setAttribute("stroke", "currentColor");
    c1.setAttribute("stroke-width", "1.25");
    const c2 = root.createElementNS("http://www.w3.org/2000/svg", "circle");
    c2.setAttribute("cx", "10.8");
    c2.setAttribute("cy", "6.6");
    c2.setAttribute("r", "1.9");
    c2.setAttribute("stroke", "currentColor");
    c2.setAttribute("stroke-width", "1.25");
    const p1 = root.createElementNS("http://www.w3.org/2000/svg", "path");
    p1.setAttribute("d", "M2.2 12.6c.4-2 1.7-3.1 3.3-3.1s2.9 1.1 3.3 3.1");
    p1.setAttribute("stroke", "currentColor");
    p1.setAttribute("stroke-width", "1.25");
    p1.setAttribute("stroke-linecap", "round");
    const p2 = root.createElementNS("http://www.w3.org/2000/svg", "path");
    p2.setAttribute("d", "M9.4 12.6c.3-1.4 1.2-2.2 2.4-2.2 1.1 0 1.9.8 2.2 2.2");
    p2.setAttribute("stroke", "currentColor");
    p2.setAttribute("stroke-width", "1.25");
    p2.setAttribute("stroke-linecap", "round");
    svg.append(c1, c2, p1, p2);
    empty.append(svg);
    return empty;
  };
  const buildRememberedMember = (entry, px, onImageError) => {
    if (entry.kind === "role" && entry.src) {
      const role = root.createElement("span");
      role.setAttribute("data-role-avatar", "");
      role.setAttribute("aria-hidden", "true");
      role.style.width = `${String(px)}px`;
      role.style.height = `${String(px)}px`;
      if (entry.accent) role.style.setProperty("--role-avatar-ring", entry.accent);
      const img = root.createElement("img");
      img.setAttribute("src", entry.src);
      img.width = px;
      img.height = px;
      img.alt = "";
      img.draggable = false;
      img.addEventListener("error", onImageError, { once: true, signal: api.signal });
      role.append(img);
      return role;
    }
    const chip = root.createElement("span");
    chip.className = DRAWN_HARNESS_CLASS;
    chip.setAttribute("aria-hidden", "true");
    if (entry.accent) chip.style.setProperty("--group-accent", entry.accent);
    const small = px !== DRAWN_AVATAR_PX;
    const icon = small ? px < 14 ? Math.max(6, Math.min(px - 2, Math.round(px * 0.68))) : Math.max(10, Math.round(px * 0.62)) : DRAWN_HARNESS_ICON_PX;
    if (small) {
      chip.style.width = `${String(px)}px`;
      chip.style.height = `${String(px)}px`;
    }
    const sizeIcon = (element) => {
      if (!small) return;
      element.style.width = `${String(icon)}px`;
      element.style.height = `${String(icon)}px`;
    };
    if (entry.src) {
      const img = root.createElement("img");
      img.setAttribute("src", entry.src);
      img.width = icon;
      img.height = icon;
      img.alt = "";
      img.draggable = false;
      sizeIcon(img);
      img.addEventListener("error", onImageError, { once: true, signal: api.signal });
      chip.append(img);
    } else if (entry.vector) {
      const svg = root.createElementNS(SVG_NS2, "svg");
      svg.setAttribute("viewBox", entry.vector.viewBox);
      svg.setAttribute("width", String(icon));
      svg.setAttribute("height", String(icon));
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      sizeIcon(svg);
      if (entry.vector.fill) svg.style.fill = entry.vector.fill;
      for (const pathSpec of entry.vector.paths) {
        const pathEl = root.createElementNS(SVG_NS2, "path");
        pathEl.setAttribute("d", pathSpec.d);
        if (pathSpec.fill) pathEl.setAttribute("fill", pathSpec.fill);
        if (pathSpec.fillRule) pathEl.setAttribute("fill-rule", pathSpec.fillRule);
        svg.append(pathEl);
      }
      chip.append(svg);
    }
    return chip;
  };
  const buildRememberedAvatars = (avatars, onImageError) => {
    const { items } = avatars;
    if (avatars.layout === "preset") {
      const picture = root.createElement("span");
      picture.className = DRAWN_PRESET_CLASS;
      picture.setAttribute(AVATAR_MODE_ATTRIBUTE, "preset");
      picture.setAttribute("aria-hidden", "true");
      const img = root.createElement("img");
      img.setAttribute("src", items[0]?.src ?? "");
      img.width = PRESET_PX;
      img.height = PRESET_PX;
      img.alt = "";
      img.draggable = false;
      img.addEventListener("error", onImageError, { once: true, signal: api.signal });
      picture.append(img);
      return picture;
    }
    if (avatars.layout === "mosaic") {
      const mosaic = root.createElement("span");
      mosaic.className = DRAWN_MOSAIC_CLASS;
      mosaic.setAttribute(AVATAR_MODE_ATTRIBUTE, "mosaic");
      mosaic.setAttribute("aria-hidden", "true");
      const px = items.length === 1 ? MOSAIC_SINGLE_TILE_PX : MOSAIC_GRID_TILE_PX;
      for (const rowItems of mosaicRows(items)) {
        const row = root.createElement("span");
        row.className = DRAWN_MOSAIC_ROW_CLASS;
        for (const entry of rowItems) {
          const tile = root.createElement("span");
          tile.className = DRAWN_MOSAIC_TILE_CLASS;
          tile.append(buildRememberedMember(entry, px, onImageError));
          row.append(tile);
        }
        mosaic.append(row);
      }
      return mosaic;
    }
    const stack = root.createElement("span");
    stack.className = DRAWN_STACK_CLASS;
    stack.setAttribute("aria-hidden", "true");
    items.forEach((entry, index) => {
      const item = root.createElement("span");
      item.className = DRAWN_AVATAR_CLASS;
      item.style.zIndex = String(items.length - index);
      if (entry.accent) item.style.setProperty("--group-accent", entry.accent);
      item.append(buildRememberedMember(entry, DRAWN_AVATAR_PX, onImageError));
      stack.append(item);
    });
    return stack;
  };
  const buildDrawnRow = (room, templateClass, avatarContent) => {
    const row = root.createElement("div");
    if (templateClass) row.className = templateClass;
    row.setAttribute("role", "treeitem");
    row.setAttribute("tabindex", "0");
    row.setAttribute(ROOM_ATTRIBUTE, room.roomId);
    row.setAttribute("aria-selected", "false");
    row.setAttribute(GROUP_ROW_ATTRIBUTE, "");
    row.setAttribute(GROUP_DRAWN_ATTRIBUTE, "");
    const avatars = root.createElement("span");
    avatars.className = DRAWN_AVATARS_CLASS;
    if (avatarContent.kind === "remembered") {
      avatars.append(buildRememberedAvatars(avatarContent.avatars, avatarContent.onImageError));
    } else if (avatarContent.sources.length === 0) {
      avatars.append(emptyGroupIcon());
    } else {
      const { sources } = avatarContent;
      const stack = root.createElement("span");
      stack.className = DRAWN_STACK_CLASS;
      stack.setAttribute("aria-hidden", "true");
      sources.forEach((source, index) => {
        const item = root.createElement("span");
        item.className = DRAWN_AVATAR_CLASS;
        item.style.zIndex = String(sources.length - index);
        if (source.kind === "role") {
          const clone = cleanAvatarClone(source.element);
          clone.style.width = `${String(DRAWN_AVATAR_PX)}px`;
          clone.style.height = `${String(DRAWN_AVATAR_PX)}px`;
          for (const img of clone.querySelectorAll("img")) {
            img.width = DRAWN_AVATAR_PX;
            img.height = DRAWN_AVATAR_PX;
            img.alt = "";
            img.draggable = false;
          }
          item.append(clone);
        } else {
          const chip = root.createElement("span");
          chip.className = DRAWN_HARNESS_CLASS;
          chip.setAttribute("aria-hidden", "true");
          const clone = cleanAvatarClone(source.element);
          clone.style.width = `${String(DRAWN_HARNESS_ICON_PX)}px`;
          clone.style.height = `${String(DRAWN_HARNESS_ICON_PX)}px`;
          for (const img of clone.querySelectorAll("img")) {
            img.width = DRAWN_HARNESS_ICON_PX;
            img.height = DRAWN_HARNESS_ICON_PX;
            img.alt = "";
            img.draggable = false;
          }
          chip.append(clone);
          item.append(chip);
        }
        stack.append(item);
      });
      avatars.append(stack);
    }
    const title = root.createElement("span");
    title.className = DRAWN_TITLE_CLASS;
    title.setAttribute("title", room.name);
    title.textContent = room.name;
    row.append(avatars, title);
    return { row, avatars };
  };
  const drawSeat = (room, scope, mirrored) => {
    if (!room.seat) return null;
    const { source, host } = room.seat;
    let seat = seats.get(room.key);
    let hadSeatFocus = false;
    if (seat && (seat.host !== host || !seat.mount.container.isConnected)) {
      hadSeatFocus = seat.place !== null && root.activeElement === seat.place.row;
      disposeSeat(seat);
      seat = void 0;
    }
    if (!seat) {
      const mount = api.dom.mount(host, "append");
      if (!mount) return null;
      mount.container.classList.add(SEAT_CLASS);
      seat = { key: room.key, host, source, mount, place: null, signature: "" };
      seats.set(room.key, seat);
      wireSeat(seat);
    }
    const replaceRow = (nextRow, avatars) => {
      const hadFocus = hadSeatFocus || seat.place !== null && root.activeElement === seat.place.row;
      hadSeatFocus = false;
      if (seat.place) seat.place.row.replaceWith(nextRow);
      else seat.mount.container.prepend(nextRow);
      seat.place = { item: seat.mount.container, row: nextRow, avatars };
      if (hadFocus) nextRow.focus({ preventScroll: true });
    };
    if (source) {
      mirrored.add(source);
      const signature = `copy:${mirrors.signature(source)}`;
      if (!seat.place || seat.source !== source || seat.signature !== signature) {
        const copy = mirrorOf(source);
        const avatars = avatarsOf(copy);
        if (!avatars) {
          disposeSeat(seat);
          return null;
        }
        copy.setAttribute(GROUP_ROW_ATTRIBUTE, "");
        copy.setAttribute("tabindex", "0");
        if (hasNativeGroupExpand(source)) copy.removeAttribute("aria-expanded");
        replaceRow(copy, avatars);
        seat.source = source;
        seat.signature = signature;
      }
    } else {
      const templateClass = templateClassForDrawn(scope);
      const remembered2 = groupAvatars.getAvatars(room.roomId);
      const rememberedSig = remembered2 ? groupAvatarsSignature(remembered2) : null;
      const useRemembered = remembered2 !== null && remembered2.items.length > 0 && rememberedSig !== null && failedRememberedAvatars.get(room.key) !== rememberedSig;
      if (useRemembered) {
        const signature = `drawn:remembered:${templateClass}:${rememberedSig}`;
        if (!seat.place || seat.source !== null || seat.signature !== signature) {
          const onImageError = () => {
            if (disposed || api.signal.aborted) return;
            if (failedRememberedAvatars.get(room.key) === rememberedSig) return;
            failedRememberedAvatars.set(room.key, rememberedSig);
            schedule();
          };
          const { row, avatars } = buildDrawnRow(room, templateClass, {
            kind: "remembered",
            avatars: remembered2,
            onImageError
          });
          replaceRow(row, avatars);
          seat.source = null;
          seat.signature = signature;
        }
      } else {
        const sources = [];
        for (const member of room.members) {
          if (!member.row) continue;
          const found = memberAvatarSource(member.row);
          if (found) sources.push(found);
          if (sources.length >= MAX_STACKED_AVATARS) break;
        }
        const signature = `drawn:members:${templateClass}:${sources.map((item) => item.sig).join("|")}`;
        if (!seat.place || seat.source !== null || seat.signature !== signature) {
          const { row, avatars } = buildDrawnRow(room, templateClass, {
            kind: "members",
            sources
          });
          replaceRow(row, avatars);
          seat.source = null;
          seat.signature = signature;
        }
      }
    }
    if (host.lastElementChild !== seat.mount.container) host.append(seat.mount.container);
    return seat.place;
  };
  const liftNativeSeats = (roomId, rowKey, container, model, seatIndex, style, out) => {
    const tops = /* @__PURE__ */ new Map();
    for (const child of container.children) {
      if (!(child instanceof view.HTMLElement) || child.matches(MOUNT_SELECTOR)) continue;
      if (!child.hasAttribute("data-thread-branch")) continue;
      const row = ownRowOfBranch(child);
      const threadId = row ? threadIdOfRow(row, child) : null;
      if (threadId) tops.set(threadId, child);
    }
    const ctx = nestedContext(roomId, out.mirrored, true, style === "summary");
    const byThread = /* @__PURE__ */ new Map();
    const sequence = model.reliableOrder ? model.order : [...model.order.filter((id) => !model.nested.has(id)), ...[...model.nested]];
    let previous = model.reliableOrder ? null : [...tops.values()].at(-1) ?? null;
    for (const threadId of sequence) {
      if (!model.nested.has(threadId) || tops.has(threadId)) {
        const top = tops.get(threadId);
        if (top && model.reliableOrder) previous = top;
        continue;
      }
      const key = `${rowKey}\0${threadId}`;
      let entry = raisedSeats.get(key);
      if (entry && (entry.container !== container || !entry.mount.container.isConnected)) {
        entry.mount.dispose();
        raisedSeats.delete(key);
        entry = void 0;
      }
      if (!entry) {
        const mount = api.dom.mount(container, "prepend");
        if (!mount) continue;
        mount.container.setAttribute(RAISED_ATTRIBUTE2, threadId);
        raisedSeats.set(key, entry = { mount, container });
      }
      const wrapper = entry.mount.container;
      const branchClass = `${[...tops.values()][0]?.className ?? ""} cxh-raised-seat`.trim();
      if (wrapper.className !== branchClass) wrapper.className = branchClass;
      if (previous) {
        if (previous.nextElementSibling !== wrapper) previous.after(wrapper);
      } else {
        const first = [...container.children].find((child) => child !== wrapper);
        if (first && wrapper.nextElementSibling !== first) first.before(wrapper);
      }
      previous = wrapper;
      drawNestedBranch(wrapper, threadId, model, rowKey, 1, ctx);
      out.liveRaised.add(key);
      byThread.set(threadId, wrapper);
      for (const source of seatIndex.branches.get(threadId) ?? []) {
        if (container.contains(source)) out.nextMarks.set(source, "grouped");
      }
    }
    if (byThread.size > 0) out.raised.set(container, byThread);
    for (const threadId of byThread.keys()) {
      for (const source of seatIndex.branches.get(threadId) ?? []) {
        const children = source.parentElement;
        if (!children || children.getAttribute("role") !== "group" || !container.contains(children)) continue;
        const shown = [...children.children].filter((child) => !child.matches(MOUNT_SELECTOR));
        if (shown.length > 0 && shown.every((child) => out.nextMarks.get(child) === "grouped"))
          out.nextMarks.set(children, "grouped");
      }
    }
    const chinese = chineseLocale();
    for (const branch of container.querySelectorAll(BRANCH_SELECTOR3)) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      const row = ownRowOfBranch(branch);
      const threadId = row ? threadIdOfRow(row, branch) : null;
      if (!row || !threadId || model.nested.has(threadId) || !movedFrom(threadId, model)) continue;
      const kept = retainedDescendants(threadId, model);
      const toggle2 = [...row.querySelectorAll("button[data-thread-icon-toggle]")].find(
        (button2) => !button2.closest(MOUNT_SELECTOR)
      ) ?? null;
      if (toggle2 && kept.length === 0) out.nextMarks.set(toggle2, "childless");
      const summary = row.querySelector(`:scope > ${SUMMARY_SELECTOR3}`);
      if (!summary) continue;
      out.nextMarks.set(summary, "grouped");
      if (kept.length === 0) continue;
      let mount = childSummaries.get(summary);
      if (mount && !mount.container.isConnected) {
        mount.dispose();
        childSummaries.delete(summary);
        mount = void 0;
      }
      if (!mount) {
        const created = api.dom.mount(row, "append");
        if (!created) continue;
        created.container.classList.add("cxh-child-summary-mount");
        const button2 = root.createElement("button");
        button2.type = "button";
        button2.setAttribute(CHILD_SUMMARY_ATTRIBUTE, "");
        button2.setAttribute("aria-expanded", "false");
        const press = (event) => {
          event.preventDefault();
          event.stopPropagation();
          const current = [...row.querySelectorAll("button[data-thread-icon-toggle]")].find(
            (element) => !element.closest(MOUNT_SELECTOR)
          );
          current?.click();
        };
        button2.addEventListener("click", press);
        button2.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          if (event.repeat) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          press(event);
        });
        created.container.append(button2);
        childSummaries.set(summary, mount = created);
      }
      if (summary.nextElementSibling !== mount.container) summary.after(mount.container);
      const button = mount.container.firstElementChild;
      const activity = descendantActivity(kept, model, treeSnapshot);
      const signature = JSON.stringify([kept.length, activity, chinese, summary.className]);
      if (button.dataset.signature !== signature) {
        button.className = summary.className;
        paintChildSummary(button, kept.length, activity.running, activity.waiting, activity.unread, chinese);
        button.dataset.signature = signature;
      }
      out.liveChildSummaries.add(summary);
    }
  };
  const render = (rooms, hosted, nativeGroups, nativeHiddenBranches, nativeRecentMemberIds, seatIndex) => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    const style = scope ? collapseStyle(scope) : "summary";
    const nextMarks = /* @__PURE__ */ new Map();
    const live = /* @__PURE__ */ new Set();
    const liveNativeFooters = /* @__PURE__ */ new Set();
    const liveStatusDots = /* @__PURE__ */ new Set();
    const mirrored = /* @__PURE__ */ new Set();
    for (const branch of nativeHiddenBranches) nextMarks.set(branch, "grouped");
    for (const room of rooms) {
      const openInGroup = room.open ?? room.openFormer;
      if (openInGroup === null) revealedFor.delete(room.key);
      else if (revealedFor.get(room.key) !== openInGroup) {
        revealedFor.set(room.key, openInGroup);
        if (!isExpanded(room.key)) revealed.add(room.key);
      }
      const activeFormerKey = room.activityActiveFormerKey ?? null;
      if (activeFormerKey === null) activityRevealedFor.delete(room.key);
      else if (activityRevealedFor.get(room.key) !== activeFormerKey) {
        activityRevealedFor.set(room.key, activeFormerKey);
        if (!isExpanded(room.key)) revealed.add(room.key);
      }
      if (room.openFormer === null) formerRevealedFor.delete(room.key);
      else if (formerRevealedFor.get(room.key) !== room.openFormer) {
        formerRevealedFor.set(room.key, room.openFormer);
        if (!isFormerExpanded(room.key)) formerRevealed.add(room.key);
      }
      const activeOrphanKey = room.activityActiveOrphanKey ?? null;
      if (activeOrphanKey === null) formerActivityRevealedFor.delete(room.key);
      else if (formerActivityRevealedFor.get(room.key) !== activeOrphanKey) {
        formerActivityRevealedFor.set(room.key, activeOrphanKey);
        if (!isFormerExpanded(room.key)) formerRevealed.add(room.key);
      }
    }
    for (const key of [...revealedFor.keys()])
      if (!rooms.some((room) => room.key === key)) revealedFor.delete(key);
    for (const key of [...activityRevealedFor.keys()]) {
      if (!rooms.some((room) => room.key === key && room.activityActiveFormerKey)) {
        activityRevealedFor.delete(key);
      }
    }
    const activeNativeKeys = new Set(nativeGroups.map((group) => group.rowKey));
    for (const key of [...formerRevealedFor.keys()])
      if (!rooms.some((room) => room.key === key) && !activeNativeKeys.has(key))
        formerRevealedFor.delete(key);
    for (const key of [...formerActivityRevealedFor.keys()]) {
      if (!rooms.some((room) => room.key === key && room.activityActiveOrphanKey)) {
        formerActivityRevealedFor.delete(key);
      }
    }
    for (const room of rooms) {
      const previousFold = room.seat ? folds.get(room.key) : void 0;
      const focused = previousFold && root.activeElement !== null ? root.activeElement === previousFold.arrow ? "arrow" : previousFold.summaryMount?.container.contains(root.activeElement) ? "summary" : null : null;
      const place = room.own ?? drawSeat(room, scope, mirrored);
      if (!place) continue;
      let fold = folds.get(room.key);
      if (fold) {
        const rowChanged = fold.row !== place.row || fold.avatars !== place.avatars;
        const sameSeat = room.seat !== null && fold.item === place.item && fold.mount.container.isConnected;
        if (sameSeat && rowChanged) {
          const nextArrowMount = mountArrow(place.avatars, fold.arrow);
          if (nextArrowMount) {
            fold.arrowMount.dispose();
            fold.arrowMount = nextArrowMount;
            fold.row = place.row;
            fold.avatars = place.avatars;
          } else {
            disposeFold(fold);
            fold = void 0;
          }
        } else if (fold.item !== place.item || rowChanged || !fold.mount.container.isConnected || !fold.arrowMount.container.isConnected) {
          disposeFold(fold);
          fold = void 0;
        }
      }
      if (!fold) {
        const created = createFold(room, place);
        if (!created) continue;
        folds.set(room.key, fold = created);
      }
      live.add(room.key);
      nextMarks.set(place.item, "group");
      nextMarks.set(place.avatars, "group-avatars");
      if (room.seat?.host) nextMarks.set(room.seat.host, "group-host");
      for (const member of room.members) {
        if (member.ownTopBranch && member.ownTopBranch !== room.seat?.host)
          nextMarks.set(member.ownTopBranch, "grouped");
      }
      for (const former of room.former) {
        if (former.ownTopBranch && former.ownTopBranch !== room.seat?.host)
          nextMarks.set(former.ownTopBranch, "grouped");
      }
      for (const adoptedBranch of room.adoptedBranches ?? []) {
        if (adoptedBranch !== room.seat?.host) nextMarks.set(adoptedBranch, "grouped");
      }
      const shown = isExpanded(room.key);
      setAttribute2(fold.mount.container, "data-expanded", String(shown));
      const labels = groupFoldLabels(chineseLocale());
      const label = shown ? labels.collapse(room.total) : labels.expand(room.total);
      setAttribute2(fold.arrow, "aria-expanded", String(shown));
      setAttribute2(fold.arrow, "aria-label", label);
      setAttribute2(fold.arrow, "title", label);
      if (room.seat && room.seat.source === null) {
        const rowTitle = labels.drawnRowTitle(room.name, room.total, shown);
        const rowLabel = labels.drawnRowLabel(room.name, room.total, shown);
        setAttribute2(fold.row, "aria-expanded", String(shown));
        setAttribute2(fold.row, "aria-label", rowLabel);
        setAttribute2(fold.row, "title", rowTitle);
        const titleSpan = fold.row.querySelector(":scope > span[title]");
        if (titleSpan) {
          if (titleSpan.textContent !== room.name) titleSpan.textContent = room.name;
          setAttribute2(titleSpan, "title", rowTitle);
        }
      }
      renderStatusDot(fold.row, room, liveStatusDots);
      if (shown) renderMembers(fold, room, mirrored, style);
      else renderSummary(fold, room, style);
      if (focused === "arrow" && root.activeElement !== fold.arrow && fold.arrow.isConnected)
        fold.arrow.focus({ preventScroll: true });
      else if (focused === "summary") {
        const summary = fold.summaryMount?.container.querySelector(".cxh-group-summary");
        if (summary && root.activeElement !== summary && summary.isConnected)
          summary.focus({ preventScroll: true });
      }
      if (fold.item.lastElementChild !== fold.mount.container)
        fold.item.append(fold.mount.container);
      if (fold.avatars.lastElementChild !== fold.arrowMount.container)
        fold.avatars.append(fold.arrowMount.container);
    }
    for (const fold of [...folds.values()]) if (!live.has(fold.key)) disposeFold(fold);
    for (const seat of [...seats.values()]) if (!live.has(seat.key)) disposeSeat(seat);
    const failedNativeFooters = /* @__PURE__ */ new Set();
    const liveSeatRows = /* @__PURE__ */ new Set();
    if (enabled === true && groupsSnapshot && typeof groupsSnapshot.memberships === "object") {
      const seatNameOf = (roomId, threadId) => {
        const entries = groupsSnapshot?.memberships?.[threadId];
        if (!Array.isArray(entries)) return null;
        for (const entry of entries) {
          if (entry && typeof entry === "object" && entry.roomId === roomId && (entry.status === "active" || entry.status === "muted") && typeof entry.displayName === "string") {
            const label = entry.displayName.trim();
            if (label) return label;
          }
        }
        return null;
      };
      for (const nativeGroup of nativeGroups) {
        if (nativeGroup.layout !== "thread-tree" || !nativeGroup.expanded || !nativeGroup.membersContainer || !nativeGroup.membersContainer.isConnected)
          continue;
        for (const branch of nativeGroup.membersContainer.querySelectorAll(
          BRANCH_SELECTOR3
        )) {
          if (branch.closest(MOUNT_SELECTOR)) continue;
          const row = ownRowOfBranch(branch);
          if (!row || row.getAttribute("role") !== "treeitem") continue;
          const threadId = threadIdOfRow(row, branch);
          if (!threadId) continue;
          const label = seatNameOf(nativeGroup.roomId, threadId);
          if (!label) continue;
          const hasNativeRoleBadge = [...row.querySelectorAll("[data-role-badge]")].some(
            (badge) => !badge.closest(MOUNT_SELECTOR)
          );
          if (hasNativeRoleBadge) continue;
          const titleEl = [...row.querySelectorAll(TITLE_SELECTOR3)].find(
            (el) => !el.closest(MOUNT_SELECTOR)
          ) ?? null;
          const parent = titleEl?.parentElement ?? null;
          if (!titleEl || !parent) continue;
          const roleAvatar = [...row.querySelectorAll(ROLE_AVATAR_SELECTOR2)].find(
            (el) => !el.closest(MOUNT_SELECTOR)
          ) ?? null;
          const accent = roleAvatar?.style.getPropertyValue("--role-avatar-ring").trim() ?? "";
          let entry = seatBadges.get(row);
          if (entry && (entry.parent !== parent || entry.titleEl !== titleEl || !entry.mount.container.isConnected)) {
            entry.mount.dispose();
            seatBadges.delete(row);
            entry = void 0;
          }
          if (!entry) {
            const mount = api.dom.mount(parent, "prepend");
            if (!mount) continue;
            mount.container.classList.add(SEAT_BADGE_MOUNT_CLASS);
            if (mount.container.nextElementSibling !== titleEl) titleEl.before(mount.container);
            const badge = root.createElement("span");
            badge.className = SEAT_BADGE_CLASS;
            badge.setAttribute(SEAT_BADGE_ATTRIBUTE, "");
            badge.textContent = label;
            badge.setAttribute("title", label);
            if (accent) badge.style.setProperty("--role-accent", accent);
            mount.container.append(badge);
            entry = { row, parent, titleEl, mount, badge, label, accent };
            seatBadges.set(row, entry);
          } else {
            if (entry.label !== label) {
              entry.badge.textContent = label;
              entry.badge.setAttribute("title", label);
              entry.label = label;
            }
            if (entry.accent !== accent) {
              if (accent) entry.badge.style.setProperty("--role-accent", accent);
              else entry.badge.style.removeProperty("--role-accent");
              entry.accent = accent;
            }
            if (entry.mount.container.nextElementSibling !== titleEl)
              titleEl.before(entry.mount.container);
          }
          liveSeatRows.add(row);
        }
      }
    }
    for (const [row, entry] of [...seatBadges]) {
      if (!liveSeatRows.has(row)) {
        entry.mount.dispose();
        seatBadges.delete(row);
      }
    }
    const raisedByContainer = /* @__PURE__ */ new Map();
    const liveRaised = /* @__PURE__ */ new Set();
    const liveChildSummaries = /* @__PURE__ */ new Set();
    if (enabled === true && seatIndex) {
      for (const nativeGroup of nativeGroups) {
        const container = nativeGroup.membersContainer;
        if (nativeGroup.layout !== "thread-tree" || !nativeGroup.expanded || !container?.isConnected)
          continue;
        const model = nestedSeatsIn(
          nativeGroup.roomId,
          container,
          groupsSnapshot,
          seatIndex,
          options.groupHandoffs?.folded()
        );
        if (!model) continue;
        liftNativeSeats(nativeGroup.roomId, nativeGroup.rowKey, container, model, seatIndex, style, {
          nextMarks,
          mirrored,
          liveRaised,
          liveChildSummaries,
          raised: raisedByContainer
        });
      }
    }
    for (const [key, entry] of [...raisedSeats]) {
      if (liveRaised.has(key)) continue;
      entry.mount.dispose();
      raisedSeats.delete(key);
    }
    for (const [summary, mount] of [...childSummaries]) {
      if (liveChildSummaries.has(summary)) continue;
      mount.dispose();
      childSummaries.delete(summary);
    }
    for (const nativeGroup of nativeGroups) {
      const membersContainer = nativeGroup.membersContainer;
      if (nativeGroup.layout === "unknown" || !nativeGroup.expanded || !membersContainer || !membersContainer.isConnected) {
        formerRevealedFor.delete(nativeGroup.rowKey);
        continue;
      }
      const orphans = options.groupHandoffs?.orphanFormerOf(nativeGroup.list, nativeGroup.roomId) ?? [];
      if (orphans.length === 0) {
        formerRevealedFor.delete(nativeGroup.rowKey);
        continue;
      }
      let openFormer = null;
      for (const entry of orphans) {
        if (entry.drawn?.open) {
          openFormer = entry.threadId;
          break;
        }
        if (entry.native) {
          const row = ownRowOfBranch(entry.native);
          if (row && openInBranch(entry.native, row)) {
            openFormer = entry.threadId;
            break;
          }
        }
      }
      if (openFormer === null) {
        const handoffOpen = options.groupHandoffs?.openInFold(nativeGroup.rowKey);
        if (handoffOpen?.former) openFormer = handoffOpen.threadId;
      }
      if (openFormer === null) formerRevealedFor.delete(nativeGroup.rowKey);
      else if (formerRevealedFor.get(nativeGroup.rowKey) !== openFormer) {
        formerRevealedFor.set(nativeGroup.rowKey, openFormer);
        if (!isFormerExpanded(nativeGroup.rowKey)) formerRevealed.add(nativeGroup.rowKey);
      }
      let footer = nativeFooters.get(nativeGroup.rowKey);
      if (footer && (footer.membersContainer !== membersContainer || footer.layout !== nativeGroup.layout || !footer.mount.container.isConnected)) {
        disposeNativeFooter(footer);
        footer = void 0;
      }
      if (!footer) {
        const mount = api.dom.mount(membersContainer, "append");
        if (!mount) {
          failedNativeFooters.add(nativeGroup.rowKey);
          continue;
        }
        mount.container.classList.add("cxh-group-fold", NATIVE_FORMER_CLASS);
        mount.container.setAttribute(NATIVE_LAYOUT_ATTRIBUTE, nativeGroup.layout);
        footer = {
          key: nativeGroup.rowKey,
          roomId: nativeGroup.roomId,
          layout: nativeGroup.layout,
          membersContainer,
          mount,
          formerSection: null,
          formerWrappers: /* @__PURE__ */ new Map(),
          formerNatives: /* @__PURE__ */ new Map()
        };
        wireNativeFooter(footer);
        nativeFooters.set(nativeGroup.rowKey, footer);
      }
      liveNativeFooters.add(nativeGroup.rowKey);
      renderNativeFooter(footer, nativeGroup, orphans, mirrored);
      if (membersContainer.lastElementChild !== footer.mount.container)
        membersContainer.append(footer.mount.container);
    }
    for (const footer of [...nativeFooters.values()])
      if (!liveNativeFooters.has(footer.key)) disposeNativeFooter(footer);
    const liveNativeSummaries = /* @__PURE__ */ new Set();
    if (enabled === true && nativeGroups.length > 0) {
      const { statuses: domStatuses, parents: domParents } = collectDomThreadInfo(scope);
      const countsByRoom = /* @__PURE__ */ new Map();
      for (const nativeGroup of nativeGroups) {
        if (!nativeGroup.groupRow.isConnected) continue;
        let counts = countsByRoom.get(nativeGroup.roomId);
        if (counts === void 0) {
          counts = deriveNativeGroupCounts(nativeGroup.roomId, domStatuses, domParents);
          countsByRoom.set(nativeGroup.roomId, counts);
        }
        if (!counts) continue;
        if (style === "summary" && !nativeGroup.expanded && counts.total > 0) {
          const mounted = renderNativeSummary(nativeGroup, counts);
          if (mounted) liveNativeSummaries.add(mounted.key);
        }
        if (nativeGroup.layout !== "unknown") renderStatusDot(nativeGroup.groupRow, counts, liveStatusDots);
      }
    }
    for (const entry of [...nativeSummaries.values()]) {
      if (!liveNativeSummaries.has(entry.key)) disposeNativeSummary(entry);
    }
    for (const [row, mount] of statusDots) {
      if (liveStatusDots.has(row)) continue;
      mount.dispose();
      statusDots.delete(row);
    }
    const watched = /* @__PURE__ */ new Set();
    for (const room of rooms) {
      const fold = folds.get(room.key);
      if (fold) watched.add(fold.row).add(fold.mount.container);
    }
    for (const footer of nativeFooters.values()) watched.add(footer.mount.container);
    for (const entry of nativeSummaries.values()) watched.add(entry.row);
    for (const element of resized) {
      if (watched.has(element)) continue;
      resizeObserver?.unobserve(element);
      resized.delete(element);
    }
    for (const element of watched) {
      if (resized.has(element)) continue;
      resizeObserver?.observe(element);
      resized.add(element);
    }
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    for (const badge of root.querySelectorAll(`[${SEAT_BADGE_ATTRIBUTE}]`))
      syncSeatBadgeInset(badge, view, seatBadgeMemory);
    for (const room of rooms) {
      const fold = folds.get(room.key);
      if (fold) measure(fold);
    }
    for (const footer of nativeFooters.values()) measureNativeFooter(footer);
    for (const entry of nativeSummaries.values()) measureNativeSummary(entry);
    mirrors.release(mirrored);
    if (options.groupHandoffs) {
      const nextSlots = /* @__PURE__ */ new Map();
      const memberOrders = /* @__PURE__ */ new Map();
      const formerOrders = /* @__PURE__ */ new Map();
      for (const { list, key, roomId, threadId, kind } of hosted) {
        let byThread = nextSlots.get(list);
        if (!byThread) nextSlots.set(list, byThread = /* @__PURE__ */ new Map());
        if (kind === "former" && byThread.has(threadId)) continue;
        const fold = folds.get(key);
        const wrapper = fold && isExpanded(key) ? kind === "member" ? fold.wrappers.get(threadId) ?? null : isFormerExpanded(key) ? fold.formerWrappers.get(threadId) ?? null : null : null;
        if (fold && wrapper && wrapper.isConnected) {
          const orders = kind === "member" ? memberOrders : formerOrders;
          const map = kind === "member" ? fold.wrappers : fold.formerWrappers;
          let order = orders.get(key);
          if (!order) orders.set(key, order = [...map.keys()]);
          const index = order.indexOf(threadId);
          const axis = fold.mount.container.style.getPropertyValue("--cxh-group-axis");
          const followed = kind === "member" ? index >= 0 && (index < order.length - 1 || fold.formerWrappers.size > 0) : index >= 0 && index < order.length - 1;
          byThread.set(threadId, {
            roomId,
            foldKey: key,
            kind,
            wrapper,
            foldContainer: fold.mount.container,
            followed,
            indent: indentOf(list),
            revision: `${wrapper.dataset.signature ?? ""}|${axis}|${followed ? "1" : "0"}`
          });
        } else {
          byThread.set(threadId, {
            roomId,
            foldKey: key,
            kind,
            wrapper: null,
            foldContainer: null,
            followed: false,
            indent: null,
            revision: ""
          });
        }
      }
      options.groupHandoffs.publishSlots(nextSlots);
      const nextFoldingRooms = /* @__PURE__ */ new Map();
      for (const room of rooms) {
        const fold = folds.get(room.key);
        if (!fold) continue;
        let byRoom = nextFoldingRooms.get(room.list);
        if (!byRoom) nextFoldingRooms.set(room.list, byRoom = /* @__PURE__ */ new Map());
        const expanded = isExpanded(room.key);
        const axis = fold.mount.container.style.getPropertyValue("--cxh-group-axis");
        const memberSigs = expanded ? [...fold.wrappers.entries()].map(([id, wrapper]) => `${id}:${wrapper.dataset.signature ?? ""}`).join(";") : "";
        byRoom.set(room.roomId, {
          roomId: room.roomId,
          foldKey: room.key,
          name: room.name,
          expanded,
          isRecent: room.own !== null,
          isActivity: isActivityList(room.list),
          hostBranch: room.seat?.host ?? null,
          foldContainer: expanded ? fold.mount.container : null,
          indent: indentOf(room.list),
          memberWrappers: expanded ? new Map(fold.wrappers) : /* @__PURE__ */ new Map(),
          adoptedByAncestor: room.adoptedByAncestor ?? /* @__PURE__ */ new Map(),
          revision: `${expanded ? "1" : "0"}|${axis}|${memberSigs}`
        });
      }
      options.groupHandoffs.publishContext({
        hasWatchGroups,
        enabled: enabled === true,
        snapshot: groupsSnapshot,
        snapshotVersion,
        seatHistoryVersion,
        foldingRooms: nextFoldingRooms,
        nativeGroups,
        nativeRecentMemberIds,
        failedNativeFooters,
        raisedSeats: raisedByContainer,
        raisedRevision: [...raisedByContainer.entries()].map(([container, byThread]) => {
          const lifted = [...container.querySelectorAll(`[${GROUPED_MARK}]`)].length;
          return `${[...byThread.keys()].join(",")}:${String(lifted)}`;
        }).join("|"),
        rememberedRoomOf: (threadId) => seatHistory.roomOf(threadId)
      });
    }
  };
  const apply = () => {
    scheduled = false;
    rafId = void 0;
    if (disposed || api.signal.aborted) return;
    const planned = enabled === true ? plan() : null;
    render(
      planned?.rooms ?? [],
      planned?.hosted ?? [],
      planned?.nativeGroups ?? [],
      planned?.nativeHiddenBranches ?? [],
      planned?.nativeRecentMemberIds ?? /* @__PURE__ */ new Map(),
      planned?.seatIndex ?? null
    );
  };
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(apply);
    else queueMicrotask(apply);
  };
  const concerns = (mutation) => {
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (!target || target.closest(MOUNT_SELECTOR)) return false;
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
      return false;
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return !(mutation.type === "childList" && nodes.every((node) => node.nodeType === 1 && node.matches(MOUNT_SELECTOR)));
  };
  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [
      ROW_KEY_ATTRIBUTE,
      ROOM_ATTRIBUTE,
      FORMER_ROOM_ATTRIBUTE,
      FORMER_MEMBER_ATTRIBUTE,
      "data-group-prefix",
      "data-thread-branch",
      PINNED_ROW_ATTRIBUTE3,
      STATUS_ATTRIBUTE,
      "title",
      "role",
      "aria-label",
      "aria-current",
      "aria-expanded",
      "data-group-expand",
      NATIVE_MEMBERS_ATTRIBUTE2,
      NATIVE_MEMBER_ID_ATTRIBUTE2,
      NATIVE_DELEGATED_ATTRIBUTE2,
      NATIVE_THREAD_BRANCH_ATTRIBUTE2,
      "hidden",
      "data-thread-parent",
      "data-thread-depth",
      "data-role-badge",
      "data-role-avatar",
      "data-group-status",
      "src"
    ],
    onMutations(mutations, attached) {
      if (!disposed && attached && mutations.some(concerns)) schedule();
    },
    onSidebarChange() {
      if (!disposed) schedule();
    }
  });
  const langObserver = new view.MutationObserver(() => {
    if (!disposed) schedule();
  });
  langObserver.observe(root.documentElement, {
    attributes: true,
    attributeFilter: ["lang", HIDE_ROLE_AVATARS_ATTRIBUTE],
    subtree: false
  });
  const stopClaims = options.claims?.subscribe(schedule);
  const stopOpens = options.groupHandoffs?.subscribeOpens(schedule);
  const stopOrphans = options.groupHandoffs?.subscribeOrphanFormer(schedule);
  const stopFolded = options.groupHandoffs?.subscribeFolded(schedule);
  const stopHandoffs = options.groupHandoffs?.subscribeHandoffs(schedule);
  let stopSession;
  const sessionApi = api.session;
  if (typeof sessionApi?.getActive === "function" && typeof sessionApi.onChange === "function") {
    try {
      activeThreadId = sessionApi.getActive()?.id ?? null;
      stopSession = sessionApi.onChange((active) => {
        const nextId = active?.id ?? null;
        if (disposed || nextId === activeThreadId) return;
        activeThreadId = nextId;
        schedule();
      });
    } catch (error) {
      warn("codexhost did not tell the open Thread", error);
    }
  }
  let stopWatchTree;
  const watchTree = api.threads?.watchTree;
  if (typeof watchTree === "function") {
    try {
      stopWatchTree = watchTree((snapshot) => {
        if (disposed) return;
        treeSnapshot = snapshot;
        schedule();
      });
    } catch (error) {
      warn("codexhost could not watch the Thread tree", error);
    }
  }
  let stopWatchGroups;
  const watchGroups = api.threads?.watchGroups;
  if (typeof watchGroups === "function") {
    try {
      hasWatchGroups = true;
      stopWatchGroups = watchGroups((snapshot) => {
        if (disposed) return;
        groupsSnapshot = snapshot;
        snapshotVersion += 1;
        schedule();
      });
    } catch (error) {
      hasWatchGroups = false;
      warn("codexhost could not watch group chat memberships", error);
    }
  }
  const onNativeAvatarClick = (event) => {
    if (disposed || enabled !== true) return;
    if (closestElement(event.target, MOUNT_SELECTOR)) return;
    const row = closestElement(
      event.target,
      `[role="treeitem"][${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR2})`
    );
    if (!row || !row.closest(SIDEBAR_REGION_SELECTOR)) return;
    const expandButton = nativeExpandButtonOf(row);
    if (!expandButton) return;
    const avatars = avatarsOf(row);
    if (!avatars || !(event.target instanceof view.Node) || !avatars.contains(event.target)) return;
    const clickedButton = closestElement(event.target, "button");
    if (clickedButton && row.contains(clickedButton)) return;
    event.preventDefault();
    event.stopPropagation();
    expandButton.click();
  };
  root.addEventListener("click", onNativeAvatarClick, true);
  const onStorage = (event) => {
    if (disposed) return;
    const key = event.key;
    if (key !== null && key !== GROUP_SEATS_KEY && key !== GROUP_AVATARS_KEY && key !== SEAT_AVATARS_KEY && key !== WEB_PREFERENCES_KEY)
      return;
    let changed = false;
    if ((key === null || key === GROUP_SEATS_KEY) && seatHistory.reload()) {
      seatHistoryVersion += 1;
      changed = true;
    }
    if ((key === null || key === GROUP_AVATARS_KEY) && groupAvatars.reload()) {
      failedRememberedAvatars.clear();
      changed = true;
    }
    if ((key === null || key === SEAT_AVATARS_KEY) && seatAvatars.reload()) changed = true;
    if (key === null || key === WEB_PREFERENCES_KEY) changed = true;
    if (changed) schedule();
  };
  view.addEventListener("storage", onStorage);
  const setEnabled = (next) => {
    if (disposed || next === enabled) return;
    enabled = next;
    schedule();
  };
  let stopSettings;
  if (readsSettings && settings.get && settings.onChange) {
    let saved = false;
    try {
      stopSettings = settings.onChange((values) => {
        saved = true;
        setEnabled(foldGroupMembersOf(values));
      });
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = settings.get;
    new Promise((resolve) => resolve(read.call(settings))).then(
      (values) => {
        if (!saved) setEnabled(foldGroupMembersOf(values));
      },
      (error) => {
        warn("codexhost could not read the extension's settings", error);
        if (enabled === null) setEnabled(true);
      }
    );
  }
  schedule();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopClaims?.();
    stopOpens?.();
    stopOrphans?.();
    stopFolded?.();
    stopHandoffs?.();
    stopSession?.();
    root.removeEventListener("click", onNativeAvatarClick, true);
    view.removeEventListener("storage", onStorage);
    try {
      stopWatchTree?.();
    } catch {
    }
    try {
      stopWatchGroups?.();
    } catch {
    }
    try {
      stopSettings?.();
    } catch {
    }
    sidebarObserver.stop();
    langObserver.disconnect();
    resizeObserver?.disconnect();
    resized.clear();
    if (rafId !== void 0) view.cancelAnimationFrame?.(rafId);
    mirrors.dispose();
    for (const fold of [...folds.values()]) disposeFold(fold);
    for (const seat of [...seats.values()]) disposeSeat(seat);
    for (const footer of [...nativeFooters.values()]) disposeNativeFooter(footer);
    for (const entry of [...nativeSummaries.values()]) disposeNativeSummary(entry);
    for (const mount of statusDots.values()) mount.dispose();
    statusDots.clear();
    for (const entry of raisedSeats.values()) entry.mount.dispose();
    raisedSeats.clear();
    for (const mount of childSummaries.values()) mount.dispose();
    childSummaries.clear();
    failedRememberedAvatars.clear();
    for (const entry of seatBadges.values()) entry.mount.dispose();
    seatBadges.clear();
    if (!api.signal.aborted) for (const element of [...marks.keys()]) setMark(element, null);
    marks.clear();
    options.groupHandoffs?.publishSlots(/* @__PURE__ */ new Map());
    options.groupHandoffs?.publishContext(EMPTY_GROUP_CONTEXT);
  };
  api.track(dispose);
  return dispose;
}

// src/web/role-web.ts
var HIDE_ROLE_AVATARS_SETTING = "hideRoleAvatars";
var HIDE_ROLE_AVATARS_MARK = "hide-role-avatars";
var MOUNT_ATTRIBUTE3 = "data-cx-web-ext-mount";
var MOUNT_SELECTOR3 = `[${MOUNT_ATTRIBUTE3}]`;
var ROLE_AGENT_ATTRIBUTE = "data-cxh-role-agent";
var ICON_PX3 = 14;
function hideRoleAvatarsOf(values) {
  return typeof values === "object" && values !== null && values[HIDE_ROLE_AVATARS_SETTING] === true;
}
function tooltipHarnessName(avatar) {
  const raw = avatar.getAttribute("title") ?? avatar.getAttribute("aria-label") ?? "";
  const sep = raw.lastIndexOf(" \xB7 ");
  if (sep < 0) return null;
  const suffix = raw.slice(sep + 3).trim();
  return suffix ? suffix.toLowerCase() : null;
}
function activateWebRoleRows(api, options = {}) {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const { storage } = api;
  let disposed = false;
  let marked = false;
  let scheduled = false;
  let rafId;
  const harnessByThread = /* @__PURE__ */ new Map();
  const mounted = /* @__PURE__ */ new Map();
  const stops = [];
  const warn = (message, error) => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };
  const disposeEntry = (toggle, entry) => {
    mounted.delete(toggle);
    if (entry.mount) {
      try {
        entry.mount.dispose();
      } catch {
      }
    } else {
      entry.container.remove();
    }
  };
  const clearMounts = () => {
    for (const [toggle, entry] of [...mounted]) disposeEntry(toggle, entry);
  };
  const collectSamples = (scope) => {
    const byId = /* @__PURE__ */ new Map();
    const byName = /* @__PURE__ */ new Map();
    for (const icon of scope.querySelectorAll("[data-harness-id]")) {
      if (icon.closest(MOUNT_SELECTOR3)) continue;
      const id = icon.getAttribute("data-harness-id")?.trim();
      if (!id) continue;
      if (!byId.has(id)) byId.set(id, icon);
      const label = (icon.getAttribute("title") ?? icon.getAttribute("aria-label") ?? "").trim().toLowerCase();
      if (label && !byName.has(label)) byName.set(label, { id, element: icon });
    }
    return { byId, byName };
  };
  const fillIcon = (container, harnessId, sample) => {
    container.setAttribute(ROLE_AGENT_ATTRIBUTE, harnessId);
    if (sample) {
      const clone = sample.cloneNode(true);
      clone.removeAttribute("data-harness-id");
      clone.removeAttribute("role");
      clone.removeAttribute("aria-label");
      clone.removeAttribute("title");
      clone.setAttribute("aria-hidden", "true");
      container.replaceChildren(clone);
      return;
    }
    const described = api.harnesses?.describe(harnessId);
    const span = root.createElement("span");
    span.setAttribute("aria-hidden", "true");
    span.style.display = "inline-flex";
    span.style.width = `${String(ICON_PX3)}px`;
    span.style.height = `${String(ICON_PX3)}px`;
    span.style.flexShrink = "0";
    span.style.color = "inherit";
    const image = root.createElement("img");
    image.src = described?.icon ?? new URL(`harness-icons/${encodeURIComponent(harnessId)}`, root.baseURI).href;
    image.width = ICON_PX3;
    image.height = ICON_PX3;
    image.alt = "";
    image.draggable = false;
    span.append(image);
    container.replaceChildren(span);
  };
  const syncIcons = () => {
    scheduled = false;
    rafId = void 0;
    if (disposed || api.signal.aborted) return;
    if (!marked) {
      clearMounts();
      return;
    }
    const scope = sidebarObserver.current() ?? root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root;
    const { byId, byName } = collectSamples(scope);
    const active = /* @__PURE__ */ new Set();
    for (const toggle of scope.querySelectorAll("[data-thread-icon-toggle]")) {
      const outerMount = toggle.closest(MOUNT_SELECTOR3);
      if (outerMount && outerMount.getAttribute(MOUNT_ATTRIBUTE3) !== api.id) continue;
      const row = toggle.closest(
        '[role="treeitem"]:is([data-row-key], [data-cxh-row-key]):not([data-group-room-id])'
      );
      if (!row || !row.querySelector("[data-role-badge]")) continue;
      const avatar = toggle.querySelector("[data-role-avatar]");
      if (!avatar) continue;
      const threadId = threadIdOfRow(row);
      let harnessId = threadId ? harnessByThread.get(threadId) : void 0;
      if (!harnessId) {
        const name = tooltipHarnessName(avatar);
        if (name) harnessId = byName.get(name)?.id;
      }
      if (!harnessId) continue;
      const sample = byId.get(harnessId);
      const isSampled = sample !== void 0;
      const existing = mounted.get(toggle);
      if (existing && existing.container.parentElement === toggle) {
        active.add(toggle);
        if (existing.harnessId !== harnessId || !existing.sampled && isSampled) {
          fillIcon(existing.container, harnessId, sample);
          existing.harnessId = harnessId;
          existing.sampled = isSampled;
        }
        continue;
      }
      if (existing) disposeEntry(toggle, existing);
      let mount = null;
      let container;
      if (outerMount) {
        container = root.createElement("span");
        toggle.append(container);
      } else {
        try {
          mount = api.dom.mount(toggle, "append") ?? null;
        } catch (error) {
          warn("codexhost could not mount the Role parent agent icon", error);
        }
        container = mount?.container;
      }
      if (!container) continue;
      fillIcon(container, harnessId, sample);
      mounted.set(toggle, { mount, container, harnessId, sampled: isSampled });
      active.add(toggle);
    }
    for (const [toggle, entry] of [...mounted]) {
      if (!active.has(toggle) || !toggle.isConnected) disposeEntry(toggle, entry);
    }
  };
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(syncIcons);
    else queueMicrotask(syncIcons);
  };
  const cancelScheduled = () => {
    if (!scheduled) return;
    scheduled = false;
    if (rafId !== void 0) {
      view.cancelAnimationFrame?.(rafId);
      rafId = void 0;
    }
  };
  const apply = (hide) => {
    if (disposed || api.signal.aborted) return;
    if (hide !== marked) {
      marked = hide;
      if (hide) api.dom.mark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
      else api.dom.unmark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
    }
    if (!hide) {
      sidebarObserver.stop();
      cancelScheduled();
      clearMounts();
    } else {
      sidebarObserver.start();
      schedule();
    }
  };
  const isOwnMutation = (mutation) => {
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
      return true;
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (target?.closest(`[${ROLE_AGENT_ATTRIBUTE}]`)) return true;
    if (mutation.type === "childList" && [...mutation.addedNodes, ...mutation.removedNodes].every(
      (node) => node.nodeType === 1 && (node.matches(MOUNT_SELECTOR3) || node.hasAttribute(ROLE_AGENT_ATTRIBUTE))
    )) {
      return true;
    }
    return false;
  };
  const touchesRoleFallback = (mutation) => {
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (target?.closest("[data-thread-branch], [data-thread-icon-toggle], [data-harness-id]"))
      return true;
    if (mutation.type === "attributes")
      return mutation.attributeName !== "title" && mutation.attributeName !== "data-cx-region";
    return [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) => node.nodeType === 1 && (node.matches(
        "[data-thread-branch], [data-thread-icon-toggle], [data-harness-id], [data-role-avatar], [data-role-badge]"
      ) || node.querySelector(
        "[data-thread-icon-toggle], [data-harness-id], [data-role-avatar]"
      ) !== null)
    );
  };
  const sidebarObserver = createSidebarObserver(root, view, {
    active: false,
    attributeFilter: ["data-role-avatar", "data-role-badge", "data-harness-id", "title"],
    onMutations(mutations, attached) {
      if (disposed || !marked) return;
      if (mutations.some((m) => !isOwnMutation(m) && (attached || touchesRoleFallback(m))))
        schedule();
    },
    onSidebarChange() {
      if (!disposed && marked) schedule();
    }
  });
  if (typeof api.threads?.watchTree === "function") {
    try {
      stops.push(
        api.threads.watchTree((tree) => {
          harnessByThread.clear();
          const nodes = tree?.nodes;
          if (nodes && typeof nodes === "object") {
            for (const [id, info] of Object.entries(nodes)) {
              if (typeof info?.harnessId === "string" && info.harnessId.trim())
                harnessByThread.set(id, info.harnessId.trim());
            }
          }
          if (marked) schedule();
        })
      );
    } catch (error) {
      warn("codexhost could not report the Thread tree for Role icons", error);
    }
  }
  if (typeof storage?.get === "function" && typeof storage.onChange === "function") {
    let saved = false;
    try {
      stops.push(
        storage.onChange((values) => {
          saved = true;
          apply(hideRoleAvatarsOf(values));
        })
      );
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = storage.get;
    new Promise((resolve) => resolve(read.call(storage))).then(
      (values) => {
        if (!saved) apply(hideRoleAvatarsOf(values));
      },
      (error) => {
        warn("codexhost could not read the extension's settings", error);
        if (!saved) apply(false);
      }
    );
  } else {
    apply(false);
  }
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    sidebarObserver.stop();
    cancelScheduled();
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
      }
    }
    clearMounts();
    if (!api.signal.aborted && marked) api.dom.unmark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
    marked = false;
  };
  api.track(dispose);
  return dispose;
}

// src/web/time-web.ts
var TIME_HIDDEN_AT_REST_MARK = "time-hidden-at-rest";
var SAMPLE_SIZE = 6;
var ROW_ACTIONS_SELECTOR2 = "[data-row-actions]";
function plainTimeCells(scope) {
  const cells = [];
  for (const actions of scope.querySelectorAll(`[data-row-key] ${ROW_ACTIONS_SELECTOR2}`)) {
    const row = actions.closest("[data-row-key]");
    if (!row || row.closest(MOUNT_SELECTOR) || !row.hasAttribute("data-thread-depth")) continue;
    const cell = actions.parentElement?.firstElementChild;
    if (!cell || cell === actions || cell.nodeType !== 1) continue;
    if (cell.hasAttribute("data-session-status") || !cell.textContent?.trim()) continue;
    if (row.matches(":hover, :focus-within")) continue;
    cells.push(cell);
    if (cells.length >= SAMPLE_SIZE) break;
  }
  return cells;
}
function collapsedAtRest(scope, view) {
  const cells = plainTimeCells(scope);
  if (cells.length === 0) return null;
  return cells.some((cell) => {
    const style = view.getComputedStyle(cell);
    return Number.parseFloat(style.maxWidth) === 0 || Number(style.opacity) === 0;
  });
}
function activateWebRowTimes(api) {
  const root = document;
  const view = root.defaultView ?? window;
  let disposed = false;
  let marked = false;
  let scheduled = false;
  let rafId;
  const read = () => {
    scheduled = false;
    rafId = void 0;
    if (disposed || api.signal.aborted) return;
    const collapsed = collapsedAtRest(root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root, view);
    if (collapsed === null || collapsed === marked) return;
    marked = collapsed;
    if (marked) api.dom.mark(root.documentElement, TIME_HIDDEN_AT_REST_MARK);
    else api.dom.unmark(root.documentElement, TIME_HIDDEN_AT_REST_MARK);
  };
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function") rafId = view.requestAnimationFrame(read);
    else queueMicrotask(read);
  };
  const isOwnMutation = (mutation) => {
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx")) return true;
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (target?.closest(MOUNT_SELECTOR)) return true;
    return mutation.type === "childList" && [...mutation.addedNodes, ...mutation.removedNodes].every(
      (node) => node.nodeType === 1 && node.matches(MOUNT_SELECTOR)
    );
  };
  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: ["data-row-key", "data-row-actions", "data-session-status", "data-thread-depth"],
    onMutations(mutations) {
      if (mutations.some((mutation) => !isOwnMutation(mutation))) schedule();
    },
    onSidebarChange() {
      schedule();
    }
  });
  schedule();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    sidebarObserver.stop();
    if (rafId !== void 0) view.cancelAnimationFrame?.(rafId);
    if (!api.signal.aborted && marked) api.dom.unmark(root.documentElement, TIME_HIDDEN_AT_REST_MARK);
    marked = false;
  };
  api.track(dispose);
  return dispose;
}

// src/web/index.ts
function activate(api) {
  const claims = createThreadClaims();
  const groupHandoffs = createGroupHandoffBridge();
  const stops = [
    activateWebHandoffs(api, { onClaims: claims.publish, groupHandoffs }),
    activateWebGroups(api, { claims, groupHandoffs }),
    activateWebPath(api),
    activateWebRoleRows(api),
    activateWebRowTimes(api)
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
export {
  activate
};
