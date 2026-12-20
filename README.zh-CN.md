# Agent Manager

[English](README.md) · 支持中英文面板，右上角切换。

在独立 Windows 会话中执行电脑操作，主桌面保留自己的鼠标和键盘焦点。你可以继续工作或玩游戏，在面板里实时查看 Agent 操作。支持先创建桌面，再指定派单模型和执行模型。完整桌面使用 Windows 子会话，无需安装虚拟机。

[下载 Windows x64 版](https://github.com/YunxinZeng/Agent-Manager/releases/latest) · [使用说明](使用说明.md) · [MIT 许可证](LICENSE)

![英文工作台](docs/dashboard-en.png)

![Windows 子桌面实测](docs/windows-desktop.png)

上图为 0.4 版实机测试。通过面板手动接管后，在独立 Windows 桌面点击计算器，结果为 42，检测期间主屏鼠标和焦点没有变化。

## 运行

下载 Release 中的 Windows 压缩包，完整解压到可写目录，双击 **启动 Agent Manager.vbs**。若系统禁止 VBS，使用 **启动本机面板.cmd**。源码 ZIP 需要先构建。

| 功能 | 当前范围 |
| --- | --- |
| Windows 桌面 | 独立任务栏、窗口、鼠标和键盘焦点，支持只读预览和手动接管 |
| 后台工作窗口 | 可开多张，用于文字任务、进度和离线文稿 |
| MCP 连接 | 在「Agent 接入」查看配置并启用或停用通用 MCP 和 WorkBuddy 请求 |
| 技能与项目 | 按 Agent 管理可复用指令，按项目组织任务和验收 |
| 模型调度 | 直接派单、模型拟单、人工确认、排队、回填和验收 |
| 执行器 | Codex、Claude Code、Ollama 等按本机安装和授权状态启用。WorkBuddy 使用原客户端和 MCP 连接器 |

[Windows 子会话](https://learn.microsoft.com/windows/win32/termserv/child-sessions)要求兼容的 Windows x64 系统和已启用的子会话能力。一次只能连接一个完整子桌面。同一桌面的任务串行执行。主、子会话共享账户、文件和硬件资源。该功能不构成安全沙箱，也不保证所有游戏、应用都能隔离输入。

当前桌面自动操作支持打开资源管理器、画图、计算器和记事本，以及在新记事本文档中写入并回读文字。没有通用的任意应用自动控制能力。

## 从源码构建

使用 Windows x64、Node.js 24.2 或更高版本、npm 和 Windows 自带的 .NET Framework 4.x 编译器。

```powershell
npm ci --ignore-scripts
npm run setup:browser
npm run build
npm test
node server/main.mjs --open
```

独立 Firefox 供浏览器自检、文稿和开发测试使用。首次安装需要网络。普通 Windows 桌面和任务面板不依赖 Firefox。模型客户端、模型权重和凭据需自行配置。

## 源码

- `前端/` 包含中文面板、图标及本地构建脚本。
- `server/child/` 管理 Windows 子会话、屏幕采集、受控输入和登录反馈。
- `server/desktop/` 包含工作窗口与本地自检程序。
- `server/` 包含任务队列、SQLite 存储、HTTP 服务及模型适配器。
- `widget/` 与 `tests/` 分别提供 WorkBuddy 接单卡和回归测试。

请勿提交本地工作目录、连接文件、任务结果或个人截图。第三方组件授权见 [NOTICE.md](NOTICE.md)。
