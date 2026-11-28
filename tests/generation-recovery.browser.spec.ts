import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { expect, test } from '@playwright/test'
import { startServer } from '../server/http.ts'
import type { Workspace } from '../shared/workspace.ts'
import { candidatePngs, portraitPng } from './candidate-pngs.ts'

for (const kind of ['creation', 'edit'] as const) {
  for (const status of ['running', 'completed'] as const) {
    test(`the submitting page recovers a ${status} ${kind} after a service restart`, async ({ page, request }, testInfo) => {
      const dataDirectory = testInfo.outputPath('data')
      const child = fork(new URL('./fixtures/generation-server.ts', import.meta.url),
        [dataDirectory, status === 'running' ? kind : ''], { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
      const exited = once(child, 'exit')
      const dropResponse = Promise.withResolvers<void>()
      let restarted: Awaited<ReturnType<typeof startServer>> | undefined
      try {
        const [url] = await once(child, 'message') as [string]
        const providerCalls: string[] = []
        child.on('message', (requestKind: string) => providerCalls.push(requestKind))
        const readWorkspace = async (): Promise<Workspace> => (await request.get(url + '/api/workspace')).json()
        await page.goto(url)
        if (kind === 'edit') {
          await page.getByRole('textbox', { name: '想生成什么图？' }).fill('竖版海报')
          await page.getByRole('button', { name: '生成 2 张候选' }).click()
          await page.getByRole('button', { name: '用 B 精修' }).click()
        }
        const field = page.getByRole('textbox', { name: kind === 'edit' ? '修改意见' : '想生成什么图？' })
        const submit = page.getByRole('button', { name: kind === 'edit' ? '生成修改稿' : '生成 2 张候选' })
        const prompt = '  保留排版和原文。\n用暖灰色背景。  '
        await field.fill(prompt)
        const endpoint = kind === 'creation' ? '/api/creations' : `/api/creations/${(await readWorkspace()).creation!.id}/edits`
        const persisted = Promise.withResolvers<number>()
        if (status === 'completed') {
          await page.route(url + endpoint, async (route) => {
            const response = await route.fetch()
            persisted.resolve(response.status())
            await dropResponse.promise
            await route.abort('connectionreset')
          })
        }
        const submissions: string[] = []
        page.on('request', (req) => {
          if (req.method() === 'POST' && req.url() === url + endpoint) submissions.push(req.postDataJSON().requestId)
        })
        await submit.click()
        if (status === 'completed') expect(await persisted.promise).toBe(201)
        await expect.poll(async () => (await readWorkspace()).request?.status).toBe(status)
        const before = await readWorkspace()
        expect(before.request?.kind).toBe(kind)
        expect(before.request?.id).toBe(submissions[0])
        let offlineReads = 0
        page.on('requestfailed', (req) => {
          if (req.method() === 'GET' && req.url() === url + '/api/generation-requests/' + submissions[0]) offlineReads++
        })
        child.kill('SIGKILL')
        await exited
        dropResponse.resolve()
        await expect.poll(() => offlineReads).toBeGreaterThanOrEqual(2)
        await expect(page.getByRole('status')).toHaveText('正在重新连接本机服务，确认生成状态…')
        await expect(submit).toBeDisabled()

        restarted = await startServer({
          dataDirectory, port: Number(new URL(url).port), serveFrontend: true,
          async generateCandidates() {
            providerCalls.push('creation')
            return candidatePngs
          },
          async editImage() {
            providerCalls.push('edit')
            return [portraitPng]
          },
        })
        if (status === 'running') {
          await expect(page.getByRole('alert')).toHaveText('上次生成中断。')
          await expect(field).toHaveValue(prompt)
          await expect(page.getByRole('button', { name: /^重试生成/ })).toBeEnabled()
        } else if (kind === 'creation') {
          await expect(page.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
          for (const candidate of before.creation!.candidates) {
            await expect(page.getByRole('button', { name: '放大候选 ' + candidate.choice }).locator('img'))
              .toHaveAttribute('src', `/api/versions/${candidate.id}/image`)
          }
        } else {
          await expect(page.getByRole('heading', { name: '对照修改稿 1' })).toBeVisible()
          await expect(page.getByRole('img', { name: '待采用 · 修改稿 1' }))
            .toHaveAttribute('src', `/api/versions/${before.creation!.pendingVersionId}/image`)
          await expect(page.getByRole('button', { name: '采用这张' })).toBeEnabled()
        }
        await expect(page.getByRole('alert')).toHaveCount(status === 'running' ? 1 : 0)
        const after = await readWorkspace()
        expect(after.request?.id).toBe(before.request!.id)
        expect(after.request?.status).toBe(status === 'running' ? 'interrupted' : 'completed')
        expect(after.creation?.versions).toEqual(before.creation?.versions)
        expect(after.creation?.currentBaseVersionId).toBe(before.creation?.currentBaseVersionId)
        expect(submissions).toHaveLength(1)
        expect(providerCalls).toEqual(kind === 'creation' ? ['creation'] : ['creation', 'edit'])
      } finally {
        dropResponse.resolve()
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await exited
        await restarted?.close()
      }
    })
  }
}

test('a submission that never reached the service keeps its draft and allows a manual retry', async ({ page }, testInfo) => {
  let calls = 0
  const server = await startServer({
    dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true,
    async generateCandidates() {
      calls++
      return candidatePngs
    },
  })
  try {
    await page.goto(server.url)
    const field = page.getByRole('textbox', { name: '想生成什么图？' })
    const submit = page.getByRole('button', { name: '生成 2 张候选' })
    await field.fill('第一张海报')
    await submit.click()
    await expect(page.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
    await page.getByRole('button', { name: '新建创作' }).click()
    const prompt = '第二张海报的完整描述。'
    await field.fill(prompt)
    await page.route('**/api/creations', (route) => route.abort('connectionreset'), { times: 1 })
    await submit.click()
    await expect(page.getByRole('alert')).toHaveText('未找到本次生成记录，可以重新提交。')
    await expect(field).toHaveValue(prompt)
    await expect(submit).toBeEnabled()
    expect(calls).toBe(1)
    await submit.click()
    await expect(page.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
    expect(calls).toBe(2)
  } finally {
    await server.close()
  }
})

for (const kind of ['creation', 'edit'] as const) {
  test(`a disconnected ${kind} shows its own completed images after another tab opens a new draft`, async ({ page, context }, testInfo) => {
    const calls: string[] = []
    const server = await startServer({
      dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true,
      async generateCandidates() { calls.push('creation'); return candidatePngs },
      async editImage() { calls.push('edit'); return [portraitPng] },
    })
    const recorded = Promise.withResolvers<Workspace>()
    const disconnect = Promise.withResolvers<void>()
    try {
      await page.goto(server.url)
      if (kind === 'edit') {
        await page.getByRole('textbox').fill('用作底图的海报')
        await page.getByRole('button', { name: '生成 2 张候选' }).click()
        await page.getByRole('button', { name: '用 B 精修' }).click()
      }
      const prompt = '  本页提交的原文\n保留换行。  '
      await page.getByRole('textbox').fill(prompt)
      await expect(page.getByRole('status')).toContainText('已保存')
      await page.route(kind === 'edit' ? '**/api/creations/*/edits' : '**/api/creations', async route => {
        const response = await route.fetch()
        recorded.resolve((await response.json()).workspace)
        await disconnect.promise
        await route.abort('connectionreset')
      })
      await page.getByRole('button', { name: kind === 'edit' ? '生成修改稿' : '生成 2 张候选' }).click()
      const finished = await recorded.promise
      const other = await context.newPage()
      await other.goto(server.url)
      await other.getByRole('button', { name: '新建创作' }).click()
      await other.getByRole('textbox').fill('另一页保留的新草稿')
      await expect(other.getByRole('status')).toHaveText('草稿已保存')
      disconnect.resolve()

      await expect(page.getByRole('heading', { name: kind === 'edit' ? '本次精修已完成' : '本次候选生成已完成' })).toBeVisible()
      expect(await page.getByText(/本页提交的原文/).textContent()).toBe(prompt)
      const resultIds = kind === 'edit'
        ? [finished.creation!.currentBaseVersionId, finished.creation!.pendingVersionId]
        : finished.creation!.candidates.map(candidate => candidate.id)
      for (const id of resultIds) await expect(page.locator(`img[src="/api/versions/${id}/image"]`)).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)
      await page.getByRole('button', { name: '打开当前工作区' }).click()
      await expect(page.getByRole('textbox')).toHaveValue('另一页保留的新草稿')
      expect(calls).toEqual(kind === 'edit' ? ['creation', 'edit'] : ['creation'])
    } finally {
      disconnect.resolve()
      await server.close()
    }
  })

  test(`an unrecorded ${kind} keeps the submitted text when another tab saves a different draft`, async ({ page, context }, testInfo) => {
    let calls = 0
    const server = await startServer({
      dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true,
      async generateCandidates() { calls++; return candidatePngs },
      async editImage() { calls++; return [portraitPng] },
    })
    const held = Promise.withResolvers<void>()
    const disconnect = Promise.withResolvers<void>()
    try {
      if (kind === 'edit') {
        const response = await context.request.post(server.url + '/api/creations', { data: { requestId: randomUUID(), prompt: '底图' } })
        const { creation } = await response.json()
        await context.request.put(server.url + '/api/creations/' + creation.id + '/selection', { data: { versionId: creation.candidates[0].id } })
      }
      await page.goto(server.url)
      const prompt = '  蓝色海报\n保留原文。  '
      await page.getByRole('textbox').fill(prompt)
      await expect(page.getByRole('status')).toContainText('已保存')
      const other = await context.newPage()
      await other.goto(server.url)
      await expect(other.getByRole('textbox')).toHaveValue(prompt)
      await page.route(kind === 'edit' ? '**/api/creations/*/edits' : '**/api/creations', async route => {
        held.resolve()
        await disconnect.promise
        await route.abort('connectionreset')
      })
      const submit = page.getByRole('button', { name: kind === 'edit' ? '生成修改稿' : '生成 2 张候选' })
      await submit.click()
      await held.promise
      await other.getByRole('textbox').fill('红色海报')
      await expect(other.getByRole('status')).toContainText('已保存')
      disconnect.resolve()

      await expect(page.getByRole('alert')).toContainText('未找到本次生成记录')
      await expect(page.getByRole('textbox')).toHaveValue(prompt)
      await expect(submit).toBeDisabled()
      await page.getByRole('button', { name: '载入最新草稿' }).click()
      await expect(page.getByRole('textbox')).toHaveValue('红色海报')
      await expect(submit).toBeEnabled()
      expect(calls).toBe(kind === 'edit' ? 1 : 0)
    } finally {
      disconnect.resolve()
      await server.close()
    }
  })
}
