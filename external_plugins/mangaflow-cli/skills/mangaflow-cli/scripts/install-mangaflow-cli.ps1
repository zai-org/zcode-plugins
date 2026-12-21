param([Parameter(Mandatory = $true)][string]$ManifestUrl)
$ErrorActionPreference = 'Stop'
$tempDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("mangaflow-cli-" + [guid]::NewGuid())
try {
  New-Item -ItemType Directory -Path $tempDirectory | Out-Null
  $manifestFile = Join-Path $tempDirectory 'manifest.json'
  $archiveFile = Join-Path $tempDirectory 'mangaflow-cli.tgz'
  Invoke-WebRequest -Uri $ManifestUrl -OutFile $manifestFile
  $manifest = Get-Content $manifestFile -Raw | ConvertFrom-Json
  $artifact = $manifest.artifacts.'node-tarball'
  if (-not $artifact.url -or $artifact.sha256 -notmatch '^[a-f0-9]{64}$') {
    throw 'manifest is missing a valid artifacts.node-tarball entry'
  }
  Invoke-WebRequest -Uri $artifact.url -OutFile $archiveFile
  $actualSha256 = (Get-FileHash -Path $archiveFile -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualSha256 -ne $artifact.sha256.ToLowerInvariant()) {
    throw 'SHA-256 verification failed'
  }
  $npmCache = Join-Path $tempDirectory 'npm-cache'
  npm install --global --ignore-scripts --no-audit --cache $npmCache $archiveFile
  if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
  $installedVersion = (mangaflow --version).Trim()
  if ($installedVersion -ne $manifest.version) {
    throw "version verification failed: expected $($manifest.version), got $installedVersion"
  }
  Write-Host "MangaFlow CLI $installedVersion installed successfully"
} finally {
  Remove-Item $tempDirectory -Recurse -Force -ErrorAction SilentlyContinue
}
