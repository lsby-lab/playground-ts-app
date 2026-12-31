import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { z } from 'zod'

import { 工具调用模型, 按需压缩早期对话, 裁剪历史截图, type 对话消息 } from './local-llm-context'
import { 本地MCP客户端, type OpenAI工具定义, type 工具过滤模式 } from './local-llm-mcp'

let 项目根目录 = path.resolve(import.meta.dirname, '../../..')

let 模型列表响应模型 = z.object({ data: z.array(z.object({ id: z.string() })).optional() })

let LMStudio模型详情响应模型 = z.object({
  data: z
    .array(
      z.object({
        id: z.string(),
        state: z.string().optional(),
        loaded_context_length: z.number().int().positive().optional(),
        max_context_length: z.number().int().positive().optional(),
      }),
    )
    .optional(),
})

let 聊天响应模型 = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          role: z.string(),
          content: z.string().nullable().optional(),
          reasoning_content: z.string().nullable().optional(),
          tool_calls: z.array(工具调用模型).optional(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() }).optional(),
})

let 就绪载荷模型 = z.object({
  mcpUrl: z.string().url(),
  frontendUrl: z.string().url(),
  backendUrl: z.string().url(),
  stopId: z.string().min(1),
})

type 思考强度 = 'none' | 'low' | 'medium' | 'high'

type 运行参数 = {
  baseUrl: string
  model: string | undefined
  apiKey: string | undefined
  mcpUrl: string | undefined
  prompt: string | undefined
  promptFile: string | undefined
  platform: 工具过滤模式
  maxTurns: number
  keepImages: number
  compactAt: number | undefined
  reasoningEffort: 思考强度 | undefined
  freshRecord: boolean
  listModels: boolean
  help: boolean
}

function 打印帮助(): void {
  console.log(`用法:
  npm run task -- test:requirement:local-llm -- --model <模型ID> --prompt "<测试任务>"

常用参数:
  --base-url <url>      OpenAI 兼容接口地址 (默认: http://127.0.0.1:11434/v1)
  --model <id>          要使用的本地模型 ID
  --api-key <key>       可选的鉴权密钥
  --mcp-url <url>       复用已启动的测试 MCP 地址；省略时自动启停 dev:test
  --prompt <文本>       本次需求测试任务说明
  --prompt-file <路径>  从文件读取测试任务说明
  --platform <web|all>         工具过滤范围 (默认: web，排除移动端工具以节省上下文)
  --max-turns <数字>           最大交互轮次 (默认: 30)
  --keep-images <数字>         保留最近多少条历史截图，更早截图自动省略 (默认: 3)
  --compact-at <tokens>        自动摘要压缩阈值（0 表示关闭）；省略时自动探测模型上下文，探测失败则报错要求显式传入
  --reasoning-effort <强度>    思考强度: none / low / medium / high (传 none 可关闭思考)
  --no-thinking                等价于 --reasoning-effort none
  --fresh-record               自动启停 dev:test 时丢弃未导出的旧录制
  --list-models         列出接口返回的模型 ID 后退出
  --help                显示本帮助`)
}

