import sharp from 'sharp'
import { z } from 'zod'

let MCP工具列表响应模型 = z.object({
  id: z.number().optional(),
  error: z.object({ code: z.number().optional(), message: z.string() }).optional(),
  result: z
    .object({
      tools: z.array(
        z.object({
          name: z.string(),
          description: z.string().optional(),
          inputSchema: z.record(z.string(), z.unknown()).optional(),
        }),
      ),
    })
    .optional(),
})

let MCP调用响应模型 = z.object({
  id: z.number().optional(),
  error: z.object({ code: z.number().optional(), message: z.string() }).optional(),
  result: z
    .object({
      content: z
        .array(
          z.discriminatedUnion('type', [
            z.object({ type: z.literal('text'), text: z.string() }),
            z.object({ type: z.literal('image'), data: z.string(), mimeType: z.string().optional() }),
          ]),
        )
        .optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
})

let MCP通用响应模型 = z.object({
  id: z.number().optional(),
  error: z.object({ code: z.number().optional(), message: z.string() }).optional(),
  result: z.unknown().optional(),
})

export type OpenAI工具定义 = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export type MCP工具调用结果 = { 文本内容: string; 图片Base64列表: string[]; 是否出错: boolean }

export type 工具过滤模式 = 'web' | 'all'

function 解析SSE载荷(文本: string): unknown {
  let 行列表 = 文本.split('\n').filter((行) => 行.startsWith('data:'))
  for (let 索引 = 行列表.length - 1; 索引 >= 0; 索引 -= 1) {
    let 当前行 = 行列表[索引]
    if (当前行 === undefined) continue
    let 载荷 = 当前行.slice(5).trim()
    if (载荷 === '') continue
    let 解析结果: unknown = JSON.parse(载荷)
    if (typeof 解析结果 === 'object' && 解析结果 !== null && 'id' in 解析结果) return 解析结果
  }
  throw new Error(`MCP SSE 响应缺少 JSON-RPC 结果: ${文本.slice(0, 300)}`)
}

/**
 * 直连测试环境 Streamable HTTP MCP 服务的轻量客户端。
 */
export class 本地MCP客户端 {
  private 会话标识: string | undefined = undefined
  private 请求序号 = 1

  public constructor(private readonly 服务地址: string) {}

  private async 发送请求(方法: string, 参数: Record<string, unknown>): Promise<unknown> {
    let 请求头: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    if (this.会话标识 !== undefined) 请求头['mcp-session-id'] = this.会话标识

    let 响应 = await fetch(this.服务地址, {
      method: 'POST',
      headers: 请求头,
      body: JSON.stringify({ jsonrpc: '2.0', id: this.请求序号++, method: 方法, params: 参数 }),
    })
    if (响应.ok === false) throw new Error(`MCP HTTP ${String(响应.status)}: ${await 响应.text()}`)

    let 新会话 = 响应.headers.get('mcp-session-id')
    if (新会话 !== null && 新会话 !== '') this.会话标识 = 新会话

    let 内容类型 = 响应.headers.get('content-type') ?? ''
    let 文本 = await 响应.text()
    if (内容类型.includes('text/event-stream')) return 解析SSE载荷(文本)
    return JSON.parse(文本)
  }

  private async 发送通知(方法: string, 参数: Record<string, unknown>): Promise<void> {
    let 请求头: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    if (this.会话标识 !== undefined) 请求头['mcp-session-id'] = this.会话标识
    await fetch(this.服务地址, {
      method: 'POST',
      headers: 请求头,
      body: JSON.stringify({ jsonrpc: '2.0', method: 方法, params: 参数 }),
    })
  }

  public async 初始化(): Promise<void> {
    let 原始响应 = await this.发送请求('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'playground-local-llm-runner', version: '1.0.0' },
    })
    let 响应 = MCP通用响应模型.parse(原始响应)
    if (响应.error !== undefined) throw new Error(`MCP 初始化失败: ${响应.error.message}`)
    await this.发送通知('notifications/initialized', {})
  }

  public async 获取OpenAI工具列表(过滤模式: 工具过滤模式): Promise<OpenAI工具定义[]> {
    let 原始响应 = await this.发送请求('tools/list', {})
    let 响应 = MCP工具列表响应模型.parse(原始响应)
    if (响应.error !== undefined) throw new Error(`获取 MCP 工具列表失败: ${响应.error.message}`)
    let 原始工具 = 响应.result?.tools ?? []
    let 筛选工具 =
      过滤模式 === 'web'
        ? 原始工具.filter(
            (工具) => 工具.name.startsWith('ios_') === false && 工具.name.startsWith('android_') === false,
          )
        : 原始工具

    return 筛选工具.map((工具) => ({
      type: 'function',
      function: {
        name: 工具.name,
        description: 工具.description ?? '',
        parameters: 工具.inputSchema ?? { type: 'object', properties: {} },
      },
    }))
  }

  public async 调用工具(工具名: string, 参数: Record<string, unknown>): Promise<MCP工具调用结果> {
    let 原始响应 = await this.发送请求('tools/call', { name: 工具名, arguments: 参数 })
    let 响应 = MCP调用响应模型.parse(原始响应)
    if (响应.error !== undefined) {
      return { 文本内容: JSON.stringify({ error: 响应.error.message }), 图片Base64列表: [], 是否出错: true }
    }

    let 内容项们 = 响应.result?.content ?? []
    let 文本列表: string[] = []
    let 图片Base64列表: string[] = []

    for (let 内容项 of 内容项们) {
      if (内容项.type === 'text') {
        文本列表.push(内容项.text)
      } else {
        let 媒体类型 = 内容项.mimeType ?? 'image/webp'
        let 数据 = 内容项.data
        let 输出媒体类型 = 媒体类型
        // 本地推理引擎（如 LM Studio）通常不接受 image/webp，统一转为 PNG 以保证多模态兼容
        if (媒体类型 !== 'image/png' && 媒体类型 !== 'image/jpeg') {
          let png缓冲 = await sharp(Buffer.from(数据, 'base64')).png().toBuffer()
          数据 = png缓冲.toString('base64')
          输出媒体类型 = 'image/png'
        }
        图片Base64列表.push(`data:${输出媒体类型};base64,${数据}`)
      }
    }

    return { 文本内容: 文本列表.join('\n'), 图片Base64列表, 是否出错: 响应.result?.isError === true }
  }
}
