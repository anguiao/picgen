import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { startServer } from '../server/http.ts'
import { candidatePngs } from './candidate-pngs.ts'

async function selectFirstCandidate(request: APIRequestContext, url: string) {
  const response = await request.post(`${url}/api/creations`, {
    data: { requestId: randomUUID(), prompt: '作为底图的海报' },
  })
  const { creation } = await response.json()
  const selected = await request.put(`${url}/api/creations/${creation.id}/selection`, {
    data: { versionId: creation.candidates[0].id },
  })
  expect(selected.status()).toBe(200)
}

for (const field of ['想生成什么图？', '修改意见'] as const) {
  test(`conflicting input in ${field} stays in its tab until the latest draft is loaded`, async ({ context, page }, testInfo) => {
    let calls = 0
    const server = await startServer({
      dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true,
      async generateCandidates() { calls++; return candidatePngs },
      async editImage() { calls++; return [candidatePngs[0]] },
    })
    try {
      if (field === '修改意见') await selectFirstCandidate(context.request, server.url)
      const other = await context.newPage()
      const ours = page.getByRole('textbox', { name: field })
      const theirs = other.getByRole('textbox', { name: field })
      const submit = page.getByRole('button', { name: field === '修改意见' ? '生成修改稿' : '生成 2 张候选' })
      const saved = field === '修改意见' ? '修改意见已保存' : '草稿已保存'
      const localText = '  另一种想法\n保留这些空格。  '
      await Promise.all([page.goto(server.url), other.goto(server.url)])
      await expect(ours).toBeVisible()
      await theirs.fill('另一页先保存的文字')
      await expect(other.getByRole('status')).toHaveText(saved)
      await ours.fill(localText)
      const loadLatest = page.getByRole('button', { name: '载入最新草稿' })
      await expect(loadLatest).toBeVisible()
      await expect(ours).toHaveValue(localText)
      await expect(page.getByRole('status')).toContainText('尚未保存')
      await expect(submit).toBeDisabled()
      await page.reload()
      await expect(ours).toHaveValue(localText)
      await expect(loadLatest).toBeVisible()
      await theirs.fill('另一页随后保存的最终稿')
      await expect(other.getByRole('status')).toHaveText(saved)
      await loadLatest.click()
      await expect(ours).toHaveValue('另一页随后保存的最终稿')
      await expect(loadLatest).toBeHidden()
      await ours.fill('载入后继续编辑')
      await expect(page.getByRole('status')).toHaveText(saved)
      await other.reload()
      await expect(theirs).toHaveValue('载入后继续编辑')
      expect(calls).toBe(field === '修改意见' ? 1 : 0)
    } finally {
      await server.close()
    }
  })

  test(`loading a legacy cache for ${field} preserves both the local text and the saved draft`, async ({ page, request }, testInfo) => {
    const server = await startServer({
      dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true,
      async generateCandidates() { return candidatePngs },
    })
    try {
      if (field === '修改意见') await selectFirstCandidate(request, server.url)
      await page.goto(server.url)
      const input = page.getByRole('textbox', { name: field })
      const saved = '另一页已保存的文字'
      await input.fill(saved)
      await expect(page.getByRole('status')).toContainText('已保存')
      const read = async () => (await request.get(`${server.url}/api/workspace`)).json()
      const before = await read()
      const version = field === '修改意见' ? before.creation.editDraftVersion : before.draftVersion
      const legacy = { prompt: '  升级前的原文\n保留空格。  ', draftVersion: { id: version.id, revision: version.revision + 2 } }
      const key = field === '修改意见' ? 'picgen.pendingEdit' : 'picgen.pendingDraft'
      await page.evaluate(({ key, legacy }) => localStorage.setItem(key, JSON.stringify(legacy)), { key, legacy })

      await page.reload()
      await expect(page.getByRole('status')).toContainText('尚未保存')
      await expect(input).toHaveValue(legacy.prompt)
      expect(await read()).toEqual(before)
      await page.reload()
      await expect(input).toHaveValue(legacy.prompt)
      await page.getByRole('button', { name: '载入最新草稿' }).click()
      await expect(input).toHaveValue(saved)
      await expect(input).toBeEditable()
      expect(await read()).toEqual(before)
    } finally {
      await server.close()
    }
  })
}

