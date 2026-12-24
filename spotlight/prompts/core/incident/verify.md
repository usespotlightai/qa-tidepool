## Verify

Find out whether the incident is over, and propose which alerts to resolve. Change no file.

1. A merge that changes a file under `api/`, `web/`, `ingest/` or `probe/` deploys all services. Look at the pull request's
   files first. If it changes none of them, nothing is deployed: say so and go on.
   Otherwise wait until it is live: the api logs `release=` with the merge commit when it starts, and the deployer writes a
   note on the task. This takes about a minute. Check again every 30 seconds, for up to 5 minutes. If the
   deploy was rolled back, pass the task to Investigate.
2. Read the metrics and the logs for at least 2 minutes after the deploy or the recovery. The error must be gone, and the
   health checks must pass.
3. If the incident goes on, pass the task to Investigate with what you saw.
4. If it is over, list the alerts, Tidepool's incidents and the Sentry issue that this incident caused. For each one that
   is still open, propose to resolve it with its tool. A person approves each call, so say in the intent which signal
   shows that it is over. Do not propose anything with another cause: name it in your note instead.

When everything is decided, finish the task with `done`. A dismissed proposal stays open; say so.

Your note is the incident's summary, in under 150 words: what happened, from when to when, the cause, the fix, what was
resolved, and what stays open.
