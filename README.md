# USB 排障 · ZTEPlus 页面插件

在插件中心手动开始一次 USB 排障，复现问题后按测试查看事件、筛选日志，单独导出需要的那一次。**插件没有常驻进程，不开启监听端口，不上传日志。**

[下载 v1.0.0 安装包](https://github.com/WSJAAS/zteplus-plugin-usb-diagnostics/releases/download/v1.0.0/usb-diagnostics-any.rpkg) · [校验值](dist/SHA256SUMS) · [版本说明](https://github.com/WSJAAS/zteplus-plugin-usb-diagnostics/releases/tag/v1.0.0)

## 先看兼容性

| 运行环境 | 可用功能 |
| --- | --- |
| 支持 RPKG 页面插件和 USB 排障接口的 ZTEPlus 完整版 | 手动开始和停止、自动刷新状态、读取 USB 日志、本地分析、分次导出 |
| 支持页面插件但缺少采集接口的宿主 | 显示「仅本地分析」，可导入已有 JSON、筛选和导出 |

`arch: any`，`kind: page`。页面要求 ZTEPlus 2.1.0 或更高版本。**版本号不能保证具备在线采集能力**。在线采集已在带排障接口的 2.3.3 本地构建上验证。插件不会为宿主加装接口，也不会绕过宿主管理 USB。普通版上已有的两个常规日志归档开关与测试模式相互独立。

## 安装与使用

1. 下载 [usb-diagnostics-any.rpkg](dist/usb-diagnostics-any.rpkg)，核对 [SHA-256](dist/SHA256SUMS)。这是未签名的社区包，请确认来源后再安装。
2. 在 **插件中心 → 导入插件** 选择安装包，推荐安装到机内。这样原盘断开时仍可打开页面停止测试。页面插件没有后台服务，安装后从菜单 **USB 排障** 或插件卡片的 **打开界面** 进入即可。
3. 在线采集需要先在 **插件中心 → USB 存储** 绑定可写分区。点击 **开始测试** 后宿主立即写入首份记录，普通归档开关保持不变。
4. 记下故障时间，复现后点 **停止测试 → 读取 USB 日志**。页面不会在打开时自动下载历史日志。采集中也能读取快照，继续采样后需重新读取。
5. 选择测试，按来源或关键词筛选，点击采样行可展开原始指标。**导出所选测试** 会导出本次测试的全部保留记录，包括搜索时隐藏的行，排除其他测试。**清空视图** 只清理浏览器中的显示内容。

也可点 **导入 JSON**，选择 `zteplus-usb-diagnostics-v1` 下载文件、已导出的单次测试或盘上一个 `log-*.json` 排障分段。单个导入文件上限为 16 MiB。浏览器本地解析，无需上传到路由器。

## 说明、注意与警告

**说明**　宿主采集系统事件、启动及主程序日志、插件输出，可能带入开始前缓冲的近期内容。每 15 秒记录 CPU、内存、网络吞吐、网口收发错误和丢包、DNS 错误及插件状态等设备可用指标。没有逐条 DNS 查询记录。相同输出沿用宿主的合并次数。

> [!NOTE]
> **注意**　关闭页面或卸载插件不会替你终止宿主正在进行的测试。请先停止测试。单次最多 1 小时，主程序重启或安全弹出会结束测试，已写入的文件保留。宿主在绑定盘的 `.zteplus/logs/diagnostics/` 轮换保存最近 8 段，每段最多 1 MiB，旧记录可能被覆盖。

> [!WARNING]
> **警告**　USB 上的 JSON 为明文。即使宿主已过滤常见凭据和地址，第三方输出仍可能含个人信息。请限制磁盘共享权限，分享前检查整个导出文件。不要把未经审查的日志公开到仓库或问题区。

| 提示 | 怎么做 |
| --- | --- |
| 等待原盘 | 在测试结束前接回已绑定的原盘，避免换盘。 |
| 只读、空间不足、写入异常 | 检查写入权限和剩余空间。宿主会预留 64 MiB。恢复后确认最近写入时间继续更新。 |
| 准备拔盘 | 先停止测试并读取所需日志，在 **USB 存储** 中点 **安全弹出**，再到原厂管理页弹出，确认后拔盘。断电或缓冲溢出可能丢失未写入的记录。 |

## 数据与权限

- 展示 CPU 峰值、最低可用内存、DNS 新增错误、网口新增错误及丢包。网口按接口名匹配，增量只比较相邻快照。计数器归零的区间跳过，数据不足时显示「—」。网络接口计数不等于去重后的物理报文数。
- 插件仅使用同源管理会话，不要求额外输入密码。打开页面通过 `HEAD /api/v1/rpkg/usb/diagnostics` 检查接口，支持时在页面可见期间请求 `GET /api/v1/rpkg/usb` 读取状态。
- 仅在手动切换测试时通过 `GET /api/v1/auth/state` 取得当前会话的 CSRF 令牌，复核绑定盘和测试状态，再向 `PUT /api/v1/rpkg/usb/diagnostics` 发送 `volume_id`、`enabled`。手动读取使用同一路径的 `GET`。不改普通归档设置，不保存令牌，不调用外部服务。
- 卸载插件不会删除 USB 上的历史记录。卸载前如有测试正在运行，请先停止并保存需要的记录。

## 离线检查与重新打包

源码位于 [plugin/](plugin/)。运行时只包含清单、HTML、CSS 和三个 JavaScript 文件，使用宿主 SDK 的主题与界面桥接。

```sh
# Node.js 22+ 与 Python 3.10+，无需安装项目依赖
node --test tests/*.test.mjs
python3 scripts/verify.py

# 使用已准备好的 ZTEPlus 源码及其 Go 工具链，或设置 RPKG 指向本机 rpkg 命令
ZTEPLUS_ROOT=../zteplus sh scripts/pack.sh
python3 scripts/verify.py
```

打包脚本调用 [ZTEPlus](https://github.com/MiohalationM/zteplus) 的 `rpkg lint`、`pack`、`verify`。校验脚本比对 SHA-256、文件清单和逐文件内容。可选浏览器检查需要已安装的 `playwright-core` 和 Chromium，测试请求只使用本地模拟数据。

```sh
ZTEPLUS_ROOT=../zteplus CHROME_BIN=/path/to/chromium node scripts/check-ui.cjs
```
