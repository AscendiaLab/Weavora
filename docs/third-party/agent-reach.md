# Agent Reach 适配说明

[Agent Reach](https://github.com/Panniantong/Agent-Reach) 是一个 MIT 许可的只读互联网渠道 CLI。当前版本统一输出 JSON，默认支持 GitHub、YouTube、网页、V2EX 和 Bilibili，也可以按需增加 Reddit、小红书、X 等渠道。

Weavora 通过 `src/agentReach.mjs` 调用它的搜索命令，将返回的 `title`、`url`、`text`、`published_at` 统一转换成热点条目，再交给现有的新鲜度、关键词和来源可信度排序逻辑。Agent Reach 没安装时，RSS 热点流程不会中断，只会在简报中留下采集提示。

## 安装

在 Windows PowerShell 中运行：

~~~powershell
.\scripts\install-agent-reach.ps1
~~~

项目官方明确提示不要从 PyPI 安装同名 `agent-reach` 包。本项目脚本使用 GitHub 官方发布包，并执行 `agent-reach setup`。

## 配置渠道

编辑 `config/sources.json`：

- 默认启用 GitHub、Web、YouTube、Bilibili、V2EX 搜索。
- 小红书、Reddit、X 默认关闭，需先用 `agent-reach add <channel>` 安装并完成登录，再把对应配置的 `enabled` 改为 `true`。
- 只读搜索不会自动发帖、评论、点赞或私信。

测试安装状态：

~~~powershell
agent-reach channels
agent-reach doctor --text
~~~

参考仓库：https://github.com/Panniantong/Agent-Reach

