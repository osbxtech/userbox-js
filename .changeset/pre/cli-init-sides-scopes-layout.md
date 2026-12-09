---
"@userbox/cli": minor
---

`init` adds `users:read` to the API key it creates, so `getUser()` from `@userbox/node` works without a second key; the run lists each scope with the SDK method it enables and says that scopes are fixed once a key exists (`init --force` for a new key). `doctor` checks each read scope of the key: a missing `access:check` fails, a missing `users:read`, `memberships:read` or `workspaces:read` warns and names the method that answers 403. `init` wraps everything inside `<body>` in the root layout with `<Providers>`, not just `{children}`, so a header or footer can use the session hooks; it leaves an unusual layout alone and prints where to wrap, and says to move `<Providers>` up when an older run wrapped only `{children}`. New `--backend-only` and `--frontend-only` (for `init` and `doctor`) set up one side of an app whose frontend and API are separate projects; a project with no frontend framework is treated as backend-only.
