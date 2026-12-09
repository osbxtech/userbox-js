import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { NextProject } from "./project.js";

// The auth glue from llms.txt, written only where no file exists yet. Existing
// files are never overwritten; the layout is edited only when the change is
// unambiguous: one <body>...</body>, whose whole content goes inside <Providers>.

export interface ScaffoldResult {
  written: string[];
  skipped: string[];
  /** Things the CLI could not do safely; the human or agent does them. */
  todo: string[];
}

function providers(ts: boolean): string {
  const props = ts ? "{ children }: { children: React.ReactNode }" : "{ children }";
  const bang = ts ? "!" : "";
  return `"use client";
import { UserboxProvider } from "@userbox/react";

export function Providers(${props}) {
  return (
    <UserboxProvider
      tenantSlug={process.env.NEXT_PUBLIC_USERBOX_TENANT_SLUG${bang}}
      baseUrl={process.env.NEXT_PUBLIC_USERBOX_API_URL${bang}}
      environment={process.env.NEXT_PUBLIC_USERBOX_ENVIRONMENT}
      tokenStorage="cookie"
      refreshUrl="/api/auth/refresh"
    >
      {children}
    </UserboxProvider>
  );
}
`;
}

const CALLBACK = `"use client";
import { useRouter } from "next/navigation";
import { UserboxCallback } from "@userbox/react";

export default function Callback() {
  const router = useRouter();
  return <UserboxCallback onSuccess={(_s, { redirectTo }) => router.replace(redirectTo)} onError={(e) => console.error(e.message)} />;
}
`;

const REFRESH = `import { createRefreshHandler } from "@userbox/react/nextjs";

export const { POST } = createRefreshHandler();
`;

function writeIfMissing(root: string, rel: string, content: string, result: ScaffoldResult): void {
  const path = join(root, rel);
  if (existsSync(path)) {
    result.skipped.push(rel);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  result.written.push(rel);
}

/** The `<body ...>` and `</body>` of a layout, when there is exactly one of each. */
interface BodySpan {
  /** Index just past the opening tag's `>`. */
  innerStart: number;
  /** Index of `</body>`. */
  innerEnd: number;
}

function findBody(text: string): BodySpan | null {
  const opens = [...text.matchAll(/<body(?=[\s>/])/g)];
  const closes = [...text.matchAll(/<\/body\s*>/g)];
  if (opens.length !== 1 || closes.length !== 1) return null;
  // Scan to the `>` that ends the opening tag, skipping `{...}` and strings
  // in attributes such as className={`${a} b`}.
  let i = opens[0]!.index! + "<body".length;
  let depth = 0;
  let quote: string | null = null;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) break;
  }
  if (i >= text.length || text[i - 1] === "/") return null;
  const innerStart = i + 1;
  const innerEnd = closes[0]!.index!;
  if (innerEnd < innerStart) return null;
  return { innerStart, innerEnd };
}

/**
 * Whether `<Providers>` in the layout wraps everything inside `<body>`.
 * Null when the layout has no single `<body>` to look at.
 */
export function providersWrapBody(text: string): boolean | null {
  const body = findBody(text);
  if (!body) return null;
  const inner = text.slice(body.innerStart, body.innerEnd).trim();
  return /^<Providers[\s>]/.test(inner) && /<\/Providers>$/.test(inner);
}

function addImport(text: string, importPath: string): string {
  const importLine = `import { Providers } from "${importPath}";`;
  // Whole import statements, multi-line ones included.
  const imports = [...text.matchAll(/^import\b[^;]*?["'][^"'\n]+["'];?[ \t]*(?:\/\/.*)?$/gm)];
  const last = imports.pop();
  if (!last || last.index === undefined) return `${importLine}\n${text}`;
  const at = last.index + last[0].length;
  return `${text.slice(0, at)}\n${importLine}${text.slice(at)}`;
}

/**
 * Wrap everything inside `<body>` in the root layout with `<Providers>`, so
 * a header or footer next to `{children}` can use the session hooks too.
 * Returns the new text, or null when the layout already uses Providers or
 * the edit is not obvious (no single `<body>...</body>`, or an empty body).
 */
