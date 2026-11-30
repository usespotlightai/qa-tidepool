---
name: small-pull-requests
description: How the team sizes, names and splits pull requests
---
The team merges small pull requests, one concern each: usually under 150 lines
of change, and only ever a large one for a scaffold or a lockfile.

- Title them `Area: what it does`, as in `API: add GET /healthz with database
  status` or `web: acknowledge and resolve buttons on incident detail`. The
  area is `API`, `api`, `web` or `config`.
- When work is bigger than one such change, split it into numbered parts that
  each stand alone and pass CI, as in `Web 2/4: app shell, service list,
  incident list`. Plan the parts in Spec; do not smuggle part 3 into part 2.
- A change to `spotlight/` configuration goes in a pull request of its own.
- A pull request that adds or changes an endpoint carries its tests.
