#!/usr/bin/env bash
set -euo pipefail

# Copy plugin folders into the local Ardia plugins directory.
# Symlinks can be unreliable for Ardia plugin loading, so deploy uses real copies.
#
# Usage:
#   scripts/deploy-plugins.sh            # deploy all plugins
#   scripts/deploy-plugins.sh boosts     # deploy selected plugins
#
# Env:
#   ARDIA_PLUGINS_DIR  Override target dir (default: ~/.config/ardia/plugins)

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="$ROOT_DIR/plugins"
DEST_DIR="${ARDIA_PLUGINS_DIR:-$HOME/.config/ardia/plugins}"

if [[ ! -d "$SRC_DIR" ]]; then
  echo "Source plugins directory not found: $SRC_DIR" >&2
  exit 1
fi

mkdir -p "$DEST_DIR"

declare -a requested=("$@")
declare -a plugins=()

if [[ ${#requested[@]} -eq 0 ]]; then
  while IFS= read -r dir; do
    plugins+=("$(basename "$dir")")
  done < <(find "$SRC_DIR" -mindepth 1 -maxdepth 1 -type d | sort)
else
  plugins=("${requested[@]}")
fi

if [[ ${#plugins[@]} -eq 0 ]]; then
  echo "No plugins found to deploy." >&2
  exit 1
fi

timestamp="$(date +%Y%m%d-%H%M%S)"

for name in "${plugins[@]}"; do
  src="$SRC_DIR/$name"
  dest="$DEST_DIR/$name"

  if [[ ! -d "$src" ]]; then
    echo "skip: $name (not found in $SRC_DIR)" >&2
    continue
  fi

  if [[ -e "$dest" || -L "$dest" ]]; then
    backup="$DEST_DIR/${name}.bak-${timestamp}"
    # Avoid clobbering an existing backup from a previous run in same second.
    if [[ -e "$backup" ]]; then
      backup="$DEST_DIR/${name}.bak-${timestamp}-$$"
    fi
    mv "$dest" "$backup"
    echo "backup: $name -> $(basename "$backup")"
  fi

  # Copy plugin contents (including dotfiles) as a real directory.
  mkdir -p "$dest"
  cp -R "$src"/. "$dest"/

  # Remove macOS Finder metadata if present.
  find "$dest" -name '.DS_Store' -type f -delete || true

  echo "deployed: $name -> $dest"
done

echo "Done. Target: $DEST_DIR"
