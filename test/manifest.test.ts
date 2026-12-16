/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { desktopExtensionSettingFieldSchema } from "@codexhost/shared-contracts";

/**
 * Field length limits enforced by codexhost v0.48.0:
 * - `packages/shared-contracts/src/desktop-extensions.ts` (`desktopExtensionManifestSchema`,
 *   `desktopExtensionCatalogEntrySchema`)
 * - `packages/shared-contracts/src/host-extensions.ts` (`hostExtensionManifestV2Schema`)
 *
 * Limits are measured by JS `string.length` (UTF-16 code units), matching Zod's `.max(...)`.
 */
const LIMITS = {
  name: 128,
  version: 128,
  author: 128,
  description: 4096,
  details: 16384,
} as const;

interface Manifest {
  manifestVersion?: unknown;
  id?: unknown;
  name?: unknown;
  version?: unknown;
  author?: unknown;
  description?: unknown;
  details?: unknown;
  settingsSchema?: unknown;
}

function readManifest(): Manifest {
  return JSON.parse(
    readFileSync(new URL("../manifest.json", import.meta.url), "utf8"),
  ) as Manifest;
}

function assertBoundedString(value: unknown, field: string, max: number): void {
  expect(typeof value, `${field} must be a string`).toBe("string");
  const text = value as string;
  expect(text.trim().length, `${field} must not be empty`).toBeGreaterThan(0);
  expect(
    text.length,
    `${field} length (${String(text.length)}) exceeds codexhost limit ${String(max)}`,
  ).toBeLessThanOrEqual(max);
}

function assertLocalizedField(
  value: unknown,
  field: string,
  max: number,
  allowPlainString = false,
): void {
  if (allowPlainString && typeof value === "string") {
    assertBoundedString(value, field, max);
    return;
  }
  expect(
    typeof value === "object" && value !== null && !Array.isArray(value),
    `${field} must be a localized string map`,
  ).toBe(true);
  const entries = Object.entries(value as Record<string, unknown>);
  expect(entries.length, `${field} must list at least one locale`).toBeGreaterThan(0);
  for (const [locale, text] of entries) {
    assertBoundedString(text, `${field}.${locale}`, max);
  }
}

describe("manifest.json codexhost schema limits", () => {
  it("keeps name, version, author, description and details within codexhost v0.48.0 limits", () => {
    const manifest = readManifest();
    assertLocalizedField(manifest.name, "name", LIMITS.name, true);
    assertBoundedString(manifest.version, "version", LIMITS.version);
    assertBoundedString(manifest.author, "author", LIMITS.author);
    assertLocalizedField(manifest.description, "description", LIMITS.description);
    assertLocalizedField(manifest.details, "details", LIMITS.details);
  });

  it("declares valid settingsSchema entries", () => {
    const manifest = readManifest();
    expect(Array.isArray(manifest.settingsSchema)).toBe(true);
    for (const field of manifest.settingsSchema as unknown[]) {
      expect(() => desktopExtensionSettingFieldSchema.parse(field)).not.toThrow();
    }
  });
});
