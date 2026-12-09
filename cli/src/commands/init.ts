import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { Session } from "../api.js";
import type { Flags } from "../bin.js";
import { ENV_KEYS, ENVIRONMENT_KEY, mergeEnv, parseEnv } from "../envfile.js";
import { CliError, type Output } from "../output.js";
import {
  API_KEYS_MANAGE,
  CONSOLE_ACCESS,
  GRANT_HINT,
  type MissingPermission,
  permissionPurpose,
  TENANT_MANAGE,
} from "../permissions.js";
import { confirm } from "../prompt.js";
import { detectProjectSide, installCommand, type ProjectSide } from "../project.js";
import { providerPassesEnvironment, scaffold } from "../scaffold.js";
import {
  type ApiKeySummary,
  type AuthSettings,
  createApiKey,
  type Environment,
  ensureRedirectDomain,
  findActiveApiKey,
  getAuthSettings,
  listEnvironments,
  pickEnvironment,
  readOwnPermissions,
  revokeApiKey,
} from "../userbox.js";

/**
 * The scopes of the key init creates. `users:read` is there because a backend
 * only learns the user's id from the access token (`verifyRequest()`), so
 * `getUser()` is how it gets the email and name; it reads profiles, never
 * changes them.
 */
export const KEY_SCOPES = ["access:check", "memberships:read", "workspaces:read", "users:read"];
/** What each scope the CLI hands out lets `@userbox/node` do. */
export const SCOPE_USES: Record<string, string> = {
  "access:check": "can(), getUserPermissions()",
  "memberships:read": "getUserMemberships()",
  "workspaces:read": "getWorkspace()",
  "users:read": "getUser()",
  "workspaces:write": "createWorkspace()",
};
/** Key scopes are fixed at creation: the API can only rename a key. */
export const SCOPES_ARE_FIXED =
  "An API key's scopes cannot be changed after it is created; run `userbox init --force` for a new key (and revoke the old one).";
/** Opt-in: lets the backend call `createWorkspace()` for each new customer. */
export const WORKSPACES_WRITE = "workspaces:write";

/** `--workspaces-write`, or the human's answer at a terminal; never asked of an agent (`--json`, no TTY). */
async function wantsWorkspacesWrite(flags: Flags): Promise<boolean> {
  if (flags.workspacesWrite) return true;
  if (flags.json || !process.stdin.isTTY || !process.stdout.isTTY) return false;
  return confirm("Will your backend create a workspace per customer? (adds the workspaces:write scope to the API key)");
}
const REACT_SDK = "@userbox/react@alpha";
const NODE_SDK = "@userbox/node@alpha";

/** What each side of the integration gets. */
function sideParts(side: ProjectSide): { frontend: boolean; backend: boolean } {
  return { frontend: side !== "backend", backend: side !== "frontend" };
}

