# AI WeChat 工作流适配说明

本项目吸收 YuppyChen/ai-wechat 的目录化写作思路，但没有复制其源代码：

- `content/00-选题/` 保存候选题目。
- `content/01-草稿/YYYY-MM-DD-标题/` 保存 `article.md`、`sources.md` 和 `experiment.md`。
- `content/02-已发布/` 归档已发布内容。
- `content/03-素材/` 保存 RSS 和公众号采集结果。
- `content/05-热点/` 保存每日技术热点简报。

`npm run prompt` 会生成与 Weavora 定位匹配的 AI 写作提示；`npm run render` 将 Markdown 转成公众号预览 HTML。封面、插图、去 AI 腔和草稿箱发布仍通过外部 baoyu-skills 与 Humanizer-zh 完成。

原项目：https://github.com/YuppyChen/ai-wechat

