import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STILL_SORTABLE } from "../../ui/src/primitives";

// Sortable rows never animate: in Firefox, dnd-kit reading a row's animations
// back could throw and leave a quickly dropped row hovering under a grabbing
// cursor until the page was reloaded.

const uiSource = resolve(dirname(fileURLToPath(import.meta.url)), "../../ui/src");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("still sortable rows", () => {
  it("turns off both the slide aside and the drop animation", () => {
    expect(STILL_SORTABLE.transition).toBeNull();
    const plugins = typeof STILL_SORTABLE.plugins === "function" ? STILL_SORTABLE.plugins([]) : [];
    // The Feedback plugin, configured: the extension does not depend on
    // @dnd-kit/dom itself, so it is told by its options.
    expect(plugins).toContainEqual(
      expect.objectContaining({ plugin: expect.any(Function), options: { dropAnimation: null } }),
    );
  });

  it("is what every sortable list in the popup passes", () => {
    const calls = sourceFiles(uiSource).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return [...text.matchAll(/useSortable\(\{([^)]*)\}\)/g)].map((match) => ({
        file: file.slice(uiSource.length + 1),
        input: match[1]!,
      }));
    });
    expect(calls.length).toBeGreaterThanOrEqual(4);
    const animated = calls.filter(({ input }) => !input.includes("...STILL_SORTABLE"));
    expect(animated).toEqual([]);
  });
});
