import { 组件基类 } from '../../base/base'
import { 离线管理器 } from '../../global/manager/offline-manager'
import { 主题管理器 } from '../../global/manager/theme-manager'

type 发出事件类型 = {}
type 监听事件类型 = {}

export class 设置主题组件 extends 组件基类<发出事件类型, 监听事件类型> {
  static {
    this.注册组件('lsby-set-theme', this)
  }

  public constructor(配置?: { 从数据库加载?: boolean }) {
    super()
    if (配置?.从数据库加载 !== undefined) {
      this.setAttribute('从数据库加载', String(配置.从数据库加载))
    }
  }

  protected override async 当加载时(): Promise<void> {
    let 信号 = this.渲染信号
    let 从数据库加载属性 = this.getAttribute('从数据库加载')
    let 从数据库加载 = 从数据库加载属性 !== 'false'
    await 主题管理器.初始化(从数据库加载)
    if (信号.aborted === true) return
    // 所有业务页面都会挂载本组件, 数据库已能响应说明页面已完成启动
    await 离线管理器.报告启动成功()
    if (this.渲染信号.aborted === true || 信号 !== this.渲染信号) return
    // 后台静默检查更新, 不阻塞页面渲染
    void 离线管理器.自动检查更新并提示()
  }
}
