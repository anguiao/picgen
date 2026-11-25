import { hc } from 'hono/client'
import type { createApp } from '../server/app.ts'

export const api = hc<ReturnType<typeof createApp>>('/').api

export function imageUrl(id: string) {
  return api.versions[':id'].image.$path({ param: { id } })
}
