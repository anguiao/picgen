import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { createApp } from '../server/app.ts'
import { startServer } from '../server/http.ts'
import { createImageEditor, createImageGenerator, ImageServiceError } from '../server/openai-images.ts'
import { readPngDimensions } from '../server/png.ts'
import { openWorkspaceStore } from '../server/workspace-store.ts'
import { candidatePngs, portraitPng, solidPng } from './candidate-pngs.ts'

test('the workspace saves an exact draft before a creation exists and restores it after reopening SQLite', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  const prompt = '  竖版海报 🎨\n雾蓝背景。  '
  let firstDraftId: string

  {
    using store = openWorkspaceStore(dataDirectory)
    const app = createApp(store)

    const initial = await state()
    firstDraftId = initial.draftVersion.id
    assert.deepEqual(initial, {
      creation: null,
      newDraft: null,
      draftVersion: { id: firstDraftId, revision: 0 },
      request: null,
    })
    const saved = {
      creation: null,
      newDraft: { prompt },
      draftVersion: { id: firstDraftId, revision: 1 },
      request: null,
    }
    assert.deepEqual(await patch({ prompt }), saved)
    assert.deepEqual(await patch({ newCreationOpen: true }), saved)

    async function state() {
      return (await app.request('/api/workspace')).json()
    }

    async function patch(update: Record<string, unknown>) {
      const response = await app.request('/api/workspace', request(update))
      assert.equal(response.status, 200)
      return response.json()
    }
  }

  {
    using store = openWorkspaceStore(dataDirectory)
    const app = createApp(store)
    assert.deepEqual(await (await app.request('/api/workspace')).json(), {
      creation: null,
      newDraft: { prompt },
      draftVersion: { id: firstDraftId, revision: 1 },
      request: null,
    })

    const invalid = await app.request('/api/workspace', request({ prompt: 37 }))
    assert.equal(invalid.status, 400)
    assert.deepEqual(await (await app.request('/api/workspace')).json(), {
      creation: null,
      newDraft: { prompt },
      draftVersion: { id: firstDraftId, revision: 1 },
      request: null,
    })

    const cleared = await app.request('/api/workspace', request({ prompt: '' }))
    assert.equal(cleared.status, 200)
    assert.deepEqual(await cleared.json(), {
      creation: null,
      newDraft: { prompt: '' },
      draftVersion: { id: firstDraftId, revision: 2 },
      request: null,
    })

    const updated = await app.request('/api/workspace', request({ prompt }))
    assert.equal(updated.status, 200)

    const closed = await app.request('/api/workspace', request({
      newCreationOpen: false, draftVersion: (await updated.json()).draftVersion,
    }))
    assert.equal(closed.status, 200)
    const closedState = await closed.json()
    assert.equal(closedState.newDraft, null)
    assert.notEqual(closedState.draftVersion.id, firstDraftId)

    const opened = await app.request('/api/workspace', request({ newCreationOpen: true }))
    assert.equal(opened.status, 200)
    assert.deepEqual(await opened.json(), { ...closedState, newDraft: { prompt: '' } })
  }
})

test('late saves cannot replace a newer revision or restore a discarded draft', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  using store = openWorkspaceStore(dataDirectory)
  const app = createApp(store)
  const { draftVersion } = await (await app.request('/api/workspace')).json()
  const latest = { prompt: '第二段', draftVersion: { ...draftVersion, revision: 2 } }
  const old = { prompt: '第一段', draftVersion: { ...draftVersion, revision: 1 } }

  const saved = await app.request('/api/workspace', request(latest))
  assert.equal(saved.status, 200)
  const retry = await app.request('/api/workspace', request(latest))
  assert.equal(retry.status, 200)
  const stale = await app.request('/api/workspace', request(old))
  assert.equal(stale.status, 409)
  assert.deepEqual((await stale.json()).workspace.newDraft, { prompt: latest.prompt })
  const legacy = await app.request('/api/workspace', request({ ...old, draftVersion: { ...draftVersion, revision: 3 } }))
  assert.equal(legacy.status, 409)
  assert.deepEqual((await legacy.json()).workspace, await saved.json())

  assert.equal((await app.request('/api/workspace', request({ newCreationOpen: false }))).status, 400)
  const oldDiscard = await app.request('/api/workspace', request({ newCreationOpen: false, draftVersion }))
  assert.equal(oldDiscard.status, 409)
  assert.deepEqual((await oldDiscard.json()).workspace.newDraft, { prompt: latest.prompt })
  const discarded = await app.request('/api/workspace', request({ newCreationOpen: false, draftVersion: latest.draftVersion }))
  assert.equal(discarded.status, 200)
  const late = await app.request('/api/workspace', request({
    prompt: '仍在浏览器等待保存的草稿',
    draftVersion: { ...draftVersion, revision: 3 },
  }))
  assert.equal(late.status, 409)
  assert.equal((await late.json()).workspace.newDraft, null)
})

