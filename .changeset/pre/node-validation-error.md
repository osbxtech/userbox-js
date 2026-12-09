---
"@userbox/node": minor
---

A 422 from the API throws `UserboxValidationError`, a subclass of `UserboxError`, instead of a plain `UserboxError` with `code: "UNKNOWN_ERROR"`. A schema-validation 422 (FastAPI `detail`) gets `code: "VALIDATION_ERROR"` and a message that names each invalid input (`Invalid request: owner.role: Field required`); a rule 422 (`{ code, error, field? }`) keeps the API's code and message. Both list the rejected inputs in `fields` and `issues` (`{ field, message, type? }`, the API's snake_case names). The rejected input values are never copied into the error.
