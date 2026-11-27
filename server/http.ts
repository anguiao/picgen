import { once } from 'node:events'
import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { createApp } from './app.ts'
import type { EditImage, GenerateCandidates } from './openai-images.ts'
import { openWorkspaceStore } from './workspace-store.ts'

interface ServerOptions {
  dataDirectory?: string
  port?: number
  serveFrontend: boolean
  generateCandidates?: GenerateCandidates
  editImage?: EditImage
}

export async function startServer({
  dataDirectory = process.env.PICGEN_DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url)),
  port = Number(process.env.PICGEN_PORT ?? 3000),
  serveFrontend,
  generateCandidates,
  editImage,
}: ServerOptions) {
  const frontend = fileURLToPath(new URL('../dist', import.meta.url))
  if (serveFrontend && !existsSync(join(frontend, 'index.html'))) {
    throw new Error('The frontend build is missing. Run pnpm build first.')
  }

  const store = openWorkspaceStore(dataDirectory)
  const api = createApp(store, generateCandidates, editImage)
  const app = new Hono()
    .use('*', async (c, next) => {
      const host = c.req.header('Host')
      if (!host || !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host)) {
        return c.text('不支持此主机名。', 403)
      }
      await next()
    })
    .route('/', api)
  if (serveFrontend) {
    app.get('/', serveStatic({ root: frontend, path: 'index.html' }))
    app.get('/assets/*', serveStatic({ root: frontend }))
  }

  try {
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port })
    await once(server, 'listening')
    const address = server.address() as AddressInfo

    return {
      url: `http://127.0.0.1:${address.port}`,
      async close() {
        const closed = once(server, 'close')
        server.close()
        try {
          await closed
          await api.waitForGeneration()
        } finally {
          store[Symbol.dispose]()
        }
      },
    }
  } catch (error) {
    store[Symbol.dispose]()
    throw error
  }
}
