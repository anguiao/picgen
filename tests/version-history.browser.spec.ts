import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { startServer } from '../server/http.ts'
import type { EditSubmission, Workspace } from '../shared/workspace.ts'
import { candidatePngs } from './candidate-pngs.ts'

test('branches remain readable and the pending version restores the live comparison', async ({
  context, page,
}, testInfo) => {
  let candidateCalls = 0
  const editCalls: Array<{ prompt: string; image: Uint8Array }> = []
  const submissions: EditSubmission[] = []
  const server = await startServer({
    dataDirectory: testInfo.outputPath('data'),
    port: 0,
    serveFrontend: true,
    async generateCandidates() {
      candidateCalls++
      return candidatePngs
    },
    async editImage({ prompt, image }) {
      editCalls.push({ prompt, image })
      return [candidatePngs[0]]
    },
  })
  const tree = (target: Page) => target.getByRole('region', { name: '版本树' })
  const textbox = (target: Page) => target.getByRole('textbox', { name: '修改意见' })
  const node = (target: Page, name: string) => tree(target).getByRole('button', { name: new RegExp(`^(回看|对照)${name}(?:，|$)`) })
  const edge = (target: Page, from: string, to: string) =>
    tree(target).locator(`path[data-from="${from}"][data-to="${to}"]`)
  const history = (target: Page, number: number) => target.getByRole('region', { name: `回看修改稿 ${number}` })
  const state = async () => {
    const response = await context.request.get(new URL('/api/workspace', server.url).toString())
    expect(response.ok()).toBe(true)
    return await response.json() as Workspace
  }
  async function generate(target: Page, prompt: string, number: number) {
    await textbox(target).fill(prompt)
    await target.getByRole('button', { name: '生成修改稿' }).click()
    await expect(target.getByRole('heading', { name: `对照修改稿 ${number}` })).toBeVisible()
  }

  context.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/edits')) submissions.push(request.postDataJSON())
  })

  try {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(server.url)
    await page.getByRole('textbox', { name: '想生成什么图？' }).fill('创作一张海报。')
    await page.getByRole('button', { name: '生成 2 张候选' }).click()
    await page.getByRole('button', { name: '用 B 精修' }).click()
    await expect(tree(page).getByRole('button')).toHaveCount(2, { timeout: 3000 })
    const [, b] = (await state()).creation!.versions
    const first = '收紧排版。'
    const second = '把背景改成雾蓝。\n原来的文字和留白全部保留。'
    const third = '试试暖灰背景。'
    const fourth = '放大标题。'

    await generate(page, first, 1)
    expect(editCalls[0].image).toEqual(candidatePngs[1])
    await page.getByRole('button', { name: '采用这张' }).click()
    await generate(page, second, 2)
    await page.getByRole('button', { name: '保留底图，改写要求' }).click()
    await expect(textbox(page)).toHaveValue(second)
    await node(page, '修改稿 2').click()
    await expect(history(page, 2)).toBeVisible()
    await expect(history(page, 2).getByText(second)).toBeVisible()
    await expect(history(page, 2).getByRole('img', { name: '当时使用的底图 · 修改稿 1' })).toBeVisible()
    await expect(history(page, 2).getByRole('img', { name: '当时生成的结果 · 修改稿 2' })).toBeVisible()
    await expect(history(page, 2).getByRole('button', { name: /采用这张|保留底图/ })).toHaveCount(0)
    await expect(history(page, 2).getByRole('button', { name: /放大/ })).toHaveCount(2)
    await page.getByRole('button', { name: '返回当前精修' }).click()
    await expect(textbox(page)).toHaveValue(second)
    await generate(page, third, 3)

    const [, , v1, v2, v3] = (await state()).creation!.versions
    expect(submissions.map(({ sourceVersionId }) => sourceVersionId)).toEqual([b.id, v1.id, v1.id])
    expect(v2.parentVersionId).toBe(v1.id)
    expect(v3.parentVersionId).toBe(v1.id)
    const sibling = await node(page, '修改稿 2').boundingBox()
    const pending = await node(page, '修改稿 3').boundingBox()
    expect(sibling!.x).toBe(pending!.x)
    expect(sibling!.y).toBeLessThan(pending!.y)
    expect((await node(page, '修改稿 1').boundingBox())!.x).toBeLessThan(sibling!.x)
    await expect(edge(page, v1.id, v2.id)).toHaveAttribute('marker-end', /^url\(#/)
    await expect(edge(page, v1.id, v3.id)).toHaveAttribute('marker-end', /^url\(#/)
    await expect(tree(page).locator('path[data-from]')).toHaveCount(3)
    await expect(node(page, '修改稿 2')).toContainText('把背景改成雾蓝')
    await expect(node(page, '修改稿 2')).toContainText('未采用')

    await page.getByRole('button', { name: '采用这张' }).click()
    await generate(page, fourth, 4)
    const v4 = (await state()).creation!.versions[5]
    await node(page, '修改稿 2').click()
    await expect(history(page, 2)).toBeVisible()
    await expect(node(page, '修改稿 2')).toHaveAttribute('aria-pressed', 'true')
    await expect(edge(page, b.id, v1.id)).toHaveAttribute('data-route', 'true')
    await expect(edge(page, v1.id, v2.id)).toHaveAttribute('data-route', 'true')
    await expect(edge(page, v1.id, v3.id)).toHaveAttribute('data-route', 'false')
    await expect(node(page, '修改稿 3')).toContainText('当前底图')
    await expect(node(page, '修改稿 4')).toContainText('待采用')
    await expect(page.getByRole('button', { name: '采用这张' })).toHaveCount(0)
    await page.reload()
    await expect(history(page, 2)).toBeVisible()
    await expect(page.getByRole('button', { name: '返回当前对照' })).toBeVisible()

    await page.setViewportSize({ width: 360, height: 740 })
    await expect(tree(page)).toBeHidden()
    await page.getByRole('button', { name: '打开版本历史' }).click()
    await expect(edge(page, v1.id, v2.id)).toHaveAttribute('d', /^M[\d.]+,[\d.]+ V/)
    const outlineParent = (await node(page, '修改稿 1').boundingBox())!
    const outlineChild = (await node(page, '修改稿 2').boundingBox())!
    expect(outlineChild.x).toBeGreaterThan(outlineParent.x)
    expect(outlineChild.y).toBeGreaterThan(outlineParent.y)
    expect((await node(page, '修改稿 3').boundingBox())!.x).toBe(outlineChild.x)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
    await expect(edge(page, v1.id, v3.id)).toHaveAttribute('d', /V/)

    await node(page, '修改稿 4').click()
    await expect(tree(page)).toBeHidden()
    await expect(page.getByRole('heading', { name: '对照修改稿 4' })).toBeVisible()
    await expect(page.getByRole('button', { name: '采用这张' })).toBeEnabled()
    await expect(page.getByRole('button', { name: '返回当前对照' })).toHaveCount(0)
    expect((await state()).creation!.currentBaseVersionId).toBe(v3.id)
    await page.close()

    const reopened = await context.newPage()
    await reopened.goto(server.url)
    await expect(reopened.getByRole('heading', { name: '对照修改稿 4' })).toBeVisible()
    await expect(reopened.getByRole('img', { name: '本轮底图 · 修改稿 3' })).toBeVisible()
    await expect(reopened.getByRole('img', { name: '待采用 · 修改稿 4' })).toBeVisible()
    expect(editCalls.map(({ prompt }) => prompt)).toEqual([first, second, third, fourth])
    await reopened.getByRole('button', { name: '采用这张' }).click()
    await expect(reopened.getByRole('img', { name: '当前底图 · 修改稿 4' })).toBeVisible()
    await reopened.reload()
    const exportLink = reopened.getByRole('link', { name: '导出 PNG' })
    await expect(exportLink).toHaveAttribute('href', `/api/versions/${v4.id}/image`)
    const downloading = reopened.waitForEvent('download')
    await exportLink.click()
    expect(await readFile(await (await downloading).path())).toEqual(candidatePngs[0])
    await generate(reopened, '加一条细边线。', 5)
    expect(submissions.at(-1)?.sourceVersionId).toBe(v4.id)

    await reopened.getByRole('button', { name: '新建创作' }).click()
    await reopened.getByRole('textbox', { name: '想生成什么图？' }).fill('创作一张音乐会海报。')
    await reopened.getByRole('button', { name: '生成 2 张候选' }).click()
    await expect(reopened.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
    await reopened.reload()
    await expect(reopened.getByRole('heading', { name: '选一张开始精修' })).toBeVisible()
    await reopened.getByRole('button', { name: '用 A 精修' }).click()
    await expect(tree(reopened).getByRole('button')).toHaveCount(2)
    await expect(node(reopened, '候选 A')).toContainText('当前底图')
    await expect(node(reopened, '候选 B')).toBeVisible()
    await expect(tree(reopened).locator('path[data-from]')).toHaveCount(0)
    expect((await state()).creation!.versions.map(({ id }) => id)).not.toContain(b.id)
    expect((await context.request.get(new URL(`/api/versions/${v4.id}/image`, server.url).toString())).ok()).toBe(true)
    expect(candidateCalls).toBe(2)
    expect(editCalls).toHaveLength(5)
  } finally {
    await server.close()
  }
})

test('a delayed history response cannot replace a newer saved instruction', async ({ page }, testInfo) => {
  const server = await startServer({
    dataDirectory: testInfo.outputPath('data'),
    port: 0,
    serveFrontend: true,
    async generateCandidates() {
      return candidatePngs
    },
  })
  const instruction = '刚写下的修改意见。'
  const finishSave = Promise.withResolvers<void>()
  const returnReachedServer = Promise.withResolvers<void>()
  const finishReturn = Promise.withResolvers<void>()

  try {
    await page.route('**/api/creations/*/view', async (route) => {
      const change = route.request().postDataJSON()
      if (change.instruction === instruction) await finishSave.promise
      if (change.viewedVersionId !== null) return route.continue()
      const response = await route.fetch()
      returnReachedServer.resolve()
      await finishReturn.promise
      if (!page.isClosed()) await route.fulfill({ response })
    })

    await page.goto(server.url)
    await page.getByRole('textbox', { name: '想生成什么图？' }).fill('创作一张海报。')
    await page.getByRole('button', { name: '生成 2 张候选' }).click()
    await page.getByRole('button', { name: '用 B 精修' }).click()
    const editor = page.getByRole('textbox', { name: '修改意见' })
    await editor.fill(instruction)
    await page.getByRole('button', { name: /^回看候选 A/ }).click()
    await expect(page.getByRole('heading', { name: '回看候选 A' })).toBeVisible()
    await page.getByRole('button', { name: '返回当前精修' }).click()
    await returnReachedServer.promise
    const saved = page.waitForResponse((response) =>
      response.request().method() === 'PATCH' &&
      response.url().endsWith('/view') &&
      response.request().postDataJSON().instruction === instruction,
    )
    finishSave.resolve()
    expect((await saved).ok()).toBe(true)
    await expect.poll(() => page.evaluate(() => localStorage.getItem('picgen.pendingEdit'))).toBeNull()
    finishReturn.resolve()
    await expect(editor).toHaveValue(instruction)
    await page.reload()
    await expect(editor).toHaveValue(instruction)
  } finally {
    finishSave.resolve()
    finishReturn.resolve()
    await server.close()
  }
})
