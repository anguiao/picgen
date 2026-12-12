import { expect, test } from '@playwright/test'
import { startServer } from '../server/http.ts'
import { solidPng } from './candidate-pngs.ts'

test('a new workspace starts light and remembers both theme choices without changing the draft', async ({ page }, testInfo) => {
  const server = await startServer({ dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true })

  try {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(server.url)
    const root = page.locator('html')
    const prompt = page.getByRole('textbox', { name: '想生成什么图？' })
    await expect(root).toHaveCSS('color-scheme', 'light')
    await prompt.fill('水彩画中的群岛')
    await expect(page.getByRole('status')).toHaveText('草稿已保存')
    await page.getByRole('button', { name: '切换到深色模式' }).click()
    await expect(root).toHaveCSS('color-scheme', 'dark')
    await page.reload()
    await expect(root).toHaveCSS('color-scheme', 'dark')
    await expect(prompt).toHaveValue('水彩画中的群岛')
    await page.getByRole('button', { name: '切换到浅色模式' }).click()
    await page.reload()
    await expect(root).toHaveCSS('color-scheme', 'light')
    await expect(prompt).toHaveValue('水彩画中的群岛')
  } finally {
    await server.close()
  }
})

test('the canvas fits, zooms and pans while comparison controls stay in view', async ({ page }, testInfo) => {
  const image = solidPng(1536, 1024)
  let editCount = 0
  const server = await startServer({
    dataDirectory: testInfo.outputPath('data'), port: 0, serveFrontend: true,
    async generateCandidates() { return [image, image] },
    async editImage() {
      editCount++
      return [solidPng(1024, 1536)]
    },
  })

  try {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(server.url)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const input = page.getByRole('textbox')
    await input.fill('群岛')
    await input.press('Control+Enter')
    await button('用 A 精修').click()
    const base = page.getByRole('img', { name: '当前底图 · 候选 A' })
    await expect(base).toBeInViewport({ ratio: 0.99 })
    await expect(button('生成修改稿')).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('link', { name: '导出 PNG' })).toBeInViewport({ ratio: 1 })
    await button('收起版本历史').click()
    await expect(page.getByRole('region', { name: '版本树' })).toBeHidden()
    await button('原始尺寸').click()
    await expect(base).toHaveCSS('width', '1536px')
    const box = (await base.boundingBox())!
    await page.mouse.move(640, 300)
    await page.mouse.down()
    await page.mouse.move(670, 325, { steps: 3 })
    await page.mouse.up()
    await expect.poll(async () => (await base.boundingBox())!.x).toBeCloseTo(box.x + 30)
    await button('适应画布').click()
    await expect(base).toBeInViewport({ ratio: 0.99 })
    await button('放大预览').click()
    const preview = page.getByRole('dialog', { name: /放大预览/ })
    await expect(preview.getByRole('img')).toBeInViewport({ ratio: 0.99 })
    await page.keyboard.press('Escape')
    await expect(preview).toBeHidden()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(input).toBeInViewport({ ratio: 1 })
    await input.fill('改成竖幅')
    await input.press('Meta+Enter')
    await button('滑动').click()
    const slider = page.getByRole('slider', { name: '底图显示比例' })
    await slider.press('ArrowLeft')
    await expect(slider).toHaveValue('49')
    await button('切换到深色模式').click()
    await expect(slider).toHaveValue('49')
    await button('并排').click()
    await expect(page.getByRole('img', { name: '本轮底图 · 候选 A' })).toBeInViewport({ ratio: 0.99 })
    await expect(page.getByRole('img', { name: '待采用 · 修改稿 1' })).toBeInViewport({ ratio: 0.99 })
    await expect(button('保留底图，改写要求')).toBeInViewport({ ratio: 1 })
    await expect(button('采用这张')).toBeInViewport({ ratio: 1 })
    expect(editCount).toBe(1)
  } finally {
    await server.close()
  }
})
