import { misconfigured, type UserboxError } from "./errors";

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const MAX_RETURN_TO_LENGTH = 2048;
// Environment slug, as the Userbox console and `@userbox/cli --env` show it.
const ENVIRONMENT_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;

/**
 * Optional `environment`: the slug of the tenant environment this app runs
 * against (e.g. `development`). Hosted sign-in then checks `returnTo` against
 * that environment's allowed redirect domains instead of the default
 * environment's. Public, not a secret.
 */
export function assertValidEnvironment(environment: string | undefined): void {
  if (environment === undefined) return;
  if (typeof environment !== "string" || !ENVIRONMENT_REGEX.test(environment)) {
    throw misconfiguredField(
      "environment",
      "environment must be an environment slug matching /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/",
    );
  }
}

export function isValidSlug(slug: string): boolean {
  return SLUG_REGEX.test(slug);
}

export function assertValidSlug(slug: string): void {
  if (typeof slug !== "string" || slug.length === 0) {
    throw misconfiguredField("tenantSlug", "tenantSlug is required");
  }
  if (!SLUG_REGEX.test(slug)) {
    throw misconfiguredField(
      "tenantSlug",
      "tenantSlug must match /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/",
    );
  }
}

export type AuthSurfaceUrlInput = {
  tenantSlug: string;
  /**
   * Userbox API base URL — e.g. `https://api.example.com` or
   * `http://api.example.localhost`. The auth-surface origin is derived
   * from this by replacing the leading DNS label with `{slug}.auth`:
   *   `https://api.example.com` → `https://{slug}.auth.example.com`
   *   `http://api.example.localhost` → `http://{slug}.auth.example.localhost`
   * This convention is intentional and hardcoded — tenant code never needs
   * to configure the auth URL separately.
   */
  baseUrl: string;
  /**
   * Optional override for the auth-surface origin. Use ONLY for
   * self-hosted Userbox deployments whose hostnames don't follow the
   * standard `api.{userbox-domain}` ↔ `{slug}.auth.{userbox-domain}`
   * convention. Managed (SaaS) deployments should leave this unset.
   */
  baseAuthUrl?: string;
  path: "/login" | "/signup";
  /** Environment slug; omitted from the URL when undefined. */
  environment?: string;
  returnTo: string;
  state: string;
  flowId: string;
};

/**
 * Derive the auth surface origin from a Userbox API base URL by replacing
 * the leading DNS label with `{slug}.auth`.
 *
 * Examples:
 *   api.example.com + acme → acme.auth.example.com
 *   api.example.localhost + acme → acme.auth.example.localhost
 *   api.example.com:8443 + acme → acme.auth.example.com:8443
 */
export function deriveAuthOrigin(baseUrl: string, tenantSlug: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw misconfiguredField("baseUrl", "baseUrl must be a valid absolute URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw misconfiguredField("baseUrl", "baseUrl must be http(s)");
  }
  const host = url.hostname;
  const dotIdx = host.indexOf(".");
  if (dotIdx === -1) {
    throw misconfiguredField(
      "baseUrl",
      "baseUrl host must have at least two DNS labels (e.g. api.example.localhost)",
    );
  }
  const parent = host.substring(dotIdx + 1);
  const port = url.port ? `:${url.port}` : "";
  return `${url.protocol}//${tenantSlug}.auth.${parent}${port}`;
}

export function buildAuthSurfaceUrl(input: AuthSurfaceUrlInput): string {
  assertValidSlug(input.tenantSlug);
  assertValidReturnTo(input.returnTo);
  assertValidEnvironment(input.environment);
  const origin = input.baseAuthUrl ?? deriveAuthOrigin(input.baseUrl, input.tenantSlug);
  const trimmed = origin.replace(/\/+$/, "");
  const u = new URL(trimmed + input.path);
  u.searchParams.set("return_to", input.returnTo);
  u.searchParams.set("state", input.state);
  u.searchParams.set("flow_id", input.flowId);
  if (input.environment !== undefined) {
    u.searchParams.set("environment", input.environment);
  }
  return u.toString();
}

export function assertValidReturnTo(returnTo: string, currentOrigin?: string): void {
  if (typeof returnTo !== "string" || returnTo.length === 0) {
    throw misconfiguredField("callbackUrl", "returnTo is required");
  }
  if (returnTo.length > MAX_RETURN_TO_LENGTH) {
    throw misconfiguredField(
      "callbackUrl",
      `returnTo exceeds maximum length (${MAX_RETURN_TO_LENGTH})`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(returnTo);
  } catch {
    throw misconfiguredField("callbackUrl", "returnTo must be an absolute URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw misconfiguredField("callbackUrl", "returnTo must be http(s)");
  }
  const origin = currentOrigin ?? safeWindowOrigin();
  if (origin && parsed.origin !== origin) {
    throw misconfiguredField(
      "callbackUrl",
      "returnTo must be same-origin with the calling app",
    );
  }
}

function safeWindowOrigin(): string | null {
  if (typeof window === "undefined") return null;
  if (typeof window.location?.origin !== "string") return null;
  return window.location.origin;
}

function misconfiguredField(
  field: Parameters<typeof misconfigured>[0],
  message: string,
): UserboxError {
  return misconfigured(field, message);
}

// Control characters and backslashes: browsers strip or rewrite them, which
// can turn a path into another origin (`/\evil.example`).
const UNSAFE_PATH_CHARS = /[\u0000-\u001f\u007f\\]/;

/**
 * The same-origin path to return to after sign-in, or `null` when `value` is
 * not one. Accepts only a relative path that starts with a single `/`
 * (`/cart?step=2#items`): never an absolute URL, a protocol-relative `//host`,
 * a backslash or a control character, so it cannot redirect off the app.
 */
export function toSafeRedirectPath(value: unknown, origin: string): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RETURN_TO_LENGTH) {
    return null;
  }
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (UNSAFE_PATH_CHARS.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value, origin);
  } catch {
    return null;
  }
  if (parsed.origin !== origin) return null;
  return parsed.pathname + parsed.search + parsed.hash;
}

/** Validates an explicit `redirectTo` sign-in option; throws `misconfigured`. */
export function assertValidRedirectTo(value: string, origin: string): string {
  const safe = toSafeRedirectPath(value, origin);
  if (safe === null) {
    throw misconfiguredField(
      "redirectTo",
      "redirectTo must be a path on this app that starts with a single '/' (e.g. /cart)",
    );
  }
  return safe;
}
