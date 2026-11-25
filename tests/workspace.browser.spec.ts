import { expect, test } from '@playwright/test'
import { startDevelopment } from '../server/dev.ts'
import { startServer } from '../server/http.ts'
import { createImageGenerator } from '../server/openai-images.ts'
import { candidatePngs } from './candidate-pngs.ts'

test('a new browser page restores the saved description and focuses the input', async ({
  browser,
}, testInfo) => {
  const dataDirectory = testInfo.outputPath('data')
  const firstServer = await startDevelopment({ dataDirectory, apiPort: 0, webPort: 0 })
  const first = await browser.newPage()
  const description = '  竖版海报 🎨\n雾蓝背景。  '

  try {
    await first.goto(firstServer.url)
    await expect(first.getByRole('heading', { name: '新建创作' })).toBeVisible()
    const prompt = first.getByRole('textbox', { name: '想生成什么图？' })
    await expect(prompt).toBeFocused()
    await expect(prompt).toHaveValue('')

    await prompt.fill('第一段')
    await prompt.fill(description)
    await expect(first.getByRole('status')).toHaveText('草稿已保存')
    await first.reload()
    await expect(prompt).toHaveValue(description)
    await expect(prompt).toBeFocused()
  } finally {
    await first.close()
    await firstServer.close()
  }

  const secondServer = await startServer({ dataDirectory, port: 0, serveFrontend: true })
  const reopened = await browser.newPage()

  try {
    await reopened.goto(secondServer.url)
    const prompt = reopened.getByRole('textbox', { name: '想生成什么图？' })
    await expect(prompt).toBeFocused()
    await expect(prompt).toHaveValue(description)
    await expect(reopened.getByRole('status')).toHaveText('草稿已保存')
  } finally {
    await reopened.close()
    await secondServer.close()
  }
})

const pendingSaveScenarios = [
  { title: 'closing with a save response pending preserves the latest input', discard: false },
  { title: 'reopening drops a pending edit when its draft was discarded', discard: true },
]

