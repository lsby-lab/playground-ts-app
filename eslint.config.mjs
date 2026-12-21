import * as eslintConfig from '@lsby/eslint-config'
import projectRules from './scripts/eslint/project-rules.js'

let 常用忽略域 = [...eslintConfig.常用忽略域, 'android', 'package', 'release', 'test-outputs', 'dist']
let 忽略常见文件夹 = { ignores: 常用忽略域 }
let 常用作用域 = [...eslintConfig.常用作用域, 'scripts/**/*.ts']

export default [
  {
    files: ['test/requirement/**/*.ts', 'test/requirement-support/**/*.ts'],
    rules: { 'project/no-browser-named-callback': 'error' },
  },
  // ..
  忽略常见文件夹,
  { ...eslintConfig.ts安全性, files: 常用作用域 },
  { ...eslintConfig.jsDoc安全性, files: 常用作用域 },
  { ...eslintConfig.风格美化, files: 常用作用域 },
  {
    files: 常用作用域,
    plugins: { project: projectRules },
    rules: {
      // ..
      'project/no-dom-query': 'error',
      'project/no-absolute-src-import': 'error',
    },
  },
  {
    // src/model 是纯领域层, 边界见 AGENTS.md 的 "领域模型与接口逻辑"
    files: ['src/model/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'node:*',
                '!node:util',
                '!node:crypto',
                'fs',
                'fs/*',
                'path',
                'os',
                'child_process',
                'http',
                'https',
                'net',
              ],
              message: 'src/model 禁止依赖 Node 运行时能力, 副作用放到 src/interface-logic 或 src/test-framework',
            },
            {
              group: [
                '@playwright/*',
                'playwright',
                'playwright-*',
                'kysely',
                'kysely-*',
                '@lsby/ts-kysely',
                '@lsby/net-core',
                '@lsby/net-core-*',
                '@prisma/*',
                'express',
              ],
              message: 'src/model 禁止依赖数据库, 协议和测试驱动等基础设施',
            },
            {
              group: [
                '**/interface',
                '**/interface/**',
                '**/interface-logic',
                '**/interface-logic/**',
                '**/web',
                '**/web/**',
                '**/job',
                '**/job/**',
                '**/global',
                '**/global/**',
                '**/test-framework',
                '**/test-framework/**',
                '**/test-tools',
                '**/test-tools/**',
              ],
              message: 'src/model 禁止反向依赖上层目录',
            },
          ],
        },
      ],
    },
  },
]
