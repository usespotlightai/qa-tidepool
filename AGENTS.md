# Agent notes

## Adding a route or middleware in `api/`

`api/test/route-order.test.ts` compares `app.routes` with `api/test/fixtures/route-order.json`.
Anything that registers a route, including a per-route `app.get`/`app.post` handler or a
`.use()` middleware (for example a `Cache-Control` or content-type check), adds entries to that
list and fails the test until the fixture matches.

When you add or move a route or middleware:

1. Run `npm test -w api -- route-order` before the full suite.
2. Update `api/test/fixtures/route-order.json` to the new list, in registration order. Add
   only the entries your change registers, in the place it registers them. Do not regenerate
   the file wholesale, because an unexpected reorder is what the test exists to catch.
3. Commit the fixture in the same change as the route.