test('a migrated SQLite draft is preserved against conflicting legacy writes, including after it is cleared', (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))

  {
    using previous = new DatabaseSync(join(dataDirectory, 'workspace.sqlite'))
    previous.exec(`
      CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK (id = 1), new_prompt TEXT) STRICT;
      INSERT INTO workspace (id, new_prompt) VALUES (1, '已保存的草稿');
    `)
  }

  using store = openWorkspaceStore(dataDirectory)
  const restored = store.read()
  assert.deepEqual(restored.newDraft, { prompt: '已保存的草稿' })
  assert.match(restored.draftVersion.id, /^[0-9a-f-]{36}$/)
  assert.equal(restored.draftVersion.revision, 0)
  const { id } = restored.draftVersion
  const version = { id, revision: 2 }
  assert.equal(store.update({ prompt: '旧缓存中的另一段文字', draftVersion: version }), undefined)
  assert.deepEqual(store.read(), restored)
  assert.deepEqual(store.update({ prompt: '已保存的草稿', draftVersion: version })?.draftVersion, version)

  const cleared = store.update({ prompt: '', draftVersion: { id, revision: 3, baseRevision: 2 } })
  assert.deepEqual(cleared?.newDraft, { prompt: '' })
  assert.equal(store.update({ prompt: '清空前的文字', draftVersion: { id, revision: 4 } }), undefined)
  assert.deepEqual(store.read(), cleared)
})

test('the OpenAI provider sends the Flare Images API request and returns the original decoded PNG bytes', async () => {
  const prompt = '  竖版海报\n保留原文。  '
  let calls = 0
  const generate = createImageGenerator('test-key', async (url, options) => {
    calls++
    assert.equal(url, 'https://api.openai.com/v1/images/generations')
    assert.equal(options?.method, 'POST')
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer test-key')
    assert.equal(new Headers(options?.headers).get('content-type'), 'application/json')
    assert.deepEqual(JSON.parse(String(options?.body)), {
      model: 'gpt-image-2.6-flare',
      prompt,
      n: 2,
      size: 'auto',
      output_format: 'png',
    })
    return Response.json({ data: candidatePngs.map((png) => ({ b64_json: png.toString('base64') })) })
  })
  assert.deepEqual(await generate(prompt), candidatePngs)
  assert.equal(calls, 1)
})

test('provider errors distinguish known causes without reflecting response messages or credentials', async () => {
  const fakeKey = 'fake-credential-sent-to-the-provider'
  const scenarios = [
    { status: 400, code: 'billing_hard_limit_reached', reason: '账单已达到支出上限' },
    { status: 429, code: 'insufficient_quota', reason: '可用额度不足' },
    { status: 403, code: 'model_not_found', reason: '无法访问所请求的图像模型' },
    { status: 401, code: 'invalid_api_key', reason: '认证失败' },
    { status: 429, code: 'rate_limit_exceeded', reason: '请求过于频繁' },
    { status: 400, code: 'invalid_value', reason: '输入或参数无效' },
    { status: 418, code: fakeKey, reason: '图像服务请求失败（418）。' },
  ]

  for (const { status, code, reason } of scenarios) {
    const generate = createImageGenerator(fakeKey, async () => Response.json({
      error: { code, message: `raw server message with Authorization: Bearer ${fakeKey}` },
    }, { status }))
    await assert.rejects(generate('测试错误处理'), (error: Error) => {
      assert.ok(error.message.includes(reason), error.message)
      assert.ok(error.message.includes(String(status)), error.message)
      assert.ok(!error.message.includes(fakeKey), error.message)
      assert.ok(!error.message.includes('Authorization'), error.message)
      return true
    })
  }

  const generate = createImageGenerator(fakeKey, async () => new Response(fakeKey, { status: 502 }))
  await assert.rejects(generate('测试非 JSON 错误'), { message: '图像服务请求失败（502）。' })
})

