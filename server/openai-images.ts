import { randomUUID } from 'node:crypto'

export type GenerateCandidates = (prompt: string) => Promise<Uint8Array[]>
export type EditImage = (input: {
  image: Uint8Array
  prompt: string
  width: number
  height: number
}) => Promise<Uint8Array[]>

export class ImageServiceError extends Error {}

const errorReasons = new Map([
  ['billing_hard_limit_reached', '账单已达到支出上限。'],
  ['billing_not_active', '项目尚未启用计费。'],
  ['insufficient_quota', '可用额度不足。'],
  ['model_not_found', '无法访问所请求的图像模型。'],
  ['permission_denied', '当前密钥没有调用图像服务的权限。'],
  ['insufficient_permissions', '当前密钥没有调用图像服务的权限。'],
  ['invalid_api_key', '认证失败，请检查本机密钥配置。'],
  ['rate_limit_exceeded', '请求过于频繁，请稍后重试。'],
  ['invalid_request_error', '图像服务判定输入或参数无效。'],
  ['invalid_value', '图像服务判定输入或参数无效。'],
  ['missing_required_parameter', '图像服务缺少必需的请求参数。'],
  ['content_policy_violation', '描述未通过图像服务的内容检查。'],
  ['moderation_blocked', '描述未通过图像服务的内容检查。'],
])

export function createImageGenerator(apiKey: string | undefined, request = fetch): GenerateCandidates {
  return async (prompt) => {
    const response = await request('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: {
        ...authorization(apiKey),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-image-2.6-flare',
        prompt,
        n: 2,
        size: 'auto',
        output_format: 'png',
      }),
    })
    return responseImages(response, '图像服务未返回候选图片。')
  }
}

export function createImageEditor(apiKey: string | undefined, request = fetch): EditImage {
  return async ({ image, prompt, width, height }) => {
    const boundary = `picgen-${randomUUID()}`
    const fields = { model: 'gpt-image-2.6-sunburst', prompt, n: '1', size: editSize(width, height), output_format: 'png' }
    // FormData converts text line endings when serialized. Preserve the submitted instruction verbatim.
    const body = new Blob([
      ...Object.entries(fields).map(([name, value]) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`),
      `--${boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="source.png"\r\nContent-Type: image/png\r\n\r\n`,
      Uint8Array.from(image),
      `\r\n--${boundary}--\r\n`,
    ], { type: `multipart/form-data; boundary=${boundary}` })

    const response = await request('https://api.openai.com/v1/images/edits', {
      method: 'POST',
      headers: authorization(apiKey),
      body,
    })
    return responseImages(response, '图像服务未返回修改稿。')
  }
}

function editSize(width: number, height: number) {
  const longEdge = Math.max(width, height)
  const shortEdge = Math.min(width, height)
  const pixels = width * height
  const supportsExplicitSize = width % 16 === 0 && height % 16 === 0 &&
    longEdge <= 3840 && longEdge <= shortEdge * 3 && pixels >= 655_360 && pixels <= 8_294_400
  return supportsExplicitSize ? `${width}x${height}` : 'auto'
}

function authorization(apiKey: string | undefined) {
  if (!apiKey) throw new ImageServiceError('本机服务尚未设置 OPENAI_API_KEY。')
  return { Authorization: `Bearer ${apiKey}` }
}

async function responseImages(response: Response, missingMessage: string) {
  if (!response.ok) throw new ImageServiceError(await responseError(response))

  const result: unknown = await response.json()
  if (typeof result !== 'object' || result === null || !('data' in result) || !Array.isArray(result.data)) {
    throw new ImageServiceError(missingMessage)
  }
  return result.data.map((item: unknown) => {
    if (typeof item !== 'object' || item === null || !('b64_json' in item) || typeof item.b64_json !== 'string') {
      throw new ImageServiceError('图像服务返回的图片数据不完整。')
    }
    return Buffer.from(item.b64_json, 'base64')
  })
}

async function responseError(response: Response) {
  const payload: unknown = await response.json().catch(() => undefined)
  const error = payload && typeof payload === 'object' && 'error' in payload && payload.error
  const summary = `图像服务请求失败（${response.status}）。`
  if (error && typeof error === 'object') {
    if ('param' in error && error.param === 'size') return summary + '图像服务不接受本次请求的尺寸设置。'
    for (const key of ['code', 'type'] as const) {
      const value = (error as Record<string, unknown>)[key]
      const reason = typeof value === 'string' && errorReasons.get(value)
      if (reason) return summary + reason
    }
  }
  return summary
}
