import { startServer } from '../../server/http.ts'
import { candidatePngs, portraitPng } from '../candidate-pngs.ts'

const [dataDirectory, pausedKind] = process.argv.slice(2)

function provide(kind: 'creation' | 'edit', images: Uint8Array[]) {
  process.send!(kind)
  return kind === pausedKind ? new Promise<Uint8Array[]>(() => {}) : Promise.resolve(images)
}

const server = await startServer({
  dataDirectory, port: 0, serveFrontend: true,
  generateCandidates: () => provide('creation', candidatePngs),
  editImage: () => provide('edit', [portraitPng]),
})
process.send!(server.url)
