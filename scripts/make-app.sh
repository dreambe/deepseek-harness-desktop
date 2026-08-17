#!/usr/bin/env bash
# Build "DeepSeek Harness.app" from an upstream checkout.
#
# Usage:  scripts/make-app.sh <upstream-checkout> [output-dir]
#
# The output is self-contained: it carries its own copy of every workspace
# package, so it runs after being copied to another machine. Ad-hoc signed only
# — see README for what that means for people downloading it.
set -euo pipefail

UPSTREAM="${1:?usage: make-app.sh <upstream-checkout> [output-dir]}"
OUT="${2:-dist}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$OUT/DeepSeek Harness.app"
ID="ai.deepseek.harness.desktop"

[ -d "$UPSTREAM/packages/bundle/base" ] || { echo "not a deepseek-harness checkout: $UPSTREAM" >&2; exit 1; }
ELECTRON="$UPSTREAM/apps/desktop/node_modules/electron/dist/Electron.app"
[ -d "$ELECTRON" ] || { echo "electron binary missing; run pnpm install in $UPSTREAM first" >&2; exit 1; }

echo "==> deploying a self-contained dependency tree"
DEPLOY="$(mktemp -d)/deploy"
# pnpm's isolated store is all symlinks; deploy resolves them into a real tree.
# --legacy is required because this workspace does not set inject-workspace-packages.
( cd "$UPSTREAM" && pnpm --filter @deepseek-ai/dsh-desktop deploy --prod --legacy "$DEPLOY" >/dev/null )

echo "==> materializing link: overrides"
# pnpm-workspace.yaml maps these to `link:vendor/*`, and deploy does not carry
# link: dependencies — without this the app cannot resolve cordis at all.
for p in cosmokit schemastery; do
  rm -rf "$DEPLOY/node_modules/@deepseek-ai/$p"
  cp -R "$UPSTREAM/vendor/$p" "$DEPLOY/node_modules/@deepseek-ai/$p"
  rm -rf "$DEPLOY/node_modules/@deepseek-ai/$p/node_modules" "$DEPLOY/node_modules/@deepseek-ai/$p/src"
done

echo "==> assembling the bundle"
rm -rf "$APP"; mkdir -p "$OUT"
cp -R "$ELECTRON" "$APP"
P="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy \
  -c "Set :CFBundleName DeepSeek Harness" \
  -c "Set :CFBundleDisplayName DeepSeek Harness" \
  -c "Set :CFBundleIdentifier $ID" \
  -c "Set :CFBundleExecutable DeepSeek Harness" \
  -c "Set :CFBundleIconFile icon" \
  -c "Set :CFBundleShortVersionString 0.1.0" \
  -c "Set :CFBundleVersion 0.1.0" "$P" >/dev/null
/usr/libexec/PlistBuddy -c "Add :LSApplicationCategoryType string public.app-category.developer-tools" "$P" >/dev/null 2>&1 || true
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/DeepSeek Harness"
cp "$HERE/assets/icon.icns" "$APP/Contents/Resources/icon.icns"
rm -f "$APP/Contents/Resources/electron.icns"

# Electron ships all four helpers with one bundle id; macOS wants them distinct
# and prefixed by the main id. Helper *names* are deliberately left alone —
# Electron Framework looks them up by fixed path, so renaming breaks renderers.
for h in "Electron Helper:helper" "Electron Helper (GPU):helper.GPU" \
         "Electron Helper (Plugin):helper.Plugin" "Electron Helper (Renderer):helper.Renderer"; do
  d="${h%%:*}"; sfx="${h#*:}"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $ID.$sfx" \
    "$APP/Contents/Frameworks/$d.app/Contents/Info.plist" >/dev/null
done

cp -R "$DEPLOY" "$APP/Contents/Resources/app"
rm -rf "$(dirname "$DEPLOY")"

echo "==> repairing symlinks that escape the bundle"
# The link: trees above leave ~90 symlinks whose relative paths climb out to the
# original checkout. They are both broken here and non-self-contained, and code
# signing refuses a symlink pointing outside the bundle.
node - "$APP" <<'NODE'
const { readlinkSync, unlinkSync, symlinkSync, existsSync } = require('node:fs')
const { execSync } = require('node:child_process')
const { relative, dirname, basename, join } = require('node:path')
const APP = process.argv[2]
const ROOT = join(APP, 'Contents/Resources/app')
const REAL = {
  cosmokit: join(ROOT, 'node_modules/@deepseek-ai/cosmokit'),
  schemastery: join(ROOT, 'node_modules/@deepseek-ai/schemastery'),
}
const broken = execSync(`find '${APP}' -type l ! -exec test -e {} \\; -print`, { encoding: 'utf8', maxBuffer: 64e6 })
  .split('\n').filter(Boolean)
let repointed = 0, removed = 0
for (const link of broken) {
  const real = REAL[basename(readlinkSync(link))]
  unlinkSync(link)
  if (real !== undefined && existsSync(real)) { symlinkSync(relative(dirname(link), real), link); repointed++ }
  else removed++   // the app itself, plus Linux-only optional platform packages
}
console.log(`    repointed ${repointed}, removed ${removed}`)
NODE

echo "==> ad-hoc signing"
# Any edit to the bundle invalidates Electron's own signature, and macOS refuses
# to launch a bundle whose signature does not match its contents.
codesign --force --deep --sign - "$APP" 2>&1 | tail -1
codesign --verify --deep --strict "$APP" && echo "    signature valid"

echo "==> done: $APP"
du -sh "$APP"