function 解析命令行参数(原始参数们: readonly string[]): 运行参数 {
  let { values } = parseArgs({
    args: [...原始参数们],
    options: {
      'base-url': { type: 'string' },
      model: { type: 'string' },
      'api-key': { type: 'string' },
      'mcp-url': { type: 'string' },
      prompt: { type: 'string' },
      'prompt-file': { type: 'string' },
      platform: { type: 'string' },
      'max-turns': { type: 'string' },
      'keep-images': { type: 'string' },
      'compact-at': { type: 'string' },
      'reasoning-effort': { type: 'string' },
      'no-thinking': { type: 'boolean', default: false },
      'fresh-record': { type: 'boolean', default: false },
      'list-models': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  })

  let platform值 = values.platform ?? 'web'
  if (platform值 !== 'web' && platform值 !== 'all') {
    throw new Error(`--platform 仅支持 web 或 all，收到: ${platform值}`)
  }

  let maxTurns文本 = values['max-turns'] ?? '30'
  let maxTurns = Number(maxTurns文本)
  if (Number.isInteger(maxTurns) === false || maxTurns <= 0) {
    throw new Error(`--max-turns 必须是正整数，收到: ${maxTurns文本}`)
  }

  let keepImages文本 = values['keep-images'] ?? '3'
  let keepImages = Number(keepImages文本)
  if (Number.isInteger(keepImages) === false || keepImages < 0) {
    throw new Error(`--keep-images 必须是非负整数，收到: ${keepImages文本}`)
  }

  let compactAt: number | undefined = undefined
  if (values['compact-at'] !== undefined) {
    let 阈值 = Number(values['compact-at'])
    if (Number.isInteger(阈值) === false || 阈值 < 0) {
      throw new Error(`--compact-at 必须是非负整数，收到: ${values['compact-at']}`)
    }
    compactAt = 阈值
  }

  let reasoningEffort: 思考强度 | undefined = undefined
  if (values['no-thinking'] === true) {
    reasoningEffort = 'none'
  } else if (values['reasoning-effort'] !== undefined) {
    let 强度 = values['reasoning-effort']
    if (强度 !== 'none' && 强度 !== 'low' && 强度 !== 'medium' && 强度 !== 'high') {
      throw new Error(`--reasoning-effort 仅支持 none/low/medium/high，收到: ${强度}`)
    }
    reasoningEffort = 强度
  }

  return {
    baseUrl: (values['base-url'] ?? 'http://127.0.0.1:11434/v1').replace(/\/+$/, ''),
    model: values.model,
    apiKey: values['api-key'],
    mcpUrl: values['mcp-url'],
    prompt: values.prompt,
    promptFile: values['prompt-file'],
    platform: platform值,
    maxTurns,
    keepImages,
    compactAt,
    reasoningEffort,
    freshRecord: values['fresh-record'] === true,
    listModels: values['list-models'] === true,
    help: values.help === true,
  }
}

async function 列出可用模型(baseUrl: string, apiKey: string | undefined): Promise<string[]> {
  let 请求头: Record<string, string> = {}
  if (apiKey !== undefined && apiKey !== '') 请求头['Authorization'] = `Bearer ${apiKey}`
  let 响应 = await fetch(`${baseUrl}/models`, { headers: 请求头 })
  if (响应.ok === false) throw new Error(`请求 ${baseUrl}/models 失败: HTTP ${String(响应.status)}`)
  let 解析 = 模型列表响应模型.parse(await 响应.json())
  return (解析.data ?? []).map((项) => 项.id)
}

async function 探测模型上下文长度(baseUrl: string, apiKey: string | undefined, model: string): Promise<number> {
  let 服务根地址 = baseUrl.replace(/\/v1\/?$/, '')
  let 探测地址 = `${服务根地址}/api/v0/models`
  let 请求头: Record<string, string> = {}
  if (apiKey !== undefined && apiKey !== '') 请求头['Authorization'] = `Bearer ${apiKey}`

  let 响应: Response
  try {
    响应 = await fetch(探测地址, { headers: 请求头 })
  } catch (错误) {
    let 原因 = 错误 instanceof Error ? 错误.message : String(错误)
    throw new Error(
      `探测模型上下文大小失败（${探测地址} 不可达: ${原因}），请通过 --compact-at <tokens> 显式指定压缩阈值（传 0 关闭）`,
    )
  }

  if (响应.ok === false) {
    throw new Error(
      `探测模型上下文大小失败（${探测地址} 返回 HTTP ${String(响应.status)}），请通过 --compact-at <tokens> 显式指定压缩阈值（传 0 关闭）`,
    )
  }

  let 解析 = LMStudio模型详情响应模型.safeParse(await 响应.json())
  if (解析.success === false) {
    throw new Error(
      `探测模型上下文大小失败（${探测地址} 响应格式不符合预期），请通过 --compact-at <tokens> 显式指定压缩阈值（传 0 关闭）`,
    )
  }

  let 目标模型 = (解析.data.data ?? []).find((项) => 项.id === model)
  if (目标模型 === undefined) {
    throw new Error(
      `探测模型上下文大小失败（在 ${探测地址} 中未找到模型 ${model}），请通过 --compact-at <tokens> 显式指定压缩阈值（传 0 关闭）`,
    )
  }

  let 上下文长度 = 目标模型.loaded_context_length
  if (上下文长度 === undefined) {
    throw new Error(
      `探测模型上下文大小失败（模型 ${model} 当前未加载或未返回 loaded_context_length），请先加载模型或通过 --compact-at <tokens> 显式指定压缩阈值（传 0 关闭）`,
    )
  }
  return 上下文长度
}

async function 启动测试开发套件(freshRecord: boolean): Promise<{ mcpUrl: string; stopId: string }> {
  let 参数们 = ['--import', 'tsx', path.join(项目根目录, 'scripts/test/dev-suite.ts')]
  if (freshRecord) 参数们.push('--fresh-record')

  return await new Promise((resolve, reject) => {
    let 子进程 = spawn(process.execPath, 参数们, {
      cwd: 项目根目录,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })

    let 缓冲 = ''
    let 已就绪 = false

    let 处理输出 = (块: Buffer): void => {
      let 文本 = 块.toString('utf8')
      process.stdout.write(文本)
      缓冲 += 文本
      let 行们 = 缓冲.split(/\r?\n/)
      缓冲 = 行们.pop() ?? ''
      for (let 行 of 行们) {
        let 标记 = 'TEST_DEV_READY '
        let 位置 = 行.indexOf(标记)
        if (位置 !== -1 && 已就绪 === false) {
          已就绪 = true
          let 载荷 = 就绪载荷模型.parse(JSON.parse(行.slice(位置 + 标记.length)))
          resolve({ mcpUrl: 载荷.mcpUrl, stopId: 载荷.stopId })
        }
      }
    }

    子进程.stdout.on('data', 处理输出)
    子进程.stderr.on('data', (块: Buffer) => process.stderr.write(块.toString('utf8')))
    子进程.on('error', (错误) => {
      if (已就绪 === false) reject(错误)
    })
    子进程.on('exit', (退出码) => {
      if (已就绪 === false) reject(new Error(`dev:test 提前退出，退出码: ${String(退出码)}`))
    })
  })
}

async function 停止测试开发套件(stopId: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let 子进程 = spawn(
      process.execPath,
      ['--import', 'tsx', path.join(项目根目录, 'scripts/test/dev-suite.ts'), '--stop', stopId],
      { cwd: 项目根目录, stdio: ['ignore', 'inherit', 'inherit'], env: process.env },
    )
    子进程.on('error', reject)
    子进程.on('exit', (退出码) => {
      if (退出码 === 0) resolve()
      else reject(new Error(`停止 dev:test 失败，退出码: ${String(退出码)}`))
    })
  })
}

