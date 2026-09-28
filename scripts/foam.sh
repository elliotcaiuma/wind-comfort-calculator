#!/usr/bin/env bash
# Run a command inside the OpenFOAM v14 container with the repo mounted at /work.
# Auto-builds the image on first use.
#
#   scripts/foam.sh simpleFoam --version
#   scripts/foam.sh python3 -m pytest tests/python -q
#   scripts/foam.sh bash -c "cd data/cases/mycase && simpleFoam -parallel"
set -euo pipefail

IMAGE="${FOAM_IMAGE:-wcc-foam:14}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "==> Building $IMAGE (first time, several minutes)..."
  docker build -t "$IMAGE" "$REPO_ROOT"
fi

exec docker run \
  --rm \
  --memory 8g \
  -v "${REPO_ROOT//\\//}:/work" -w /work \
  "$IMAGE" bash -lc ". /opt/openfoam14/etc/bashrc && $*"
