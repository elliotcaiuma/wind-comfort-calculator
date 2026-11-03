# CFD worker image: OpenFOAM 2412 + Python (converter, tests) + Node (solve server)
# on Ubuntu 24.04 (noble).
#
# Source: the ESI/OpenCFD precompiled Debian repo (dl.openfoam.com), package
# `openfoam2412-default`, which lands at /usr/lib/openfoam/openfoam2412 — the path
# foam_env.sh / run_case.sh / sample_grid.py are already written against. (The
# earlier Foundation v14 install from dl.openfoam.org put it at /opt/openfoam14 and
# is NOT compatible with the pipeline's v2412-specific behaviour.)
#
# Build:  docker build -t wcc-foam:2412 .     (or `docker compose --profile bake build foam`)
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive

# Base toolchain + the Python runtime the pipeline needs (imports are stdlib +
# numpy only). nodejs hosts the Phase 3B solve server (plain http, no framework).
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl wget gpg \
        python3 python3-numpy python3-pytest \
        nodejs \
    && curl -s https://dl.openfoam.com/add-debian-repo.sh | bash \
    && apt-get update \
    && apt-get install -y --no-install-recommends openfoam2412-default \
    && rm -rf /var/lib/apt/lists/*

# OpenFOAM installs to /usr/lib/openfoam/openfoam2412; its etc/bashrc sets the
# FOAM_* env for a session (foam_env.sh sources it before each command).
WORKDIR /work
