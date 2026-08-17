/**
 * The desktop shell's carrier: one protocol handler answering every path the
 * browser deployment reaches over HTTP. It replaces three web-only rows at
 * once — `webserver` (the HTTP carrier), `frontend-static` (the dist fallback
 * owner), and the `/api` route the connection plugin's node half registers —
 * by serving the same paths from the same in-process sources.
 *
 * The window loads one origin, so the four path families below partition it:
 * `/api` reaches the gateway through the same `toFetchHandler` the in-process
 * carrier uses (downlinks included, as SSE), `/plugins/<id>/client.js` reads
 * the bundle the client-modules table resolved, `/` renders index.html with
 * the boot manifest injected, and everything else is a built asset.
 * @module @deepseek-ai/dsh-desktop/protocol
 */

import { readFile } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'
import { injectBootManifest, type ClientModuleRegistry } from '@deepseek-ai/dsh-client-modules'
import { toFetchHandler, type ApiProxy } from '@deepseek-ai/dsh-host-apiproxy'

/** Path prefix owning every gateway request, matching the browser carrier's route. */
const API_PREFIX = '/api'

/** Path prefix under which the client-modules table publishes plugin bundles. */
const PLUGIN_PREFIX = '/plugins/'

/** Bundle suffix and its source map, in match order (the map suffix must win). */
const BUNDLE_SUFFIXES = ['/client.js.map', '/client.js'] as const

/**
 * Media type per built-asset extension. The dist is ours, so this covers what
 * vite emits rather than the whole IANA table; an unlisted extension ships as
 * an opaque download exactly as the web fallback owner treats it.
 */
const MEDIA_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/vnd.microsoft.icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json',
}

/** In-process sources the handler serves from. */
export interface ShellCarrierSources {
  /** The gateway every `/api` path dispatches to. */
  api: ApiProxy
  /** The composed client plugin table: the boot graph and each bundle's path. */
  modules: ClientModuleRegistry
  /** Absolute directory of the built frontend (the one holding index.html). */
  distDir: string
}

/** Media type for a built asset, falling back to an opaque download. */
function mediaTypeOf(pathname: string): string {
  return MEDIA_TYPES[extname(pathname).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Resolve a request pathname inside the dist root, or reject a traversal.
 * @param distDir - absolute dist root.
 * @param pathname - decoded request pathname.
 * @returns the absolute file path, or undefined when it escapes the root.
 */
function resolveAsset(distDir: string, pathname: string): string | undefined {
  const candidate = resolve(join(distDir, pathname))
  const inside = relative(distDir, candidate)
  if (inside === '') return candidate
  return inside.startsWith(`..${sep}`) || inside === '..' ? undefined : candidate
}

/**
 * Read the plugin bundle a `/plugins/...` pathname addresses.
 * @param modules - the composed client plugin table.
 * @param pathname - decoded request pathname under {@link PLUGIN_PREFIX}.
 * @returns the bundle path, or undefined when the id resolves nothing.
 */
function resolveBundle(modules: ClientModuleRegistry, pathname: string): string | undefined {
  for (const suffix of BUNDLE_SUFFIXES) {
    if (!pathname.endsWith(suffix)) continue
    // The id carries a scope slash, so it is whatever sits between the fixed
    // prefix and the fixed suffix.
    const clientPath = modules.clientPath(pathname.slice(PLUGIN_PREFIX.length, -suffix.length))
    if (clientPath === undefined) return undefined
    return suffix.endsWith('.map') ? `${clientPath}.map` : clientPath
  }
  return undefined
}

/**
 * Build the shell's protocol handler.
 *
 * Handling order is fixed and total: gateway, plugin bundle, then the dist —
 * where a miss falls back to index.html so client-side routing survives a
 * reload, the same semantics the web fallback owner locks in.
 * @param sources - the in-process gateway, plugin table, and dist root.
 * @returns the handler to register with Electron's protocol module.
 */
export function createShellCarrier(sources: ShellCarrierSources): (request: Request) => Promise<Response> {
  const { api, modules, distDir } = sources
  const gateway = toFetchHandler(api)
  const indexPath = join(distDir, 'index.html')

  const serveIndex = async (): Promise<Response> => {
    const html = await readFile(indexPath, 'utf8')
    // The browser deployment injects through the webserver's index taps; with
    // no server in the composition the shell applies the same transform here,
    // reading the table's graph directly.
    return new Response(injectBootManifest(html, modules.graph()), {
      headers: { 'content-type': MEDIA_TYPES['.html'] as string, 'cache-control': 'no-cache' },
    })
  }

  return async (request: Request): Promise<Response> => {
    let pathname: string
    try {
      // URL parsing normalizes dot segments, so a traversal can only arrive
      // percent-encoded — which makes decoding mandatory, and its failure mode
      // (a malformed escape) part of the handler's own answer set.
      pathname = decodeURIComponent(new URL(request.url).pathname)
    } catch {
      return new Response('bad request', { status: 400 })
    }

    if (pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`)) {
      // The gateway owns its own method and content-type rules, including the
      // two SSE downlinks, whose streaming Response passes through untouched.
      return gateway.fetch(request)
    }

    if (pathname.startsWith(PLUGIN_PREFIX)) {
      const bundlePath = resolveBundle(modules, pathname)
      if (bundlePath === undefined) return new Response('not found', { status: 404 })
      try {
        const body = await readFile(bundlePath)
        return new Response(body, {
          headers: { 'content-type': mediaTypeOf(bundlePath), 'cache-control': 'no-cache' },
        })
      } catch {
        // Registered but unreadable (a source map the build did not emit):
        // a loud 404 beats falling through to the index page.
        return new Response('not found', { status: 404 })
      }
    }

    if (pathname === '/' || pathname === '/index.html') return serveIndex()

    const assetPath = resolveAsset(distDir, pathname)
    if (assetPath === undefined) return new Response('forbidden', { status: 403 })
    try {
      const body = await readFile(assetPath)
      return new Response(body, { headers: { 'content-type': mediaTypeOf(assetPath) } })
    } catch {
      // SPA routing: an unknown path is a client route, not a missing file.
      return serveIndex()
    }
  }
}
