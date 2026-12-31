import { z } from 'zod'

export let 工具调用模型 = z.object({
  id: z.string(),
  type: z.literal('function'),
  function: z.object({ name: z.string(), arguments: z.string().optional() }),
})

export type 工具调用 = z.infer<typeof 工具调用模型>

export type 图片内容项 = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export type 对话消息 =
  | { role: 'system' | 'user'; content: string }
  | { role: 'user'; content: 图片内容项[] }
  | { role: 'assistant'; content: string | null; tool_calls?: 工具调用[] }
  | { role: 'tool'; tool_call_id: string; content: string }

/**
 * 保留最近若干条带图片消息的原始图像，将更早历史中的图片替换为文字占位，大幅降低长流程 token 消耗。
 */
export function 裁剪历史截图(消息们: readonly 对话消息[], 保留截图消息数: number): 对话消息[] {
  let 图片消息索引们: number[] = []
  for (let 索引 = 0; 索引 < 消息们.length; 索引 += 1) {
    let 消息 = 消息们[索引]
    if (消息 !== undefined && 消息.role === 'user' && Array.isArray(消息.content)) {
      let 含图片 = 消息.content.some((项) => 项.type === 'image_url')
      if (含图片) 图片消息索引们.push(索引)
    }
  }

  let 需保留集合 = new Set(保留截图消息数 <= 0 ? [] : 图片消息索引们.slice(-保留截图消息数))
  return 消息们.map((消息, 索引) => {
    if (消息.role !== 'user' || Array.isArray(消息.content) === false) return 消息
    if (需保留集合.has(索引)) return 消息

    let 文本片段们 = 消息.content.filter((项) => 项.type === 'text').map((项) => 项.text)
    let 文本 = 文本片段们.length > 0 ? `${文本片段们.join('\n')}\n[历史截图已省略]` : '[历史截图已省略]'
    return { role: 'user', content: 文本 }
  })
}

function 寻找安全切分点(消息们: readonly 对话消息[], 保留最近消息数: number): number | undefined {
  // 索引 0 为 system，索引 1 为初始任务 user，不能纳入压缩区间
  if (消息们.length <= 2 + 保留最近消息数) return undefined
  let 目标位置 = 消息们.length - 保留最近消息数

  for (let 索引 = 目标位置; 索引 > 2; 索引 -= 1) {
    let 当前 = 消息们[索引]
    let 前一条 = 消息们[索引 - 1]
    if (当前 === undefined || 前一条 === undefined) continue
    // 不能把 tool 消息与前方的 assistant(tool_calls) 拆开
    if (当前.role === 'tool') continue
    if (前一条.role === 'assistant' && (前一条.tool_calls?.length ?? 0) > 0) continue
    return 索引
  }
  return undefined
}

function 提取纯文本摘要素材(消息们: readonly 对话消息[]): string {
  let 行们: string[] = []
  for (let 消息 of 消息们) {
    if (消息.role === 'system') continue
    if (消息.role === 'user') {
      let 文本 = Array.isArray(消息.content)
        ? 消息.content
            .filter((项) => 项.type === 'text')
            .map((项) => 项.text)
            .join(' ')
        : 消息.content
      行们.push(`[user] ${文本.slice(0, 500)}`)
      continue
    }
    if (消息.role === 'assistant') {
      let 调用说明 = (消息.tool_calls ?? [])
        .map((调用) => `${调用.function.name}(${(调用.function.arguments ?? '{}').slice(0, 200)})`)
        .join(', ')
      let 内容 = 消息.content ?? ''
      行们.push(`[assistant] ${内容.slice(0, 400)}${调用说明 !== '' ? ` | calls: ${调用说明}` : ''}`)
      continue
    }
    行们.push(`[tool] ${消息.content.slice(0, 500)}`)
  }
  return 行们.join('\n')
}

/**
 * 当上下文接近上限时，调用本地模型将早期交互明细压缩为状态摘要，保留原始任务与最近对话。
 */
export async function 按需压缩早期对话(参数: {
  消息们: readonly 对话消息[]
  上次PromptTokens: number
  压缩阈值: number
  请求摘要: (待压缩文本: string) => Promise<string>
}): Promise<{ 消息们: 对话消息[]; 已压缩: boolean }> {
  if (参数.压缩阈值 <= 0 || 参数.上次PromptTokens < 参数.压缩阈值) {
    return { 消息们: [...参数.消息们], 已压缩: false }
  }

  let 切分点 = 寻找安全切分点(参数.消息们, 6)
  if (切分点 === undefined || 切分点 <= 3) {
    return { 消息们: [...参数.消息们], 已压缩: false }
  }

  let 系统消息 = 参数.消息们[0]
  let 初始任务 = 参数.消息们[1]
  if (系统消息 === undefined || 初始任务 === undefined) {
    return { 消息们: [...参数.消息们], 已压缩: false }
  }

  let 早期区间 = 参数.消息们.slice(2, 切分点)
  let 最近区间 = 参数.消息们.slice(切分点)
  let 素材 = 提取纯文本摘要素材(早期区间)
  let 摘要 = await 参数.请求摘要(素材)

  let 新消息们: 对话消息[] = [
    系统消息,
    初始任务,
    {
      role: 'user',
      content: `[早期测试历史自动压缩摘要]\n以下为已完成步骤与当前现场状态，请在此基础上继续推进剩余任务：\n${摘要}`,
    },
    ...最近区间,
  ]
  return { 消息们: 新消息们, 已压缩: true }
}
