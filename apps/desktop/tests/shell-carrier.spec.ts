// The desktop surface booted for real: the shipped patch stack over this app's
// own root config, with no webServer row anywhere in it. What this file pins is
// the part of the surface that has no browser equivalent — that the two
// dual-face rows still activate and publish without a carrier to register on,
// and that the protocol handler answers every path their routes used to.
//
// Keyless and offline: the tree is composed and queried, and no request reaches
// a model. Electron is not involved — createShellCarrier is a pure function of
// the gateway, the plugin table, and the dist root, which is why the whole
// carrier is testable without a window.
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { boot, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { provideCmdline } from '@deepseek-ai/dsh-cmdline'
import { InProcessApiClient } from '@deepseek-ai/dsh-host-apiproxy'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createShellCarrier } from '../src/protocol.ts'

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const APP_ROOT = fileURLToPath(new URL('..', import.meta.url))
/** The shipped desktop surface: the two bundle layers plus this app's own patch. */
const LAYERS = [
  join(REPO_ROOT, 'packages/bundle/base/cordis.patch.yml'),
  join(REPO_ROOT, 'packages/bundle/web-app/cordis.patch.yml'),
  join(APP_ROOT, 'cordis.patch.yml'),
]

/** Any absolute base works: the handler routes on pathname alone. */
const BASE = 'http://dsh.internal'

let ctx: Context
let carrier: (request: Request) => Promise<Response>

beforeAll(async () => {
  // storage-json and settings are anchored to the real $DSH_HOME. Unpinned,
  // this file would read and write the developer's own ~/.dsh, so a document
  // from any other build could decide its outcome.
  const home = await mkdtemp(join(tmpdir(), 'dsh-desktop-spec-'))
  process.env.DSH_HOME = home

  const patches: PatchOptions[] = [
    ...LAYERS.flatMap(file => loadOverlayPatches('dsh-desktop-spec', file)),
    { id: 'settings', config: { path: join(home, 'settings.yaml'), watch: false } },
    { id: 'storage-json', config: { root: join(home, 'storages') } },
    // The one host row with an effect outside this process.
    { id: 'session-telemetry-otel', disabled: true },
  ]

  // The product root config, not a temp one: it is what anchors bare plugin
  // resolution to this app's declared dependencies, which is the arrangement
  // under test.
  ctx = await boot('dsh-desktop-spec', join(APP_ROOT, 'config', 'cordis.yml'), patches, (bootCtx) => {
    provideCmdline(bootCtx, { args: [], exit: () => {} })
  })

  const api = ctx.get('apiProxy')
  const modules = ctx.get('clientModules')
  if (api === undefined || modules === undefined) throw new Error('desktop spec: the composition is missing its gateway or plugin table')
  const require = createRequire(import.meta.url)
  carrier = createShellCarrier({
    api,
    modules,
    distDir: dirname(require.resolve('@deepseek-ai/dsh-web-frontend/dist/index.html')),
  })
}, 120_000)

afterAll(async () => {
  await ctx?.fiber.dispose()
})

describe('the desktop composition', () => {
  it('boots with no web server at all', () => {
    // boot() already rejected any row left PENDING on a missing service, so
    // reaching here with the service absent is the whole claim: every row that
    // used to require the carrier now treats it as optional.
    expect(ctx.get('webServer')).toBeUndefined()
  })

  it('keeps both dual-face rows publishing their services', () => {
    expect(ctx.get('clientModules')).toBeDefined()
    expect(ctx.get('apiProxy')).toBeDefined()
  })

  it('composes the browser roster the window will load', () => {
    const graph = ctx.get('clientModules')?.graph()
    const ids = graph?.entries.map(entry => entry.id) ?? []
    // The two rows whose node halves used to require the server must both be
    // in the roster: disabling either to satisfy the missing service would
    // silently drop its browser half instead.
    expect(ids).toContain('@deepseek-ai/dsh-client-connection')
    expect(ids).toContain('@deepseek-ai/dsh-client-modules')
    // Pinning a count would break on every roster edit; what matters is that
    // the scan produced a real roster rather than an empty one.
    expect(ids.length).toBeGreaterThan(20)
  })
})

