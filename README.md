# AgentHub

把电脑里的几个 AI agent 拉进同一个群聊，让它们互相配合。

![AgentHub 的界面](docs/screenshot.png)

<sub>界面截图，对话内容是示例。</sub>

Claude Code、Codex、OpenCode、DeepSeek Harness 平时各开各的窗口，想让它们配合，只能靠人来回复制粘贴。AgentHub 给它们一个共同的房间：你 @谁，谁就干活；后来被点到的 agent，也看得到前面说过什么。

它不带模型，也不重装任何 agent，用的就是你电脑里已经装好、登录好的那些。

## 能做什么

| 玩法 | 怎么用 |
|---|---|
| 点名 | 输入 `@codex 帮我看看这个报错`，点到谁，谁回答 |
| 群发对比 | 同一个问题发给房间里所有人，答案并排放，挑一份采纳 |
| 接力互审 | 一个写、一个审，来回改到通过，或者到轮数上限 |
| 讨论 | 轮流发言，可以预设立场，你随时能插话，结束后可以出一份纪要 |
| 交给总指挥 | 由一个 agent 拆任务、派活；计划先给你过目，你同意了才开工 |
| 子代理 | 指定谁给谁当帮手，不同厂商的也行，做完自动把结果交回去 |

还有这些：

- **放行策略**：每一步都问你；改文件放行、跑命令先问；全部放行。三档可选，也能给某个 agent 单独设。
- **独立副本**：几个 agent 同时改一个 git 项目时，可以各改各的一份，你看过差异再决定要不要合并。
- **用量上限**：每个房间一个上限，到了就停下来问你。
- **改风格**：界面主题可以自己调，也可以用一句话让 agent 来改。每个 agent 有自己的头像、颜色和说话口吻。

## 需要准备什么

- Windows 10 或 11。目前只支持 Windows，只在一台 Windows 11 电脑上实测过。
- [Node.js](https://nodejs.org/) 22 或更新的版本。不用再装别的依赖。
- 至少一个已经装好、登录好的 agent：

| agent | 接法 | 情况 | 实测版本 |
|---|---|---|---|
| Claude Code | `stream-json` | 实测可用 | 2.1.191 |
| Codex | `app-server` | 实测可用 | 0.178.0-alpha.5（桌面版自带） |
| OpenCode | ACP | 实测可用 | 1.14.48 |
| DeepSeek Harness | ACP | 实测可用 | 0.2.1-rc.2 |
| Antigravity | ACP | 能识别，还没有登录实测 | 1.5.31 |

其它支持 [ACP](https://agentclientprotocol.com/) 的 agent，可以在界面里点「加 agent」，填上它的启动命令来接入。

## 怎么开始

1. 下载代码。用 git，或者点页面上的 **Code → Download ZIP** 再解压：

   ```
   git clone https://github.com/tendouarisu520/agenthub-groupchat.git
   ```

2. 双击 `启动 AgentHub.cmd`。它会检查本机装了哪些 agent，然后在浏览器里打开界面。
3. 第一次打开有一个试用房间，可以先在里面说两句试试。
4. 点「新建房间」，选工作目录和要参加的 agent，就能开始干活了。

启动时弹出的那个窗口开着，Hub 就在运行；关掉它就停止。默认端口是 8787，可以用环境变量 `AGENTHUB_PORT` 换一个。

## 用之前要知道

- **agent 会真的改文件、跑命令。** 第一次用，建议选一个空文件夹，放行策略选「每一步都先问你」。新房间默认是「改文件自动放行，跑命令先问」。
- **DeepSeek Harness 改工作目录里的文件时不会先问**，这是它自己的设计，Hub 拦不住，界面上会提醒你。它跑命令还是会问。
- **Hub 只在本机运行**，只监听 `127.0.0.1`，聊天记录存在项目文件夹的 `data` 里。agent 自己仍然会联网，把对话和它读到的文件发给各家的模型。
- **人越多，用量涨得越快。** 每个 agent 都要各自读一遍房间里的对话。实测 6 个很短的回合，光输入就用了约 10.9 万 token。
- **模型跟随各家自己的默认设置。** 如果报错说模型用不了，点它的头像，在「用哪个模型」里换一个。实测时，OpenCode 自带的免费模型会被它的服务器拒绝；DeepSeek Harness 默认走「官方 API」，没配密钥的话要换成账号线路。

## 还做不到的

- 一群 agent 是不是真比一个强，还没有做过对照实验。
- 各家命令行更新很快，接口一变，这里可能要跟着改。

## 自动检查

五套检查，用的是假 agent，不花额度：

```
node checks/engine-check.mjs
node checks/collab-check.mjs
node checks/more-check.mjs
node checks/acp-check.mjs
node checks/ui-check.mjs
```

最后一套会用无界面的 Edge 把主要操作点一遍，需要电脑上有 Edge。

## 代码在哪

```
启动 AgentHub.cmd    双击启动
app/server.mjs       本机服务，网页和 agent 都连它
app/drivers/         怎么调起各家 agent
app/lib/             房间、协作流程、独立副本、主题、存盘
app/web/             界面
checks/              自动检查
```

## 参考过的项目

动手之前看了不少同类项目，下面这些的思路用到了这里。代码是重新写的。

- 群发对比：[llm-council](https://github.com/karpathy/llm-council)、[watari](https://github.com/FixCraft-Inc/watari)
- 总指挥拆活：[orca](https://github.com/stablyai/orca)、[AionUi](https://github.com/iOfficeAI/AionUi)、[agent-orchestrator](https://github.com/OrchestratorInc/agent-orchestrator)
- 讨论和立场：[AutoGen](https://github.com/microsoft/autogen)、[PAL MCP](https://github.com/BeehiveInnovations/pal-mcp-server)
- 子代理、审批：[happier](https://github.com/happier-dev/happier)、[AionUi](https://github.com/iOfficeAI/AionUi)
- 互发消息：[watari](https://github.com/FixCraft-Inc/watari)、[mcp_agent_mail](https://github.com/Dicklesworthstone/mcp_agent_mail)
- 任务看板：[vibe-kanban](https://github.com/BloopAI/vibe-kanban)
- 用量上限：[paperclip](https://github.com/paperclipai/paperclip)

界面图标来自 [Feather Icons](https://github.com/feathericons/feather)（MIT 许可），声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 说明

由 Fable 5.2 辅助开发。本项目和上面提到的各家 agent 的厂商没有关联。

## 许可证

[MIT](LICENSE)
