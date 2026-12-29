# Claude 多账号（claude-multi）

在一台 Windows 电脑上同时用多个 Claude 订阅账号跑 Claude Code。

- 每个账号一个独立的配置目录，各自登录、各自计额度。设置、技能、插件、MCP、记忆和信任过的文件夹在账号之间共享。
- 屏幕顶上有一个「灵动岛」，可以看各账号额度、启动 Claude、接收「回复完成 / 等你确认」的通知。
- 还有一个网页，电脑和手机都能打开，可以接着用电脑上正在跑的对话。

![网页：对话列表和打开的对话](docs/desktop.png)

> 截图里的账号、对话都是演示数据。

## 目录

- [能做什么](#能做什么)
- [截图](#截图)
- [安装](#安装)
- [快速上手](#快速上手)
- [命令一览](#命令一览)
- [灵动岛](#灵动岛)
- [网页](#网页)
- [远程访问（手机、别的电脑）](#远程访问手机别的电脑)
- [数据和安全](#数据和安全)
- [文件说明和测试](#文件说明和测试)

## 能做什么

| 功能 | 说明 |
|---|---|
| 多账号 | `claude-multi new` 登录一个账号，可以加任意多个。启动时选账号，或者直接用推荐的那个。 |
| 额度 | 每个账号 5 小时窗口和 7 天窗口各用了多少、多久后重置、还能连续用多久，并推荐当前最合适的账号。「推荐账号」下面两行是这台电脑的 CPU 和内存，进度条里橙色是 Claude Code 占的，灰色是其他程序。 |
| 预热 | 给还没开始计时的账号发一条很小的消息，让 5 小时窗口提前开始计时，早点重置。 |
| 换账号接着聊 | 一个账号额度快用完时，把对话换到另一个账号继续，记录会一起带过去。 |
| 通知 | Claude 回复完、或者在等你确认权限时，灵动岛和网页都会提示。 |
| 网页 | VS Code 风格：左边是对话列表，右边用书签打开对话，可以左右分栏，同时看多个对话。 |
| 手机 | 同一个网页，手机上是单栏布局，可以添加到主屏幕当 App 用。 |
| 远程 | 通过你自己的服务器（SSH 反向隧道 + nginx HTTPS）在外面访问，用钥匙登录。 |
| 用量统计 | 所有账号的 token 用量，按天、按账号统计，并按 API 价格折算成金额。 |
| 代理额度 | 左边的喜鹊图标：经代理或网关用的那些订阅账号，各窗口用了多少、多久后重置（邮箱打码）。申请接入的账号自动读对方网关给的；自己的代理，在 `profiles.json` 的 `localQuota.source` 里写一个读取脚本的绝对路径（见下面「文件说明」）。两样都没有就不显示。 |
| GPT | 用 ChatGPT 订阅登录 OpenAI 的 [Codex](https://github.com/openai/codex)，在网页上和 Claude 的对话放在一起用（账号 G1、G2…）。 |
| API 额度 | 订阅每月送的 Claude API 额度只付 Agent SDK、不付 Claude Code：在网页上开一种由 Agent SDK 跑的 Claude 对话，经网关用 Console 的 API key（见下面「API 额度」）。 |
| GPT 聊天 | 用你的 OpenAI API key，在网页上直接和 GPT-6.2 Astra 聊天（不碰电脑上的文件），可以选 Pro 模式和思考强度，能联网、看图片和文件。 |
| Gemini | 用 Google 账号登录 Google 的 [Antigravity 命令行](https://antigravity.google/docs/cli/overview)（`agy`），在网页上和 Claude、GPT 的对话放在一起用（账号 A1、A2…，同一时间一个在线）。 |

## 截图

**分栏，暗色**

![分栏看两个对话，暗色](docs/split-dark.png)

**终端视图和额度面板**：终端视图里看到的和电脑上那个 Claude 窗口一模一样，可以直接打字操作。

![终端视图和额度面板](docs/terminal-quota.png)

**手机**

<table><tr>
<td><img src="docs/phone-list.png" width="300" alt="手机：对话列表"></td>
<td><img src="docs/phone-chat.png" width="300" alt="手机：一个对话"></td>
</tr></table>

**灵动岛的账号卡片**

<img src="docs/island.png" width="470" alt="灵动岛：账号卡片">

## 安装

需要：

- Windows 10 / 11，自带 PowerShell 5.1（灵动岛用到）
- [Node.js](https://nodejs.org/) 20 或更新版本。GPT（Codex）和 Gemini 的对话列表需要 Node.js 22.13 或更新版本，并且需要启用内置 SQLite。
- [git](https://git-scm.com/)
- [Claude Code](https://docs.claude.com/en/docs/claude-code)，命令行里能直接运行 `claude`（用下面的一行命令装时，没有会自动装上）
- 可选：Windows Terminal（灵动岛的「整理窗口」功能要用）
- 可选：[Codex](https://github.com/openai/codex)（`npm i -g @openai/codex`），用 GPT 时要装

**一行装好。**在 PowerShell 里运行（再运行一次就是更新，网页服务会自己重启到新版本；GitHub 上有新版本时，网页也会弹出「有新版本」，点一下就更新）：

```powershell
irm https://raw.githubusercontent.com/cacdcaecawae/claude-multi/master/install.ps1 | iex
```

它会克隆到 `%USERPROFILE%\.claude-multi`，装依赖，把下面第 3 步的通知和状态栏加进 `%USERPROFILE%\.claude\settings.json`（原来的设置保留，改之前的文件存为 `settings.json.before-claude-multi`），在「启动」文件夹放一个快捷方式（开机启动网页服务和灵动岛），然后打开网页。要手动装，按下面 1 到 3 步做。

**1. 放到固定位置。**程序固定从 `%USERPROFILE%\.claude-multi` 读写数据，所以仓库必须克隆到这个位置：

```bat
git clone <这个仓库的地址> "%USERPROFILE%\.claude-multi"
cd /d "%USERPROFILE%\.claude-multi"
npm install
```

**2. 加一个命令。**在 PATH 里的某个文件夹（比如 `%USERPROFILE%\.local\bin`）新建 `claude-multi.cmd`，内容如下：

```bat
@node "%USERPROFILE%\.claude-multi\claude-multi.js" %*
```

**3. 接上通知和状态栏。**在 `%USERPROFILE%\.claude\settings.json` 里加上下面这些，`<用户名>` 换成你的 Windows 用户名。所有账号共用这一份设置，加一次就行。

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node \"C:/Users/<用户名>/.claude-multi/claude-multi.js\" notify done" }] }
    ],
    "Notification": [
      { "matcher": "permission_prompt",
        "hooks": [{ "type": "command", "command": "node \"C:/Users/<用户名>/.claude-multi/claude-multi.js\" notify ask" }] }
    ]
  },
  "statusLine": { "type": "command", "command": "node \"C:/Users/<用户名>/.claude-multi/claude-multi.js\" statusline" }
}
```

- 通知钩子：Claude 回复完（`Stop`）或在等你确认权限时（`Notification`），提示会出现在灵动岛和网页上。
- 状态栏：每个终端底部会显示账号、模型和所在文件夹。网页底部状态栏里的模型、上下文用量也是从这里来的。

### macOS（只有网页）

Mac 上只能用网页，账号只能是「设置 → 接入」申请来的 API 账号。灵动岛、终端窗口、Claude 订阅账号的额度和 GPT 都没有。

需要 git（没有的话运行 `xcode-select --install`）和 [Node.js](https://nodejs.org/) 20 或更新版本。在终端里运行（再运行一次就是更新，网页服务会自己重启到新版本；GitHub 上有新版本时，网页也会弹出「有新版本」，点一下就更新）：

```sh
curl -fsSL https://raw.githubusercontent.com/cacdcaecawae/claude-multi/master/install.sh | bash
```

没有 Claude Code 时它会先装上，然后克隆到 `~/.claude-multi`，装依赖，把通知和状态栏加进 `~/.claude/settings.json`（原来的设置保留），设成开机自动启动网页服务，最后打开网页。之后在网页的「设置 → 接入」里申请，对方批准后，账号会出现在「额度」里。

网页的链接忘了：运行 `node ~/.claude-multi/claude-multi.js web-link`。

删除的对话会进废纸篓。

## 快速上手

```bat
claude-multi new        :: 登录第一个账号（会打开浏览器），想加几个就运行几次
claude-multi usage      :: 看各账号的额度，回车直接用推荐的账号启动
claude-multi            :: 选一个账号，在当前文件夹启动 Claude Code
claude-multi island     :: 打开屏幕顶上的灵动岛
claude-multi web        :: 启动网页服务（http://127.0.0.1:7788）
claude-multi web-link   :: 打印带钥匙的网页链接，用它打开网页
```

`claude-multi` 后面加的参数会原样传给 `claude`，例如 `claude-multi --continue`。

## 命令一览

账号编号（N）就是 `claude-multi list` 里的顺序，从 1 开始。对话 ID 可以用 `claude-multi sessions` 查到。

| 命令 | 作用 |
|---|---|
| `claude-multi [claude 的参数]` | 选择账号后启动 Claude Code |
| `new` | 登录并添加一个账号 |
| `new gpt` | 用 ChatGPT 登录并添加一个 GPT 账号（Codex），编号 G1、G2… |
| `new gemini` | 用 Google 账号登录并添加一个 Gemini 账号（Antigravity 命令行 `agy`），编号 A1、A2… |
| `list` | 列出所有账号 |
| `switch` | 改默认账号（不启动 Claude） |
| `usage [--json]` | 各账号额度和推荐账号 |
| `warmup` | 预热：给还没开始计时的账号各发一条很小的消息 |
| `start N [claude 的参数]` | 不弹菜单，直接用账号 N 启动。`start G1` 在当前终端用 GPT 账号 G1 启动 Codex，`start A1` 用 Gemini 账号 A1 启动 agy |
| `sessions [--json] [--all]` | 列出所有对话，● 表示正在运行。`--all` 也列出 GPT 和 Gemini 对话 |
| `resume ID [N]` | 继续已有对话。省略 N 时 Claude 和 GPT 用原账号，Gemini 用当前在线账号。API 额度对话会在浏览器打开 |
| `swap ID N [--now]` | 把正在运行的对话换到账号 N。默认等 Claude 这一轮答完再换，`--now` 立即换 |
| `attach ID` | 在当前终端接上一个在网页服务里运行的对话，两边看到同一个画面 |
| `chat look\|wait\|say\|pick\|new …` | 管家用的：看一个对话（含它正在问的选择题）、等它答完或等到某个时间、给它发消息、替你选一项、在后台新开对话（`new … --gpt` 开 GPT 对话）。不带参数运行 `chat` 看用法 |
| `ticket confirm 工单号 对话编号` | 工单显示「待核实」时，先用 `chat look 对话编号` 查看交代是否送达。确认已收到后，用这条命令关联工单，不会再发一次。要放弃这张工单，用 `ticket end 工单号 stop` |
| `rename ID 名字` | 给没在运行的对话改名 |
| `delete ID` | 把没在运行的对话移到回收站。GPT 对话是归档（`codex unarchive` 能找回） |
| `remove N` | 移除账号 N。它的文件夹移到回收站，有对话正在用它时不让移除。`remove G1` 移除 GPT 账号 G1（有 Codex 在它上面运行时同样不让移除），`remove A1` 移除 Gemini 账号 A1（只删它保存的登录，`~\.gemini` 里的设置和对话不动） |
| `tokens [--json]` | token 用量和按 API 价格折算的金额 |
| `renew N 月-日` / `renew N auto` | 手动记下账号 N 的续费日，或改回自动推算 |
| `island` | 打开灵动岛（已经开着就不会再开一个） |
| `chats [arrange\|tokens]` | 打开灵动岛的对话窗口、窗口整理面板或用量页 |
| `web` | 启动网页服务 |
| `web restart` | 重启网页服务（更新代码后、或者它卡住时）。网页的「设置 → 网页服务 → 重启」做的是同一件事（服务卡住、网页打不开时就只能用这条命令）。要在终端里运行，不能在 Claude 对话里运行：那个对话本身就跑在网页服务里，会跟着一起停掉。正在回复的对话会被打断，服务起来后以空闲状态接回来。Mac 上由 launchd 重启 |
| `update` | 从 GitHub 拉最新代码，依赖变了就重装，再重启网页服务到新版本。网页每小时查一次有没有新版本，有的话弹出「有新版本」，点了就是在后台运行这条命令，好了网页会自己刷新 |
| `web-link [new]` | 打印网页链接。加 `new` 会换一把新钥匙，以前登录过的浏览器都要重新登录（已经打开着的终端画面也会在 15 秒内断开） |
| `wt-bind` | 给 Windows Terminal 加上灵动岛整理窗口要用的快捷键 |
| `notify done\|ask`、`notes`、`statusline` | 给钩子、灵动岛和状态栏内部调用的，不用手动运行 |

## 灵动岛

`claude-multi island` 会在屏幕顶部中间放一个小胶囊。平时显示推荐账号的名字、它的 5 小时用量和还能连续用多久，后面是其他账号的编号和 5 小时用量。不想要它的话，在网页的「设置 → 电脑 → 桌面灵动岛」里关掉：灵动岛马上关闭，之后不会再自己出来（对话回复完、开机都不会），网页和手机的提示照常，开机时网页服务也照样会启动。

点开后：

- **账号卡片**：每个账号的 5 小时、7 天用量，重置时间，还能连续用多久，以及续费日期。点「启动」用这个账号开一个 Claude。文件夹图标打开这个账号的配置目录。鼠标移到卡片上会出现垃圾桶，点了再确认才会移除。
- **＋ 添加账号**：打开一个终端，运行 `claude-multi new`。
- **通知**：Claude 回复完、或者在等你确认时，灵动岛会弹出来，点一下跳到那个窗口。
- **对话窗口**：所有对话按时间排列，可以接着聊、换账号、改名、删除。 Gemini 对话列出的是 A 系列账号，先结束运行中的 agy 再换号。API 额度对话点击后在网页继续，不提供换号操作。
- **整理窗口**：把多个 Claude 终端排好。先运行一次 `claude-multi wt-bind`。

## 网页

`claude-multi web` 启动网页服务。它只监听本机 `127.0.0.1:7788`，外面要访问需要按下一节配置。用 `claude-multi web-link` 打印的链接打开一次，浏览器会记住钥匙一年。

网页按账号 ID 记住你的选择。移除账号后，其他账号的显示编号可能变化，Claude 和 GPT 续聊仍用原账号，Gemini 用当前在线账号。旧网页新建或换号时如果提示缺少账号标识，刷新页面后重选。跨账号续聊 Claude 时，目标账号检查未通过或终端启动失败，原记录和附属目录都会保留。

**对话和终端**

| 从网页打开的对话 | 运行方式 |
|---|---|
| Claude 订阅账号 | 继续在伪终端里运行 Claude Code。网页启动的本机进程额外带有异步工具 Hooks，工具开始、完成或失败时通知网页读取记录。原有全局设置、登录、换号和增量中转照旧。 |
| GPT 编程 | 当前账号的 `codex app-server`，沿用该账号的 `CODEX_HOME`。单独的「GPT 聊天」仍按原方式使用 API key。 |
| Gemini | 当前在线账号的 `agy acp`，登录和工具执行由 Antigravity CLI 处理。 |

GPT 编程和 Gemini 默认打开网页对话。可以在「设置 → 新对话的打开方式」分别选择「网页对话」或「终端」。只影响这个浏览器里新建的对话，正在运行的对话保持原样。

- 「网页对话」里，输入框左下角改权限，右下角选模型。输入 `/permissions` 或 `/model` 也能打开菜单。对话空闲时可以拖动滑块调整思考深度，点模型名切换模型。只显示 CLI 提供的档位。Codex 支持 Fast 时会显示闪电按钮，开启后用量会增加。
- 「同步终端」表示当前已有终端在运行。它和「对话」共用一个进程，可以来回查看，模型和权限在终端里设置。

<img src="docs/agent-picker.png" width="640" alt="输入框左下方的请求批准按钮和右上方展开的模型菜单，包含 Fast、默认档位和思考深度滑块">

GPT 编程有了消息后，可以点「在终端打开副本」。网页会用 `codex fork` 在新标签页复制已保存的记录。确认框会写明副本权限，副本从第一轮起就用网页选中的档位，包括为下一轮选好的权限。遇到无法复制的自定义权限，先在网页选择可用档位。原对话和正在进行的任务保持运行，之后两边的消息各自独立，仍会读写**同一个文件夹**。Gemini 网页对话没有这个入口。命令行 `attach` 只能连接终端。旧版 CLI 无法启动网页协议时，网页会自动尝试终端。

GPT 新对话沿用账号配置。**账号已设为「完全访问」时，新对话也不会逐次询问。** 重新打开时沿用 Codex 为该对话保存的权限。

切换权限前会请你确认，只改当前对话。回复中修改权限，下一轮才生效。给当前回复补充要求会沿用原权限。点权限菜单能同时看到当前和下一轮的设置。GPT 会在本轮和子任务结束后保存新权限，无需再发一条消息。

| 权限 | GPT 编程 | Gemini |
| --- | --- | --- |
| 请求批准 | 默认只读。改文件、联网或执行需要额外权限的命令前先问你 | 编辑和执行命令前先问你，已允许的操作直接执行 |
| 允许编辑 | 无此档位 | 自动批准文件编辑，其他需要权限的操作仍会问你 |
| 帮我批准 | 由 Codex 审核权限请求 | 仅在 agy 提供自动审核时可选 |
| 完全访问 | 可修改任意文件、联网和执行命令 | 可自动修改文件和执行命令。提问和安全警告仍需你处理 |

**只在信任任务时开启「完全访问」。** Gemini 进出该档位时，网页会在下一轮发送前用原对话编号重新连接 agy，保留页面和历史。仍有后台任务时会先提示。重新连接失败会停止发送，消息留在输入框。已排队的消息发不出去时，会收到通知，原文保留在对话里。Gemini 服务重启、换账号或另开终端不会继承网页授权。

支持规划的对话可以输入 `/plan`，也可以跟上任务一起发。输入 `/default` 可退出。GPT 的规划模式和权限独立，也能点击「规划模式 · 退出」返回。Gemini 使用 agy 自己的规划模式，退出时回到「请求批准」。

**在对话框里用指令和技能**

输入 `/` 浏览指令和技能，点「只看技能」或输入 `/skills` 筛选。GPT 还可以在句子里输入 `$`。用 ↑↓ 选中，Tab 补全，Esc 收起。句末的路径（如「看看接口 /api」）只匹配到描述时，按 Enter 会发送原文。选好技能后接着写要求，按 Enter 发送。技能名会高亮，同名技能旁会标出来源。可以点刷新重新读取。

<img src="docs/chat-skills.png" width="640" alt="在 GPT 网页对话里输入请用 $pro，选择项目周报技能">

<img src="docs/chat-skill-picked.png" width="640" alt="选中项目周报技能后接着输入要求">

| 想做的事 | 在网页对话里输入 |
| --- | --- |
| 选模型、思考深度、权限 | `/model`、`/effort`、`/permissions`。也可以输入 `/effort high`。支持 Fast 时可用 `/fast on` 或 `/fast off`。 |
| 看额度、搜历史 | `/usage`、`/resume 关键词`。只搜同类对话。 |
| 开新对话 | `/new` 或 `/clear`。确认后用相同账号和文件夹打开空白对话，保留原记录，原任务会继续。 |
| 管理 MCP | `/mcp`。GPT 可以查看工具、重新连接、登录或开关可编辑的服务器。Gemini 显示本机共用的配置开关，改动影响所有 Gemini 账号的新对话。 |
| GPT 压缩、审查 | `/compact` 可在回复结束后排队执行，也可取消排队。`/review` 审查未提交的改动，`/review 检查错误处理` 指定审查要求。 |
| GPT 持续执行目标 | `/goal 完成任务并运行测试`。`/goal` 查看进度，`/goal pause`、`/goal resume`、`/goal clear` 暂停、继续或清除。改权限时会先暂停活动目标，本轮仍用原权限，之后需要手动继续。持续执行会消耗额度。 |
| 复制或另问一句 | `/fork` 打开独立的网页副本，`/btw 问题` 或 `/side 问题` 在副本里另问。桌面优先并排显示，手机用新标签。 |

GPT 和 Gemini 都可以从最近一次完整回复另问，原对话继续运行。两个对话共用文件夹，副本沿用模型和思考深度，权限从「请求批准」开始。GPT 还保留 Fast 和规划模式的设置，不继承原目标。

<img src="docs/chat-side.png" width="830" alt="左侧 Gemini 仍在生成第二轮回复，右侧旁问只带第一轮记录。两边的思考深度都是高。">

Gemini 在原对话忙碌或 agy 不支持直接复制时，会把已完成的对话文字随副本的首条消息一起发送，可能增加用量。工具输出和未完成的回复不会附在这条消息里。发送前，文字暂存在本机的 `web-running.json`，换号和重启时用于恢复。请勿分享这个文件。

GPT 选中的技能由 Codex 从当前目录和账号的技能列表解析。`/goal` 和 `/review` 只收文字，指定某个同名技能时请在普通消息或 `/plan` 中使用。Gemini 用 `/技能名` 或 `/插件名:技能名`，其他指令以运行中的 agy 返回的列表为准。`/logout` 会影响同一台电脑上的所有 Gemini 对话，网页会阻止执行。终端专用的交互命令仍需在终端使用。

GPT 编程发来异步提问时，输入框上方会立即出现「问题」卡片。可以点选、自己写或跳过，多道题可前后翻页，最后一起提交。GPT 继续工作时仍显示「正在回复」，完成后照常通知。它停下来等你时改为显示「在等你回答」，工单也会收到。这时点「跳过」，网页会告诉它自己判断并继续。即使 GPT 已经回复完，仍可在原对话里回答。有多组提问时，每次处理一组，重新打开后接着显示未处理的问题。普通文字里的 A、B、C 列表不会生成卡片。

<img src="docs/gpt-question.png" width="640" alt="GPT 的两道提问，第一题有三个可点击的选项，也可以自己写回答或跳过">

对话事件沿用网页的钥匙验证。审批卡显示完整的文件补丁，历史列表保留简短预览。缺少命令、文件改动或 MCP 工具参数，或文件路径对不上时，网页会禁用允许操作。另一台设备答过后旧卡失效。需要在终端填写 MCP 复杂表单或完成外部登录时，GPT 可以在终端副本里重试，Gemini 可以新建终端对话。

Codex 支持的审批范围随请求而定。「允许一次」只批准眼前的操作。选择本次会话或始终允许前，请核对文件、工具、命令前缀或域名，后续匹配的操作可能不再逐次询问。

命令输出和代码差异可能含有敏感内容，请保管好网页链接。历史记录仍由各自的 CLI 保存。网页确认一轮写完后才清理对应的回放缓存。特别长的一轮在重连时只回放最近一段。

下面是用示例数据打开的网页。展开文件可以对照修改前后的代码，执行测试前可以查看命令和工作目录。

<img src="docs/agent-chat.png" width="640" alt="进度说明与操作分开显示，下面是代码差异、审批卡及模型、思考强度和权限菜单">

**布局**（电脑上）

- 最左一列图标：对话、额度、用量，最下面的齿轮弹出设置窗口：主题（跟随系统 / 亮色 / 暗色）、通知，还有「开发功能」里的管家（默认关闭，打开后长按菊花图标进入）。再点一下当前的图标，列表就收起来。
- 点列表里的对话，它会作为书签在右边打开。打开多个时点书签切换，点 × 关闭，鼠标中键也能关。
- **分栏**：书签栏右上角的按钮会把当前书签挪到右边新的一栏。也可以点列表行右侧的按钮、按住 Ctrl 点击，或者把书签拖到右侧区域的左右边缘停靠。最多三栏，中间的分隔线可以拖动改宽度。
- 打开的书签和分栏刷新后还在。
- **搜索对话**：按 Ctrl+K，或者点列表上方的放大镜。标题、最后一句话、文件夹都能搜，空格隔开几个词就是都要有。方向键选，回车打开，Ctrl+回车在右侧打开。在终端视图里 Ctrl+K 还是给 Claude 的。
- 鼠标移到列表里的文件夹上，右边会出现 ＋，点了直接用推荐的账号在这个文件夹开一个新对话（手机上 ＋ 一直显示）。
- 在列表里的对话上点右键（手机上按住半秒）：在右侧打开、重命名、换账号继续、删除。删除是移到电脑的回收站，可以找回。正在运行的对话不能在这里重命名或删除：重命名在对话里发 `/rename 新名字`，删除要先结束它。
- **休眠**：在网页上运行的对话，一小时没人看、没打字，而且它自己也空着（没在回答、没在等你回答、没在跑命令，包括后台命令），网页服务就把它结束掉，省下内存（一个 Claude 大约 300 到 450 MB）。它还留在「运行中」，显示成灰色，一天内点开会直接用原来的账号接着运行，不用点「接着聊」。管家、Mac 上的对话和你自己终端窗口里的对话不会休眠。记在 `dozed.json`。

**检查工具更新**

「设置 → 工具更新」显示网页服务所在电脑的 Codex、Gemini（`agy`）和 Claude Code 版本。服务启动一分钟后自动检查，之后每小时检查一次，也可以点「检查更新」。有新版时，设置图标会出现提示点，电脑底部的状态栏会显示可更新的工具数量。在设置里看过后提示消失，出了更新的版本再出现，每个浏览器各记各的。

<img src="docs/cli-updates.png" width="376" alt="工具更新示例，Codex 和 Claude Code 有新版，Gemini 已是最新">

检查只读取本机的 `--version` 和公开的发布信息，不发送对话、不调用模型，也不会自动安装。Claude Code 按 `~/.claude/settings.json` 中的 [`autoUpdatesChannel`](https://code.claude.com/docs/en/setup) 选择发布通道，连不上它的下载站时改查 npm 上的同一通道。某个工具检查失败时，可以稍后重试，其余工具仍会显示结果。

点「复制命令」，等相关任务结束后，在运行网页服务的电脑上执行 [`codex update`](https://developers.openai.com/codex/cli/reference/)、[`agy update`](https://antigravity.google/docs/cli/reference/) 或 [`claude update`](https://code.claude.com/docs/en/setup#update-manually)，再点「检查更新」核对。旧版 Codex 没有 `update` 命令时，按原安装方式升级。新装工具或更改 PATH 后，如果网页还没识别到，请重启网页服务。

**GPT 对话**（Codex）

- 先在电脑上运行 `claude-multi new gpt`：会打开浏览器用 ChatGPT 登录，用的是你的订阅额度，不用 API key。每个 GPT 账号有自己的目录（`accounts\gpt-…`），你现在 `~/.codex` 里的设置（模型、MCP、信任过的文件夹、AGENTS.md）会复制一份进去；`~/.codex` 本身和里面原来的对话不动，也不显示在这里。
- 新账号第一次启动 Codex 时，它可能会先问你一个问题，比如「Hooks need review」（你装的插件带的 hook，要在这个账号里再信任一次）。在「设置 → 新对话的打开方式」把 GPT 编程设为「终端」，用这个账号新建对话并回答一次。没回答之前，管家开 GPT 对话会告诉你去处理。
- 在终端里也能用：运行 `claude-multi`，选账号的菜单里有 G1、G2（输入 `g1`）；或者直接 `claude-multi start G1`。`claude-multi resume <对话编号>` 接着一个 GPT 对话。在终端里跑的 GPT 对话回复完也会提示，网页列表里标「电脑上」，点开和 Claude 的一样：「对话」看记录，「终端」同步电脑上那个窗口，也能在网页上打字。
- 有了 GPT 账号后，「新对话」上面多一个「Claude / GPT」切换。列表里两种对话按文件夹放在一起，GPT 账号的圆环写着 G1、G2，列表顶部可以只看 Claude 或只看 GPT。
- 通过 App Server 回复时，可以继续发消息补充当前要求。其他交互式 `/` 命令请在终端使用。在新文件夹里开 GPT 对话时，这个账号会自动信任那个文件夹（写在它自己的 config.toml 里）。
- 「额度」里有 GPT 账号的用量（各窗口用了多少、多久后重置），在它上面回复过一次后才读得到。
- 右键菜单里 GPT 对话的「删除」是**归档**（Codex 自己的功能，用 `codex unarchive` 能找回）；GPT 对话暂时不能在这里改名，也不能换账号。
- 发图片时，GPT 对话收到的是图片的路径。
- 网页服务启动的 GPT 对话回复完、要权限确认时，和 Claude 的一样会提示（灵动岛、网页、手机）。这些对话用的是 claude-multi 的通知，不用账号配置里从 `~/.codex` 复制来的那条 `notify`（那条是 Codex 桌面版自己的）。
- GPT 提问后停下来等你回答时，可以选一项或填写回答。点击停止时，网页还会请 Codex 结束本轮仍在运行的命令，保留以前启动的后台终端。这个步骤依赖 App Server 的实验性终端接口，无法确认命令退出时会在对话里提示。
- 管家也能用 GPT 对话：看、发消息、派工单，新开时加 `--gpt`（`chat new … --gpt`、`ticket give … --gpt`）。默认还是用 Claude，你点名要 GPT 它才用。
- 灵动岛也有 GPT：展开后上面多一个「Claude / GPT」切换，GPT 那边是各个 GPT 账号的额度卡片（只有 GPT 账号时直接显示它们），卡片上的按钮用这个账号在选的文件夹里启动 Codex，下面有「＋ 添加 GPT 账号」。对话窗口里 GPT 对话和 Claude 的列在一起：没在运行的点一下在终端里接着聊，在运行的切到它的窗口，网页上运行的在网页上打开；可以归档，不能改名、换账号。「新建对话」可以选 G1、G2。GPT 对话的提示点一下，会找到它的 Codex 窗口。
- GPT 要运行命令或改文件前问你「是否允许」时（账号设成从不询问就不会问），「对话」里会出现一张带选项的卡片，点一项就行；标签和列表显示它在等你，手机也会收到「需要你确认一下」。这时发不了消息，免得回车误选了选项。
- GPT 提问时，有问题卡就按卡片选择或填写后提交。直接写在聊天里的问题，仍可在输入框里回复。
- 现在还没有：管家模式里替 GPT 选这些选项（管家替不了你选，要在这个对话里点）。网页服务重启后，在里面运行的 GPT 对话会结束，之后可以在列表里点开接着聊。

**GPT 聊天**（OpenAI API）

- 直接和 `gpt-6.2-astra` 聊天，能联网。只是聊天，没有文件夹，也不会在电脑上运行命令，所以不走 Codex。
- 把你的 OpenAI API key 存进 `.claude-multi\openai-key.txt`（只有这一行），「新对话」的「GPT」下面就多一个「聊天」（没有 Codex 账号时，选 GPT 就是聊天）。key 只在电脑上，git 不管这个文件。
- 输入框旁边的按钮选**模式**和**思考强度**，跟管家的那个一样：模式是「普通」或「Pro」，思考强度从「低」到「最高」五档。每条消息按发的时候选的来；新开的对话沿用你上次选的，默认是普通 · 中。
- 按 API 用量从你的 OpenAI 账户扣钱，不占 ChatGPT 订阅的额度。Pro 比普通多用好几倍 token：一条消息光输入就有一万多 token，联网搜索时更多。
- Pro 碰到难题可能要想几分钟。回答在 OpenAI 后台进行，关网页或重启网页服务都不影响。点停止时，如果回答刚完成，会保留回复。如果断网或没能确认停止，网页服务会继续查询，你也可以稍后重试。确认停止后，这一条不算进对话。
- 能发图片和文件：图片、PDF、Word、Excel、PPT 和文本文件（代码、csv、md 等）。发过的图片和文件放在 `oai\<对话编号>\`，记录在 `oai\<对话编号>.json`。
- 对话内容 OpenAI 也会保存（后台回答要求这样），每条新消息接着上一个回答继续，图片和文件不用重发。OpenAI 只保存 30 天，超过 30 天的对话不能再接着聊。
- 列表里 GPT 聊天单独放在最上面一组。右键可以重命名、删除。删除前会先确认后台任务已经结束，无法确认时保留本地记录。
- 管家也能用：你跟它说「问问 GPT …」，它用 `claude-multi chat new --oai <问题>` 开一个 GPT 聊天，用 `chat say`／`chat look` 接着问、看回答，答完网页服务会告诉它。它默认用普通 · medium，你说要 Pro、要想得深才加 `--mode pro --effort max`。管家发的这几轮不推到你手机（它会自己告诉你）。GPT 聊天不能派工单。

**API 额度**（Claude Agent SDK）

- Max、Ultra、Team 订阅每月送一笔 Claude API 额度（在 Console 里领，Max 每月 100 美元）。这笔钱付 Claude API 和 [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)，**不付 Claude Code**。这种对话由 Agent SDK 来跑，用的是这笔额度。
- 要一个连着网关的 API 账号（申请接入来的，或者你自己接了网关的），网关里要有一个用 Console 的 API key 的 provider，名字叫 `anthropic`（Magpie 里加「Anthropic」就是它）。「新对话」选 Claude、选这个账号，下面选「API 额度」。文件夹旁的 ＋ 和对话 ⋯ 里的「新对话」，在这种账号上选了 Claude 以后也会问一次：Claude Code 还是 API 额度。网关可以只给一部分 key 开 API 额度：它的 `<接入地址>/_sdk` 回答 `{"on": false}` 的账号，「新对话」里没有这一项（网关没有 `/_sdk` 就照常显示）。
- 模型名都写成 `anthropic/…`，所以网关只会用那把 API key，不会用到订阅账号；Claude Code 自己挑的模型（子任务的 Sonnet、小活的 Haiku）也一样。输入框旁边的按钮选模型（Opus 5.5、Fable 5.2、Sonnet 5.5、Haiku 5.5，写着每百万 token 的价格）和思考强度（低到最高，和 Claude Code 的 `/effort` 一样），默认 Opus 5.5 · 很高，按浏览器记住。
- 跑的是你电脑上的 `claude`，记录就是 Claude Code 的记录，所以列表、「对话」视图、改名、删除、用量统计都和 Claude 对话一样。列表里标着 `API`。没有「终端」视图，也不能换账号。发的图片和在 Claude Code 里粘贴的一样，直接放进消息，「对话」里显示成图片（超过 3.5 MB 的图片和其他文件发的是路径，Claude 自己去读）。
- 权限跟随账号设置。需要确认时，卡片会显示完整命令或计划。你可以允许、拒绝、选择选项，或在输入框里说明想让它怎么做。
- 回复时发送按钮变成停止，按 Esc 也能停止。继续发的消息会显示「排队中」。停止时，SDK 还没读取的消息按发送顺序回到输入框，附件也会一并恢复。已经读取的消息不会重复填入。
- 第一次发消息时会自动把 Agent SDK 装进 `.claude-multi\sdk\`（npm，几十秒）。它自带的 Claude Code（390 MB）不装，用的是你电脑上的。
- 网页服务重启时，正在回答的那一轮会断掉，对话记录还在，可以接着发。如果首次加载失败且尚未生成记录，可以在原账号重试。已删除的对话和已移除的账号不能从旧标签页继续发送。
- 用量在网关那边看（Magpie 记在这把 key 上），也可以在 Console 的「Cost」页看。

**Gemini 对话**（Antigravity 命令行）

- 读取对话列表需要 Node.js 22.13 或更新版本。若网页提示无法读取，升级 Node.js、移除 `--no-experimental-sqlite` 并重启网页服务。
- 先装好 Google 的 Antigravity 命令行：在 PowerShell 里运行 `irm https://antigravity.google/cli/install.ps1 | iex`。再运行 `claude-multi new gemini`：它会打开 `agy`，在里面选用 Google 账号登录（会打开浏览器；没打开就把它给的网址复制到浏览器里，登好把授权码粘回去）。登录成功就存下来了，之后输入 `/exit` 退出 `agy`，会告诉你存成了哪个账号。账号要能用 Antigravity（Google 会先让新账号验证一下）。
- **设置、MCP、插件和对话记录所有 Gemini 账号共用**，都在你自己的 `~\.gemini` 里，claude-multi 不搬也不改它（只在里面设好状态栏）。所以 A1 的额度用完了，换到 A2 可以接着聊同一个对话。
- **同一时间只有一个 Gemini 账号在线。** `agy` 把登录存在 Windows 凭据管理器里的一条记录里，所有账号共用这一条。claude-multi 替每个账号保管它的登录（加密存在 `accounts\gemini-…` 里，只有这个 Windows 用户能解开），换账号就是把那个账号的登录换进去。用另一个账号开始时会先换过去；有 `agy` 在运行时换不了，先把它结束。列表里的 Gemini 对话显示的是现在在线的账号，接着聊就用它。
- 每次运行 `new gemini` 都要登录一次，选哪个 Google 账号由你定。`agy` 之前自己的登录不会被直接拿来用；没登录成功的话，它会原样放回去。
- 某个账号的登录用不了了：再运行一次 `new gemini`，用同一个 Google 账号登录，它就换上新的登录，不会多出一个账号。
- 有了 Gemini 账号后，「新对话」上面多一个 Gemini，列表顶部可以只看 Gemini 对话，Gemini 账号的圆环写着 A1、A2。终端里也能用：`claude-multi start A1`。
- 「对话」里显示消息、工具和权限确认。回复中再发的消息显示「排队中」，按顺序处理。ACP 这轮停止或出错后，余下的排队消息会标成「未发送」。队列只保存在网页服务进程里，重启或换号前请等它处理完。
- 灵动岛和命令行会识别网页正在运行的 Gemini 会话。要从命令行重新打开或删除这条记录，请先结束网页里的会话。
- 在输入框打 `/`，可以查看当前 ACP 会话提供的命令。需要交互式菜单时，可在设置中把 Gemini 的新对话设为「终端」。在同步终端里用 `/clear`、`/resume` 换到别的对话时，网页会跟着切换。
- 图片和文件作为附件路径发过去，Gemini 自己打开看。底部状态栏显示账号，以及 `agy` 报告的模型和上下文用量。网页回复结束后，服务会用 `agy usage --json` 刷新当前账号的 5 小时和 7 天额度。查询失败会保留上次的读数。
- 和 Claude 的对话一样：
  - 回复完、等你确认时会提醒你（网页、灵动岛、手机推送），终端窗口里开着的也会。出错停下时提醒里写明原因，额度用完会提示换账号。
  - 「额度」里有每个 Gemini 账号的 5 小时和每周额度，底部状态栏也显示。额度是 `agy` 用这个账号时报上来的，没用过的账号还没有。
  - 改动过的文件会汇总成一张「改动」卡片。你发的图片显示成缩略图。
  - 列表里右键可以重命名、删除、换账号继续。换账号时它会在新账号上接着同一个对话；网页里有其他 Gemini 对话在运行时，会先弹确认，列出这些对话（同一时间只能一个账号在线）：确认后它们会关掉、在新账号上自动接着开，正在回答的会被打断，要你让它继续。电脑终端窗口里开着 `agy` 时换不了。
  - 网页服务重启后，原来在里面运行的 Gemini 对话会自动接上。
  - 删除对话前会先保存用量。账号移除后，过去的用量仍归原账号。无法从登录或切换记录确定归属的用量单列在「Gemini A?」。
  - 在电脑终端窗口里开着的 Gemini 对话（`claude-multi start A1`，或者直接运行 `agy`），列表里也显示「在运行」，点开看到的就是那个窗口。
  - 管家也能看、能发、能新开 Gemini 对话（它的命令加 `--gemini`），管家模式里有它等你回答的问题卡片。
  - `resume`、`rename`、`delete`、`attach`、`swap`（账号写 `A2`）这些命令也认 Gemini 对话。
- 只在 Windows 上有。

**对话里**

- 回复和进度说明按顺序显示在正文里。只有连续的工具操作收成一行。点开能看每一步，记录里有的命令输出、耗时和退出码也能展开看。
- 这一轮改了文件时，回答下面有一张「改了 N 个文件」的卡片。每个文件旁有加减行数，有差异记录时可以展开看具体修改，点文件名仍能预览。GPT 编程和 Gemini 也用这套显示。
- 电脑上，对话左边有一列小横线，你发的每条消息一条，正在看的那条颜色更深。鼠标停在哪条，哪条伸得最长，旁边几条一级级变短；同时显示那条消息和回答的开头，点一下就跳过去。
- 回答里的数学公式（`$…$`、`$$…$$`、`\(…\)`、`\[…\]`）用 [KaTeX](https://katex.org/) 渲染，从本机加载，不依赖外网。
- 「终端」视图就是 Claude 窗口本身，可以直接打字操作。
- 发图片：点输入框左边的图片按钮，也可以粘贴截图或拖进来。
- 发送按钮是一个箭头。Claude 在回复时它变成红色方块，点了就让 Claude 停下。如果那条消息还没开始执行，它会回到输入框，可以改了再发。
- Claude 在回复时也能接着发，消息会排队，等它做完手上这一步再看。排着的消息是半透明的气泡，标着「排队中」；在电脑窗口里、别的设备上或者管家排的也会显示。
- Claude 让你选择时（比如「信任这个文件夹吗」、权限确认），选项会显示成按钮。输入框是空的时候，也可以直接按选项前面的数字键选，和在终端里一样。
- 很长的消息（比如粘贴进来的一大段，或者超过两万字的回答）只显示前 10 行，点「展开全部」看全文，复制拿到的也是全文。
- Claude 或 API 额度的历史里，单条记录超过 32 MiB 时会显示跳过提示，仍可往前翻，磁盘上的原文保留。
- 你的消息和上一条隔了 5 分钟以上时，上面会显示时间：今天的只写几点几分，前面还有「昨天」「11月3日」这样的日期。
- 列表里账号编号外面的圆环表示这个账号的 5 小时额度还剩多少，鼠标停在上面能看到具体百分比和重置时间。
- 列表里对话右边的橙点表示它在等你，绿点表示答完了你还没看；收起来的文件夹也会带着点。网页标题前面的 (N) 是还没看的提示数。
- 回复里的网址可以直接点开。代码块右上角、每段回答下面有复制按钮（电脑上鼠标移上去才出现），回答复制的是 Claude 写的原文。
- 往上翻着看的时候，输入框上面有「↓ 回到最新」；下面来了新回复，它变成蓝色的「↓ 新消息」。
- 输入框里还没发的字按对话记在这个浏览器里，刷新、关掉书签再打开都还在。
- 底部状态栏显示当前对话：在电脑窗口还是网页服务里运行、账号额度、模型和思考强度、上下文用了多少、提示缓存还剩几分钟。

**手机上**

- 只显示一栏。左上角 ☰ 打开列表，底部切换对话、额度、用量、设置。
- 终端视图下方有一排按键：Esc、Tab、方向键、Ctrl+C 等。
- 连不上电脑时（电脑关机、断网，或者网页服务没开），顶部会出现红色的「连不上电脑，正在重试…」，连上后自己消失。
- 管家模式下点顶部那一行，操作台（任务、今天做了、对话、账号）会从底部弹出来，点外面收起。
- 在 Safari 里点「分享 → 添加到主屏幕」，之后就能像 App 一样全屏打开。
- 手机通知：从主屏幕打开，点底部的「设置」，打开「通知」并允许。对话回复完、等你确认时，手机会弹出通知，点一下直接打开那个对话。你正在网页上看着的对话不会推送。需要 iOS 16.4 以上。
- 不想要 iOS 给网页通知加的「from …」那一行：装开源的 [Bark](https://github.com/Finb/Bark)，把它首页的地址写进 `%USERPROFILE%\.claude-multi\bark.json`：`{"url": "https://api.day.app/<你的 key>"}`（这个文件不进仓库，key 别外传）。有这个文件时通知只走 Bark，不再走网页推送；点通知在 Safari 里打开那个对话。改完重启网页服务。

### 申请接入（可选）

有人给了你一个接入地址时，可以申请用他的模型网关。地址由对方提供，这里没有默认值：

1. 在网页里点「设置」，找到「接入」那一节，点「申请…」。
2. 填地址、名字和备注（让对方认出你，比如微信名），点「提交申请」。
3. 等对方批准。批准后，claude-multi 会自动加一个 API 账号，它会出现在「额度」里，新对话里也能选它。

- 每次打开「设置」都会查一次结果。网页服务开着时，每分钟也会自动查一次。
- 申请记录在 `%USERPROFILE%\.claude-multi\join.json`，里面有一张回执，凭它取 key，别外传。key 只写进新账号自己的 `settings.json`。
- 对方收回 key 后，「额度」里这个账号会显示「接入已失效」，要再用就得重新申请。
- 批准后左边多一个喜鹊图标「代理额度」：对方网关后面、你的 key 能用的那些订阅账号的额度。它读 `<接入地址>/_quota`（带这个账号的 key），对方的网关没有这一项，或者没让你的 key 看，就是空的。 多个网关中有部分连接失败时，面板会提示列表可能不完整，并继续显示其余网关的读数。
- **只传变了的部分**：Claude Code 每次请求都把整段对话重发一遍，动辄几 MB，一轮却只新增几 KB。所以这种账号的地址是本机的 `http://127.0.0.1:7789/j/<账号 id>`，由网页服务带起的 `delta.js send` 转发：每个对话记住上一次的请求，下一次只发中间新加的那段，再附上完整请求的 sha256。对方的网关要有能拼回请求的接收端（它的回答带 `x-delta-ok`），没有的话就照原样整段发，和直连一样。这个账号靠网页服务转发，所以网页服务要开着（`setup` 已经设成开机启动）。网页服务启动时，等 `delta.js` 说它在听了才把这些账号改到 7789；它起不来（比如端口被占），账号就改回直连对方的地址。

## 远程访问（手机、别的电脑）

网页服务只在电脑本机监听。要在外面访问，需要一台有公网 IP 的服务器做中转：

```
手机浏览器 ──HTTPS──▶ 服务器 nginx :8443 ──▶ /run/claude-multi.sock ══SSH 反向隧道══▶ 电脑 127.0.0.1:7788
```

整条链路是电脑主动连服务器，所以电脑不需要公网 IP，也不用在路由器上开端口。断线后会自动重连。

**1. 电脑能免密 SSH 登录服务器。**在 `~/.ssh/config` 里给服务器起一个名字，比如 `myserver`，并配好密钥登录。

**2. 写服务器信息。**在 `%USERPROFILE%\.claude-multi\`（Mac 是 `~/.claude-multi/`）里新建 `tunnel.json`（这个文件不进仓库）：

```json
{ "ssh": "myserver", "url": "https://你的服务器地址:8443" }
```

`ssh` 是第 1 步在 `~/.ssh/config` 里起的名字，`url` 是手机上打开的地址。没有这个文件时，网页服务只在本机 `http://127.0.0.1:7788` 能打开，不连服务器。

服务器上登录用的账号要有正常的 shell，并且允许分配终端：隧道会在服务器上开一个会话，运行 `sleep infinity` 占着连接，这样两端才会立即发送小数据包，打字不卡。服务器要是 Linux。

**3. 服务器上的 sshd。**新建 `/etc/ssh/sshd_config.d/60-claude-multi.conf`，然后运行 `systemctl reload ssh`：

```
ClientAliveInterval 5
ClientAliveCountMax 3
StreamLocalBindUnlink yes
StreamLocalBindMask 0111
```

**4. 服务器上的 nginx。**证书可以用 Let's Encrypt，没有域名也能给 IP 签证书。别忘了在防火墙和云服务商的安全组里放行 8443 端口。

```nginx
upstream claude_multi {
    server unix:/run/claude-multi.sock;
    keepalive 8;                         # 复用隧道里的连接：每次新开要多 100 毫秒左右，打字会卡
    keepalive_timeout 4s;                # 比网页服务自己的 5 秒短
}
server {
    listen 8443 ssl;
    server_name 你的服务器地址;
    ssl_certificate     /etc/letsencrypt/live/你的服务器地址/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/你的服务器地址/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    server_tokens off;
    client_max_body_size 30m;            # 发图片
    location / {
        proxy_pass http://claude_multi;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Connection "";
        proxy_buffering off;             # 终端画面是实时推送的
        proxy_read_timeout 1h;
        proxy_intercept_errors on;
        error_page 502 504 = @away;
    }
    location @away { default_type "text/plain; charset=utf-8"; return 503 "电脑那边没连上（关机、断网，或网页服务没开）。\n"; }
}
```

**5. 重启网页服务**（`claude-multi web restart`，Mac 上是 `node ~/.claude-multi/claude-multi.js web restart`）。网页服务只在启动时读 `tunnel.json`，一行安装已经让它在跑了，所以写完要重启一次，它会自己建好隧道。然后用 `claude-multi web-link` 打印的链接在手机上打开。

> 如果电脑开着 Clash 之类的 TUN 模式代理，记得让到服务器的连接走直连。

## 数据和安全

- 后台更新不会把登录链接写入 `update.log`。旧版留下的日志不会自动清理。如果你分享过含登录链接的日志，请运行 `claude-multi web-link new` 更换钥匙，并用新链接重新登录。
- 仓库只收代码，`.gitignore` 用的是白名单。账号目录、对话记录、网页钥匙、上传的图片都不会进仓库。
- 网页钥匙保存在 `web-key`，浏览器用 HttpOnly cookie 记住它。比较钥匙时用的是防计时攻击的方式，改动类的请求只接受同一网站发来的。暂时读不到钥匙时不会自动更换。
- 删除对话、移除账号都是移到 Windows 回收站，可以找回。
- `tickets.json`、`projects.json` 或 `join.json` 读取失败或格式损坏时，网页会显示错误并暂停修改对应的数据。先检查文件权限、占用情况，必要时从备份恢复。

## 文件说明和测试

| 文件 | 内容 |
|---|---|
| `claude-multi.js` | 命令行和网页服务 |
| `agent.js` | Codex App Server 和 Gemini ACP 的本机标准输入输出通信、会话和审批 |
| `install.ps1` / `install.sh` | Windows / Mac 的一行安装：检查环境、拉代码、装依赖，再运行 `claude-multi setup`（设置、开机启动、打开网页） |
| `island.ps1` | 灵动岛（WPF）。必须保存为带 BOM 的 UTF-8，否则 PowerShell 5.1 会读错中文 |
| `console-bridge.ps1` | 读取电脑上 Claude 窗口的画面并转发按键，网页的终端视图靠它 |
| `web.html` | 网页，单个文件，每次刷新直接读取，改完不用重启服务 |
| `cli-updates.js` | 网页服务检查本机命令行工具的版本，所有设备共用检查结果 |
| `screen.js` | 从 Claude 的终端画面认出「正在回复」和选择题，网页和管家的命令共用 |
| `delta.js` | 申请接入的账号经它发请求，只传变了的部分（见上面「申请接入」）；网关那头的接收端用它导出的 `rebuild`、`keep` 拼回请求。`delta.log` 是它的报错，不进 git |
| `quota-panel.js` | 代理额度的服务端：一分钟缓存、手动刷新 30 秒一次，只把额度字段交给网页（邮箱打码，凭据和原始报错不出去）。数据来源二选一：`profiles.json` 的 `localQuota.source`（你自己的脚本，导出 `read()` 和 `refresh(target)`，各返回 `{ quotas: [...] }`），否则是申请接入的网关的 `/_quota` |
| `sdk.js` | API 额度的对话（见上面「API 额度」）：第一次用时把 Agent SDK 装进 `sdk\`，每条消息一次 `query()`（回复中发的消息进它的输入），模型和 Claude Code 自己挑的模型都放在 `anthropic/` 下；问你的事等网页回答，停止就中断这一轮。`sdk\` 不进 git |
| `THIRD_PARTY_NOTICES.txt` | 代理额度图标（Magpie 的小喜鹊，MIT 许可）的出处和许可 |
| `butler\` | 管家的工作文件夹：`CLAUDE.md` 是它的规矩，模型设成 Sonnet |
| `tickets.json` | 管家的工单（用户的原话、交给了哪个对话、它的汇报和每轮结束的时间），只由网页服务写，不进 git |
| `join.json` | 申请接入还没办完的申请（地址、状态、回执），不进 git |
| `profiles.json` 的 `ext` | 选填，一个 CommonJS 文件的绝对路径，用来接私有扩展。网页服务启动时加载它：它的 `api` 路由和网页的放在一起，同样要网页钥匙；它的 `page()` 作为 `/ext.js`，在网页脚本之前运行，可以往 `self.cmExt` 里加侧栏视图 `{ id, title, icon, draw }`（再给 `shown()` 的话，只在它说 true 时显示）。加载失败只记一条日志，服务照常运行 |
| `claude-multi.test.js` | 测试 |
| `web.test.js` | 隔离浏览器中的网页交互、键盘和手机布局测试 |
| `island.test.ps1` | 隔离 WPF 窗口中的小工作区、多账号与通知滚动测试 |

运行测试：

```bat
node claude-multi.test.js
node --test agent.test.js delta.test.js quota-panel.test.js sdk.test.js
node quota-panel.browser.test.js
node --test cli-updates.test.js
```

每一项通过会打印一行 `… ok`（`delta.test.js`、`quota-panel.test.js`、`sdk.test.js` 是 Node 自带的测试格式，只连 127.0.0.1，`sdk.test.js` 用一个假的 `query()`，不起 claude 也不装 SDK；`quota-panel.browser.test.js` 用无头 Chrome 或 Edge 打开 `web.html`，接的是假的服务，设 `QUOTA_SCREENSHOTS=<文件夹>` 会留截图）。测试在临时目录里另建一个用户目录运行，不读也不改你真正的 `.claude-multi`（账号列表、正在用的对话都不受影响）。

主测试还覆盖了账号移除后从旧网页续聊、启动失败回滚、不同 Mac 上相同的进程号、大记录翻页、工单派发和提前回报、GPT 后台任务取消，以及文件读写失败。

`agent.test.js` 用模拟的 CLI 输入输出验证流式回答、权限、停止、排队、会话恢复和长记录回放，无需登录账号。

Windows 上可以再运行界面测试：

```bat
node web.test.js
powershell -NoProfile -STA -File island.test.ps1
```

浏览器测试使用 Chrome 或 Edge 的独立临时配置及模拟接口，也可用 `BROWSER_EXE` 指定 Chromium 可执行文件。WPF 测试在不可见窗口里检查小工作区、通知滚动、各类对话的按钮和启动参数，也检查安装脚本的兼容性。两者都不连接正在使用的网页服务。

改了 `claude-multi.js` 之后要重启网页服务才会生效：在网页的「设置 → 网页服务」里点「重启」（重启好了网页会自己刷新），或者在终端里运行 `claude-multi web restart`。重启会关掉在网页服务里运行的对话，对话记录不会丢，之后可以接着聊。