test('closing and reopening during generation restores the pair and only an explicit selection fixes the base', async ({
  context, page,
}, testInfo) => {
  const start = Promise.withResolvers<string>()
  const finish = Promise.withResolvers<Uint8Array[]>()
  let calls = 0
  const server = await startDevelopment({
    dataDirectory: testInfo.outputPath('data'),
    apiPort: 0,
    webPort: 0,
    generateCandidates(prompt: string) {
      calls++
      start.resolve(prompt)
      return finish.promise
    },
  })

  try {
    await page.goto(server.url)
    const generate = page.getByRole('button', { name: '生成 2 张候选' })
    await expect(generate).toBeDisabled()
    const prompt = '  画一张竖版咖啡海报。\n保留这两个换行。  '
    await page.getByRole('textbox', { name: '想生成什么图？' }).fill(prompt)
    await generate.click({ timeout: 3000 })
    expect(await start.promise).toBe(prompt)
    await expect(page.getByText('正在生成两张候选…')).toBeVisible()
    await page.close()

    const reopened = await context.newPage()
    await reopened.goto(server.url)
    await expect(reopened.getByText('正在生成两张候选…')).toBeVisible()
    await expect(reopened.getByRole('textbox', { name: '想生成什么图？' })).toHaveValue(prompt)
    finish.resolve(candidatePngs)
    await expect(reopened.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
    const a = reopened.getByRole('button', { name: '放大候选 A' })
    const b = reopened.getByRole('button', { name: '放大候选 B' })
    await expect(a.locator('img')).toHaveJSProperty('naturalWidth', 2)
    await expect(b.locator('img')).toHaveJSProperty('naturalWidth', 2)
    expect((await a.boundingBox())!.x).toBeLessThan((await b.boundingBox())!.x)

    await b.click()
    await expect(reopened.getByRole('dialog', { name: '候选 B · 放大预览' })).toBeVisible()
    const before = await context.request.get(new URL('/api/workspace', server.url).toString())
    expect((await before.json()).creation.currentBaseVersionId).toBeNull()
    await reopened.getByRole('button', { name: '返回选图' }).click()
    await expect(a).toBeVisible()
    await expect(b).toBeVisible()

    await reopened.getByRole('button', { name: '用 B 精修' }).click()
    await expect(reopened.getByRole('heading', { name: '精修图片' })).toBeVisible()
    await expect(reopened.getByText('当前底图 · 候选 B')).toBeVisible()
    await a.click()
    const preview = reopened.getByRole('dialog', { name: '候选 A · 放大预览' })
    await expect(preview).toBeVisible()
    await expect(preview.getByRole('button', { name: '用 A 精修' })).toHaveCount(0)
    await reopened.getByRole('button', { name: '返回精修' }).click()
    await reopened.reload()
    await expect(reopened.getByText('当前底图 · 候选 B')).toBeVisible()

    await reopened.getByRole('button', { name: '新建创作' }).click()
    await reopened.getByRole('textbox', { name: '想生成什么图？' }).fill('下一次创作')
    await reopened.getByRole('button', { name: '返回当前创作' }).click()
    await expect(reopened.getByText('当前底图 · 候选 B')).toBeVisible()
    expect(calls).toBe(1)
  } finally {
    finish.resolve(candidatePngs)
    await server.close()
  }
})

test('a failed generation keeps the submitted prompt despite a delayed save, then permits a manual retry', async ({
  page,
}, testInfo) => {
  const oldPrompt = '等待保存的旧描述'
  const submitted = '  最新提交的原文\n保留换行。  '
  const retryPrompt = '改写后的描述'
  const savedPrompts: string[] = []
  const firstSaveStarted = Promise.withResolvers<void>()
  const releaseSave = Promise.withResolvers<void>()
  const receivedLateSave = Promise.withResolvers<number>()
  const server = await startServer({
    dataDirectory: testInfo.outputPath('data'),
    port: 0,
    serveFrontend: true,
    generateCandidates: createImageGenerator('fake-key', async (_url, options) => {
      const { prompt } = JSON.parse(String(options?.body))
      savedPrompts.push(prompt)
      if (savedPrompts.length === 1) {
        return Response.json({ error: { code: 'billing_hard_limit_reached', message: 'Authorization: Bearer fake-key' } },
          { status: 400 })
      }
      return Response.json({ data: candidatePngs.map((png) => ({ b64_json: png.toString('base64') })) })
    }),
  })

  try {
    await page.route('**/api/workspace', async (route) => {
      const request = route.request()
      if (request.method() !== 'PATCH' || request.postDataJSON().prompt !== oldPrompt) return route.continue()
      firstSaveStarted.resolve()
      await releaseSave.promise
      const response = await route.fetch()
      receivedLateSave.resolve(response.status())
      await route.fulfill({ response })
    })

    await page.goto(server.url)
    const prompt = page.getByRole('textbox', { name: '想生成什么图？' })
    await prompt.fill(oldPrompt)
    await firstSaveStarted.promise
    await prompt.fill(submitted)
    await page.getByRole('button', { name: '生成 2 张候选' }).click()
    await expect(page.getByRole('alert')).toHaveText('图像服务请求失败（400）。账单已达到支出上限。')
    await expect(prompt).toHaveValue(submitted)
    releaseSave.resolve()
    expect(await receivedLateSave.promise).toBe(409)

    await page.reload()
    await expect(page.getByRole('alert')).toHaveText('图像服务请求失败（400）。账单已达到支出上限。')
    await expect(prompt).toHaveValue(submitted)
    expect(savedPrompts).toEqual([submitted])
    await prompt.fill(retryPrompt)
    await page.getByRole('button', { name: '重试生成候选' }).click()
    await expect(page.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
    expect(savedPrompts).toEqual([submitted, retryPrompt])
  } finally {
    releaseSave.resolve()
    await server.close()
  }
})

for (const { title, discard } of pendingSaveScenarios) {
  test(title, async ({ context, page }, testInfo) => {
    const server = await startServer({
      dataDirectory: testInfo.outputPath('data'),
      port: 0,
      serveFrontend: true,
    })
    const endpoint = new URL('/api/workspace', server.url).toString()
    const firstPrompt = '第一段'
    const lastPrompt = '  第二段才是最终原文\n保留换行。  '
    const firstSaveReachedServer = Promise.withResolvers<void>()
    const firstResponse = Promise.withResolvers<void>()

    await page.route('**/api/workspace', async (route) => {
      const request = route.request()
      if (request.method() !== 'PATCH' || request.postDataJSON().prompt !== firstPrompt) {
        return route.continue()
      }
      const saved = await route.fetch()
      expect(saved.ok()).toBe(true)
      firstSaveReachedServer.resolve()
      await firstResponse.promise
      if (!page.isClosed()) await route.fulfill({ response: saved })
    })

    try {
      await page.goto(server.url)
      const prompt = page.getByRole('textbox', { name: '想生成什么图？' })
      await prompt.fill(firstPrompt)
      await firstSaveReachedServer.promise
      await prompt.fill(lastPrompt)
      await page.close()

      if (discard) {
        const response = await context.request.patch(endpoint, { data: { newCreationOpen: false } })
        expect(response.ok()).toBe(true)
      }

      const reopened = await context.newPage()
      await reopened.goto(server.url)
      const restored = reopened.getByRole('textbox', { name: '想生成什么图？' })
      await expect(restored).toHaveValue(discard ? '' : lastPrompt)
      await expect(restored).toBeFocused()
      const expectedStatus = discard ? '草稿会自动保存到本机' : '草稿已保存'
      await expect(reopened.getByRole('status')).toHaveText(expectedStatus)

      const response = await context.request.get(endpoint)
      expect((await response.json()).newDraft).toEqual(discard ? null : { prompt: lastPrompt })
    } finally {
      firstResponse.resolve()
      await server.close()
    }
  })
}
