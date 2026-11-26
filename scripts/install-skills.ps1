$ErrorActionPreference = "Stop"
Write-Host "安装公众号写作所需的外部 Skills..."
npx skills add JimLiu/baoyu-skills
npx skills add https://github.com/op7418/Humanizer-zh.git
Write-Host "安装完成。ai-wechat 的工作流说明保存在 docs/third-party/ai-wechat.md。"

