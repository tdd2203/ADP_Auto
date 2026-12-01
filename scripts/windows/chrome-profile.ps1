# Open the installed Google Chrome with one separate data folder per account.
# Chrome runs unmodified: no proxy, no fingerprint options, no debugging port. Log in by hand.
#   .\scripts\windows\chrome-profile.ps1 -Name work              create if needed, then open
#   .\scripts\windows\chrome-profile.ps1 -Name work -Shortcut    also put a shortcut on the Desktop
#   .\scripts\windows\chrome-profile.ps1 -List
param(
  [string]$Name,
  [switch]$List,
  [switch]$Shortcut,
  [switch]$NoOpen,
  [string]$Root = (Join-Path $env:LOCALAPPDATA 'ChromeProfiles'),
  [string]$ShortcutDir = [Environment]::GetFolderPath('Desktop')
)
$ErrorActionPreference = 'Stop'

if ($List) {
  if (Test-Path -LiteralPath $Root) { Get-ChildItem -LiteralPath $Root -Directory | Select-Object Name, LastWriteTime }
  return
}
if ($Name -notmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$') {
  throw 'Name: 1-40 characters, letters, digits, "-" or "_" only, starting with a letter or digit.'
}

$chrome = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) |
  Where-Object { $_ } |
  ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' } |
  Where-Object { Test-Path -LiteralPath $_ } |
  Select-Object -First 1
if (-not $chrome) { throw 'Google Chrome is not installed.' }

$dir = Join-Path $Root $Name
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$chromeArgs = "--user-data-dir=`"$dir`""

if ($Shortcut) {
  $file = Join-Path $ShortcutDir "Chrome - $Name.lnk"
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
  $link.TargetPath = $chrome
  $link.Arguments = $chromeArgs
  $link.Save()
  "Shortcut: $file"
}
if (-not $NoOpen) { Start-Process -FilePath $chrome -ArgumentList $chromeArgs }
"Profile: $dir"
