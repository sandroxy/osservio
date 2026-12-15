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

在宿主已有的回调、Promise 或任务对象上继续处理业务。通过 `observed.request`、`uploadFile`、`downloadFile` 和 `connectSocket` 发起需要观察的操作。使用 `observed.send(task, options)` 观察发送提交和可用的结果回调，用 `observed.close(task, options)` 观察关闭请求。直接使用原始方法的调用不会被全局拦截。接收消息需要 SocketTask 的独立监听接口。发送提交不证明对端收到。HTTP 503 保留为响应。仅明确的取消、超时回调能证明相应结果。解析过的对象、文件路径和流不作为原始正文。

成功回调没有有效状态码时只结束观察。读取选项或回调参数遇到访问器、代理异常等限制时，观察器放弃相应观察，保留业务调用。可通过 `observed.inspectionErrors` 查看这类检查异常的累计次数。使用 `client.status()` 查看客户端丢弃次数及最近原因。每秒最多提交 200 个观测动作，同时最多保留 64 个网络句柄。每帧最多 32,768 个 UTF-16 代码单元，正文单次最多 8,192 个。达到上限时检查返回码，避免把部分数据标记成完整正文。结束动作遇到限流或桥接忙碌时，后续每次开始新的网络观察最多回收一个未结束的同会话句柄，不重放丢失的内容。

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
- 同一账号重新绑定使旧客户端失效，保留原生开关和截止时间。切换账号时停止采集来源和读值定时器，调用 `dispose()`。收到 `busy` 或 `closing` 时稍后异步重试，后者表示旧绑定已失效，面板与存储正在释放。收到 `ok` 后再初始化。`closeFailed` 表示资源关闭出错，`stale` 表示绑定已过期。关闭会话保留已归档的证据。采集时间限制为 1 至 86,400,000 毫秒，0 表示不设限。通过 `setBaseline` 独立控制基础线索。
- 日志和错误需要显式调用。私密日志只传递 `[private]`。JS 可通过同步 `processField(name, value)` 转换或返回 `null` 省略字段。修改 HTTP 正文或 Socket 文本后，JS 只传递处理后的文本及原字符串的 UTF-8 字节数。Vapor 调用方在提交前执行同样的策略。详见[数据策略](../doc/data-policy.md)。网络观察按原生宿主来源记录，选择一个观测层以免重复。没有原生网络阶段、原始字节或调用栈时，不推断这些信息。
- 默认不登记存储。显式登记最多 32 个键。需要读值时，由宿主维护短周期服务，例如每 350 毫秒调用 `client.serviceStorage(read)`。只在收到请求时按精确键读取。读函数返回字符串、数字、布尔值或表示缺失的 `undefined`，读取失败应抛错。Vapor 用 `storageRead()` 获取键及票据，用 `storageValue(ticket, kind, text)` 回复。原生读值工作线程最多等待两秒。停止服务时取消定时器。
- 系统诊断历史归整个应用所有。仅读取应用级诊断的授权宿主可使用独立的应用 UUID，在 JS 中设置 `appWideDiagnostics: true`，或在 Vapor 的 `floatingMaterial` 参数后传入 `true`。不要将这个 UUID 分配给账号。默认关闭授权，在支持的平台上读取系统历史、订阅 MetricKit、安装信号记录器或恢复信号报告都会返回 `applicationOwnerRequired`。
- `recoverDiagnostics()` 显式请求系统已提供的诊断历史。不会自动安装致命信号处理器，不能用模拟器运行证明真机故障恢复。暂不支持 Web、小程序或其他运行时。

## 补充观测和原生外观

初始化可设置 `bodyByteLimit`、`messageByteLimit`、`enhancedMaterials` 和仅限 Android 的 `floatingMaterial`。Vapor 在键列表后按此顺序传入，iOS 的 `floatingMaterial` 传 `null`。两个字节上限分别默认为 16384 和 4096，范围均为 1 至 65536。两项材质开关默认开启。三种模式都直接呈现原生面板，控件取样与悬浮球取样相互独立。Android 13 起在硬件加速且原生条件允许时使用光学材质。悬浮球下方有 WebView、SurfaceView 或 TextureView 等不可取样内容时，原生入口会使用普通外观。iOS 使用当前系统可用的原生材质，传入 Android 专属选项会返回 `unsupported`。

```js
client.log('error', 'checkout', 'retry', { type: 'RequestError', domain: 'demo', code: '-1' },
  false, { file: 'checkout.js', function: 'submit', line: 12,
    context: [['', 'integer', '9223372036854775807'], ['item', 'object', '1'], ['active', 'boolean', 'true']] })
client.marker('checkout', 'sensitive', true, true)
```

- JS 的最后一个日志参数和 Vapor 的 `LogContext` 接受相同的上下文行。Vapor 使用 `functionName`、`domain` 和 `errorCode`。每行为名称、类型、文本值。顶层空名表示位置参数，其他名称为属性，`uni.` 前缀保留。按先序排列，`object` 和 `array` 后跟指定个数的直接子项，对象子项必须有名称，数组子项必须为空名。`integer` 使用十进制有符号 64 位整数，另支持 `string`、`number`、`boolean` 和空值文本为 `''` 的 `null`。最多 128 行、8 层嵌套、共 8192 个 UTF-16 代码单元。私密日志省略上下文和错误，私密标记只传占位正文，分类仍然可见。
- `response` 的第四个参数可传最终 URL。JS 的 `finish` 第六个参数为 `{ metrics, error }`，Vapor 将两项分开传入。阶段使用毫秒偏移字符串，例如 `[['dns','0','12'],['connect','12','']]`，空结束时间表示未观察到。由宿主提交实际可用的阶段、协议、缓存和连接复用信息，框架没有提供时留空。JS 头字段可传对象或有序二元数组。
- 在 `socketEvent` 第四个参数中传入握手响应头、状态码、关闭原因或故障详情。提交或排队的消息返回 `messageId`，仅在同一连接中用 `socketResult(handle, messageId, outcome, failure, error)` 回填 `sent`、`failed` 或 `unobserved`。最多关联最近 128 个待定结果。详见[命令约定](../bridge/command.schema.json)。
- `statistics()` 返回各来源的原生操作计数，十进制字符串保留精度。不要和客户端的丢弃数相加。通过 `status().recovery` 区分等待、完成和来源失败，检查实际保存数与限制。
- iOS 14 起可用 `setMetricKit(true)` 订阅后续诊断，传入 `false` 或释放客户端停止订阅。iOS 宿主须先评估已有崩溃处理器与进程级影响，才可显式调用 `installSignalRecorder()`。安装成功后进程内持续生效，释放客户端不会卸载处理器。后续启动用 `recoverSignals()` 单独读取已保存的报告，检查 `status()` 的 `signalRecorder`、`signalRecovery`、`metricKit` 和 `delivery`。Android 对这三个 Apple 专属操作返回 `unsupported`。
