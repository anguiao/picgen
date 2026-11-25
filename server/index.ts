import { startServer } from './http.ts'

const server = await startServer({ serveFrontend: true })
console.log(`PicGen workspace: ${server.url}`)
