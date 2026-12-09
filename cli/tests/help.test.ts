import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The help text is a template literal in bin.ts, which runs main() on import,
// so read it from the source.
const source = readFileSync(path.resolve(__dirname, "../src/bin.ts"), "utf8");
const help = source.slice(source.indexOf("const HELP = `"), source.indexOf("`;", source.indexOf("const HELP = `")));

describe("--help", () => {
  it("says --env sends the redirect domain to the chosen environment (since 0.1.0-alpha.5)", () => {
    const flat = help.replace(/\s+/g, " ");
    expect(flat).not.toContain("always goes to the default environment");
    expect(flat).toContain("init adds the redirect domain to that environment too");
    expect(flat).toContain("NEXT_PUBLIC_USERBOX_ENVIRONMENT");
  });
});
