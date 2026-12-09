# `@userbox/cli`

The Userbox command-line tool, binary `userbox`. It sets up
[Userbox](https://docs.test.userbox.app) in a Next.js App Router app: allowed
redirect domain, API key, `.env.local`, SDKs and the auth files. When the
frontend and the API are separate projects, it sets up each side on its own
(see [Separate frontend and API](#separate-frontend-and-api)). It then keeps
permissions and roles in sync with a `userbox.yaml` in your repository.

Status: alpha, `test` environment only. The unscoped npm name `userbox` belongs
to an unrelated third party; the CLI is only published as `@userbox/cli`.

```bash
npx @userbox/cli login      # a human, once: tenant slug, email, password
npx @userbox/cli init       # in the app root
npx @userbox/cli apply      # sync userbox.yaml
npx @userbox/cli dev seed   # a dev workspace where you are admin
npx @userbox/cli doctor     # check everything
npx @userbox/cli doctor --go-live   # before launch: no dev leftovers in production
```

## For coding agents

Every command takes `--json` and exits non-zero with `{ "ok": false, "error": { "code", "message", "hint" } }`.
Secrets never pass through the model:

- `login` refuses to run without an interactive terminal. If a command fails
  with `NOT_LOGGED_IN`, `SESSION_EXPIRED` or `NEEDS_HUMAN`, ask the human to
  run `npx @userbox/cli login` in their own terminal. `SESSION_EXPIRED` means
  the API rejected the stored login (expired, revoked or already used). Any
  other error while refreshing keeps the API's own code and message: report
  it, a new login will not fix it.
- `login` fails with `INVALID_CREDENTIALS` for an unknown email, a wrong
  password or an unknown tenant slug alike. The error carries `signup_url`
  (also at the top level of the `--json` document): a founder with no account
  creates one there, in a browser. The CLI never creates accounts.
- `init` writes the API key straight to `.env.local` and never prints it. The
  `--json` result lists its scopes in `apiKeyScopes` and the project's side
  (`full`, `frontend` or `backend`) in `side`.
- `init` first checks that the login holds the console permissions the run
  needs (`userbox.console.access`, `userbox.tenant.manage` to add a redirect
  domain, `userbox.api_keys.manage` to create the key). If any is missing it
  fails with `MISSING_PERMISSIONS` before writing anything; the `--json` error
  lists them in `missing_permissions` (at the top level). A tenant owner grants
  them in Console → Users → Edit; you cannot. Any command refused with
  `INSUFFICIENT_PERMISSION` names the permission the same way.
- `apply` without `--yes` only prints the plan when there is no terminal: show
  it to the human, then run `apply --yes`. A plan that removes permissions from
  an existing role fails with `NEEDS_HUMAN` even with `--yes`: the human runs
  `npx @userbox/cli apply` in their own terminal.
- `--env <name>` with an unknown name fails with `UNKNOWN_ENVIRONMENT`; the
  hint and the `--json` error (`environments`, at the top level) list the
  tenant's environments. Without `--env` every command uses the default one.
  `init --env` also adds the redirect domain to that environment and names it
  in `.env.local` (see [Environments](#environments)).
- `doctor --go-live` adds `goLive: { environment, ready }` to the `--json`
  result; its findings are `warn` checks, so the exit code stays 0. Show them
  to the human before launch: removing a redirect domain or archiving a
  workspace is a console action.

## Commands

| Command | What it does |
|---|---|
| `login` | Logs in as a tenant admin (a user with console access). Stores the session in `~/.config/userbox/credentials.json`, mode 600. `--api-url` picks another API. |
| `logout` / `whoami` | Forget / show the login. |
| `init` | Creates the API key in the default environment, or the one named by `--env`. Needs Next.js with `app/` or `src/app/`, or a backend with no frontend framework (see [Separate frontend and API](#separate-frontend-and-api)). Adds the `--origin` host (default `http://localhost:3000`) to the allowed redirect domains of that same environment, and with `--env` writes its slug to `NEXT_PUBLIC_USERBOX_ENVIRONMENT` (always updated, even without `--force`) so `<UserboxProvider environment>` names it on hosted sign-in. Creates an API key (see [The API key's scopes](#the-api-keys-scopes)) unless `.env.local` already has one, merges the five variables into `.env.local` without touching existing values (`--force` replaces them), makes sure `.env.local` is git-ignored, installs `@userbox/react@alpha` and `@userbox/node@alpha` (`--skip-install` skips it), and writes `providers.tsx`, `auth/callback/page.tsx` (which sends the user back to the page where sign-in started) and `api/auth/refresh/route.ts` if they do not exist. It wraps everything inside `<body>` in the root layout with `<Providers>`, so a header or footer next to `{children}` can use the session hooks too. When the layout has no single `<body>…</body>` it leaves the file alone and prints where to put `<Providers>`; when `<Providers>` already wraps only part of `<body>` (an older `init` wrapped just `{children}`), it says to move it up. |
| `apply` | Reads `userbox.yaml`, creates missing permissions, and makes every declared role in the environment's role catalogue (default environment, or `--env`) hold exactly its listed permissions. A declared role that already exists in the console is taken over by the file. Permissions and roles that are not in the file are reported ("exists only in the console (kept)"), never deleted. Removing a permission from a role needs a human at a terminal, even with `--yes`. |
| `dev seed` | Creates (or reuses) the workspace `dev` in the default environment or the one named by `--env`, syncs `userbox.yaml` into the environment's role catalogue and gives you its `admin` role. `--invite email[:role]` invites more users by email (role defaults to `member`). Warns when that environment is a production environment. |
| `doctor` | Checks the project, SDK versions (`@userbox/react` `1.0.0-alpha.7` or newer), auth files, whether `<Providers>` wraps the whole `<body>`, `.env.local`, secrets in `NEXT_PUBLIC_*`, `.gitignore`, the API and JWKS, the API key's tenant and its scopes (one check per scope, naming the `@userbox/node` method it enables: a missing `access:check` fails, a missing `users:read`, `memberships:read` or `workspaces:read` warns), and, when logged in, the redirect domain of the environment the project names (`NEXT_PUBLIC_USERBOX_ENVIRONMENT`, else the default one) and the sign-up mode of the default environment. It warns when `.env.local` names an environment that the Providers file does not pass, and fails when the tenant has no such environment. `--go-live` also checks the production environment: it warns about `localhost` / `127.0.0.1` redirect domains and about the `dev` workspace that `dev seed` creates. Exits 1 when a check fails; warnings do not fail. |

## The API key's scopes

`init` creates the key with:

| Scope | Lets `@userbox/node` call |
|---|---|
| `access:check` | `can()`, `getUserPermissions()` |
| `memberships:read` | `getUserMemberships()` |
| `workspaces:read` | `getWorkspace()` |
| `users:read` | `getUser()`: the user's email and name. The access token only carries the user's id, so this is how a backend learns who signed in. Read-only. |
| `workspaces:write` | `createWorkspace()`. Only with `--workspaces-write`, or a yes to "Will your backend create a workspace per customer?" at a terminal. |

`doctor` checks which of the read scopes the key holds (it cannot test
`workspaces:write` without creating a workspace).

**Scopes are fixed when a key is created**: the API can rename a key, not
change its scopes. A key from an older `init` lacks `users:read`, and
`getUser()` answers 403 with it. Run `npx @userbox/cli init --force` for a new
key with the current scopes, then revoke the old one (`init` offers to at a
terminal), or create a key with the scopes you need in Console → API keys.

## Separate frontend and API

When the Next.js app and the API are separate projects (say, a Next.js site
and a Fastify server), run `init` in each, and each gets only its side:

```bash
# in the API project: the key, USERBOX_TENANT_ID, USERBOX_API_URL, @userbox/node
npx @userbox/cli init --backend-only --env development
# in the Next.js project: the redirect domain, NEXT_PUBLIC_*, APP_ORIGIN, @userbox/react, the auth files
npx @userbox/cli init --frontend-only --env development --origin http://localhost:3000
```

A project whose `package.json` has no frontend framework (no `next`, `react`,
`vue`, `svelte`, `vite`, …) is treated as `--backend-only` without the flag.
Pass the same flag to `doctor` (`doctor --frontend-only`) so it checks only
that side. The backend still writes `.env.local`; load it in your server, for
example with `node --env-file=.env.local`.

## Environments

A new tenant has one environment, production, and it is the default: `init`,
`apply` and `dev seed` use it unless you pass `--env`, so the first run works
with no setup. To keep the API key, roles and dev data out of production,
create a development or staging environment in the console and pass its slug,
name or type:

```bash
npx @userbox/cli init --env development       # API key and localhost in development
npx @userbox/cli apply --env development
npx @userbox/cli dev seed --env development
```

`init --env development` adds `localhost` to **development's** redirect
domains and writes `NEXT_PUBLIC_USERBOX_ENVIRONMENT=development`; the
scaffolded `providers.tsx` passes it as `<UserboxProvider environment>`.
Hosted sign-in then checks the return address against development's list, so
production's list can stay free of `localhost`. Sign-in, users and tokens stay
tenant-wide. A `providers.tsx` written by an older CLI lacks the prop: `init`
and `doctor` say so; add
`environment={process.env.NEXT_PUBLIC_USERBOX_ENVIRONMENT}` by hand. Needs
`@userbox/react` with the `environment` option.

Limits for now:

- Permission keys are unique per tenant, not per environment: `apply --env`
  reuses a permission that already exists in another environment.
- `init --env` reuses an existing `USERBOX_API_KEY` in `.env.local` unless you
  pass `--force`, and warns that it may belong to another environment.
- `init --force` replaces the API key and leaves the replaced one active. At a
  terminal it asks whether to revoke the replaced key. With `--json` or without
  a terminal it never revokes: it warns and reports the key in `replacedApiKey`
  (`id`, `name`, `prefix`, `revoked`). Revoke it in the console once nothing
  uses it.

Before going live, `npx @userbox/cli doctor --go-live` lists what the
default flow left in production: `localhost` redirect domains and the `dev`
workspace. Removing `localhost` from production does not affect a project set
up with `init --env development`; a local app that names no environment uses
the default environment's list and stops signing in once it is gone.

## `userbox.yaml`

```yaml
permissions: [projects.read, projects.create, projects.delete]
roles:
  admin:  [projects.*]
  member: [projects.read, projects.create]
```

Permission keys have 2 to 5 lowercase segments separated by dots. `prefix.*`
expands to every declared permission with that prefix.

Roles live in the environment's role catalogue and every workspace uses them,
so a new workspace needs no `apply`. Role names match the console
case-insensitively. Roles declared here are marked as managed by
`userbox.yaml`; `apply` keeps their platform (internal) permissions as they
are.

## License

Apache-2.0
