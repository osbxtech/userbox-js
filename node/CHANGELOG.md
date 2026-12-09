# Changelog

All notable changes to `@userbox/node` are documented in this file.

## [1.0.0-alpha.3] — 2026-12-09

### Added
- `UserboxValidationError` (422), a subclass of `UserboxError`, with `fields`
  (the rejected inputs) and `issues` (`{ field, message, type? }`). Field names
  are the API's (snake_case, nested inputs joined with dots, e.g.
  `owner.role`). The rejected input values are never copied into the error.

### Changed
- A 422 used to throw a plain `UserboxError` with `code: "UNKNOWN_ERROR"` when
  the API's body had no `code` (schema validation, e.g. a wrong
  `createWorkspace()` argument). It now throws `UserboxValidationError` with
  `code: "VALIDATION_ERROR"` and a message that names each invalid input
  (`Invalid request: owner.role: Field required`). A 422 that carries
  `{ code, error, field? }` keeps the API's code and message and lists `field`.
  `instanceof UserboxError` still matches; code that compared `code` with
  `"UNKNOWN_ERROR"` for a 422 needs to check `VALIDATION_ERROR` instead.

## [1.0.0-alpha.2] — 2026-11-06

### Added
- `createWorkspace({ name, externalId?, slug?, ownerUserId, ownerRole })`:
  creates a customer's workspace and its first member in one call
  (`POST /v1/workspaces`, scope `workspaces:write`) and returns
  `{ id, slug, externalId, created }`. An identical retry (same `externalId`,
  owner and role) returns the existing workspace with `created: false`.
- The shared error taxonomy, all subclasses of `UserboxError`:
  `UserboxAuthError` (401, 403), `UserboxNotFoundError` (404),
  `UserboxConflictError` (409, with `existingWorkspaceId` when the existing
  workspace is in the key's environment), `UserboxRateLimitError` (429),
  `UserboxServerError` (5xx), `UserboxNetworkError` and `UserboxConfigError`.

### Changed
- `err.name` is the subclass name (for example `UserboxAuthError`).
  `instanceof UserboxError` keeps matching every SDK error.

## [1.0.0-alpha.1] — 2026-11-04

### Added
- `verifyRequest(req, options?)` and `verifyAccessToken(token, options?)`:
  verify a Userbox access token from `Authorization: Bearer` (a `Request` or a
  `Headers` object). RS256 only, fixed in code; signature checked against
  `{apiUrl}/.well-known/jwks.json` with the Web Crypto API (no new
  dependency); `exp`/`nbf` with 5 s tolerance; `sub` and `tid` required and
  `tid` equal to the configured tenant. Returns `{ userId, tenantId, expiresAt }`
  or `null`, never throws. The key set is cached for 10 minutes and refetched
  at most every 30 seconds for an unknown `kid`.
- `can({ userId, workspaceId, permission }, options?)`: a deny-on-error
  permission check. Any error (configuration, 4xx, 5xx, network, unexpected
  response) returns `false` and is reported through `onError`, or a
  `console.warn` line with the code and status. Never throws.
- `new UserboxClient()` reads missing fields from `USERBOX_API_KEY`,
  `USERBOX_TENANT_ID` and `USERBOX_API_URL` / `NEXT_PUBLIC_USERBOX_API_URL`,
  and throws `UserboxError` `CONFIG_ERROR` when the key or tenant id is missing.

## [1.0.0-alpha.0] — 2026-10-28

First alpha. Renamed from the unpublished `@userbox/sdk`; the API is unchanged.

### Fixed
- `getUserMemberships()` reads the page size from `page_size`, the field
  `GET /v1/memberships` returns. It used to require `per_page` and failed with
  `UNKNOWN_ERROR` on every real response. The returned `MembershipPage` still
  exposes it as `per_page`.
