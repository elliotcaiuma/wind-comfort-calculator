# CFD worker image: OpenFOAM v14 + Python (converter, tests) on Ubuntu 24.04 (noble).
# Source: official OpenFOAM apt repo (dl.openfoam.org), per https://openfoam.org/download/14-ubuntu/
# Build:  docker build -t wcc-foam:14 .        (or just run scripts/foam.sh — it auto-builds)
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates wget gpg \
        python3 python3-numpy python3-pytest \
    && wget -q -O /etc/apt/trusted.gpg.d/openfoam.asc https://dl.openfoam.org/gpg.key \
    && echo "deb http://dl.openfoam.org/ubuntu noble main dev" > /etc/apt/sources.list.d/openfoam.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends openfoam14 \
    && rm -rf /var/lib/apt/lists/*

# OpenFOAM installs to /opt/openfoam14; the bashrc sets FOAM_* env for the session.
WORKDIR /work
