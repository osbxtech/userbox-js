import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { detectNextProject } from "../src/project.js";
import { providersWrapBody, scaffold, wrapLayout } from "../src/scaffold.js";

const LAYOUT = `import type { Metadata } from "next";
import "./globals.css";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`;

function nextApp(): string {
  const root = mkdtempSync(join(tmpdir(), "ub-cli-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { next: "16.0.0" } }));
  writeFileSync(join(root, "tsconfig.json"), "{}");
  mkdirSync(join(root, "app"));
  writeFileSync(join(root, "app", "layout.tsx"), LAYOUT);
  return root;
}

describe("wrapLayout", () => {
  it("wraps the single-line body content and adds the import after the last import", () => {
    const out = wrapLayout(LAYOUT, "./providers")!;
    expect(out).toContain("<body><Providers>{children}</Providers></body>");
    expect(out).toContain('import "./globals.css";\nimport { Providers } from "./providers";');
  });

  it("wraps the header and footer too, not only {children} (create-next-app shape with a header)", () => {
    const layout = `import type { Metadata } from "next";
import { Geist } from "next/font/google";
import { Header } from "@/components/header";
import "./globals.css";

const geist = Geist({ subsets: ["latin"] });

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={\`\${geist.className} antialiased\`}>
        <Header />
        <main className="container">{children}</main>
        <footer>© Gallery</footer>
      </body>
    </html>
  );
}
`;
    expect(wrapLayout(layout, "./providers")).toBe(`import type { Metadata } from "next";
import { Geist } from "next/font/google";
import { Header } from "@/components/header";
import "./globals.css";
import { Providers } from "./providers";

const geist = Geist({ subsets: ["latin"] });

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={\`\${geist.className} antialiased\`}>
        <Providers>
          <Header />
          <main className="container">{children}</main>
          <footer>© Gallery</footer>
        </Providers>
      </body>
    </html>
  );
}
`);
  });

  it("wraps a fragment inside <body> as a whole", () => {
    const layout = `export default function RootLayout({ children }) {
  return (
    <html>
      <body>
        <>
          <Nav />
          {children}
        </>
      </body>
    </html>
  );
}
`;
    const out = wrapLayout(layout, "./providers")!;
    expect(out).toContain(`      <body>
        <Providers>
          <>
            <Nav />
            {children}
          </>
        </Providers>
      </body>`);
    expect(out.startsWith('import { Providers } from "./providers";\n')).toBe(true);
  });

  it("puts <Providers> outside providers the app already has", () => {
    const layout = `import { ThemeProvider } from "next-themes";
import {
  Header,
  Footer,
} from "@/components";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider attribute="class">
          <Header />
          {children}
          <Footer />
        </ThemeProvider>
      </body>
    </html>
  );
}
`;
    const out = wrapLayout(layout, "./providers")!;
    // The import goes after the whole multi-line import, not inside it.
    expect(out).toContain('} from "@/components";\nimport { Providers } from "./providers";\n');
    expect(out).toContain(`      <body>
        <Providers>
          <ThemeProvider attribute="class">
            <Header />
            {children}
            <Footer />
          </ThemeProvider>
        </Providers>
      </body>`);
    expect(providersWrapBody(out)).toBe(true);
  });

  it("reads past a > inside a body attribute expression", () => {
    const out = wrapLayout('<html><body className={a > b ? "x" : "y"}><Header />{children}</body></html>', "./p")!;
    expect(out).toContain('<body className={a > b ? "x" : "y"}><Providers><Header />{children}</Providers></body>');
  });

  it("leaves unusual or already-wrapped layouts alone", () => {
    // No <body>: the layout renders a custom document component.
    expect(wrapLayout("export default function L({ children }) { return <Document>{children}</Document>; }", "./p")).toBeNull();
    // Two bodies (conditional rendering).
    expect(wrapLayout("ok ? <body>{children}</body> : <body><Login /></body>", "./p")).toBeNull();
    expect(wrapLayout("<html><body></body></html>", "./p")).toBeNull();
    expect(wrapLayout("<body><Header /><Providers>{children}</Providers></body>", "./p")).toBeNull();
  });
});

describe("providersWrapBody", () => {
  it("tells an older layout that wrapped only {children} apart", () => {
    expect(providersWrapBody("<body>\n  <Header />\n  <Providers>{children}</Providers>\n</body>")).toBe(false);
    expect(providersWrapBody("<body>\n  <Providers>\n    <Header />{children}\n  </Providers>\n</body>")).toBe(true);
    expect(providersWrapBody("return children;")).toBeNull();
  });
});

describe("scaffold", () => {
  it("writes the auth glue once and is a no-op on the second run", () => {
    const root = nextApp();
    const project = detectNextProject(root);
    const first = scaffold(project);
    expect(first.written).toHaveLength(4);
    expect(readFileSync(join(root, "app/api/auth/refresh/route.ts"), "utf8")).toContain("createRefreshHandler");
    const second = scaffold(project);
    expect(second.written).toEqual([]);
    expect(second.skipped).toHaveLength(4);
  });

  it("sends the callback page to the page where sign-in started", () => {
    const root = nextApp();
    scaffold(detectNextProject(root));
    const callback = readFileSync(join(root, "app/auth/callback/page.tsx"), "utf8");
    expect(callback).toContain("onSuccess={(_s, { redirectTo }) => router.replace(redirectTo)}");
    expect(callback).not.toContain('router.replace("/")');
  });

  it("prints where to wrap when the layout is too unusual to edit", () => {
    const root = nextApp();
    writeFileSync(join(root, "app", "layout.tsx"), "export default function L({ children }) { return <Document>{children}</Document>; }\n");
    const result = scaffold(detectNextProject(root));
    expect(result.written).not.toContainEqual(expect.stringContaining("layout"));
    expect(result.todo).toEqual([expect.stringContaining("Wrap everything inside <body> in app/layout.tsx with <Providers>")]);
    expect(result.todo[0]).toContain('import { Providers } from "./providers";');
  });

  it("says to move <Providers> up when an older init wrapped only {children}", () => {
    const root = nextApp();
    writeFileSync(
      join(root, "app", "layout.tsx"),
      'import { Providers } from "./providers";\nexport default function L({ children }) {\n  return (<html><body>\n    <Header />\n    <Providers>{children}</Providers>\n  </body></html>);\n}\n',
    );
    const result = scaffold(detectNextProject(root));
    expect(result.skipped).toContain("app/layout.tsx");
    expect(result.todo).toEqual([expect.stringContaining("does not wrap everything inside <body>")]);
  });

  it("refuses a project without next", () => {
    const root = mkdtempSync(join(tmpdir(), "ub-cli-"));
    writeFileSync(join(root, "package.json"), "{}");
    expect(() => detectNextProject(root)).toThrow(/not a Next.js app/);
  });
});
