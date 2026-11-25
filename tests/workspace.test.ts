import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openWorkspaceStore } from '../server/workspace-store.ts'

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
    })
    const saved = {
      creation: null,
      newDraft: { prompt },
      draftVersion: { id: firstDraftId, revision: 1 },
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
    })

    const invalid = await app.request('/api/workspace', request({ prompt: 37 }))
    assert.equal(invalid.status, 400)
    assert.deepEqual(await (await app.request('/api/workspace')).json(), {
      creation: null,
      newDraft: { prompt },
      draftVersion: { id: firstDraftId, revision: 1 },
    })

    const cleared = await app.request('/api/workspace', request({ prompt: '' }))
    assert.equal(cleared.status, 200)
    assert.deepEqual(await cleared.json(), {
      creation: null,
      newDraft: { prompt: '' },
      draftVersion: { id: firstDraftId, revision: 2 },
    })

    const updated = await app.request('/api/workspace', request({ prompt }))
    assert.equal(updated.status, 200)

    const closed = await app.request('/api/workspace', request({ newCreationOpen: false }))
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

  const discarded = await app.request('/api/workspace', request({ newCreationOpen: false }))
  assert.equal(discarded.status, 200)
  const late = await app.request('/api/workspace', request({
    prompt: '仍在浏览器等待保存的草稿',
    draftVersion: { ...draftVersion, revision: 3 },
  }))
  assert.equal(late.status, 409)
  assert.equal((await late.json()).workspace.newDraft, null)
})

test('an existing SQLite draft is preserved when draft revisions are introduced', (t) => {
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
})

function request(update: Record<string, unknown>) {
  return {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(update),
  }
}
