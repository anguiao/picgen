import { readFile } from 'node:fs/promises'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import {
  candidateChoices,
  isDraftVersion,
  isDraftWriteVersion,
  promptLimit,
  type CandidateSubmission,
  type CreationRequest,
  type CreationViewUpdate,
  type EditDecision,
  type EditRequest,
  type EditSubmission,
  type GenerationRequest,
  type WorkspaceUpdate,
} from '../shared/workspace.ts'
import { createImageEditor, createImageGenerator, ImageServiceError, type EditImage, type GenerateCandidates } from './openai-images.ts'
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

const editSubmission = validator('json', (value: unknown, c) => {
  if (!isEditSubmission(value)) return c.json({ error: '精修请求无效。' }, 400)
  return value
})

const viewUpdate = validator('json', (value: unknown, c) => {
  if (!isViewUpdate(value)) return c.json({ error: '创作更新无效。' }, 400)
  return value
})

const editDecision = validator('json', (value: unknown, c) => {
  if (!isEditDecision(value)) return c.json({ error: '修改稿决定无效。' }, 400)
  return value
})

export function createApp(
  store: WorkspaceStore,
  generateCandidates = createImageGenerator(process.env.OPENAI_API_KEY),
  editImage = createImageEditor(process.env.OPENAI_API_KEY),
) {
  let activeGeneration: Promise<void> | undefined

  async function finishGeneration(request: GenerationRequest, started: boolean) {
    if (started) {
      const generation = request.kind === 'creation'
        ? runCandidateGeneration(store, generateCandidates, request)
        : runEdit(store, editImage, request)
      activeGeneration = generation
      try {
        await generation
      } finally {
        if (activeGeneration === generation) activeGeneration = undefined
      }
    }

    const result = store.generationResult(request.id)!
    const status = result.request.status === 'running' ? 202 : started && result.request.status === 'completed' ? 201 : 200
    return { result, status } as const
  }

  const app = new Hono()
    .get('/api/workspace', (c) => {
      c.header('Cache-Control', 'no-store')
      return c.json(store.read())
    })
    .get('/api/generation-requests/:id', (c) => {
      c.header('Cache-Control', 'no-store')
      const result = store.generationResult(c.req.param('id'))
      if (!result) return c.json({ request: null, workspace: store.read() }, 404)
      return c.json(result, 200)
    })
    .patch('/api/workspace', workspaceUpdate, (c) => {
      const state = store.update(c.req.valid('json'))
      if (!state) return c.json({ error: '草稿已有更新。', workspace: store.read() }, 409)
      return c.json(state, 200)
    })
    .post('/api/creations', candidateSubmission, async (c) => {
      const outcome = store.beginGeneration(c.req.valid('json'))
      if (!outcome.request) return c.json({ error: outcome.error, workspace: store.read() }, 409)

      const { result, status } = await finishGeneration(outcome.request, outcome.started)
      return c.json(result, status)
    })
    .put('/api/creations/:id/selection', candidateSelection, (c) => {
      const result = store.selectCandidate(c.req.param('id'), c.req.valid('json').versionId)
      if (!result.creation) return c.json({ error: result.error }, result.status)
      return c.json(result.creation, 200)
    })
    .patch('/api/creations/:id/view', viewUpdate, (c) => {
      const result = store.updateCreationView(c.req.param('id'), c.req.valid('json'))
      if (!result.workspace) return c.json({ error: result.error, workspace: store.read() }, result.status)
      return c.json(result.workspace, 200)
    })
    .post('/api/creations/:id/edits', editSubmission, async (c) => {
      const outcome = store.beginEdit(c.req.param('id'), c.req.valid('json'))
      if (!outcome.request) return c.json({ error: outcome.error, workspace: store.read() }, outcome.status)
      const { result, status } = await finishGeneration(outcome.request, outcome.started)
      return c.json(result, status)
    })
    .post('/api/creations/:id/decisions', editDecision, (c) => {
      const result = store.decideEdit(c.req.param('id'), c.req.valid('json'))
      if (!result.workspace) return c.json({ error: result.error, workspace: store.read() }, result.status)
      return c.json(result.workspace, 200)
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

async function runCandidateGeneration(store: WorkspaceStore, generate: GenerateCandidates, request: CreationRequest) {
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

async function runEdit(store: WorkspaceStore, edit: EditImage, request: EditRequest) {
  let image: Uint8Array
  try {
    image = await readFile(store.imagePath(request.sourceVersionId)!)
  } catch {
    store.failGeneration(request.id, '无法读取本轮底图。')
    return
  }
  if (!readPngDimensions(image)) {
    store.failGeneration(request.id, '本轮底图的 PNG 不完整或已损坏。')
    return
  }

  let images: Uint8Array[]
  try {
    images = await edit({ image, prompt: request.prompt })
  } catch (error) {
    store.failGeneration(request.id, error instanceof ImageServiceError ? error.message : '无法从图像服务获取修改稿。')
    return
  }
  if (images.length !== 1) {
    store.failGeneration(request.id, '图像服务未返回一张修改稿。')
    return
  }
  const [result] = images
  if (!readPngDimensions(result)) {
    store.failGeneration(request.id, '图像服务返回的修改稿 PNG 不完整或已损坏。')
    return
  }
  try {
    await store.completeEdit(request, result)
  } catch {
    store.failGeneration(request.id, '无法保存修改稿。')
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
    (!('draftVersion' in value) || isDraftWriteVersion(value.draftVersion))
}

function isEditSubmission(value: unknown): value is EditSubmission {
  return isCandidateSubmission(value) && 'sourceVersionId' in value && isId(value.sourceVersionId)
}

function isViewUpdate(value: unknown): value is CreationViewUpdate {
  if (typeof value !== 'object' || value === null || (!('instruction' in value) && !('viewedVersionId' in value))) return false
  if (Object.keys(value).some((key) => key !== 'instruction' && key !== 'viewedVersionId' && key !== 'draftVersion')) return false
  return (!('instruction' in value) || (typeof value.instruction === 'string' && value.instruction.length <= promptLimit)) &&
    (!('viewedVersionId' in value) || value.viewedVersionId === null || isId(value.viewedVersionId)) &&
    (!('draftVersion' in value) || ('instruction' in value && isDraftWriteVersion(value.draftVersion)))
}

function isEditDecision(value: unknown): value is EditDecision {
  return typeof value === 'object' && value !== null && 'versionId' in value && isId(value.versionId) &&
    'decision' in value && (value.decision === 'adopt' || value.decision === 'revise')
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
  if ('newCreationOpen' in value && value.newCreationOpen === false) {
    return !('prompt' in value) && 'draftVersion' in value && isDraftVersion(value.draftVersion)
  }
  return (!('newCreationOpen' in value) || value.newCreationOpen === true) &&
    (!('draftVersion' in value) || ('prompt' in value && isDraftWriteVersion(value.draftVersion)))
}
