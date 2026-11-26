$ErrorActionPreference = "Stop"

Write-Host "安装 Agent Reach（仅使用官方 GitHub 发布包，不使用同名 PyPI 包）..."
$Uv = Get-Command uv -ErrorAction SilentlyContinue
if (-not $Uv) {
  Write-Host "未检测到 uv，正在安装官方 uv。"
  powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
  $Uv = Get-Command uv -ErrorAction SilentlyContinue
}
if (-not $Uv) { throw "uv 安装后仍不可用，请重新打开 PowerShell 后再运行此脚本。" }

uv tool install --force https://github.com/Panniantong/Agent-Reach/releases/latest/download/agent-reach.zip
agent-reach setup
agent-reach doctor --text
