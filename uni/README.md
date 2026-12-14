# Osservio 的 Uni 接入

[English](README-EN.md)

这是源码联调入口，尚未发布市场包。Android 与 iOS 各使用一套原生记录器、存储和调试器。三个入口都保留原生面板的悬浮球、筛选与搜索、详情阅读、问题快照、历史和本地 ZIP 分享。启用采集和显示面板是两个独立操作。

| App 接入方式 | 目录 | 调用方式 |
| --- | --- | --- |
| 经典原生插件 | `nativeplugins/Sandrox-Osservio` | `uni.requireNativePlugin` 和 JS 客户端 |
| 经典 UTS | `uni_modules/Sandrox-Osservio` | 导入 UTS 模块和 JS 客户端 |
| uni-app x Vapor | `uni_modules/Sandrox-Osservio` | 类型化 UTS 客户端 |

## 本地开发包

使用 Python 3.10+、Android SDK 36、JDK 17、Xcode 和锁定的 Swift 依赖。在主仓根目录执行下面的命令，输出路径须为空且尚未创建。把 `/path/to/classic` 换成 DCloud 5.26 经典版离线 SDK 目录，下面按平台存放 `android/SDK` 和 `ios/SDK`。仅 legacy 需要读取这些库。

```sh
python3 -B uni/prepare.py --mode uts --ios-sdk iphonesimulator \
  --classic /path/to/classic --output .work/uni-module/Sandrox-Osservio
```

每次只选择 `legacy`、`uts` 或 `x` 一种。将整包放进对应目录，重新生成本地 App 资源并编译自定义基座或离线工程。普通基座没有这些原生类。保留框架、AAR、资源包和许可证。Android 最低 API 23，经典版 iOS 最低 13，当前 Vapor 离线宿主最低 15。经典版模拟器使用 x86_64，Vapor 模拟器使用 arm64。真机制品需另选 `iphoneos`。开发包只含一种 iOS 目标，不可混用。

## 经典版

下例使用经典 UTS。legacy 把导入路径中的 `uni_modules` 换成 `nativeplugins`，把第一行改为 `const bridge = uni.requireNativePlugin('Sandrox-Osservio')`，并选择 `mode: 'legacy'`。

```js
import * as bridge from '@/uni_modules/Sandrox-Osservio'
import { createOsservio } from '@/uni_modules/Sandrox-Osservio/js_sdk/client.js'
import { observeUni } from '@/uni_modules/Sandrox-Osservio/js_sdk/observe.js'

const client = createOsservio(input => bridge.exchange(input), {
  mode: 'uts', owner: accountUUID, debug: false, baseline: true,
  durationMillis: 900000, storageKeys: ['sample.preference']
})
client.presentation('show')
client.setDebug(true)
client.log('info', 'page', 'ready')
client.marker('page', 'ready', false)
const observed = observeUni(client, uni)
const task = observed.request({ url: endpoint, success: onSuccess, fail: onFailure })
```

在宿主已有的回调、Promise 或任务对象上继续处理业务。通过 `observed.request`、`uploadFile`、`downloadFile` 和 `connectSocket` 发起需要观察的操作。使用 `observed.send(task, options)` 观察发送提交。直接使用原始方法的调用不会被全局拦截。接收消息需要 SocketTask 的独立监听接口。发送提交不证明对端收到。HTTP 503 保留为响应。仅明确的取消、超时回调能证明相应结果。解析过的对象、文件路径和流不作为原始正文。

成功回调没有有效状态码时只结束观察。读取选项或回调参数遇到访问器、代理异常等限制时，观察器放弃相应观察，保留业务调用。可通过 `observed.inspectionErrors` 查看这类检查异常的累计次数。使用 `client.status()` 查看客户端丢弃次数及最近原因。每秒最多提交 200 个观测动作，同时最多保留 64 个网络句柄。每帧最多 32,768 个 UTF-16 代码单元，正文单次最多 8,192 个。达到上限时检查返回码，避免把部分数据标记成完整正文。

## Vapor

```ts
import { Osservio } from '@/uni_modules/Sandrox-Osservio/js_sdk/client.uts'

const client = new Osservio()
const init = client.initialize(accountUUID, false, true, 900000, ['sample.preference'])
if (init.getString('code') == 'ok') {
  client.presentation('show')
  client.setDebug(true)
  client.log('info', 'page', 'ready', false, null, null)
  client.marker('page', 'ready', false)
}
```

在真实调用点显式传入宿主策略允许的字段。用 `handle(http(method, url, headers))` 取得观察句柄，按实际回调调用 `body`、`response`、`finish`。头字段为名称和值组成的二元数组。上传、下载使用同一观察流程。只有已完整观察并成功提交的文本才能标记为完整。无法继续观察时用 `abandon` 结束观察。Socket 依次使用 `socket`、`handle`、`socketEvent`、`socketText` 或 `socketBinary`。二进制只记长度。请保留原有任务和错误处理逻辑。

## 生命周期和数据

- 为每个账号提供持久、独立、无业务含义的 UUID。经典版初始化失败会抛错。其他调用应检查 `code`，尤其是 `inactive`、`stale`、`busy` 和 `tooLarge`。UI 和诊断调用返回的 `scheduled` 只表示已调度，随后通过 `status()` 查看最近动作和读取结果。
- 同一账号重新绑定使旧客户端失效，保留原生开关和截止时间。切换账号时停止采集来源和读值定时器，调用 `dispose()`，确认成功后再初始化。关闭会话保留已归档的证据。采集时间限制为 1 至 86,400,000 毫秒，0 表示不设限。通过 `setBaseline` 独立控制基础线索。
- 日志和错误需要显式调用。私密日志只传递 `[private]`。JS 可通过同步 `processField(name, value)` 转换或返回 `null` 省略字段。Vapor 调用方在提交前执行同样的策略。详见[数据策略](../doc/data-policy.md)。网络观察按原生宿主来源记录，选择一个观测层以免重复。没有原生网络阶段、原始字节或调用栈时，不推断这些信息。
- 默认不登记存储。显式登记最多 32 个键。需要读值时，由宿主维护短周期服务，例如每 350 毫秒调用 `client.serviceStorage(read)`。只在收到请求时按精确键读取。读函数返回字符串、数字、布尔值或表示缺失的 `undefined`，读取失败应抛错。Vapor 用 `storageRead()` 获取键及票据，用 `storageValue(ticket, kind, text)` 回复。原生读值工作线程最多等待两秒。停止服务时取消定时器。
- `recoverDiagnostics()` 显式请求系统已提供的诊断历史。不会自动安装致命信号处理器，不能用模拟器运行证明真机故障恢复。暂不支持 Web、小程序或其他运行时。
