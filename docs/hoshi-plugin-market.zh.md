# Hoshi 内网插件市场设计

本文描述 Hoshi 专用的内网插件市场方案。`packages/**` 属于官方源码，本方案不修改其中任何文件。

## 目标

- Hoshi 只使用一个内网插件索引源
- 登录成功后只接收并保存插件策略，不等待下载或安装
- 下载、安装和修复由后台任务执行
- 服务端可以下发必须安装的插件
- 必装插件不允许用户卸载或禁用
- 插件安装失败不能阻塞登录流程

## 数据位置

Hoshi 的数据目录是 `DSH_HOME`，默认路径为：

```text
C:\Users\DZ\.hoshi
```

Hoshi Desktop 使用的 profile 是：

```text
C:\Users\DZ\.hoshi\profiles\hoshi
```

市场插件的依赖和 profile 记录继续由这个目录管理。不要把 Hoshi 的插件安装到独立的 `.dsh` 目录。

## 登录响应

登录成功响应可以携带当前插件策略。登录接口只负责返回策略，不能在请求期间执行索引读取、包下载、安装或构建。

示例：

```json
{
  "pluginPolicy": {
    "revision": 42,
    "indexUrl": "https://plugin-market.intra.example.com/index.json",
    "required": [
      {
        "name": "@company/dsh-plugin-core",
        "version": "2.0.1",
        "integrity": "sha256-..."
      }
    ]
  }
}
```

Hoshi 收到响应后只做轻量工作：校验字段、校验签名、持久化策略，然后返回登录成功。策略保存失败时应记录错误并保留上一次有效策略。

## 后台同步

登录成功后启动一个 Hoshi 自有的后台同步任务。任务运行在独立子进程或 worker 中，不占用 Electron 主进程，也不阻塞 Host 的事件循环。

同步步骤如下：

1. 读取本地最后一次有效策略
2. 使用策略中的唯一索引地址读取内网索引
3. 合并登录响应中的 `required` 列表
4. 获取当前 profile 的插件状态
5. 安装缺失的必装插件
6. 更新版本不满足策略的必装插件
7. 校验包完整性和 DSH 兼容性
8. 持久化同步结果
9. 通知 Hoshi Desktop 刷新插件状态

任务必须具备以下特征：

- 同一 profile 同时只有一个同步任务
- 通过文件锁避免和插件管理操作并发修改 profile
- 同一 `revision` 重复执行不会重复安装
- 网络失败和注册表暂时不可用时进行退避重试
- 任务可取消，退出 Hoshi 时等待子进程结束或主动终止
- 安装日志写入 Hoshi 数据目录，不写入登录响应

## 插件类型

### 内置插件

随 Hoshi 发行版提供，属于应用自带能力。它们不依赖市场可用性，也不能被用户卸载或禁用。

### 服务端必装插件

由登录响应或后续策略更新下发。后台任务负责安装和修复。用户界面上的卸载或禁用请求由 Hoshi 策略层拒绝。

### 用户可选插件

来自固定的内网索引。用户可以查看、安装、卸载和禁用，仍然需要经过常规兼容性和来源校验。

## 唯一索引源

Hoshi 只接受一个由策略提供的 `indexUrl`。官方市场页面不提供新增、删除或切换索引源的能力。

索引源必须满足以下要求：

- 使用 HTTPS
- 只允许配置的内网域名
- 通过签名校验
- 拒绝索引中声明的外部 registry
- 限制响应大小和读取时间
- 保留上一次成功读取的缓存

## 不修改官方源码的实现边界

实现代码只放在 Hoshi 自有目录，例如：

- `apps/hoshi-desktop-host`
- `apps/hoshi-desktop`
- `hoshi-gateway`
- Hoshi 专用的 profile 配置和文档

不修改以下内容：

- `packages/boot/plugin-market`
- `packages/boot/plugin-manager`
- `packages/client/ui-plugin-market`
- `packages/client/ui-plugin-manager`
- 其他 `packages/**` 官方源码

由于官方 UI 不改，第一阶段可以由 Hoshi 后端拒绝必装插件的卸载和禁用请求，并返回“由组织管理”的错误。后续如果需要隐藏按钮，再通过 Hoshi 自有界面层增加展示逻辑。

## 状态和恢复

建议保存以下状态：

```json
{
  "policyRevision": 42,
  "lastSyncAt": "2026-12-28T12:00:00.000Z",
  "lastSuccessAt": "2026-12-28T12:00:00.000Z",
  "status": "success",
  "failedPlugins": []
}
```

登录成功不代表插件已经安装完成。桌面应分别展示登录状态和插件同步状态。失败任务可以继续后台重试，已经安装的插件保持可用。

## 分阶段实施

第一阶段实现登录策略持久化、单索引配置、后台同步任务和必装插件的卸载禁用拦截。

第二阶段增加策略推送、签名轮换、安装进度、失败重试界面和版本回滚。

## 现有代码核对结果

Hoshi 当前已经有可复用的后台市场同步结构：

- `apps/hoshi-desktop-host/enterprise/index.js` 在 `gate.signIn()` 成功后调用 `syncBackgroundServices()`
- 同步函数使用 `void ...reconcile()`，登录响应不会等待安装任务
- 技能市场使用 `apps/hoshi-desktop-host/enterprise/skills.js` 管理版本、校验和、临时目录、原子替换及失败重试
- 连接器市场使用 `apps/hoshi-desktop-host/enterprise/connectors.js` 调用 `pluginManager`
- 连接器已经支持 `optional`、`required` 和 `blocked` 三种策略
- `required` 连接器不能卸载，`blocked` 连接器会在后台同步时被禁用

因此，DSH 插件市场的第一版应优先复用 Hoshi 自有的连接器管理模式，而不是修改官方插件市场或插件管理器。需要补充的部分是把网关登录响应中的插件策略映射为连接器式的 `required` 记录，并让后台同步任务使用精确的 package spec、registry 和完整性校验。

网关当前的 `/hoshi/login` 响应只返回登录视图，`apps/hoshi-desktop-host/enterprise/index.js` 已经是策略接入点。网关客户端登录相关代码位于 `hoshi-gateway/src/services/client-service.js`，当前已有 `plugins` 字段，可在这里扩展市场索引和必装插件策略，而不触碰 `packages/**`。
