# Copies the mods into herdr-app, replacing older copies. The layout is added only if it isn't there yet:
# herdr-app saves your own changes to it, so an existing one is never replaced.
$ErrorActionPreference = "Stop"
$dest = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME ".config/herdr-app" }
New-Item -ItemType Directory -Force (Join-Path $dest "mods"), (Join-Path $dest "layouts") | Out-Null
foreach ($m in Get-ChildItem (Join-Path $PSScriptRoot "mods") -Directory) {
  $to = Join-Path $dest "mods/$($m.Name)"
  New-Item -ItemType Directory -Force $to | Out-Null
  Copy-Item (Join-Path $m.FullName "*") $to -Recurse -Force
  "mod $($m.Name)"
}
foreach ($l in Get-ChildItem (Join-Path $PSScriptRoot "layouts") -Filter *.json) {
  $to = Join-Path $dest "layouts/$($l.Name)"
  if (Test-Path $to) { "layout $($l.Name) already there, kept" } else { Copy-Item $l.FullName $to; "layout $($l.Name)" }
}
