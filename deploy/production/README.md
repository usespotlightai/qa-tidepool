# Production

The four Tidepool services with metrics, logs and alerts, on one Docker host. Every port is bound to that machine only, because the API has no authentication.

```sh
./deploy/production/up.sh
```

The script builds the images at the checked-out commit, tags them with it, and starts everything. The first start writes the secrets to `deploy/production/.env`, which Git ignores. Keep that file: without `TIDEPOOL_SECRET_KEY`, stored webhook secrets cannot be read.

| What | Address |
| --- | --- |
| Tidepool | http://localhost:18081 |
| API | http://localhost:13000 |
| Ingest | http://localhost:18080 |
| Grafana (user `admin`, password in `.env`) | http://localhost:13001 |

Prometheus calls the health check of `api`, `web` and `ingest` every 15 seconds and reads the metrics of `ingest`. Alloy sends the container logs to Loki. Both keep 7 days.

## Alerts

| Alert | Fires when |
| --- | --- |
| Service down | A health check has failed for 30 seconds. |
| API slow | `GET /incidents` took over 1 second on average for 2 minutes. |
| Errors in the logs | A service logged more than 5 errors in 2 minutes. |

Grafana sends each alert to `ingest`, which opens an incident on the Tidepool service with the name in the alert's `service` label, and resolves it when the alert clears. So Tidepool needs a service named `api`, one named `web` and one named `ingest`. While `ingest` or `api` is down, Grafana retries, and no incident opens.

## Errors in Sentry

Set `SENTRY_DSN` in `deploy/production/.env` and run `up.sh`. The API then reports each unexpected error with its route and the deployed commit. It sends no request data.

## Deploys

The deployer (http://localhost:18090) deploys the newest `main` when a Spotlight hook says that a pull request merged. It deploys `api`, `web`, `ingest` and `probe`, one deploy at a time. When a service does not get healthy, it goes back to the version before. It says how the deploy went on the Spotlight task. A change to anything else in `deploy/production` needs `up.sh`.

`GET /deploys` lists the last 50. During a freeze, the deployer denies every pull request Spotlight is about to open:

```sh
. deploy/production/.env
curl -X POST localhost:18090/freeze -H "authorization: Bearer $OPERATOR_TOKEN" -d '{"reason":"holidays"}'
curl -X POST localhost:18090/freeze -H "authorization: Bearer $OPERATOR_TOKEN" -d '{}'   # ends it
```

The deployer can start containers on this machine, so it takes a hook only with a valid signature. The secret is `HOOK_SECRET` in `.env`. A dev stack with a shifted clock needs `SPOTLIGHT_CLOCK_AHEAD` there, in seconds, or every signature is too old, and `SPOTLIGHT_URL` when Spotlight's own address does not resolve in a container. Run production from its own checkout, because the deployer changes the checked-out commit.

A Spotlight host carries the hook's calls. Its egress allow-list must name `api.tidepool.internal`, `deployer.tidepool.internal` and `grafana.tidepool.internal`, and `up.sh` needs `SPOTLIGHT_NETWORK`, the Docker network of that host's sandboxes.

## Roll back

Check out the commit to go back to and run `up.sh` again.