function interactive(flags: Flags): boolean {
  return !flags.json && Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/** The active key in `env` that .env.local's USERBOX_API_KEY names; null if none or the lookup fails. */
async function findReplacedKey(session: Session, env: Environment, raw: string, out: Output): Promise<ApiKeySummary | null> {
  try {
    const key = await findActiveApiKey(session, env, raw);
    if (!key) out.step(`The replaced USERBOX_API_KEY is not an active key of ${env.name}; nothing to revoke there.`);
    return key;
  } catch (err) {
    out.warn(`Could not look up the replaced API key (${(err as Error).message}); check API keys in the console.`);
    return null;
  }
}

/**
 * Offer to revoke the key `--force` replaced. Only a human at a terminal can
 * say yes; an agent (`--json`, no TTY) gets a warning and the JSON field,
 * never a silent revoke, because something else may still use the key.
 */
async function settleReplacedKey(
  session: Session,
  env: Environment,
  key: ApiKeySummary,
  flags: Flags,
  out: Output,
): Promise<{ id: string; name: string; prefix: string; revoked: boolean }> {
  const label = `"${key.name}" (${key.prefix}…)`;
  let revoked = false;
  if (interactive(flags) && (await confirm(`Revoke the replaced API key ${label}? Anything still using it stops working.`))) {
    try {
      await revokeApiKey(session, env, key.id);
      revoked = true;
      out.step(`Revoked the replaced API key ${label}`);
    } catch (err) {
      out.warn(`Could not revoke the replaced API key ${label}: ${(err as Error).message}`);
    }
  }
  if (!revoked) {
    out.warn(
      `The replaced API key ${label} is still active. Revoke it in the console (API keys) once nothing uses it.`,
    );
  }
  return { id: key.id, name: key.name, prefix: key.prefix, revoked };
}

interface Preflight {
  /** The environment's auth settings when the preflight already read them. */
  settings?: AuthSettings;
}

/**
 * Before anything is written: check that the login holds every console
 * permission the steps of this run need, and fail listing all the missing
 * ones at once. Best effort: when the user's own permissions cannot be read
 * (that needs `userbox.users.read`), init goes on and a step that is refused
 * names its permission in the error.
 */
async function preflight(
  session: Session,
  env: Environment,
  host: string | null,
  needsKey: boolean,
  out: Output,
): Promise<Preflight> {
  const granted = await readOwnPermissions(session);
  if (!granted) {
    out.step("Could not read your console permissions (that needs userbox.users.read); a refused step will name the one it needs.");
    return {};
  }
  const missing: MissingPermission[] = [];
  const need = (key: string, purpose: string) => {
    if (!granted.has(key)) missing.push({ key, purpose });
  };
  let settings: AuthSettings | undefined;
  if (host !== null) {
    need(CONSOLE_ACCESS, `read the allowed redirect domains of ${env.name}`);
    if (granted.has(CONSOLE_ACCESS)) settings = await getAuthSettings(session, env);
    // Without console access the domains are unknown, so the write may be needed.
    if (!settings || !(settings.allowed_redirect_domains ?? []).includes(host)) {
      need(TENANT_MANAGE, `add ${host} to the allowed redirect domains of ${env.name}`);
    }
  }
  if (needsKey) need(API_KEYS_MANAGE, `create the API key for .env.local in ${env.name}`);
  if (missing.length > 0) {
    const n = missing.length;
    throw new CliError(
      "MISSING_PERMISSIONS",
      [
        `your Userbox login (${session.email}) lacks ${n === 1 ? "a console permission" : `${n} console permissions`} init needs; nothing was changed:`,
        ...missing.map((m) => `  - ${m.key}: to ${m.purpose}`),
      ].join("\n"),
      `For each one, ${GRANT_HINT}, then run init again.`,
      {
        missing_permissions: missing.map((m) => ({
          key: m.key,
          purpose: m.purpose,
          description: permissionPurpose(m.key),
        })),
      },
    );
  }
  return { settings };
}

function ensureGitignored(root: string): boolean {
  const path = join(root, ".gitignore");
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const covered = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => [".env*", ".env.local", ".env*.local", "*.local"].includes(l));
  if (covered) return false;
  writeFileSync(path, `${text}${text && !text.endsWith("\n") ? "\n" : ""}.env.local\n`);
  return true;
}


/** "access:check (can(), getUserPermissions()), ..." */
export function describeScopes(scopes: string[]): string {
  return scopes.map((s) => (SCOPE_USES[s] ? `${s} (${SCOPE_USES[s]})` : s)).join(", ");
}