test('reloading before a conflict reply keeps the tab’s input even when another tab has saved again', async ({ context, page }, testInfo) => {
  const server = await startServer({ dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true })
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  try {
    const other = await context.newPage()
    await Promise.all([page.goto(server.url), other.goto(server.url)])
    const input = page.getByRole('textbox')
    const theirs = other.getByRole('textbox')
    await expect(input).toBeVisible()
    await theirs.fill('另一页已保存')
    await expect(other.getByRole('status')).toHaveText('草稿已保存')
    await page.route('**/api/workspace', async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue()
      const response = await route.fetch()
      held.resolve()
      await release.promise
      await route.fulfill({ response })
    }, { times: 1 })
    await input.fill('本页还未收到保存结果')
    await held.promise
    await input.fill('本页最后写下的原文')
    await theirs.fill('另一页再次保存')
    await expect(other.getByRole('status')).toHaveText('草稿已保存')
    await page.reload()
    await expect(input).toHaveValue('本页最后写下的原文')
    await expect(page.getByRole('button', { name: '载入最新草稿' })).toBeVisible()
    const state = await (await context.request.get(`${server.url}/api/workspace`)).json()
    expect(state.newDraft).toEqual({ prompt: '另一页再次保存' })
  } finally {
    release.resolve()
    await server.close()
  }
})

test('returning from a stale tab preserves both a newer revision and a replacement draft', async ({ context, page }, testInfo) => {
  const server = await startServer({
    dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true,
    async generateCandidates() { return candidatePngs },
  })
  try {
    await context.request.post(`${server.url}/api/creations`, { data: { requestId: randomUUID(), prompt: '原作' } })
    await page.goto(server.url)
    const open = page.getByRole('button', { name: '新建创作' })
    await open.click()
    const other = await context.newPage()
    await other.goto(server.url)
    const back = other.getByRole('button', { name: '返回当前创作' })
    const ours = page.getByRole('textbox')
    const theirs = other.getByRole('textbox')
    await expect(theirs).toHaveValue('')
    for (const latest of ['第一份草稿的新文字', '重新新建的另一份草稿']) {
      await ours.fill(latest)
      await expect(page.getByRole('status')).toHaveText('草稿已保存')
      const hadDraft = await theirs.inputValue()
      await back.click()
      if (hadDraft) await other.getByRole('button', { name: '放弃草稿' }).click()
      await expect(other.getByRole('alert')).toContainText('草稿已更新')
      await expect(theirs).toHaveValue(latest)
      const state = await (await context.request.get(`${server.url}/api/workspace`)).json()
      expect(state.newDraft).toEqual({ prompt: latest })
      await page.getByRole('button', { name: '返回当前创作' }).click()
      await page.getByRole('button', { name: '放弃草稿' }).click()
      await expect(page.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
      await open.click()
    }
  } finally {
    await server.close()
  }
})

for (const competing of [false, true]) {
  const title = competing
    ? 'a newer submission cannot skip over another tab’s save'
    : 'a submission can follow its own save before the acknowledgement arrives'
  test(title, async ({ context, page }, testInfo) => {
    const calls: string[] = []
    const server = await startServer({
      dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true,
      async generateCandidates(prompt) { calls.push(prompt); return candidatePngs },
    })
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const first = '本页第一段'
    const final = '  本页最终提交的文字\n第二行。  '
    try {
      const other = await context.newPage()
      await Promise.all([page.goto(server.url), other.goto(server.url)])
      const input = page.getByRole('textbox')
      await expect(input).toBeVisible()
      if (competing) {
        await other.getByRole('textbox').fill('另一页保存的版本')
        await expect(other.getByRole('status')).toHaveText('草稿已保存')
      }
      await page.route('**/api/workspace', async (route) => {
        if (route.request().method() !== 'PATCH' || route.request().postDataJSON().prompt !== first) return route.continue()
        const response = await route.fetch()
        held.resolve()
        await release.promise
        await route.fulfill({ response })
      })
      await input.fill(first)
      await held.promise
      await input.fill('本页第二段')
      await input.fill(final)
      await page.getByRole('button', { name: '生成 2 张候选' }).click()
      if (competing) {
        await expect(page.getByRole('button', { name: '载入最新草稿' })).toBeVisible()
        await expect(input).toHaveValue(final)
        const state = await (await context.request.get(`${server.url}/api/workspace`)).json()
        expect(state.newDraft).toEqual({ prompt: '另一页保存的版本' })
        expect(calls).toEqual([])
      } else {
        await expect(page.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
        expect(calls).toEqual([final])
      }
    } finally {
      release.resolve()
      await server.close()
    }
  })
}
