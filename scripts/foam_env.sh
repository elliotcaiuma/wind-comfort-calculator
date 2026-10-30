#!/usr/bin/env bash
# foam_env.sh — run a command inside the native OpenFOAM v2412 environment.
#
# OpenFOAM 2412 is installed natively at /usr/lib/openfoam/openfoam2412
# (2026-10-30, verified: simpleFoam build 260127). This is the critical-path
# runtime; scripts/foam.sh + Dockerfile remain as a portable fallback only.
#
# Usage: scripts/foam_env.sh <command> [args...]
#   scripts/foam_env.sh simpleFoam -help
#   scripts/foam_env.sh bash -lc 'cd case && simpleFoam'
FOAM_ROOT="/usr/lib/openfoam/openfoam2412"

if [ ! -f "$FOAM_ROOT/etc/bashrc" ]; then
    echo "foam_env.sh: OpenFOAM not found at $FOAM_ROOT" >&2
    echo "foam_env.sh: expected native install (v2412). See PLAN-FORCES-3D.md." >&2
    exit 1
fi

# OpenFOAM's bashrc is not `set -u` safe, so relax strict mode while sourcing.
set +eu
source "$FOAM_ROOT/etc/bashrc" >/dev/null 2>&1
exec "$@"
