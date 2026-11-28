# Tidepool API

## Run the API locally

**Prerequisites:** Node >=22 and npm. `better-sqlite3` is a native module, so install needs a prebuilt binary or a C++ toolchain.

**Install** (from the repo root; `api` and `web` are npm workspaces):

```
npm install
```

**Configuration** (all optional environment variables):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `DB_PATH` | `tidepool.sqlite` | SQLite file, relative to the working directory (`api/`). Created with its schema on first run. |
| `RATE_LIMIT_MAX` | `100` | Requests per client IP per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window in ms |

**Start** (there is no `start` script; this runs `tsx watch` and reloads on change):

```
npm run dev -w api
```

The API listens on <http://localhost:3000> and logs `tidepool api listening on :3000`.

**Quick check:**

```
curl http://localhost:3000/services   # [] on a fresh database
curl http://localhost:3000/healthz    # {"status":"ok","db":"ok"}
```

See the [root README](../README.md) for the web app and rate limiting.