test('candidate generation is recorded before calling the provider, deduplicated and saved as a group', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  using store = openWorkspaceStore(dataDirectory)
  const started = Promise.withResolvers<string>()
  const images = Promise.withResolvers<Uint8Array[]>()
  let calls = 0
  const app = createApp(store, (prompt: string) => {
    calls++
    started.resolve(prompt)
    assert.equal(store.read().request?.status, 'running')
    return images.promise
  })
  const prompt = '  竖版海报 🎨\n请保留原文。  '
  const draftVersion = store.read().draftVersion
  const submission = { prompt, requestId: randomUUID(), draftVersion }
  const invalid = await app.request('/api/creations', json('POST', { ...submission, prompt: '  ' }))
  assert.equal(invalid.status, 400)
  const first = app.request('/api/creations', json('POST', submission))
  assert.equal(await Promise.race([started.promise, Promise.resolve(first).then((response) => response.status)]), prompt)
  const during = await (await app.request('/api/workspace')).json()
  assert.equal(during.creation, null)
  assert.deepEqual(during.newDraft, { prompt })
  assert.equal(during.request.id, submission.requestId)
  assert.equal(during.request.prompt, prompt)
  assert.equal(during.request.status, 'running')
  const lookup = await app.request(`/api/generation-requests/${submission.requestId}`)
  assert.equal(lookup.headers.get('cache-control'), 'no-store')
  assert.deepEqual((await lookup.json()).request, during.request)
  const replay = await app.request('/api/creations', json('POST', submission))
  assert.equal(replay.status, 202)
  assert.deepEqual((await replay.json()).request, during.request)
  const changedReplay = await app.request('/api/creations', json('POST', { ...submission, prompt: '不同描述' }))
  assert.equal(changedReplay.status, 409)
  const other = await app.request('/api/creations', json('POST', { ...submission, requestId: randomUUID() }))
  assert.equal(other.status, 409)
  assert.equal((await app.request('/api/workspace', request({ newCreationOpen: false, draftVersion: during.draftVersion }))).status, 409)

  images.resolve(candidatePngs)
  const success = await first
  assert.equal(success.status, 201)
  const result = await success.json()
  const { workspace, creation } = result
  assert.equal(calls, 1)
  assert.equal(workspace.newDraft, null)
  assert.equal(workspace.request.status, 'completed')
  assert.notEqual(workspace.draftVersion.id, draftVersion.id)
  assert.deepEqual(workspace.creation, creation)
  assert.equal(creation.prompt, prompt)
  assert.equal(creation.currentBaseVersionId, null)
  assert.deepEqual(creation.candidates.map((candidate: { choice: string }) => candidate.choice), ['A', 'B'])
  assert.equal(readdirSync(join(dataDirectory, 'images')).length, 2)
  const [a, b] = creation.candidates
  for (const [index, candidate] of [a, b].entries()) {
    const picture = await app.request(`/api/versions/${candidate.id}/image`)
    assert.equal(picture.status, 200)
    assert.equal(picture.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await picture.arrayBuffer()), candidatePngs[index])
  }
  assert.equal((await app.request(`/api/versions/${randomUUID()}/image`)).status, 404)

  const selection = `/api/creations/${creation.id}/selection`
  const foreign = await app.request(selection, json('PUT', { versionId: randomUUID() }))
  assert.equal(foreign.status, 404)
  const selected = await app.request(selection, json('PUT', { versionId: b.id }))
  assert.equal(selected.status, 200)
  const selectedCreation = await selected.json()
  assert.equal(selectedCreation.currentBaseVersionId, b.id)
  const repeated = await app.request(selection, json('PUT', { versionId: b.id }))
  assert.equal(repeated.status, 200)
  assert.deepEqual(await repeated.json(), selectedCreation)
  assert.equal((await app.request(selection, json('PUT', { versionId: a.id }))).status, 409)
  assert.deepEqual(store.read().creation, selectedCreation)
  const lateSave = await app.request('/api/workspace', request({
    prompt,
    draftVersion: { ...draftVersion, revision: 9 },
  }))
  assert.equal(lateSave.status, 409)
  assert.equal(store.read().newDraft, null)
  const completedReplay = await app.request('/api/creations', json('POST', submission))
  assert.equal(completedReplay.status, 200)
  assert.equal((await completedReplay.json()).creation.id, creation.id)
  assert.equal(calls, 1)
})

test('a generation lookup returns the original creation after the workspace moves on', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  using store = openWorkspaceStore(dataDirectory)
  const calls: string[] = []
  const app = createApp(store, async prompt => {
    calls.push(prompt)
    return candidatePngs
  })
  const first = { requestId: randomUUID(), prompt: '第一张海报' }
  const original = await (await app.request('/api/creations', json('POST', first))).json()
  await app.request('/api/creations', json('POST', { requestId: randomUUID(), prompt: '第二张海报' }))
  const latest = store.read()
  assert.notEqual(latest.creation?.id, original.creation.id)

  const found = await app.request(`/api/generation-requests/${first.requestId}`)
  assert.equal(found.status, 200)
  assert.deepEqual(await found.json(), { request: original.request, creation: original.creation, workspace: latest })
  const absent = await app.request(`/api/generation-requests/${randomUUID()}`)
  assert.equal(absent.status, 404)
  assert.deepEqual(await absent.json(), { request: null, workspace: latest })
  assert.deepEqual(store.read(), latest)
  assert.deepEqual(calls, ['第一张海报', '第二张海报'])
})