export async function init(flags: Flags, out: Output): Promise<void> {
  const root = process.cwd();
  const setup = detectProjectSide(root, flags);
  const { side, next: project } = setup;
  const parts = sideParts(side);
  if (side === "backend") {
    out.step(
      setup.detected
        ? "No frontend framework in package.json: setting up the backend side only (API key, @userbox/node). Run `userbox init --frontend-only` in your frontend project."
        : "Backend only: API key and @userbox/node; no React SDK, auth files or redirect domain. Run `userbox init --frontend-only` in your frontend project.",
    );
  } else if (side === "frontend") {
    out.step("Frontend only: React SDK, auth files and redirect domain; no API key. Run `userbox init --backend-only` in your API project.");
  }
  const session = Session.load();
  const origin = flags.origin ?? "http://localhost:3000";
  let host: string | null = null;
  if (parts.frontend) {
    try {
      host = new URL(origin).hostname;
    } catch {
      throw new CliError("INVALID_ORIGIN", `--origin must be a URL such as http://localhost:3000, got "${origin}"`);
    }
  } else if (flags.origin) {
    out.warn("--origin has no effect on a backend-only project: run `userbox init --frontend-only --origin ...` in the frontend project.");
  }

  const environments = await listEnvironments(session);
  const env = pickEnvironment(environments, flags.env);
  // With --env the app names its environment on hosted sign-in
  // (NEXT_PUBLIC_USERBOX_ENVIRONMENT → <UserboxProvider environment>), and
  // hosted sign-in checks redirects against that environment's domains. So
  // the redirect domain goes to the same environment as the key. Without
  // --env, both go to the default environment, as before. A backend has no
  // sign-in, so it never names the environment: its key is the binding.
  const envSlug = flags.env && parts.frontend ? (env.slug ?? null) : null;
  out.step(`Tenant ${session.tenantSlug}, environment ${env.name} (${env.type})`);
  if (env.type === "production" && parts.backend) {
    out.warn(
      flags.env
        ? `The environment "${env.name}" is production; the key created here is a production key.`
        : "The default environment is production; the key created here is a production key. Pass --env <name> to use another environment.",
    );
  }

  // .env.local: reuse an existing key unless --force; never print values.
  const envPath = join(root, ".env.local");
  const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const current = parseEnv(existing);
  const oldRaw = current.get("USERBOX_API_KEY");
  const needsKey = parts.backend && (flags.force || !oldRaw);

  const { settings } = await preflight(session, env, host, needsKey, out);

  if (host !== null) {
    if (await ensureRedirectDomain(session, env, host, settings)) out.step(`Added ${host} to the allowed redirect domains of ${env.name}`);
    else out.step(`${host} is already an allowed redirect domain of ${env.name}`);
    if (flags.env && !envSlug) {
      out.warn(`The API returned no slug for "${env.name}", so .env.local does not name it; hosted sign-in will use the default environment's redirect domains.`);
    }
  }

  const values: Record<string, string> = {};
  if (parts.frontend) {
    values.NEXT_PUBLIC_USERBOX_TENANT_SLUG = session.tenantSlug;
    values.NEXT_PUBLIC_USERBOX_API_URL = session.apiUrl;
    values.APP_ORIGIN = origin;
    if (envSlug) values[ENVIRONMENT_KEY] = envSlug;
  }
  if (parts.backend) {
    values.USERBOX_TENANT_ID = session.tenantId;
    // @userbox/node also reads NEXT_PUBLIC_USERBOX_API_URL, which a full app has.
    if (!parts.frontend) values.USERBOX_API_URL = session.apiUrl;
  }
  const namedEnv = current.get(ENVIRONMENT_KEY);
  if (parts.frontend && !flags.env && namedEnv) {
    out.warn(
      `.env.local names the environment "${namedEnv}" (${ENVIRONMENT_KEY}), but this run used the default environment. Run with --env ${namedEnv}, or remove that line.`,
    );
  }
  let keyCreated = false;
  let keyScopes: string[] | null = null;
  let replaced: ApiKeySummary | null = null;
  if (needsKey) {
    // --force replaces the key in .env.local; find the one it replaces first,
    // so it can be revoked once the new key is written.
    if (oldRaw) replaced = await findReplacedKey(session, env, oldRaw, out);
    const date = new Date().toISOString().slice(0, 10);
    keyScopes = (await wantsWorkspacesWrite(flags)) ? [...KEY_SCOPES, WORKSPACES_WRITE] : KEY_SCOPES;
    values.USERBOX_API_KEY = await createApiKey(session, env, `cli ${hostname()} ${date}`, keyScopes);
    keyCreated = true;
    out.step(`Created an API key with scopes ${describeScopes(keyScopes)}`);
    out.step(SCOPES_ARE_FIXED);
  } else if (parts.backend) {
    out.step("Kept the existing USERBOX_API_KEY; `userbox doctor` shows which scopes it has.");
    if (flags.workspacesWrite) {
      out.warn(".env.local keeps its existing USERBOX_API_KEY, so --workspaces-write had no effect; run with --force for a new key.");
    }
  } else if (flags.workspacesWrite) {
    out.warn("--workspaces-write has no effect on a frontend-only project: no API key is created here. Pass it to `userbox init --backend-only` in the API project.");
  }
  // --force replaces every value this run writes; --env always updates the environment line.
  const force = new Set<string>(flags.force ? [...Object.keys(values), ...(parts.frontend ? [ENVIRONMENT_KEY] : [])] : []);
  if (envSlug) force.add(ENVIRONMENT_KEY);
  const merged = mergeEnv(existing, values, force);
  writeFileSync(envPath, merged.text, { mode: 0o600 });
  out.step(`.env.local: ${merged.added.length} added, ${merged.replaced.length} replaced, ${merged.kept.length} kept`);
  const replacedApiKey = replaced ? await settleReplacedKey(session, env, replaced, flags, out) : null;
  const ignored = ensureGitignored(root);
  if (ignored) out.step("Added .env.local to .gitignore");
  if (parts.backend && flags.env && !keyCreated) {
    out.warn(`.env.local keeps its existing USERBOX_API_KEY, which may belong to another environment; run with --force for a key in "${env.name}".`);
  }
  for (const key of merged.kept) {
    if (current.get(key) !== values[key] && key !== "USERBOX_API_KEY") {
      out.warn(`.env.local keeps a different ${key}; run with --force to replace it.`);
    }
  }

  let installed = false;
  const sdks = [...(parts.frontend ? [REACT_SDK] : []), ...(parts.backend ? [NODE_SDK] : [])];
  if (!flags.skipInstall) {
    const [cmd, args] = installCommand(setup.packageManager, sdks);
    out.step(`Installing the SDK${sdks.length > 1 ? "s" : ""}: ${cmd} ${args.join(" ")}`);
    const res = spawnSync(cmd, args, {
      cwd: root,
      stdio: flags.json ? ["ignore", "ignore", "inherit"] : "inherit",
      shell: process.platform === "win32",
    });
    if (res.status !== 0) {
      throw new CliError("INSTALL_FAILED", `${cmd} exited with ${res.status ?? res.signal}`, `Run \`${cmd} ${args.join(" ")}\` yourself.`);
    }
    installed = true;
  }

  const files = parts.frontend && project ? scaffold(project) : { written: [], skipped: [], todo: [] };
  if (parts.frontend && project && envSlug && providerPassesEnvironment(project) === false) {
    files.todo.push(
      "Your Providers file predates the environment option: add `environment={process.env.NEXT_PUBLIC_USERBOX_ENVIRONMENT}` to <UserboxProvider>, or hosted sign-in keeps using the default environment's redirect domains.",
    );
  }
  const envArg = flags.env ? ` --env ${flags.env}` : "";
  const sideArg = side === "backend" && !setup.detected ? " --backend-only" : side === "frontend" ? " --frontend-only" : "";
  for (const f of files.written) out.step(`Wrote ${f}`);
  for (const t of files.todo) out.warn(t);

  const human = ["", `Userbox is set up in environment ${env.name}. Next:`];
  human.push(
    `  1. Declare permissions and roles in userbox.yaml, then run \`userbox apply${envArg}\`.`,
    `  2. Run \`userbox dev seed${envArg}\` for a workspace where you are admin.`,
  );
  if (side === "backend") {
    human.push(
      `  3. Load .env.local in your server (for example \`node --env-file=.env.local\`), then run \`userbox doctor${sideArg}\`.`,
      "Use verifyRequest() and can() from @userbox/node in your routes, and getUser() for the user's email and name (see https://docs.test.userbox.app/llms.txt).",
    );
  } else if (side === "frontend") {
    human.push(
      `  3. Run \`userbox doctor --frontend-only\`, then \`userbox init --backend-only${envArg}\` in your API project.`,
      "Your API checks the user's access token with verifyRequest() from @userbox/node.",
    );
  } else {
    human.push(
      "  3. Run `userbox doctor`, then start the app and sign in.",
      "Use verifyRequest() and can() from @userbox/node in your API routes, and getUser() for the user's email and name (see https://docs.test.userbox.app/llms.txt).",
    );
  }

  out.done(
    {
      tenant: { id: session.tenantId, slug: session.tenantSlug },
      environment: { id: env.id, name: env.name, slug: env.slug ?? null, type: env.type },
      side,
      redirectDomain: host,
      redirectDomainEnvironment: host !== null ? { id: env.id, name: env.name, type: env.type } : null,
      namedEnvironment: envSlug,
      envFile: { path: ".env.local", added: merged.added, replaced: merged.replaced, kept: merged.kept },
      apiKeyCreated: keyCreated,
      apiKeyScopes: keyScopes,
      replacedApiKey,
      sdksInstalled: installed,
      files,
      next: [`userbox apply${envArg}`, `userbox dev seed${envArg}`, `userbox doctor${sideArg}`],
    },
    human,
  );
}
