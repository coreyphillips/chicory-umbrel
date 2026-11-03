# Contributing

Use plain punctuation in repository text, commit messages and branch names.
Do not add em dash characters or attribution trailers. Branch names describe
the change and do not include tool or assistant names.

Keep the native design and payment safety rules in `web/chicory/REDESIGN.md`.
Browser platform changes belong in `web/platform/` where possible. Record
upstream source revisions when importing UI or backend changes.

Before committing, run `npm run check` and `npm --prefix server test`.
Exercise changed payment flows with regtest or the explicit demo. Never use
real recovery phrases or production wallet data as fixtures, screenshots or
logs. Keep runtime data and local environment files out of version control.

Do not advertise an installable community-store release until its image exists
and its multi-architecture digest has been verified.
