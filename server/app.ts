import { readFile } from 'node:fs/promises'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import {
  candidateChoices,
  isDraftVersion,
  promptLimit,
  type CandidateSubmission,
  type GenerationRequest,
  type WorkspaceUpdate,
} from '../shared/workspace.ts'
import { createImageGenerator, ImageServiceError, type GenerateCandidates } from './openai-images.ts'
import { readPngDimensions } from './png.ts'
import type { WorkspaceStore } from './workspace-store.ts'

const workspaceUpdate = validator('json', (value: unknown, c) => {
  if (!isWorkspaceUpdate(value)) return c.json({ error: '工作区更新无效。' }, 400)
  return value
})

const candidateSubmission = validator('json', (value: unknown, c) => {
  if (!isCandidateSubmission(value)) return c.json({ error: '生成请求无效。' }, 400)
  return value
})

const candidateSelection = validator('json', (value: unknown, c) => {
  if (typeof value !== 'object' || value === null || !('versionId' in value) || !isId(value.versionId)) {
    return c.json({ error: '候选版本编号无效。' }, 400)
  }
  return { versionId: value.versionId }
})

export function createApp(store: WorkspaceStore, generateCandidates = createImageGenerator(process.env.OPENAI_API_KEY)) {
  let activeGeneration: Promise<void> | undefined

  const app = new Hono()
    .get('/api/workspace', (c) => {
      c.header('Cache-Control', 'no-store')
      return c.json(store.read())
    })
    .patch('/api/workspace', workspaceUpdate, (c) => {
      const state = store.update(c.req.valid('json'))
      if (!state) return c.json({ error: '草稿已有更新。', workspace: store.read() }, 409)
      return c.json(state, 200)
    })
    .post('/api/creations', candidateSubmission, async (c) => {
      const outcome = store.beginGeneration(c.req.valid('json'))
      if (!outcome.request) return c.json({ error: outcome.error, workspace: store.read() }, 409)

      const { request } = outcome
      if (!outcome.started) {
        const result = store.generationResult(request.id)
        return c.json(result, request.status === 'running' ? 202 : 200)
      }

      const generation = runGeneration(store, generateCandidates, request)
      activeGeneration = generation
      try {
        await generation
      } finally {
        if (activeGeneration === generation) activeGeneration = undefined
      }
      const result = store.generationResult(request.id)
      return c.json(result, result.request.status === 'completed' ? 201 : 200)
    })
    .put('/api/creations/:id/selection', candidateSelection, (c) => {
      const result = store.selectCandidate(c.req.param('id'), c.req.valid('json').versionId)
      if (!result.creation) return c.json({ error: result.error }, result.status)
      return c.json(result.creation, 200)
    })
    .get('/api/versions/:id/image', async (c) => {
      const path = store.imagePath(c.req.param('id'))
      if (!path) return c.json({ error: '找不到这张图片。' }, 404)
      return c.body(await readFile(path), 200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'private, max-age=31536000, immutable',
      })
    })

  return Object.assign(app, { waitForGeneration: () => activeGeneration })
}

async function runGeneration(store: WorkspaceStore, generate: GenerateCandidates, request: GenerationRequest) {
  let images: Uint8Array[]
  try {
    images = await generate(request.prompt)
  } catch (error) {
    store.failGeneration(request.id, error instanceof ImageServiceError ? error.message : '无法从图像服务获取候选。')
    return
  }
  if (images.length !== candidateChoices.length) {
    store.failGeneration(request.id, '图像服务未返回两张候选。')
    return
  }
  if (images.some((image) => !readPngDimensions(image))) {
    store.failGeneration(request.id, '图像服务返回的候选 PNG 不完整或已损坏。')
    return
  }
  try {
    await store.completeCandidateGeneration(request, images)
  } catch {
    store.failGeneration(request.id, '无法保存候选图片。')
  }
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(value)
}

function isCandidateSubmission(value: unknown): value is CandidateSubmission {
  return typeof value === 'object' && value !== null &&
    'requestId' in value && isId(value.requestId) &&
    'prompt' in value && typeof value.prompt === 'string' && value.prompt.length <= promptLimit &&
    value.prompt.trim().length > 0 &&
    (!('draftVersion' in value) || isDraftVersion(value.draftVersion))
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
