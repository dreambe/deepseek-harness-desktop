#!/usr/bin/env bash
# Prepare an upstream deepseek-harness checkout so the desktop app can build.
#
# Usage:  scripts/setup-upstream.sh <upstream-checkout>
#
# The desktop surface is not standalone: it composes upstream's plugin tree and
# needs four upstream fixes (patches/upstream.patch) that make bare-specifier
# resolution and the optional web carrier work outside a browser deployment.
set -euo pipefail

UPSTREAM="${1:?usage: setup-upstream.sh <upstream-checkout>}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[ -d "$UPSTREAM/packages/bundle/base" ] || { echo "not a deepseek-harness checkout: $UPSTREAM" >&2; exit 1; }

echo "==> applying patches/upstream.patch"
( cd "$UPSTREAM" && git apply --check "$HERE/patches/upstream.patch" ) || {
  echo "the patch does not apply cleanly — upstream has moved; see README" >&2; exit 1; }
( cd "$UPSTREAM" && git apply "$HERE/patches/upstream.patch" )

echo "==> linking apps/desktop into the checkout"
# A real copy, not a symlink: pnpm resolves workspace members through the real
# path, and this app must be a member for its 188 dependencies to link.
rm -rf "$UPSTREAM/apps/desktop"
cp -R "$HERE/apps/desktop" "$UPSTREAM/apps/desktop"

echo "==> installing and building"
( cd "$UPSTREAM" && pnpm install && pnpm run build )

echo "==> ensuring the electron binary"
# pnpm can skip electron's postinstall (its side-effects cache records the
# package as built even when node_modules/electron/dist is absent), and
# make-app.sh copies the real bundle from there. Honors ELECTRON_MIRROR.
if [ -d "$UPSTREAM/apps/desktop/node_modules/electron/dist" ]; then
  echo "    already present"
else
  ( cd "$UPSTREAM/apps/desktop/node_modules/electron" && node install.js )
fi

cat <<EOF

Ready. From $UPSTREAM you can now:

  pnpm --filter @deepseek-ai/dsh-desktop run start     # run it

and from this repository:

  scripts/make-app.sh "$UPSTREAM"                      # build a distributable .app
EOF
