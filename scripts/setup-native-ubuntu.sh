#!/usr/bin/env bash
# One-time native setup for the Ubuntu install (dual boot) — the primary dev environment.
# Run on the Ubuntu side, from anywhere:  bash /mnt/d/.../wind-comfort-calculator/scripts/setup-native-ubuntu.sh
#
# Installs OpenFOAM v14 (official apt repo) + numpy/pytest, sources OpenFOAM
# from ~/.bashrc idempotently, and verifies the toolchain. Safe to re-run.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

CODENAME="$(. /etc/os-release && echo "$UBUNTU_CODENAME")"
case "$CODENAME" in
  jammy|noble|plucky|questing|resolute) ;;
  *) echo "ERROR: Ubuntu '$CODENAME' not in the supported list for dl.openfoam.org (need 22.04+). Run 'lsb_release -a' and check https://openfoam.org/download/14-ubuntu/" >&2; exit 1 ;;
esac
echo "==> Ubuntu $CODENAME — adding OpenFOAM apt repo"

sudo install -d /etc/apt/trusted.gpg.d
sudo wget -q -O /etc/apt/trusted.gpg.d/openfoam.asc https://dl.openfoam.org/gpg.key
echo "deb http://dl.openfoam.org/ubuntu $CODENAME main dev" | sudo tee /etc/apt/sources.list.d/openfoam.list >/dev/null
sudo apt-get update

echo "==> Installing openfoam14 + python3-numpy + python3-pytest (several minutes)"
sudo apt-get install -y openfoam14 python3-numpy python3-pytest

# Make OpenFOAM available in every shell (idempotent).
if ! grep -q 'openfoam14/etc/bashrc' "$HOME/.bashrc" 2>/dev/null; then
  echo '. /opt/openfoam14/etc/bashrc' >> "$HOME/.bashrc"
  echo "==> Added OpenFOAM bashrc line to ~/.bashrc"
fi

echo "==> Verifying"
. /opt/openfoam14/etc/bashrc
simpleFoam -help >/dev/null 2>&1 && echo "simpleFoam: OK"
python3 -c "import numpy; print('numpy', numpy.__version__)"
python3 -m pytest --version | head -1
mkdir -p "$HOME/wind-comfort/cases"

echo ""
echo "SETUP_OK — OpenFOAM v14 ready. Next: git -C <repo> status, then continue PHASE-0.md (T0.2 smoke, T0.3 converter)."