async function 请求本地模型(参数: {
  baseUrl: string
  apiKey: string | undefined
  model: string
  reasoningEffort: 思考强度 | undefined
  messages: readonly 对话消息[]
  tools: readonly OpenAI工具定义[]
}): Promise<z.infer<typeof 聊天响应模型>> {
  let 请求头: Record<string, string> = { 'Content-Type': 'application/json' }
  if (参数.apiKey !== undefined && 参数.apiKey !== '') 请求头['Authorization'] = `Bearer ${参数.apiKey}`

  let 响应 = await fetch(`${参数.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: 请求头,
    body: JSON.stringify({
      model: 参数.model,
      messages: 参数.messages,
      tools: 参数.tools,
      temperature: 0.2,
      ...(参数.reasoningEffort !== undefined ? { reasoning_effort: 参数.reasoningEffort } : {}),
    }),
  })
  if (响应.ok === false) throw new Error(`模型接口 HTTP ${String(响应.status)}: ${await 响应.text()}`)
  return 聊天响应模型.parse(await 响应.json())
}

async function 执行对话循环(参数: {
  baseUrl: string
  apiKey: string | undefined
  model: string
  mcpUrl: string
  platform: 工具过滤模式
  maxTurns: number
  keepImages: number
  compactAt: number
  reasoningEffort: 思考强度 | undefined
  任务文本: string
}): Promise<void> {
  let 客户端 = new 本地MCP客户端(参数.mcpUrl)
  await 客户端.初始化()
  let 工具列表 = await 客户端.获取OpenAI工具列表(参数.platform)
  console.log(`[local-llm] 已连接 MCP (${参数.mcpUrl})，加载工具数: ${String(工具列表.length)} (${参数.platform})`)

  let 提示词文档 = await readFile(path.join(项目根目录, 'doc/framework/requirement-test-ai.md'), 'utf8')
  let 消息们: 对话消息[] = [
    {
      role: 'system',
      content: `${提示词文档}\n\n---\n执行要求：\n1. 严格通过已挂载的 MCP 工具操作与观察，禁止编造未观察到的界面或数据。\n2. 每次操作后先阅读返回文本与截图，再决定下一步。\n3. 测试完成后如实总结执行步骤、发现的问题及报告或录制情况。`,
    },
    { role: 'user', content: 参数.任务文本 },
  ]

  let 上次PromptTokens = 0

  for (let 轮次 = 1; 轮次 <= 参数.maxTurns; 轮次 += 1) {
    let 压缩前长度 = 消息们.length
    let 压缩结果 = await 按需压缩早期对话({
      消息们,
      上次PromptTokens,
      压缩阈值: 参数.compactAt,
      请求摘要: async (待压缩文本) => {
        let 摘要响应 = await 请求本地模型({
          baseUrl: 参数.baseUrl,
          apiKey: 参数.apiKey,
          model: 参数.model,
          reasoningEffort: 'none',
          messages: [
            {
              role: 'system',
              content:
                '请将以下测试执行过程压缩为简洁的状态摘要，务必保留：已执行的步骤、创建或修改的账号/数据、关键操作记录ID、当前页面状态以及尚未完成的后续目标。',
            },
            { role: 'user', content: 待压缩文本 },
          ],
          tools: [],
        })
        return 摘要响应.choices[0]?.message.content ?? '(无摘要)'
      },
    })
    if (压缩结果.已压缩) {
      消息们 = 压缩结果.消息们
      console.log(
        `[local-llm] 已触发自动上下文压缩: ${String(压缩前长度)} -> ${String(消息们.length)} 条消息 (上次 prompt=${String(上次PromptTokens)})`,
      )
    }

    let 发送消息们 = 裁剪历史截图(消息们, 参数.keepImages)
    console.log(`\n[local-llm] === 第 ${String(轮次)}/${String(参数.maxTurns)} 轮 ===`)
    let 响应 = await 请求本地模型({
      baseUrl: 参数.baseUrl,
      apiKey: 参数.apiKey,
      model: 参数.model,
      reasoningEffort: 参数.reasoningEffort,
      messages: 发送消息们,
      tools: 工具列表,
    })

    let 首选 = 响应.choices[0]
    if (首选 === undefined) throw new Error('模型未返回有效选项')
    let 消息 = 首选.message

    if (响应.usage !== undefined) {
      上次PromptTokens = 响应.usage.prompt_tokens ?? 上次PromptTokens
      console.log(
        `[local-llm] tokens: prompt=${String(响应.usage.prompt_tokens ?? 0)}, completion=${String(响应.usage.completion_tokens ?? 0)}`,
      )
    }
    if (消息.reasoning_content !== undefined && 消息.reasoning_content !== null && 消息.reasoning_content !== '') {
      console.log(`[local-llm] reasoning: ${消息.reasoning_content.slice(0, 200).replaceAll('\n', ' ')}...`)
    }
    if (消息.content !== undefined && 消息.content !== null && 消息.content !== '') {
      console.log(`[local-llm] assistant: ${消息.content}`)
    }

    let 工具调用们 = 消息.tool_calls ?? []
    消息们.push({
      role: 'assistant',
      content: 消息.content ?? null,
      ...(工具调用们.length > 0 ? { tool_calls: 工具调用们 } : {}),
    })

    if (工具调用们.length === 0) {
      console.log('\n[local-llm] 模型已完成当前任务。')
      return
    }

    for (let 调用 of 工具调用们) {
      let 原始参数文本 = 调用.function.arguments ?? '{}'
      let 解析参数: Record<string, unknown> = {}
      try {
        解析参数 = z.record(z.string(), z.unknown()).parse(JSON.parse(原始参数文本))
      } catch (错误) {
        let 报错文本 = 错误 instanceof Error ? 错误.message : String(错误)
        console.log(`[local-llm] -> ${调用.function.name} 参数解析失败: ${报错文本}`)
        消息们.push({ role: 'tool', tool_call_id: 调用.id, content: `工具参数 JSON 无效: ${报错文本}` })
        continue
      }

      console.log(`[local-llm] -> 调用 ${调用.function.name}(${JSON.stringify(解析参数)})`)
      let 结果 = await 客户端.调用工具(调用.function.name, 解析参数)
      console.log(
        `[local-llm] <- ${调用.function.name} (images=${String(结果.图片Base64列表.length)}): ${结果.文本内容.slice(0, 260).replaceAll('\n', ' ')}`,
      )

      消息们.push({ role: 'tool', tool_call_id: 调用.id, content: 结果.文本内容 !== '' ? 结果.文本内容 : '(ok)' })

      if (结果.图片Base64列表.length > 0) {
        消息们.push({
          role: 'user',
          content: [
            { type: 'text', text: `[工具 ${调用.function.name} 返回的画面截图]` },
            ...结果.图片Base64列表.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
          ],
        })
      }
    }
  }

  throw new Error(`达到最大交互轮次 (${String(参数.maxTurns)}) 仍未结束`)
}

async function 主函数(): Promise<void> {
  let 参数 = 解析命令行参数(process.argv.slice(2))
  if (参数.help) {
    打印帮助()
    return
  }

  if (参数.listModels) {
    let 模型们 = await 列出可用模型(参数.baseUrl, 参数.apiKey)
    console.log(模型们.length > 0 ? 模型们.join('\n') : '(无可用模型)')
    return
  }

  if (参数.model === undefined || 参数.model.trim() === '') {
    let 模型们 = await 列出可用模型(参数.baseUrl, 参数.apiKey).catch(() => [])
    let 提示 = 模型们.length > 0 ? `；可用模型: ${模型们.slice(0, 8).join(', ')}` : ''
    throw new Error(`请通过 --model 指定本地模型 ID${提示}`)
  }

  let 任务文本 = 参数.prompt
  if (任务文本 === undefined && 参数.promptFile !== undefined) {
    任务文本 = await readFile(path.resolve(项目根目录, 参数.promptFile), 'utf8')
  }
  if (任务文本 === undefined || 任务文本.trim() === '') {
    throw new Error('请通过 --prompt 或 --prompt-file 提供需求测试任务说明')
  }

  let 压缩阈值: number
  if (参数.compactAt !== undefined) {
    压缩阈值 = 参数.compactAt
  } else {
    let 上下文长度 = await 探测模型上下文长度(参数.baseUrl, 参数.apiKey, 参数.model)
    压缩阈值 = Math.floor(上下文长度 * 0.7)
    console.log(`[local-llm] 探测到模型上下文: ${String(上下文长度)} tokens，自动设置压缩阈值: ${String(压缩阈值)}`)
  }

  let 自启停止标识: string | undefined = undefined
  let 目标Mcp地址 = 参数.mcpUrl

  try {
    if (目标Mcp地址 === undefined) {
      let 就绪 = await 启动测试开发套件(参数.freshRecord)
      目标Mcp地址 = 就绪.mcpUrl
      自启停止标识 = 就绪.stopId
    }

    await 执行对话循环({
      baseUrl: 参数.baseUrl,
      apiKey: 参数.apiKey,
      model: 参数.model,
      mcpUrl: 目标Mcp地址,
      platform: 参数.platform,
      maxTurns: 参数.maxTurns,
      keepImages: 参数.keepImages,
      compactAt: 压缩阈值,
      reasoningEffort: 参数.reasoningEffort,
      任务文本,
    })
  } finally {
    if (自启停止标识 !== undefined) {
      console.log(`[local-llm] 正在关闭测试开发套件 (${自启停止标识})...`)
      await 停止测试开发套件(自启停止标识)
    }
  }
}

await 主函数()
