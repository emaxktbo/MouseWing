<p align="center"><img src="assets/wing.svg" alt="" width="62"></p>

# MouseWing

一个常驻桌面的轻量指令栏，面向 Windows、macOS 和 Linux。输入一行文字就能打开文件夹、计算、记笔记，或向你选择的模型提问。

![MouseWing 的单行输入框](docs/bar.png)

**0.1.0 开发预览**　界面使用中文，常用指令支持中英文。当前版本支持本地操作与文本问答。语音、屏幕理解和自动点击还在规划中。

## 快速开始

安装 Node.js 22.16 或更高版本和 npm，在桌面环境中运行以下命令。首次启动会下载 Electron。

```sh
git clone https://github.com/emaxktbo/MouseWing.git
cd MouseWing
npm ci
npm start
```

拖动左侧图标可以移动窗口。点击右侧图标分别打开历史记录、会话管理和设置。按 Esc 收起展开的内容，再按一次隐藏窗口。从托盘或菜单栏重新打开，也可以再次启动应用。

| 输入 | 结果 |
| --- | --- |
| `打开下载` 或 `open downloads` | 打开系统下载目录。也支持桌面、文档、主目录及 desktop、documents、home |
| `125 * 8` | 计算两个数字的加、减、乘或除 |
| `时间` 或 `date` | 查看本地时间或日期 |
| `周五整理演示稿` | 普通文本保存为当前会话的笔记 |
| `/help` | 查看指令提示 |
| `/ask 帮我列一份演示提纲` | 向已配置的模型发送问题，支持流式回答和停止 |

本地指令不经过模型。MouseWing 只会打开上表中的预设目录，不执行输入的脚本或模型生成的命令。

## 会话与快捷键

![会话管理](docs/sessions.png)

每个会话有自己的历史和问答上下文。点击会话查看或切换，右侧可重命名、删除。历史搜索覆盖所有会话，选中记录可以查看结果、将原文填回输入框。再次按回车才会执行。

| 操作 | Windows / Linux | macOS |
| --- | --- | --- |
| 全局显示或隐藏 | Ctrl + Shift + Space | ⌘ + Shift + Space |
| 搜索历史 | Ctrl + K | ⌘ + K |
| 管理会话 | Ctrl + J | ⌘ + J |
| 新建会话 | Ctrl + N | ⌘ + N |
| 设置 | Ctrl + , | ⌘ + , |
| 在输入框中回看指令 | ↑ / ↓ | ↑ / ↓ |
| 停止问答、收起面板或隐藏 | Esc | Esc |

设置中可以选择亮色、暗色或跟随系统，调整窗口置顶、全局快捷键和本地记录。Linux 的全局快捷键、托盘和窗口定位取决于桌面环境，Wayland 下尤其如此。如果快捷键冲突，可在设置中更换。

## 每次更新都要检查密钥

**禁止携带真实密钥。** 源代码、配置、日志、截图、测试、提交信息和发布包都适用。请只在运行时通过环境变量提供模型密钥。[配置示例](.env.example) 只列出变量名，不会自动加载。具体要求见 [项目规则](AGENTS.md)。

每个新克隆可在项目根目录运行以下命令启用本地检查。若已有自定义 Git 钩子，请把 [钩子目录](.githooks) 中对应的检查合并到原有钩子，保留已有流程。

```sh
git config --local core.hooksPath .githooks
npm run check:secrets
```

- 提交前扫描整个暂存区与提交信息。推送前扫描待推送提交，包括在后续提交中已被删除的值。
- `npm test` 和 `npm run pack` 先检查工作区。打包另按文件白名单检查实际输入，修改运行时文件清单时需同步更新 `scripts/pack.mjs`。
- 可用 `node scripts/check-secrets.cjs --history` 复查当前分支历史。检查针对常见凭据格式和敏感文件名，无法识别所有私有格式或截图中的文字。仍需人工复核。

## 可选的模型问答

默认不连接模型。要启用 `/ask`，先退出正在运行的 MouseWing。在启动它的终端里设置下表的环境变量，然后执行 `npm start`。模型服务需接受 Chat Completions 格式的请求，返回 SSE 数据流或 JSON。

| 变量 | 用途 |
| --- | --- |
| `MOUSEWING_CHAT_URL` | 完整服务地址，例如 `http://127.0.0.1:1234/v1/chat/completions`。远端须使用 HTTPS |
| `MOUSEWING_MODEL` | 服务提供的模型 ID |
| `MOUSEWING_API_KEY` | 可选的 Bearer 密钥。请勿提交到仓库 |

只有显式的 `/ask` 会发送问题。开启历史记录时，还会附带当前会话最近 6 轮问答。笔记、本地指令和其他会话不发送。切换服务前可先新建会话，避免把先前的问答交给新服务。按 Esc 停止本机等待，已发送的内容无法撤回。

## 数据与隐私

会话、设置和历史以明文 JSON 保存在当前系统用户的应用数据目录。每个会话保留最近 200 条记录。关闭历史后，新输入和回复不再保存，模型也不读取旧上下文。已有历史仍然可查，可单条删除或在设置中全部清空。自定义会话名会保留。请勿在输入框中记录密钥。

- macOS 默认路径为 `~/Library/Application Support/MouseWing/sessions.json`
- Windows 默认路径为 `%APPDATA%\MouseWing\sessions.json`
- Linux 默认路径为 `$XDG_CONFIG_HOME/MouseWing/sessions.json`，通常在 `~/.config/MouseWing/`

## 开发与打包

```sh
npm test
npm run smoke
npm run pack
```

- 单元测试覆盖本地指令、存储、模型配置和本地模拟的流式接口。
- 界面测试在临时数据目录中运行，不使用你的模型配置或注册全局快捷键。Linux 无显示器时可以用 `xvfb-run -a npm run smoke`。测试会输出预热后 50 次本地计算从提交到更新 DOM 的耗时，不包含写盘、屏幕绘制和网络。
- 默认打包当前平台到 `dist/`。可指定目标，例如 `npm run pack -- win32 x64`、`npm run pack -- linux x64` 或在 Mac 上执行 `npm run pack -- darwin arm64`。请保留完整的程序目录。
- 开发预览包不含正式发行签名或公证。macOS 构建使用本地临时签名。

核心逻辑位于 `src/commands.cjs`、`src/store.cjs` 和 `src/chat.cjs`。Electron 主进程处理系统调用，`src/preload.cjs` 提供受限的消息接口，界面位于 `src/ui/`。

### 三端持续集成模板

[desktop.yml.example](docs/desktop.yml.example) 包含 Windows、macOS 和 Ubuntu 的安装、测试和打包步骤，目前未启用。拥有工作流写入权限的维护者可将其保存为 `.github/workflows/desktop.yml` 并提交。启用后在推送到 main 或发起拉取请求时运行，也可手动启动。
