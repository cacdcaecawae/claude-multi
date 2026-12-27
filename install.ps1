# claude-multi on Windows, in one line in PowerShell (run it again to update):
#   irm https://raw.githubusercontent.com/cacdcaecawae/claude-multi/master/install.ps1 | iex
# Needs git and Node.js 20+; Claude Code is installed if it's missing. The rest is claude-multi.js's setup.
# CM_REPO, CM_BRANCH: another copy to install from (a test's). Run by iex: return, never exit (it would close your window).
& {
  $repo = if ($env:CM_REPO) { $env:CM_REPO } else { 'https://github.com/cacdcaecawae/claude-multi.git' }
  $branch = if ($env:CM_BRANCH) { $env:CM_BRANCH } else { 'master' }
  $dir = Join-Path $env:USERPROFILE '.claude-multi'
  # ASCII for both Windows PowerShell 5.1 (system code page) and irm | iex (a BOM becomes a command).
  $msg = ConvertFrom-StringData @'
git=\u6ca1\u6709 git\uff1a\u5230 https://git-scm.com \u4e0b\u8f7d\u5b89\u88c5\uff0c\u518d\u8fd0\u884c\u4e00\u6b21
node=\u6ca1\u6709 Node.js\uff1a\u5230 https://nodejs.org \u4e0b\u8f7d\u5b89\u88c5 20 \u6216\u66f4\u65b0\u7684\u7248\u672c\uff0c\u518d\u8fd0\u884c\u4e00\u6b21
oldNode=Node.js \u8981 20 \u6216\u66f4\u65b0\uff0c\u73b0\u5728\u662f {0}
installClaude=\u5b89\u88c5 Claude Code\u2026
missingClaude=\u6ca1\u88c5\u4e0a Claude Code\uff1a\u7167 https://docs.claude.com/en/docs/claude-code \u88c5\u597d\uff0c\u518d\u8fd0\u884c\u4e00\u6b21
occupied={0} \u5df2\u7ecf\u6709\u4e86\uff0c\u4f46\u4e0d\u662f claude-multi \u7684\u4ee3\u7801\uff1a\u632a\u5f00\u5b83\u518d\u8fd0\u884c\u4e00\u6b21
'@
  $has = { param($c) [bool](Get-Command $c -ErrorAction SilentlyContinue) }
  if (-not (& $has git)) { Write-Host $msg.git; return }
  if (-not (& $has node)) { Write-Host $msg.node; return }
  if ([int](node -p "process.versions.node.split('.')[0]") -lt 20) { Write-Host ($msg.oldNode -f (node -v)); return }
  $env:Path = "$env:USERPROFILE\.local\bin;$env:Path" # where Claude Code's installer puts claude (not on every PATH)
  if (-not (& $has claude)) {
    Write-Host $msg.installClaude
    Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression
    if (-not (& $has claude)) { Write-Host $msg.missingClaude; return }
  }
  if (Test-Path "$dir\.git") { git -C $dir pull -q --ff-only }
  elseif (Test-Path $dir) { Write-Host ($msg.occupied -f $dir); return }
  else { git clone -q -b $branch $repo $dir }
  if ($LASTEXITCODE) { return }
  # npm.cmd: PowerShell's own npm.ps1 is refused where scripts aren't allowed (Windows' default)
  Push-Location $dir
  try { npm.cmd install --no-audit --no-fund --loglevel=error } finally { Pop-Location }
  if ($LASTEXITCODE) { return }
  node "$dir\claude-multi.js" setup
}
