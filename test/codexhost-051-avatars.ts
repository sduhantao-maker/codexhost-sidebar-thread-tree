// codexhost 0.51's group avatar as the page shows it, for the tests of group-avatars.ts and
// group-web.ts. It follows GroupAvatarStack.tsx and MemberAvatar/RoleAvatar at tag v0.51.0: the
// attributes and the nesting are codexhost's, the class names stand in for its CSS module's. It
// stands apart from the tests so that importing it registers none.

/** One member's avatar: a Role portrait, or the chip of its Harness icon (an image or a vector). */
export interface Tile {
  kind: "role" | "harness";
  src?: string;
  accent?: string;
  vector?: { viewBox: string; paths: readonly string[] };
}

export const ALPHA: Tile = { kind: "role", src: "role-avatars/builtin/alpha-otter.webp?v=2", accent: "#8e8a84" };
export const BETA: Tile = { kind: "role", src: "role-avatars/builtin/beta-otter.webp?v=2", accent: "#8a9aae" };
export const GAMMA: Tile = { kind: "role", src: "role-avatars/builtin/gamma-otter.webp?v=2", accent: "#b48a8a" };
export const CHIP: Tile = { kind: "harness", src: "harness-icons/codex.svg", accent: "#7d95b5" };
export const GLYPH: Tile = {
  kind: "harness",
  accent: "#7d95b5",
  vector: { viewBox: "0 0 16 16", paths: ["M3 3h10v10H3z"] },
};
export const PRESET_SRC = "group-avatars/builtin/otter-core-dev.webp?v=1";

/** MemberAvatar: RoleAvatar (a squircle with a hairline ring), or the Harness icon in a chip. */
function memberAvatar(tile: Tile, px: number): string {
  if (tile.kind === "role") {
    const ring = tile.accent ? `; --role-avatar-ring: ${tile.accent}` : "";
    return `<span class="avatar squircle" style="width: ${String(px)}px; height: ${String(px)}px${ring}" aria-hidden="true" data-role-avatar=""><img src="${tile.src ?? ""}" alt="" width="${String(px)}" height="${String(px)}" draggable="false" loading="lazy" decoding="async"></span>`;
  }
  const icon = px < 14 ? Math.max(6, Math.min(px - 2, Math.round(px * 0.68))) : Math.max(10, Math.round(px * 0.62));
  const accent = tile.accent ? `; --group-accent: ${tile.accent}` : "";
  const glyph = tile.vector
    ? `<svg viewBox="${tile.vector.viewBox}" width="${String(icon)}" height="${String(icon)}" aria-hidden="true">${tile.vector.paths.map((d) => `<path d="${d}"></path>`).join("")}</svg>`
    : `<img src="${tile.src ?? ""}" width="${String(icon)}" height="${String(icon)}" alt="" aria-hidden="true" draggable="false" data-native-codex-icon="" style="flex: none; display: block;">`;
  return `<span class="harnessAvatar harnessSquircle" style="width: ${String(px)}px; height: ${String(px)}px${accent}" aria-hidden="true">${glyph}</span>`;
}

/** The overlapping stack of the first three members, every codexhost before 0.51 and `stack` in 0.51. */
export function stackAvatar(tiles: readonly Tile[], options: { marked?: boolean } = {}): string {
  const shown = tiles.slice(0, 3);
  const items = shown
    .map((tile, index) => {
      const accent = tile.accent ? `; --group-accent: ${tile.accent}` : "";
      return `<span class="item" style="z-index: ${String(shown.length - index)}${accent}">${memberAvatar(tile, 18)}</span>`;
    })
    .join("");
  return `<span class="stack xs"${options.marked === false ? "" : ' data-group-avatar-mode="stack"'} aria-hidden="true">${items}</span>`;
}

/** partitionGroupMosaicRows: 1 or 2 in a row, 3 as 1 over 2, 4 as 2 over 2; no more than 4 show. */
export function mosaicRows<T>(tiles: readonly T[]): T[][] {
  const shown = tiles.slice(0, 4);
  if (shown.length <= 2) return shown.length === 0 ? [] : [shown];
  if (shown.length === 3) return [[shown[0] as T], [shown[1] as T, shown[2] as T]];
  return [
    [shown[0] as T, shown[1] as T],
    [shown[2] as T, shown[3] as T],
  ];
}

/** The mosaic, the look of 0.51's default: a 22px square of up to four tiles. */
export function mosaicAvatar(tiles: readonly Tile[]): string {
  const count = Math.min(tiles.length, 4);
  const px = count === 1 ? 18 : 9;
  const rows = mosaicRows(tiles)
    .map(
      (row) =>
        `<span class="mosaicRow">${row.map((tile) => `<span class="mosaicTile">${memberAvatar(tile, px)}</span>`).join("")}</span>`,
    )
    .join("");
  return `<span class="mosaic xs" style="--group-mosaic-gap: 1px" data-group-avatar-mode="mosaic" data-group-mosaic-count="${String(count)}" aria-hidden="true">${rows}</span>`;
}

/** A built-in preset: one picture in a 22px box. */
export function presetAvatar(src: string = PRESET_SRC, id = "builtin:otter-core-dev"): string {
  return `<span class="preset xs" data-group-avatar-mode="preset" data-group-avatar-id="${id}" aria-hidden="true"><img src="${src}" alt="" width="22" height="22" class="presetImage" draggable="false" loading="lazy" decoding="async"></span>`;
}