test('a failed candidate batch keeps the original creation and cleans up its unpublished files', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  using store = openWorkspaceStore(dataDirectory)
  let output = candidatePngs
  let calls = 0
  const app = createApp(store, async () => {
    calls++
    return output
  })
  const create = (requestId: string, prompt: string) => app.request('/api/creations', json('POST', { requestId, prompt }))
  const original = await create(randomUUID(), '之前的创作')
  assert.equal(original.status, 201)
  const { creation: { id, candidates } } = await original.json()
  const selected = await app.request(`/api/creations/${id}/selection`, json('PUT', { versionId: candidates[0].id }))
  assert.equal(selected.status, 200)
  const oldCreation = await selected.json()
  const directory = join(dataDirectory, 'images')
  const oldFiles = readdirSync(directory)
  output = candidatePngs.slice(0, 1)
  const failedId = randomUUID()
  const wrongCount = await create(failedId, '新作的原文')
  assert.equal((await wrongCount.json()).request.status, 'failed')
  assert.deepEqual(store.read().newDraft, { prompt: '新作的原文' })
  assert.deepEqual(store.read().creation, oldCreation)
  assert.deepEqual(readdirSync(directory), oldFiles)
  const repeatedFailure = await create(failedId, '新作的原文')
  assert.equal((await repeatedFailure.json()).request.status, 'failed')
  assert.equal(calls, 2)
  const returned = await app.request('/api/workspace', request({ newCreationOpen: false, draftVersion: store.read().draftVersion }))
  assert.equal(returned.status, 200)
  assert.deepEqual((await returned.json()).creation, oldCreation)
  assert.equal(store.read().newDraft, null)
  assert.equal(store.read().request, null)

  output = candidatePngs
  const writeFailureId = randomUUID()
  const blockedPath = join(directory, `${writeFailureId}-B.png`)
  mkdirSync(blockedPath)
  const writeFailure = await create(writeFailureId, '第二张图片无法写入')
  assert.equal((await writeFailure.json()).request.status, 'failed')
  assert.deepEqual(store.read().creation, oldCreation)
  assert.deepEqual(readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => entry.name), oldFiles)
  rmSync(blockedPath, { recursive: true })

  using db = new DatabaseSync(join(dataDirectory, 'workspace.sqlite'))
  db.exec(`CREATE TRIGGER reject_new_candidate BEFORE INSERT ON versions
    BEGIN SELECT RAISE(ABORT, 'no candidate inserts'); END;`)
  const rejected = await create(randomUUID(), '修改后的新要求')
  assert.equal((await rejected.json()).request.status, 'failed')
  assert.deepEqual(store.read().creation, oldCreation)
  assert.deepEqual(readdirSync(directory), oldFiles)
  db.exec('DROP TRIGGER reject_new_candidate')

  const replacement = await create(randomUUID(), '修改后的新要求')
  assert.equal(replacement.status, 201)
  const { creation: newCreation } = await replacement.json()
  assert.notEqual(newCreation.id, id)
  assert.deepEqual(store.read().creation, newCreation)
  assert.equal((await app.request(`/api/versions/${candidates[0].id}/image`)).status, 200)
  assert.equal((await app.request(`/api/creations/${newCreation.id}/selection`, json('PUT', {
    versionId: candidates[0].id,
  }))).status, 404)
  assert.equal(readdirSync(directory).length, 4)
  assert.equal(calls, 5)
})

test('incomplete or invalid PNG candidates fail without replacing an existing creation', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  using store = openWorkspaceStore(dataDirectory)
  let output = candidatePngs
  const app = createApp(store, async () => output)
  const create = (prompt: string) => app.request('/api/creations', json('POST', { requestId: randomUUID(), prompt }))

  assert.equal((await create('原作')).status, 201)
  const original = store.read().creation
  const images = join(dataDirectory, 'images')
  const files = readdirSync(images)
  const png = candidatePngs[0]
  const brokenPayload = Buffer.from(png)
  brokenPayload[42] ^= 1
  const zeroWidth = Buffer.from(png)
  zeroWidth.writeUInt32BE(0, 16)
  zeroWidth.writeUInt32BE(crc32(zeroWidth.subarray(12, 29)), 29)
  const invalidStream = Buffer.from(brokenPayload)
  invalidStream.writeUInt32BE(crc32(invalidStream.subarray(37, 57)), 57)

  assert.deepEqual(readPngDimensions(png), { width: 2, height: 2 })

  for (const invalid of [png.subarray(0, 8), png.subarray(0, -4), brokenPayload, zeroWidth, invalidStream]) {
    output = [png, invalid]
    const prompt = '应保留这段描述'
    const failure = await create(prompt)
    const result = await failure.json()
    assert.equal(result.request.status, 'failed')
    assert.match(result.request.error, /PNG/)
    assert.deepEqual(store.read().creation, original)
    assert.deepEqual(store.read().newDraft, { prompt })
    assert.deepEqual(readdirSync(images), files)
  }
})

test('a second service cannot interrupt generation owned by the running workspace', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  const providerStarted = Promise.withResolvers<void>()
  const output = Promise.withResolvers<Uint8Array[]>()
  const live = await startServer({
    dataDirectory,
    port: 0,
    serveFrontend: false,
    generateCandidates: () => {
      providerStarted.resolve()
      return output.promise
    },
  })
  const url = new URL(live.url)
  const pending = fetch(new URL('/api/creations', url), json('POST', { requestId: randomUUID(), prompt: '进行中的请求' }))

  try {
    await providerStarted.promise
    await assert.rejects(startServer({ dataDirectory, port: Number(url.port), serveFrontend: false }))
    const current = await (await fetch(new URL('/api/workspace', url))).json()
    assert.equal(current.request.status, 'running')
    await assert.rejects(async () => {
      const second = await startServer({ dataDirectory, port: 0, serveFrontend: false })
      await second.close()
    }, /workspace.*in use/i)
    output.resolve(candidatePngs)
    assert.equal((await pending).status, 201)
  } finally {
    output.resolve(candidatePngs)
    await pending
    await live.close()
  }

  const reopened = await startServer({ dataDirectory, port: 0, serveFrontend: false })
  try {
    const saved = await (await fetch(new URL('/api/workspace', reopened.url))).json()
    assert.equal(saved.request.status, 'completed')
    assert.equal(saved.creation.candidates.length, 2)
  } finally {
    await reopened.close()
  }
})

