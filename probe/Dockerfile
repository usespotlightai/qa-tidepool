FROM golang:1.23 AS build

WORKDIR /src
COPY go.mod ./
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/probe .

# distroless: the probe has no listener, so there is nothing for a healthcheck to hit
# and no need for a shell. Runs as uid 65532 and ships CA certs for HTTPS probes.
FROM gcr.io/distroless/static-debian12:nonroot

COPY --from=build /out/probe /probe
# Mount the config read-only at this path.
ENV PROBE_CONFIG=/etc/probe/config.json
ENTRYPOINT ["/probe"]
