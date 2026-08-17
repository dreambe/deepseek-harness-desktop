# `@deepseek-ai/dsh-desktop`

English | [中文](README.zh.md)

The desktop application: the same client composition `dsh web` serves, in an Electron shell that carries it without binding a port.

## What it is and is not

This app is an assembly module, not a new capability layer. It stacks the same two bundle patches the web surface stacks — [`dsh-base`](../../packages/bundle/base/README.md) then [`dsh-web-app`](../../packages/bundle/web-app/README.md) — and adds one patch of its own ([`cordis.patch.yml`](cordis.patch.yml)) that removes the browser carrier. Every host capability, every client plugin, and the whole `dsh.client` roster are unchanged; no package exists for this surface alone.

What the removed rows used to do, [`src/protocol.ts`](src/protocol.ts) does from in-process services:

| Web row | Desktop replacement |
|---|---|
| `webserver` (HTTP carrier) | a registered `dsh://` scheme; no socket is bound |
| `frontend-static` (dist fallback) | the handler's asset branch, with the same SPA fallback |
| `connection`'s `/api` route | the handler's gateway branch, over the same `toFetchHandler` |
| `client-modules`' `/plugins` route and index tap | the handler's bundle branch and index branch, over `graph()` / `clientPath()` |

## Why a scheme and not `file://`

The client roster arrives as fetched bundles and the gateway is reached by `fetch`, so the page needs a real origin. `file://` has none — its `location.origin` is the string `null`, relative fetches fail, and the two downlink streams have nowhere to originate from. A scheme registered as `standard`, `secure`, and `supportFetchAPI` gets an ordinary origin, and `stream` is what lets the gateway's SSE downlinks pass through unbuffered.

The client half needs no desktop-specific configuration to match: `dsh-client-connection` picks its carrier from the page's scheme, and anything but `http(s)` selects the SSE downlinks a custom scheme can carry.

## Security posture

No port is bound and no loopback authority is exposed, so the `/api` browser-trust fence has no subject on this surface — the only caller is the window this process opened. The renderer runs with context isolation on and Node integration off; it reaches the host through the protocol handler and nothing else.

## Run

Requires built artifacts (`pnpm run build` from the repository root) and a `DEEPSEEK_API_KEY` in the environment or root `.env`.

```sh
pnpm --filter @deepseek-ai/dsh-desktop run start
```

`electron`'s postinstall fetches a ~116 MB platform binary from GitHub. Where that is slow, point it at a mirror for the install only — `ELECTRON_MIRROR=<base-url> node node_modules/electron/install.js` from this directory — rather than configuring one repository-wide, since it changes where a binary comes from.

Nothing is printed on startup: a GUI-launched Electron has no reachable stdout, so a startup failure is reported in a dialog instead.

## Known Limitations and Deferred Work

- **No packaging, signing, or notarization** — this is the runnable shell only. A distributable `.app` additionally needs `node-pty` rebuilt against Electron's ABI, a Developer ID identity, Hardened Runtime entitlements, and notarization; App Store distribution is not reachable at all, since the agent spawns arbitrary processes and reads the whole filesystem.
- **The window keeps the system title bar** — `titleBarStyle: 'hiddenInset'` looks better but hands the title bar to the page, and the page is the browser build: it declares no `-webkit-app-region: drag` region, so the window cannot be moved at all. A draggable strip is the client layout's to add, not something this shell should inject CSS to fake.
- **No native menu, window-state restoration, or updater** — the window opens with default chrome and no persisted geometry.
- **Only the boot manifest reaches index.html** — index transforms are contributed by plugins (`client-modules` injects the boot graph, `ui-theme` injects the boot theme) but the tap table belongs to the webserver, so a composition without one has no chain to run. The shell applies the manifest transform directly and every other contributor is silently skipped; for `ui-theme` that means the first paint uses the default theme rather than the stored preference. Giving `tapIndex` a carrier-neutral owner is the fix.
- **Client hot reload is off** — `client-hmr` serves its rebuild stream over the webserver, so the row is disabled here until the shell carries that stream.
- **The native directory picker is the host one, not Electron's** — the `native` interaction is pinned, but it runs the host backend's chooser rather than `dialog.showOpenDialog`. A dual-face Electron backend is the intended replacement and needs no seam change.
