FROM docker:28-cli
RUN apk add --no-cache git python3
RUN git config --system safe.directory '*'
COPY deployer.py /app/deployer.py
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:8090/healthz || exit 1
CMD ["python3", "/app/deployer.py"]
