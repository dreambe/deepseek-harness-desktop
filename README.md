# DeepSeek Harness Desktop

> **Unofficial community project.** Not affiliated with, endorsed by, or released by DeepSeek. It is a third-party macOS shell around the open-source [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) (MIT), whose copyright stays with DeepSeek — see [LICENSE](LICENSE). For anything official, go upstream.

A macOS application around the DeepSeek Harness web client: the same UI `dsh web` serves, in an Electron window that binds no port.

![The main window: workspace, agent preset, permission mode, and model selector](assets/screenshots/main.png)

## What this is

**It ships the browser UI unmodified.** Not a port, not a reimplementation — the window loads the very same `apps/web` build and the very same 37 client plugin bundles. There is no second UI to keep in sync, and this repository contains no UI code at all.

Only the carrier differs, and that is the whole of the work here:

| | `dsh web` | this app |
|---|---|---|
| page | HTTP on `127.0.0.1:3080` | a registered `dsh://` scheme |
| `/api` | a route on the web server | the same `toFetchHandler`, in-process |
| downlink streams | two WebSockets | two SSE streams (a custom scheme carries no WebSocket) |
| ports bound | one | none |

No port is bound and no loopback authority is exposed, so upstream's `/api` browser-trust fence has no subject here — the only caller is the window this process opened. The renderer runs with context isolation on and Node integration off.

Everything upstream puts in the window comes along, including the agent presets — each one a different composition of tools, prompt sections, and delegation backends, switchable per session:

![Switching agent preset: Standard, Code, Minimal, Creator](assets/screenshots/agent-presets.png)

![Settings: agent preset, permission mode, language, appearance](assets/screenshots/settings.png)

## Download