describe('the shell carrier', () => {
  it('serves the index with the boot manifest injected', async () => {
    const response = await carrier(new Request(`${BASE}/`))
    expect(response.status).toBe(200)
    const html = await response.text()
    const graph = ctx.get('clientModules')?.graph()
    // The browser deployment gets this through the webserver's index taps; the
    // shell must produce a byte-identical result from the same graph.
    expect(html).toContain('window.__DSH_BOOT__')
    expect(html).toContain(graph?.rev ?? 'missing-rev')
  })

  it('serves every plugin bundle its own graph advertises', async () => {
    const entries = ctx.get('clientModules')?.graph().entries ?? []
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      // The graph's own url carries the cache-busting rev query; the handler
      // must route on pathname and ignore it.
      const response = await carrier(new Request(new URL(entry.url, BASE)))
      expect(response.status, `bundle for ${entry.id}`).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/javascript')
      expect((await response.text()).length).toBeGreaterThan(0)
    }
  })

  it('answers an unknown path with the index so client routing survives a reload', async () => {
    const response = await carrier(new Request(`${BASE}/some/client/route`))
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('window.__DSH_BOOT__')
  })

  it('refuses a traversal out of the dist root', async () => {
    // The reachable shape. URL parsing collapses literal `../` and a bare
    // `%2e%2e` segment, but `..%2f` is neither a dot segment nor decoded by the
    // parser, so it survives into the pathname and only the decode turns it
    // back into a traversal — which is what the dist-root check exists for.
    const response = await carrier(new Request(`${BASE}/a/..%2f..%2fpackage.json`))
    expect(response.status).toBe(403)
  })

  it('normalizes the shapes the URL parser can collapse into ordinary misses', async () => {
    for (const path of ['/../../package.json', '/%2e%2e/%2e%2e/package.json']) {
      const response = await carrier(new Request(`${BASE}${path}`))
      // Collapsed to `/package.json` before the handler sees it: not a
      // traversal, just a path the dist has no file for.
      expect(response.status, path).toBe(200)
      expect(await response.text()).toContain('window.__DSH_BOOT__')
    }
  })

  it('answers a malformed percent-escape rather than throwing', async () => {
    const response = await carrier(new Request(`${BASE}/%zz`))
    expect(response.status).toBe(400)
  })

  it('404s a plugin id the table does not resolve', async () => {
    const response = await carrier(new Request(`${BASE}/plugins/@deepseek-ai/not-a-plugin/client.js`))
    expect(response.status).toBe(404)
  })

  it('dispatches a unary gateway call over the same client the window uses', async () => {
    // The real carrier path: AbstractApiClient's envelope and schema handling
    // over the handler's gateway branch, which is exactly what the window's
    // DesktopApiClient does with globalThis.fetch in front of it.
    const client = new InProcessApiClient({
      fetch: (input, init) => carrier(new Request(input, init)),
    })
    const response = await client.host.describe({})
    expect(response.result.ok).toBe(true)
  })

  it('streams the mux downlink as SSE rather than buffering it', async () => {
    const controller = new AbortController()
    try {
      const response = await carrier(new Request(`${BASE}/api/events.mux`, { signal: controller.signal }))
      expect(response.status).toBe(200)
      // The codec the desktop downlinks depend on. A carrier that buffered the
      // body would never resolve this read: the stream stays open by design,
      // and the open comment is the only thing sent before the first frame.
      expect(response.headers.get('content-type')).toContain('text/event-stream')
      expect(response.body).not.toBeNull()
      const reader = (response.body as ReadableStream<Uint8Array>).getReader()
      const first = await reader.read()
      expect(first.done).toBe(false)
      expect(new TextDecoder().decode(first.value)).toContain(':')
      await reader.cancel()
    } finally {
      controller.abort()
    }
  })
})
