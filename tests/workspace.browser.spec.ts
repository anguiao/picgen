import { expect, test } from '@playwright/test'
import { startDevelopment } from '../server/dev.ts'
import { startServer } from '../server/http.ts'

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
