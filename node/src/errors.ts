export interface UserboxErrorArgs {
  code: string;
  message: string;
  status: number;
}

/**
 * Base class of every error the SDK throws. The named subclasses below are the
 * shared taxonomy (docs/sdk-author-contract.md), plus `UserboxValidationError`
 * for 422; an error that fits none of them (400, an unexpected response shape)
 * is a plain `UserboxError`.
 */
export class UserboxError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(args: UserboxErrorArgs) {
    super(args.message);
    this.name = new.target.name;
    this.code = args.code;
    this.status = args.status;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 401 or 403: the API key is missing, invalid, or lacks a scope. */
export class UserboxAuthError extends UserboxError {}

/** 404: the resource (or a user or role named in the request) does not exist. */
export class UserboxNotFoundError extends UserboxError {}

export interface UserboxConflictErrorArgs extends UserboxErrorArgs {
  existingWorkspaceId?: string;
}

/** 409: the request conflicts with existing state. */
export class UserboxConflictError extends UserboxError {
  /**
   * `createWorkspace` conflicts (`WS_EXTERNAL_ID_CONFLICT`, `WS_SLUG_CONFLICT`)
   * carry the existing workspace's id, but only when that workspace is in the
   * API key's environment.
   */
  readonly existingWorkspaceId?: string;

  constructor(args: UserboxConflictErrorArgs) {
    super(args);
    if (args.existingWorkspaceId !== undefined) this.existingWorkspaceId = args.existingWorkspaceId;
  }
}

/** One rejected input of a 422 response. */
export interface ValidationIssue {
  /**
   * The input the API rejected, as the API names it (snake_case, e.g.
   * `owner_user_id`; nested inputs joined with dots, e.g. `items.0.key`).
   * Empty when the API did not name one.
   */
  field: string;
  message: string;
  /** The validator's error type (e.g. `missing`, `string_too_long`), when the API sent one. */
  type?: string;
}

export interface UserboxValidationErrorArgs extends UserboxErrorArgs {
  issues: ValidationIssue[];
}

/**
 * 422: the API rejected the request's input. `code` is the API's code
 * (`VALIDATION_ERROR` when the request failed schema validation), `message`
 * names the invalid inputs, and `fields` / `issues` list them.
 *
 * Extends `UserboxError`, so code that catches `UserboxError` keeps working.
 */
export class UserboxValidationError extends UserboxError {
  /** The names of the rejected inputs, without duplicates. */
  readonly fields: string[];
  readonly issues: ValidationIssue[];

  constructor(args: UserboxValidationErrorArgs) {
    super(args);
    this.issues = args.issues;
    this.fields = [...new Set(args.issues.map((i) => i.field).filter((f) => f !== ""))];
  }
}

/** 429. */
export class UserboxRateLimitError extends UserboxError {}

/** 5xx. */
export class UserboxServerError extends UserboxError {}

/** The request never got an HTTP response (`status` is 0). */
export class UserboxNetworkError extends UserboxError {}

/** The SDK is missing a setting such as the API key (`status` is 0). */
export class UserboxConfigError extends UserboxError {}

/** The taxonomy class for an HTTP error response. */
export function errorForStatus(args: UserboxErrorArgs, body?: unknown): UserboxError {
  const { status } = args;
  if (status === 401 || status === 403) return new UserboxAuthError(args);
  if (status === 404) return new UserboxNotFoundError(args);
  if (status === 409) {
    const id = (body as { existing_workspace_id?: unknown } | null | undefined)?.existing_workspace_id;
    return new UserboxConflictError({ ...args, ...(typeof id === "string" ? { existingWorkspaceId: id } : {}) });
  }
  if (status === 422) return validationError(args, body);
  if (status === 429) return new UserboxRateLimitError(args);
  if (status >= 500) return new UserboxServerError(args);
  return new UserboxError(args);
}

// Request locations FastAPI puts first in a validation error's `loc`.
const LOCATIONS: ReadonlySet<string> = new Set(["body", "query", "path", "header", "cookie"]);
const MAX_ISSUES_IN_MESSAGE = 5;

function fieldFromLoc(loc: unknown): string {
  if (!Array.isArray(loc)) return "";
  const parts = loc.filter((p): p is string | number => typeof p === "string" || typeof p === "number");
  if (parts.length > 0 && typeof parts[0] === "string" && LOCATIONS.has(parts[0])) parts.shift();
  return parts.join(".");
}

/**
 * Reads the two 422 bodies the API sends:
 * - `{ code, error, field? }`: a rule of the API (e.g. `INVALID_LOGO_URL`);
 * - `{ detail: [{ loc, msg, type }] }`: schema validation, which has no code.
 * Only `loc`, `msg` and `type` are kept: never the rejected `input`.
 */
function validationError(args: UserboxErrorArgs, body: unknown): UserboxValidationError {
  const b = (typeof body === "object" && body !== null ? body : {}) as {
    field?: unknown;
    detail?: unknown;
  };
  const issues: ValidationIssue[] = [];
  if (Array.isArray(b.detail)) {
    for (const item of b.detail) {
      if (typeof item !== "object" || item === null) continue;
      const d = item as { loc?: unknown; msg?: unknown; type?: unknown };
      issues.push({
        field: fieldFromLoc(d.loc),
        message: typeof d.msg === "string" ? d.msg : "invalid",
        ...(typeof d.type === "string" ? { type: d.type } : {}),
      });
    }
  } else if (typeof b.detail === "string" && args.code === "UNKNOWN_ERROR") {
    // `HTTPException(422, "…")`: a message without a code.
    return new UserboxValidationError({ ...args, code: "VALIDATION_ERROR", message: b.detail, issues });
  }
  if (typeof b.field === "string" && b.field !== "") {
    issues.push({ field: b.field, message: args.message });
  }

  if (args.code !== "UNKNOWN_ERROR") {
    // `{ code, error, field? }`: keep the API's code and message.
    return new UserboxValidationError({ ...args, issues });
  }
  if (issues.length === 0) return new UserboxValidationError({ ...args, code: "VALIDATION_ERROR", issues });
  const listed = issues
    .slice(0, MAX_ISSUES_IN_MESSAGE)
    .map((i) => (i.field ? `${i.field}: ${i.message}` : i.message))
    .join("; ");
  const more = issues.length > MAX_ISSUES_IN_MESSAGE ? ` (and ${issues.length - MAX_ISSUES_IN_MESSAGE} more)` : "";
  return new UserboxValidationError({
    ...args,
    code: "VALIDATION_ERROR",
    message: `Invalid request: ${listed}${more}`,
    issues,
  });
}
