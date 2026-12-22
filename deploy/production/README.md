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

## Roll back

Check out the commit to go back to and run `up.sh` again.
