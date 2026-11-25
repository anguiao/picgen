import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { isDraftVersion, promptLimit, type WorkspaceUpdate } from '../shared/workspace.ts'
import type { WorkspaceStore } from './workspace-store.ts'

const workspaceUpdate = validator('json', (value: unknown, c) => {
  if (!isWorkspaceUpdate(value)) return c.json({ error: '工作区更新无效。' }, 400)
  return value
})

export function createApp(store: WorkspaceStore) {
  return new Hono()
    .get('/api/workspace', (c) => {
      c.header('Cache-Control', 'no-store')
      return c.json(store.read())
    })
    .patch('/api/workspace', workspaceUpdate, (c) => {
      const state = store.update(c.req.valid('json'))
      if (!state) return c.json({ error: '草稿已有更新。', workspace: store.read() }, 409)
      return c.json(state, 200)
    })
}

function isWorkspaceUpdate(value: unknown): value is WorkspaceUpdate {
  if (typeof value !== 'object' || value === null) return false
  const keys = Object.keys(value)
  if (keys.length === 0 || keys.some((key) =>
    key !== 'prompt' && key !== 'newCreationOpen' && key !== 'draftVersion')) {
    return false
  }
  if ('prompt' in value && (typeof value.prompt !== 'string' || value.prompt.length > promptLimit)) {
    return false
  }
  if ('draftVersion' in value && (!('prompt' in value) || !isDraftVersion(value.draftVersion))) {
    return false
  }
  return !('newCreationOpen' in value) || (
    typeof value.newCreationOpen === 'boolean' && (value.newCreationOpen || !('prompt' in value))
  )
}
