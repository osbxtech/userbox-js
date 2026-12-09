import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "./output.js";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export interface NextProject {
  root: string;
  /** "app" or "src/app". */
  appDir: string;
  packageManager: PackageManager;
  nextVersion: string | null;
  typescript: boolean;
}

export function detectPackageManager(root: string): PackageManager {
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lockb")) || existsSync(join(root, "bun.lock"))) return "bun";
  return "npm";
}

export function detectNextProject(root: string): NextProject {
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) {
    throw new CliError("NOT_A_PROJECT", `no package.json in ${root}`, "Run this in the root of your Next.js app.");
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (!deps.next) {
    throw new CliError(
      "UNSUPPORTED_FRAMEWORK",
      "this is not a Next.js app (no `next` dependency)",
      "`userbox init` sets up a Next.js App Router frontend, or a backend with no frontend framework (pass --backend-only for a backend that has one); see https://docs.test.userbox.app/llms.txt for other stacks.",
    );
  }
  const appDir = existsSync(join(root, "src", "app")) ? "src/app" : existsSync(join(root, "app")) ? "app" : null;
  if (!appDir) {
    throw new CliError(
      "UNSUPPORTED_FRAMEWORK",
      "no `app/` or `src/app/` directory: only the App Router is supported",
    );
  }
  return {
    root,
    appDir,
    packageManager: detectPackageManager(root),
    nextVersion: deps.next ?? null,
    typescript: existsSync(join(root, "tsconfig.json")),
  };
}

/**
 * Which side of the integration this project is:
 * - `full`: a Next.js app that signs users in and also calls Userbox from its
 *   own server (route handlers, server components). The default.
 * - `frontend`: a Next.js app whose API lives in another project
 *   (`--frontend-only`). No API key, no `@userbox/node`.
 * - `backend`: a server with no frontend framework, such as Fastify or Express
 *   (`--backend-only`, or detected). Only the API key and `@userbox/node`.
 */
export type ProjectSide = "full" | "frontend" | "backend";

export interface ProjectSetup {
  side: ProjectSide;
  /** Set for `full` and `frontend`; a backend may still be a Next.js app. */
  next: NextProject | null;
  packageManager: PackageManager;
  /** True when the side came from package.json rather than a flag. */
  detected: boolean;
}

/** Dependencies that mean "this project renders a UI": not a backend-only project. */
const FRONTEND_DEPS = [
  "next",
  "react",
  "react-dom",
  "vue",
  "nuxt",
  "svelte",
  "@sveltejs/kit",
  "@angular/core",
  "solid-js",
  "astro",
  "@remix-run/react",
  "vite",
];

function readDeps(root: string): Record<string, string> {
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) {
    throw new CliError("NOT_A_PROJECT", `no package.json in ${root}`, "Run this in the root of your app.");
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return { ...pkg.dependencies, ...pkg.devDependencies };
}

/**
 * The project's side, from `--backend-only` / `--frontend-only`, else from
 * package.json: a Next.js app is `full`; a project with no frontend framework
 * at all is `backend`; anything else (a Vite SPA, Vue, ...) is unsupported.
 */
export function detectProjectSide(root: string, opts: { backendOnly?: boolean; frontendOnly?: boolean }): ProjectSetup {
  if (opts.backendOnly && opts.frontendOnly) {
    throw new CliError("INVALID_FLAGS", "--backend-only and --frontend-only exclude each other", "Pass the one that describes this project.");
  }
  const deps = readDeps(root);
  const packageManager = detectPackageManager(root);
  if (opts.backendOnly) {
    return { side: "backend", next: deps.next ? detectNextProject(root) : null, packageManager, detected: false };
  }
  if (opts.frontendOnly) return { side: "frontend", next: detectNextProject(root), packageManager, detected: false };
  if (deps.next) return { side: "full", next: detectNextProject(root), packageManager, detected: true };
  const ui = FRONTEND_DEPS.filter((d) => deps[d]);
  if (ui.length === 0) return { side: "backend", next: null, packageManager, detected: true };
  // Not Next.js, but a UI framework: the same error as before.
  detectNextProject(root);
  throw new Error("unreachable");
}

export function installCommand(pm: PackageManager, packages: string[]): [string, string[]] {
  switch (pm) {
    case "pnpm":
      return ["pnpm", ["add", ...packages]];
    case "yarn":
      return ["yarn", ["add", ...packages]];
    case "bun":
      return ["bun", ["add", ...packages]];
    default:
      return ["npm", ["install", ...packages]];
  }
}