export function wrapLayout(text: string, importPath: string): string | null {
  if (/<Providers[\s>]/.test(text)) return null;
  const body = findBody(text);
  if (!body) return null;
  const inner = text.slice(body.innerStart, body.innerEnd);
  if (inner.trim() === "") return null;
  let wrapped: string;
  if (!inner.includes("\n")) {
    wrapped = `<Providers>${inner}</Providers>`;
  } else {
    // Keep the layout's own indentation: the content moves one level in.
    const lead = /^\s*/.exec(inner)![0];
    const trail = /\s*$/.exec(inner)![0];
    const content = inner.slice(lead.length, inner.length - trail.length);
    const indent = lead.slice(lead.lastIndexOf("\n") + 1);
    const step = indent.includes("\t") ? "\t" : "  ";
    const moved = content
      .split("\n")
      .map((line, n) => (n === 0 ? `${indent}${step}${line}` : line.trim() === "" ? line : `${step}${line}`))
      .join("\n");
    wrapped = `\n${indent}<Providers>\n${moved}\n${indent}</Providers>${trail}`;
  }
  return addImport(text.slice(0, body.innerStart) + wrapped + text.slice(body.innerEnd), importPath);
}

/** What to do by hand when the layout is not safe to edit. */
export function wrapLayoutTodo(layoutRel: string): string {
  return [
    `Wrap everything inside <body> in ${layoutRel} with <Providers>, so the header, footer and every page can use the session hooks:`,
    `    import { Providers } from "./providers";`,
    "    ...",
    "    <body>",
    "      <Providers>",
    "        {/* everything that was inside <body>: header, {children}, footer */}",
    "      </Providers>",
    "    </body>",
  ].join("\n");
}

/**
 * Whether the app's Providers file passes the `environment` prop to
 * <UserboxProvider>. `null` when there is no Providers file to look at (the
 * app wires the provider somewhere else), so callers only warn on `false`.
 */
export function providerPassesEnvironment(project: NextProject): boolean | null {
  const { root, appDir } = project;
  const rel = ["tsx", "jsx", "ts", "js"].map((x) => `${appDir}/providers.${x}`).find((p) => existsSync(join(root, p)));
  if (!rel) return null;
  const text = readFileSync(join(root, rel), "utf8");
  if (!/<UserboxProvider[\s>]/.test(text)) return null;
  return /\benvironment=\{/.test(text);
}

export function scaffold(project: NextProject): ScaffoldResult {
  const result: ScaffoldResult = { written: [], skipped: [], todo: [] };
  const { root, appDir, typescript: ts } = project;
  const x = ts ? "tsx" : "jsx";
  const s = ts ? "ts" : "js";

  writeIfMissing(root, `${appDir}/providers.${x}`, providers(ts), result);
  writeIfMissing(root, `${appDir}/auth/callback/page.${x}`, CALLBACK, result);
  writeIfMissing(root, `${appDir}/api/auth/refresh/route.${s}`, REFRESH, result);

  const layoutRel = [`${appDir}/layout.tsx`, `${appDir}/layout.jsx`, `${appDir}/layout.js`].find((p) =>
    existsSync(join(root, p)),
  );
  if (!layoutRel) {
    result.todo.push(wrapLayoutTodo(`your root layout (${appDir}/layout.tsx)`));
    return result;
  }
  const layoutPath = join(root, layoutRel);
  const layout = readFileSync(layoutPath, "utf8");
  if (/<Providers[\s>]/.test(layout)) {
    result.skipped.push(layoutRel);
    // An older init wrapped only {children}: a header next to it has no session.
    if (providersWrapBody(layout) === false) {
      result.todo.push(
        `<Providers> in ${layoutRel} does not wrap everything inside <body>; move it up so the header and footer can use the session hooks too.\n${wrapLayoutTodo(layoutRel)}`,
      );
    }
    return result;
  }
  const next = wrapLayout(layout, "./providers");
  if (next === null) {
    result.todo.push(wrapLayoutTodo(layoutRel));
  } else {
    writeFileSync(layoutPath, next);
    result.written.push(`${layoutRel} (wrapped everything inside <body> with <Providers>)`);
  }
  return result;
}
