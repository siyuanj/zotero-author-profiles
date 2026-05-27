$ErrorActionPreference = "Stop"

$project = Resolve-Path (Join-Path $PSScriptRoot "..")
$buildDir = Join-Path $project "build\zotero-author-profiles-standalone"
$xpiOut = Join-Path $project "zotero-author-profiles@local.xpi"
$manifest = Get-Content -Raw (Join-Path $project "manifest.json") | ConvertFrom-Json
$releaseDir = Join-Path $project "build\release"
$releaseXpiOut = Join-Path $releaseDir "zotero-author-profiles-$($manifest.version).xpi"

if (Test-Path $buildDir) {
  Remove-Item -LiteralPath $buildDir -Recurse -Force
}

New-Item -ItemType Directory -Path $buildDir | Out-Null
New-Item -ItemType Directory -Path (Join-Path $buildDir "content") | Out-Null
New-Item -ItemType Directory -Path (Join-Path $buildDir "locale") | Out-Null

Copy-Item -LiteralPath (Join-Path $project "bootstrap.js") -Destination (Join-Path $buildDir "bootstrap.js")
Copy-Item -LiteralPath (Join-Path $project "manifest.json") -Destination (Join-Path $buildDir "manifest.json")
Copy-Item -LiteralPath (Join-Path $project "update.json") -Destination (Join-Path $buildDir "update.json")
Copy-Item -LiteralPath (Join-Path $project "content\author-profiles.js") -Destination (Join-Path $buildDir "content\author-profiles.js")
Copy-Item -LiteralPath (Join-Path $project "content\icons") -Destination (Join-Path $buildDir "content\icons") -Recurse
Copy-Item -LiteralPath (Join-Path $project "locale\en-US") -Destination (Join-Path $buildDir "locale\en-US") -Recurse
Copy-Item -LiteralPath (Join-Path $project "locale\zh-CN") -Destination (Join-Path $buildDir "locale\zh-CN") -Recurse
Copy-Item -LiteralPath (Join-Path $project "locale\zh-TW") -Destination (Join-Path $buildDir "locale\zh-TW") -Recurse

if (Test-Path $xpiOut) {
  Remove-Item -LiteralPath $xpiOut -Force
}
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
if (Test-Path $releaseXpiOut) {
  Remove-Item -LiteralPath $releaseXpiOut -Force
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$zip = [System.IO.Compression.ZipFile]::Open($xpiOut, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  Get-ChildItem -LiteralPath $buildDir -Recurse -File | ForEach-Object {
    $relative = $_.FullName.Substring($buildDir.Length + 1).Replace("\", "/")
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $zip,
      $_.FullName,
      $relative,
      [System.IO.Compression.CompressionLevel]::Optimal
    ) | Out-Null
  }
}
finally {
  $zip.Dispose()
}

Copy-Item -LiteralPath $xpiOut -Destination $releaseXpiOut

Get-Item $xpiOut
Get-Item $releaseXpiOut
