/**
 * dsh desktop — Electron main process. The assembly module for the desktop
 * application: it boots the same host plugin tree the web surface boots, minus
 * the browser carrier rows, and hands the window a protocol handler in place
 * of a listening server. No port is bound and no loopback authority is exposed.
 *
 * The client half is unchanged: the window loads the same built frontend and
 * the same `dsh.client` plugin roster, and the connection plugin picks its
 * carrier from the page's scheme.
 * @module @deepseek-ai/dsh-desktop/main
 */

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, protocol } from 'electron'
import { boot, composeEntries, loadLayeredEnv, loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import type { Context } from '@deepseek-ai/cordis'
import { createShellCarrier } from './protocol.ts'

/** Diagnostic prefix for load-failure errors, and this app's name in them. */
const NAME = 'dsh-desktop'

/**
 * The scheme the window is served on. It is not `file:` — the client roster
 * arrives as fetched bundles and the gateway is reached by fetch, both of which
 * need a real origin, and a registered scheme gets one while `file:` does not.
 */
const SCHEME = 'dsh'

/** The authority under {@link SCHEME}; every window URL is `dsh://app/...`. */
const AUTHORITY = 'app'

/** Bundle layers this surface stacks, in application order, before its own patch. */
const BUNDLE_PACKAGES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] as const

const require = createRequire(import.meta.url)

/** This app's own directory, in both the source and built layouts (src/ and lib/ sit one level under it). */
const APP_ROOT = fileURLToPath(new URL('../', import.meta.url))

/** Shipped agent-preset root: beside this app's own config, in both layouts. */
const SHIPPED_PRESET_ROOT = join(APP_ROOT, 'config', 'agent-presets')

/**
 * Compose the patch stack: each bundle's layer in order, then this surface's
 * own, which is what turns the web composition into a desktop one, and finally
 * the shipped preset roster.
 *
 * That roster is the one row only this app can resolve — the web surface keeps
 * the whole agent plane behind presets, so a composition reaching the preset
 * service with no root gives every session an empty tool catalog. The overlay
 * spreads the composed row's own config because a patch replaces `config`
 * whole, so naming `roots` alone would drop the layers' `default`.
 * @returns the ordered patches handed to the Loader's root include.
 */
function composePatches(): PatchOptions[] {
  const bundles = BUNDLE_PACKAGES.flatMap(
    pkg => loadOptionalPatches(NAME, require.resolve(`${pkg}/cordis.patch.yml`)) ?? [],
  )
  const layers = [...bundles, ...loadOptionalPatches(NAME, join(APP_ROOT, 'cordis.patch.yml')) ?? []]
  const rows = new Map<string, EntryOptions>()
  for (const row of composeEntries([layers])) {
    if (typeof row.id === 'string') rows.set(row.id, row)
  }
  const preset = rows.get('agent-presets')
  if (preset === undefined) throw new Error(`${NAME}: the composition has no agent-presets row to anchor the shipped roster on`)
  return [...layers, {
    id: 'agent-presets',
    config: {
      ...preset.config as Record<string, unknown>,
      roots: [{ path: SHIPPED_PRESET_ROOT, trust: 'system' }],
    },
  }]
}

/**
 * Locate the built frontend directory.
 * @returns the absolute directory holding index.html.
 * @throws when the frontend has not been built.
 */
function resolveDistDir(): string {
  try {
    return dirname(require.resolve('@deepseek-ai/dsh-web-frontend/dist/index.html'))
  } catch {
    throw new Error(`${NAME}: frontend dist not built; run pnpm run build from the repository root first`)
  }
}

// Must precede app readiness: privileges are read when the scheme is first
// used, and the window needs a standard, secure origin that answers fetch and
// streams the gateway's SSE downlinks.
protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}])

/**
 * Boot the host tree for this window.
 * @returns the root context of the settled tree.
 */
async function bootHost(): Promise<Context> {
  const environment = loadLayeredEnv('dsh')
  const rootConfig = join(APP_ROOT, 'config', 'cordis.yml')
  return boot(NAME, rootConfig, composePatches(), (hostCtx) => {
    hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, environment)
    // The desktop surface parses no flags of its own yet; the snapshot still
    // has to exist, because rows across the base layer inject it.
    provideCmdline(hostCtx, { args: [], exit: () => { app.quit() } })
  // Pin bare-specifier resolution to this app's own dependencies. Electron does
  // not expose the V8 embedder slots Node's internal ESM loader is read through,
  // and the Loader's fallback anchors a bare name at its own package, where a
  // plugin this app declares does not resolve. Naming the base makes the
  // resolution explicit rather than dependent on the runtime's internals.
  }, pathToFileURL(rootConfig).href)
}

/** Open the application window on the shell's own origin. */
async function openWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    // The system title bar stays. `hiddenInset` hands the title bar to the page,
    // and the page is the browser build: it declares no `-webkit-app-region:
    // drag` region anywhere, so the window becomes undraggable. A draggable
    // strip belongs to the client layout that owns the top of the page, not to a
    // shell reaching in to restyle it — the whole point of this surface is that
    // it ships the browser UI unmodified.
    webPreferences: {
      // The page reaches the host only through the protocol handler, so the
      // renderer needs no Node integration and keeps context isolation on.
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  // `ready-to-show` avoids a flash of empty window, but Electron does not
  // guarantee it fires. Showing again once the load resolves keeps a missed
  // event from leaving a loaded window hidden behind a live process; a second
  // `show()` on an already visible window is a no-op.
  window.once('ready-to-show', () => { window.show() })
  await window.loadURL(`${SCHEME}://${AUTHORITY}/`)
  window.show()
}

/**
 * Boot the tree, publish the carrier, and open the window.
 * @returns the root context, so quitting can dispose it.
 */
async function start(): Promise<Context> {
  const ctx = await bootHost()
  // Both are composition facts of the tree that just settled: the gateway the
  // window talks to, and the table that resolved every client bundle.
  const api = ctx.get('apiProxy')
  if (api === undefined) throw new Error(`${NAME}: apiProxy service missing — the composition has no gateway row`)
  const modules = ctx.get('clientModules')
  if (modules === undefined) throw new Error(`${NAME}: clientModules service missing — the composition has no modules row`)

  protocol.handle(SCHEME, createShellCarrier({ api, modules, distDir: resolveDistDir() }))
  await openWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void openWindow()
  })
  // macOS keeps an app alive with no windows; the harness holds a session tree
  // and background jobs, so closing the last window ends the process here too.
  app.on('window-all-closed', () => { app.quit() })
  app.on('before-quit', () => { void ctx.fiber.dispose() })
  return ctx
}

// Startup hangs off the ready callback rather than a top-level await, and that
// is load-bearing: Electron does not enter its message loop until the entry
// module finishes evaluating, so `await app.whenReady()` at the top level can
// never settle — the app would hang before creating a window, with no error.
//
// A failure here has no terminal to reach (a packaged app has no stdout), so it
// is reported in a dialog before a nonzero exit; silently failing to open would
// otherwise look like the app simply not starting.
app.whenReady().then(start).catch((error: unknown) => {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
  console.error(`${NAME}: startup failed:`, detail)
  dialog.showErrorBox('DeepSeek Harness could not start', detail)
  app.exit(1)
})
