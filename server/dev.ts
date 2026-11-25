import { createServer, type ViteDevServer } from 'vite'
import { startServer } from './http.ts'

interface DevelopmentOptions {
  dataDirectory?: string
  apiPort?: number
  webPort?: number
}

export async function startDevelopment({
  dataDirectory,
  apiPort,
  webPort = Number(process.env.PICGEN_WEB_PORT ?? 5173),
}: DevelopmentOptions = {}) {
  const api = await startServer({ dataDirectory, port: apiPort, serveFrontend: false })
  let frontend: ViteDevServer | undefined

  try {
    const vite = await createServer({
      server: {
        host: '127.0.0.1',
        port: webPort,
        strictPort: true,
        proxy: { '/api': api.url },
      },
    })
    frontend = vite
    await vite.listen()

    return {
      url: vite.resolvedUrls!.local[0],
      apiUrl: api.url,
      async close() {
        await Promise.all([vite.close(), api.close()])
      },
    }
  } catch (error) {
    await Promise.all([frontend?.close(), api.close()])
    throw error
  }
}

if (import.meta.main) {
  const server = await startDevelopment()
  console.log(`PicGen workspace: ${server.url}`)
  console.log(`PicGen API: ${server.apiUrl}`)
}