**[⬇ DeepSeek-Harness-0.1.0-darwin-arm64.zip](https://github.com/dreambe/deepseek-harness-desktop/releases/latest/download/DeepSeek-Harness-0.1.0-darwin-arm64.zip)** — 214 MB, macOS on Apple silicon. Self-contained: no Node, pnpm, or checkout needed. Every build is on the [releases page](../../releases).

**The build is ad-hoc signed, not notarized.** macOS quarantines anything downloaded from a browser, and Gatekeeper refuses a quarantined bundle that carries no Developer ID — you will get *"DeepSeek Harness is damaged and can't be opened"*, which is misleading: nothing is damaged. Clear the quarantine attribute after unzipping:

```sh
xattr -cr "/Applications/DeepSeek Harness.app"
```

Only do that for a build you are willing to trust. If you would rather not, [build it yourself](#build-it-yourself) — the result is byte-for-byte reproducible from this repository plus an upstream checkout.

## Build it yourself

Requires macOS on Apple silicon, Node `^22.19 || >=24`, and pnpm.

```sh
git clone https://github.com/deepseek-ai/deepseek-harness.git
git clone https://github.com/dreambe/deepseek-harness-desktop.git

cd deepseek-harness-desktop
scripts/setup-upstream.sh ../deepseek-harness    # patch upstream, install, build
scripts/make-app.sh ../deepseek-harness          # produce dist/DeepSeek Harness.app
```

To run from source without packaging:

```sh
cd ../deepseek-harness
pnpm --filter @deepseek-ai/dsh-desktop run start
```

Set `DEEPSEEK_API_KEY` in the environment or upstream's root `.env`, or paste a key into the prompt on first launch — the same settings are reachable later under **Settings → Models**. Without a key the app opens and creates sessions but cannot send a turn.

![First launch asks for an API key](assets/screenshots/first-run.png)

`electron`'s postinstall fetches a ~116 MB binary from GitHub, and `setup-upstream.sh` fetches it explicitly if `pnpm install` skipped it (its side-effects cache can record the package as built while `node_modules/electron/dist` is absent). Where GitHub is slow, run the setup with a mirror — it is honored for that download only, rather than configured repository-wide, since it changes where a binary comes from:

```sh
ELECTRON_MIRROR=<base-url> scripts/setup-upstream.sh ../deepseek-harness
```

## Why it needs to patch upstream

`patches/upstream.patch` carries four changes. Two make the web carrier optional; two are plain bug fixes that matter to any embedder, not just this one.

**The optional carrier.** `client-modules` and `client-connection` are dual-face packages whose node halves required `webServer`. They cannot simply be dropped: the boot graph is scanned from *live, enabled* Loader entries, so disabling either row removes its browser half from the roster the page loads — and a row left injecting a service nothing provides stays PENDING, which upstream's boot audit rejects. Both now register their routes behind `ctx.inject(['webServer'], …)`, which is upstream's own idiom for an optional service.

**Bare-specifier resolution without Node's internal ESM loader.** Upstream resolves plugin package names through Node's internal ESM loader, reached via the optional `node-addon-require-builtin` peer. Under Electron that addon *loads* — this is not an ABI mismatch — and then refuses: `requireBuiltin` reports no compatible `GetAlignedPointerFromEmbedderData` symbol, because it reads Node's module realm through V8 embedder slots that an embedder does not expose. Whatever declared a resolution base then silently loses it and anchors bare names at the Loader's own package, where nothing the host declares resolves. Two places declare such a base, so both are fixed to resolve against it by hand: `mountRootInclude` for the composition's rows, and `PresetTree.import` for the rows inside an agent preset. Fixing only the first looks like a window that opens but cannot create a session — the tree boots, the UI renders, then `session.create` fails because the default preset cannot mount a single tool.

Those two fixes belong upstream rather than here; sending them there is the intent.

## Known limitations

- **Not notarized.** See [Download](#download). Notarization needs an Apple Developer ID, which this project does not have.
- **Apple silicon only.** The published build is `darwin-arm64`. `make-app.sh` on an Intel Mac produces an x64 build, untested.
- **The window keeps the system title bar.** `titleBarStyle: 'hiddenInset'` looks better but hands the title bar to the page, and the page is the browser build: it declares no `-webkit-app-region: drag` region, so the window cannot be moved at all. A draggable strip belongs to upstream's client layout, not to a shell injecting CSS to fake one.
- **Only the boot manifest reaches index.html.** Index transforms are contributed by plugins (`client-modules` injects the boot graph, `ui-theme` the stored theme) but the tap table belongs to the web server, so a composition without one has no chain to run. The shell applies the manifest transform directly and every other contributor is skipped — for `ui-theme` that means the first paint uses the default theme rather than your stored preference.
- **Client hot reload is off.** `client-hmr` serves its rebuild stream over the web server.
- **The native directory picker is upstream's, not Electron's.** The `native` interaction is pinned but runs the host backend's chooser rather than `dialog.showOpenDialog`. A dual-face Electron backend is the intended replacement and needs no seam change.
- **No native menu, window-state restoration, or updater.**
- **The shipped agent presets are copied from upstream's CLI.** Upstream's preset/host plane-separation gate only scans `apps/cli`, so this copy is not covered by it.

## Verified

Against Electron 43.4.0 on macOS, from a copy of the bundle outside the build tree:

```
window visible=true                 renderer settled
boot graph: 37 client plugin entries
SSE downlink: text/event-stream, streamed (not buffered), real data frames
session.create: ok — 8 mux frames [session/subscribed, session/projection, session/event]
```

Upstream's own suites stay green with the patch applied: 379 unit tests across the touched packages, and 252/253 web e2e (the one failure is an upstream `import-without-cache` incompatibility with Node 22.19, present before these changes).

The `node-pty` native module needs no rebuild for Electron — it ships N-API prebuilds keyed by platform and architecture only. Its `spawn-helper` must keep its executable bit, which `pnpm deploy` preserves through upstream's own postinstall.

## License

[MIT](LICENSE), inherited from upstream. Copyright (c) 2026 DeepSeek for everything under `patches/` and all upstream code this builds against; the shell code in `apps/desktop` is offered under the same terms.

The application icon is derived from upstream's `favicon.svg`. If you fork this for anything public-facing, consider replacing it — a DeepSeek mark on an unofficial build invites confusion.
