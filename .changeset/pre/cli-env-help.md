---
"@userbox/cli": patch
---

`--help` no longer says that `--env` leaves the redirect domain on the default environment: since `0.1.0-alpha.5`, `init --env` adds it to the chosen environment and writes its slug to `NEXT_PUBLIC_USERBOX_ENVIRONMENT`.