test('reopening after a process crash interrupts the uncommitted batch and removes its orphan PNG', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  const submission = { requestId: randomUUID(), prompt: '  提交的描述\n仍然保留  ' }

  const serverModule = new URL('../server/http.ts', import.meta.url).href
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { startServer } from ${JSON.stringify(serverModule)}
    const server = await startServer({
      dataDirectory: process.argv[1], port: 0, serveFrontend: false,
      generateCandidates() {
        process.send('running')
        return new Promise(() => {})
      }
    })
    process.send(server.url)
  `, dataDirectory], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit')
  try {
    const [url] = await Promise.race([once(child, 'message'), exited])
    assert.equal(typeof url, 'string')
    const running = once(child, 'message')
    const pending = fetch(new URL('/api/creations', url), json('POST', submission))
    const message = await Promise.race([running, pending, exited])
    assert.ok(Array.isArray(message) && message[0] === 'running')
    const aborted = assert.rejects(pending)
    await assert.rejects(startServer({ dataDirectory, port: 0, serveFrontend: false }), /workspace.*in use/i)
    writeFileSync(join(dataDirectory, 'images', `${submission.requestId}-A.png`), candidatePngs[0])
    child.kill('SIGKILL')
    await aborted
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }

  {
    using store = openWorkspaceStore(dataDirectory)
    let calls = 0
    const app = createApp(store, async () => {
      calls++
      return candidatePngs
    })
    const state = await (await app.request('/api/workspace')).json()
    assert.equal(state.request.id, submission.requestId)
    assert.equal(state.request.status, 'interrupted')
    assert.equal(state.request.prompt, submission.prompt)
    assert.deepEqual(state.newDraft, { prompt: submission.prompt })
    assert.equal(state.creation, null)
    assert.deepEqual(readdirSync(join(dataDirectory, 'images')), [])
    assert.equal((await (await app.request('/api/creations', json('POST', submission))).json()).request.status, 'interrupted')
    assert.equal(calls, 0)
    const retried = await app.request('/api/creations', json('POST', { ...submission, requestId: randomUUID() }))
    assert.equal(retried.status, 201)
    assert.equal(calls, 1)
  }

  using store = openWorkspaceStore(dataDirectory)
  assert.equal(store.read().request?.status, 'completed')
  assert.equal(store.read().creation?.candidates.length, 2)
  assert.deepEqual(readdirSync(join(dataDirectory, 'images')).length, 2)
})

test('the OpenAI editor uploads the exact source PNG and complete instruction as multipart', async () => {
  const prompt = '  将背景改为雾蓝。\n保留原文。  '
  const source = solidPng(1536, 1024)
  const edit = createImageEditor('test-key', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/images/edits')
    const request = new Request(url, options)
    assert.equal(request.method, 'POST')
    assert.match(request.headers.get('content-type')!, /^multipart\/form-data; boundary=/)
    assert.equal(request.headers.get('authorization'), 'Bearer test-key')
    const form = await request.formData()
    const image = form.get('image[]')
    assert.ok(image instanceof File)
    assert.equal(image.type, 'image/png')
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), source)
    form.delete('image[]')
    assert.deepEqual(Object.fromEntries(form), {
      model: 'gpt-image-2.6-sunburst', prompt, n: '1', size: 'auto', output_format: 'png',
    })
    return Response.json({ data: [{ b64_json: portraitPng.toString('base64') }] })
  })
  assert.deepEqual(await edit({ image: source, prompt }), [portraitPng])
})

test('the OpenAI editor distinguishes size errors without exposing provider details or retrying', async () => {
  const fakeKey = 'fake-credential-sent-to-the-provider'
  let calls = 0
  for (const [param, reason] of [['size', '图像服务不接受本次请求的尺寸设置。'], ['prompt', '图像服务判定输入或参数无效。']]) {
    const edit = createImageEditor(fakeKey, async () => {
      calls++
      return Response.json({
        error: { code: 'invalid_value', param, message: `raw server message with Authorization: Bearer ${fakeKey}` },
      }, { status: 400 })
    })
    await assert.rejects(edit({ image: portraitPng, prompt: '测试错误处理' }), {
      message: `图像服务请求失败（400）。${reason}`,
    })
  }
  assert.equal(calls, 2)
})

test('a 1448x1086 base can adopt a 1536x1024 edit and use its original PNG in the next auto request', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  using store = openWorkspaceStore(dataDirectory)
  const source = solidPng(1448, 1086)
  const output = solidPng(1536, 1024, 80)
  const prompt = '  背景改为雾蓝。\n保留内容和构图。  '
  const calls: { size: FormDataEntryValue | null; prompt: FormDataEntryValue | null; image: Buffer }[] = []
  const edit = createImageEditor('test-key', async (url, options) => {
    const form = await new Request(url, options).formData()
    const image = form.get('image[]') as File
    const size = form.get('size')
    calls.push({ size, prompt: form.get('prompt'), image: Buffer.from(await image.arrayBuffer()) })
    if (size !== 'auto') {
      return Response.json({ error: { code: 'invalid_value', param: 'size' } }, { status: 400 })
    }
    return Response.json({ data: [{ b64_json: output.toString('base64') }] })
  })
  const app = createApp(store, async () => [candidatePngs[0], source], edit)
  const { creation } = await (await app.request('/api/creations', json('POST', {
    requestId: randomUUID(), prompt: '初始海报',
  }))).json()
  const path = `/api/creations/${creation.id}`
  const sourceVersionId = creation.candidates[1].id
  assert.equal((await app.request(`${path}/selection`, json('PUT', { versionId: sourceVersionId }))).status, 200)

  const submission = { requestId: randomUUID(), sourceVersionId, prompt }
  const response = await app.request(`${path}/edits`, json('POST', submission))
  assert.equal(response.status, 201)
  const result = await response.json()
  assert.equal(result.creation.currentBaseVersionId, sourceVersionId)
  const pending = result.creation.versions.at(-1)
  assert.equal(result.creation.pendingVersionId, pending.id)
  assert.notEqual(pending.id, sourceVersionId)
  assert.equal(pending.parentVersionId, sourceVersionId)
  assert.equal(pending.status, 'pending')
  const png = await app.request(`/api/versions/${pending.id}/image`)
  assert.equal(png.status, 200)
  const saved = Buffer.from(await png.arrayBuffer())
  assert.deepEqual(readPngDimensions(saved), { width: 1536, height: 1024 })
  assert.deepEqual(saved, output)
  assert.equal((await app.request(`${path}/edits`, json('POST', submission))).status, 200)
  assert.deepEqual(calls, [{ size: 'auto', prompt, image: source }])

  const adoption = await app.request(`${path}/decisions`, json('POST', { versionId: pending.id, decision: 'adopt' }))
  assert.equal(adoption.status, 200)
  const adopted = (await adoption.json()).creation
  assert.equal(adopted.currentBaseVersionId, pending.id)
  assert.equal(adopted.pendingVersionId, null)
  assert.equal(adopted.versions.at(-1).status, 'adopted')
  const download = await app.request(`/api/versions/${adopted.currentBaseVersionId}/image`)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), output)

  const nextPrompt = '保留修改稿的背景，增加标题。'
  const next = await app.request(`${path}/edits`, json('POST', {
    requestId: randomUUID(), sourceVersionId: pending.id, prompt: nextPrompt,
  }))
  assert.equal(next.status, 201)
  const nextResult = (await next.json()).creation
  assert.equal(nextResult.currentBaseVersionId, pending.id)
  assert.equal(nextResult.versions.at(-1).id, nextResult.pendingVersionId)
  assert.equal(nextResult.versions.at(-1).parentVersionId, pending.id)
  assert.deepEqual(calls, [{ size: 'auto', prompt, image: source }, { size: 'auto', prompt: nextPrompt, image: output }])
})

test('edits are bound to the current base, deduplicated, and branch when a result is rejected', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  using store = openWorkspaceStore(dataDirectory)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<Uint8Array[]>()
  const calls: Array<{ image: Uint8Array; prompt: string }> = []
  const app = createApp(store, async () => candidatePngs, (input) => {
    calls.push(input)
    assert.equal(store.read().request?.status, 'running')
    started.resolve()
    return calls.length === 1 ? finish.promise : Promise.resolve([candidatePngs[0]])
  })
  const { creation } = await (await app.request('/api/creations', json('POST', {
    requestId: randomUUID(), prompt: '最初的描述',
  }))).json()
  const [a, b] = creation.candidates
  const path = `/api/creations/${creation.id}`
  const edit = (submission: Record<string, unknown>) => app.request(`${path}/edits`, json('POST', submission))
  const decide = (versionId: string, decision: string) => app.request(`${path}/decisions`, json('POST', { versionId, decision }))
  const prompt = '  换成雾蓝背景。\n保留前景。  '
  const submission = { requestId: randomUUID(), sourceVersionId: b.id, prompt }
  assert.equal((await app.request(`${path}/selection`, json('PUT', { versionId: b.id }))).status, 200)
  assert.equal((await edit({ ...submission, sourceVersionId: a.id })).status, 409)

  const draft = await app.request(`${path}/view`, request({ instruction: prompt }))
  assert.equal(draft.status, 200)
  const view = await app.request(`${path}/view`, request({ viewedVersionId: a.id }))
  assert.equal(view.status, 200)
  assert.equal((await view.json()).creation.instruction, prompt)
  assert.equal((await app.request(`${path}/view`, request({ viewedVersionId: randomUUID() }))).status, 404)
  const draftUpdate = await app.request(`${path}/view`, request({ instruction: '更新草稿' }))
  const drafted = (await draftUpdate.json()).creation
  assert.equal(drafted.viewedVersionId, a.id)
  const clearedView = await app.request(`${path}/view`, request({ viewedVersionId: null }))
  assert.equal((await clearedView.json()).creation.instruction, '更新草稿')

  const legacyVersion = { ...drafted.editDraftVersion, revision: drafted.editDraftVersion.revision + 1 }
  const conflicting = await app.request(`${path}/view`, request({ instruction: prompt, draftVersion: legacyVersion }))
  assert.equal(conflicting.status, 409)
  assert.equal(store.read().creation?.instruction, '更新草稿')
  const draftVersion = { ...legacyVersion, baseRevision: drafted.editDraftVersion.revision }
  const pending = app.request(`${path}/edits`, json('POST', { ...submission, draftVersion }))
  try {
    assert.equal(await Promise.race([started.promise, Promise.resolve(pending).then((response) => response.status)]), undefined)
    const during = store.read()
    assert.equal(during.request?.kind, 'edit')
    assert.equal(during.creation?.instruction, prompt)
    assert.equal(during.creation?.currentBaseVersionId, b.id)
    assert.equal((await edit(submission)).status, 202)
    assert.equal((await edit({ ...submission, prompt: '伪造的重复请求' })).status, 409)
    assert.equal((await edit({ ...submission, requestId: randomUUID() })).status, 409)
    assert.equal((await app.request('/api/creations', json('POST', { requestId: randomUUID(), prompt }))).status, 409)
    assert.deepEqual(calls, [{ image: candidatePngs[1], prompt }])
  } finally {
    finish.resolve([candidatePngs[0]])
  }

  const completed = await pending
  assert.equal(completed.status, 201)
  const first = await completed.json()
  const firstId = first.creation.pendingVersionId
  assert.equal(first.request.resultVersionId, firstId)
  assert.deepEqual(first.creation.versions.at(-1), {
    id: firstId, parentVersionId: b.id, choice: null, number: 1, status: 'pending', prompt,
  })
  assert.equal((await edit({ ...submission, requestId: randomUUID() })).status, 409)
  assert.equal((await decide(a.id, 'adopt')).status, 409)
  assert.equal((await decide(firstId, 'revise')).status, 200)
  assert.equal(store.read().creation?.instruction, prompt)
  assert.equal(store.read().creation?.currentBaseVersionId, b.id)
  assert.equal((await app.request(`${path}/view`, request({
    instruction: '迟到的草稿', draftVersion: drafted.editDraftVersion,
  }))).status, 409)
  assert.equal((await edit(submission)).status, 200)

  const second = await edit({ ...submission, requestId: randomUUID(), prompt: '改为暖灰' })
  assert.equal(second.status, 201)
  const secondId = (await second.json()).creation.pendingVersionId
  assert.equal((await decide(firstId, 'adopt')).status, 409)
  const adopted = await decide(secondId, 'adopt')
  assert.equal(adopted.status, 200)
  const final = (await adopted.json()).creation
  assert.equal(final.pendingVersionId, null)
  assert.equal(final.currentBaseVersionId, secondId)
  assert.equal(final.instruction, '')
  assert.deepEqual(final.versions.slice(2).map(({ parentVersionId, number, status }: typeof final.versions[number]) =>
    [parentVersionId, number, status]), [[b.id, 1, 'rejected'], [b.id, 2, 'adopted']])
  const download = await app.request(`/api/versions/${secondId}/image`)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), candidatePngs[0])
  assert.equal((await edit({ ...submission, requestId: randomUUID() })).status, 409)
  assert.equal((await edit({ ...submission, requestId: randomUUID(), sourceVersionId: secondId })).status, 201)
  assert.deepEqual(calls.map(({ image }) => image), [candidatePngs[1], candidatePngs[1], candidatePngs[0]])
})

test('failed edits preserve the current base and exact submitted instruction for manual retry', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  using store = openWorkspaceStore(dataDirectory)
  const outcomes = [new ImageServiceError('图像服务拒绝本轮。'), [], candidatePngs, [Buffer.from('broken')], [portraitPng], [portraitPng]]
  let calls = 0
  const app = createApp(store, async () => [candidatePngs[0], portraitPng], async (input) => {
    calls++
    assert.deepEqual(input.image, portraitPng)
    const result = outcomes.shift()!
    if (result instanceof Error) throw result
    return result
  })
  const { creation } = await (await app.request('/api/creations', json('POST', {
    requestId: randomUUID(), prompt: '最初的描述',
  }))).json()
  const sourceVersionId = creation.candidates[1].id
  const path = `/api/creations/${creation.id}`
  await app.request(`${path}/selection`, json('PUT', { versionId: sourceVersionId }))
  const prompt = '  本轮精修原文。\n保留空白。  '
  const files = readdirSync(join(dataDirectory, 'images'))
  using db = new DatabaseSync(join(dataDirectory, 'workspace.sqlite'))
  db.exec(`CREATE TRIGGER reject_edit BEFORE INSERT ON versions WHEN NEW.parent_version_id IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'no edit inserts'); END;`)

  for (const reason of [/拒绝本轮/, /一张修改稿/, /一张修改稿/, /PNG/, /保存/]) {
    const submission = { requestId: randomUUID(), sourceVersionId, prompt }
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await app.request(`${path}/edits`, json('POST', submission))
      assert.equal(response.status, 200)
      const state = (await response.json()).workspace
      assert.equal(state.request.status, 'failed')
      assert.match(state.request.error, reason)
      assert.equal(state.creation.currentBaseVersionId, sourceVersionId)
      assert.equal(state.creation.pendingVersionId, null)
      assert.equal(state.creation.instruction, prompt)
      assert.equal(state.creation.versions.length, 2)
      assert.deepEqual(readdirSync(join(dataDirectory, 'images')), files)
    }
  }
  assert.equal(calls, 5)
  db.exec('DROP TRIGGER reject_edit')
  assert.equal((await app.request(`${path}/edits`, json('POST', { requestId: randomUUID(), sourceVersionId, prompt }))).status, 201)
  assert.equal(calls, 6)
})

test('an interrupted edit removes only its orphan PNG and leaves the original available for manual retry', async (t) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'picgen-test-'))
  t.after(() => rmSync(dataDirectory, { recursive: true, force: true }))
  let creationId: string
  let sourceVersionId: string
  {
    using store = openWorkspaceStore(dataDirectory)
    const app = createApp(store, async () => candidatePngs)
    const { creation } = await (await app.request('/api/creations', json('POST', {
      requestId: randomUUID(), prompt: '原作',
    }))).json()
    creationId = creation.id
    sourceVersionId = creation.candidates[1].id
    await app.request(`/api/creations/${creationId}/selection`, json('PUT', { versionId: sourceVersionId }))
  }
  const imageDirectory = join(dataDirectory, 'images')
  const originalFiles = readdirSync(imageDirectory)
  const editPath = `/api/creations/${creationId}/edits`
  const submission = { requestId: randomUUID(), sourceVersionId, prompt: '  本轮原文。\n重启后继续。  ' }
  const serverModule = new URL('../server/http.ts', import.meta.url).href
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { startServer } from ${JSON.stringify(serverModule)}
    const server = await startServer({
      dataDirectory: process.argv[1], port: 0, serveFrontend: false,
      editImage() {
        process.send('running')
        return new Promise(() => {})
      }
    })
    process.send(server.url)
  `, dataDirectory], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit')
  try {
    const [url] = await Promise.race([once(child, 'message'), exited])
    assert.equal(typeof url, 'string')
    const running = once(child, 'message')
    const editing = fetch(new URL(editPath, url), json('POST', submission))
    const message = await Promise.race([running, editing, exited])
    assert.ok(Array.isArray(message) && message[0] === 'running')
    const disconnected = assert.rejects(editing)
    writeFileSync(join(imageDirectory, `${submission.requestId}-edit.png`), candidatePngs[0])
    child.kill('SIGKILL')
    await disconnected
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  }

  let resultVersionId: string
  {
    let calls = 0
    using store = openWorkspaceStore(dataDirectory)
    const app = createApp(store, undefined, async () => {
      calls++
      return [candidatePngs[0]]
    })
    const state = await (await app.request('/api/workspace')).json()
    assert.equal(state.request.kind, 'edit')
    assert.equal(state.request.id, submission.requestId)
    assert.equal(state.request.sourceVersionId, sourceVersionId)
    assert.equal(state.request.status, 'interrupted')
    assert.equal(state.request.error, '上次生成中断。')
    assert.equal(state.creation.currentBaseVersionId, sourceVersionId)
    assert.equal(state.creation.pendingVersionId, null)
    assert.equal(state.creation.instruction, submission.prompt)
    assert.deepEqual(readdirSync(imageDirectory), originalFiles)
    const repeated = await app.request(editPath, json('POST', submission))
    assert.equal((await repeated.json()).request.status, 'interrupted')
    assert.equal(calls, 0)
    const retry = await app.request(editPath, json('POST', { ...submission, requestId: randomUUID() }))
    assert.equal(retry.status, 201)
    resultVersionId = (await retry.json()).creation.pendingVersionId
    assert.equal(calls, 1)
  }

  using store = openWorkspaceStore(dataDirectory)
  const restored = store.read()
  assert.equal(restored.request?.status, 'completed')
  assert.equal(restored.creation?.pendingVersionId, resultVersionId)
  assert.equal(restored.creation?.currentBaseVersionId, sourceVersionId)
  assert.equal(restored.creation?.versions.length, 3)
  assert.equal(readdirSync(imageDirectory).length, 3)
})

function request(update: Record<string, unknown>) {
  return json('PATCH', update)
}

function json(method: string, update: Record<string, unknown>) {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(update),
  }
}
