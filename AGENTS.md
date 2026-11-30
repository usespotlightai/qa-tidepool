# Agent instructions

Before you hand over any change, run the check from the repository root:

    npm run typecheck && npm test

It must exit 0. If it fails, fix what it reports and run it again; do not hand
over work that fails it. The check covers every npm workspace (api, web, cli,
ingest), so run it even when you only touched one of them, or when you only
changed non-TypeScript files such as Dockerfiles, migrations, the probe or CI.
There is no linter.

If a test fails on code you did not touch, run it twice. If it passes and fails
on the same code, say so in your hand-over and name the test.
