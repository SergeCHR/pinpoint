# Installs the pinpoint CLI on Windows, then runs `pinpoint setup`. In PowerShell:
#   irm https://raw.githubusercontent.com/SergeCHR/pinpoint/main/install.ps1 | iex
#
# $env:PINPOINT_VERSION      a release to install, e.g. 0.1.0 (default: the latest)
# $env:PINPOINT_BASE_URL     where to download the binary and SHA256SUMS from instead of the GitHub release: a URL or a folder
# $env:PINPOINT_INSTALL_DIR  where to put pinpoint.exe (default: %LOCALAPPDATA%\pinpoint\bin)
# $env:PINPOINT_SKIP_SETUP   set to 1 to only install the binary

$PinpointRepo = 'SergeCHR/pinpoint' # maintainer: the GitHub owner/repo that publishes the releases

# One script block, so `irm | iex` leaves no settings behind in the user's session. Failures throw:
# calling `exit` here would close their PowerShell window.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # Windows PowerShell's progress bar slows big downloads to a crawl
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $version = if ($env:PINPOINT_VERSION) { $env:PINPOINT_VERSION } else { 'latest' }
  $base = $env:PINPOINT_BASE_URL
  if (-not $base) {
    if ($version -eq 'latest') { $base = "https://github.com/$PinpointRepo/releases/latest/download" }
    else { $base = "https://github.com/$PinpointRepo/releases/download/v$($version.TrimStart('v'))" }
  }
  $dir = if ($env:PINPOINT_INSTALL_DIR) { $env:PINPOINT_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'pinpoint\bin' }

  # A 32-bit PowerShell on 64-bit Windows reports x86 here and the real architecture in PROCESSOR_ARCHITEW6432.
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  switch ($arch) {
    'AMD64' { }
    'ARM64' { Write-Host 'There is no ARM64 build yet; installing the x64 one, which Windows on ARM runs under emulation.' }
    default { throw "pinpoint install: unsupported architecture: $arch (pinpoint has a Windows build for x64)" }
  }
  $asset = 'pinpoint-windows-x64.exe'

  function Get-Asset([string]$name, [string]$to) {
    if (Test-Path -LiteralPath $base) { Copy-Item -LiteralPath (Join-Path $base $name) -Destination $to }
    else { Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $to }
  }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('pinpoint-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    Write-Host "Downloading $asset ($version)..."
    $file = Join-Path $tmp $asset
    try {
      Get-Asset $asset $file
      Get-Asset 'SHA256SUMS' (Join-Path $tmp 'SHA256SUMS')
    } catch {
      throw "pinpoint install: could not download from ${base}: $($_.Exception.Message)"
    }
    $expected = $null
    foreach ($line in Get-Content -LiteralPath (Join-Path $tmp 'SHA256SUMS')) {
      $hash, $name = $line -split '\s+', 2
      if ($name -and $name.TrimStart('*') -eq $asset) { $expected = $hash.ToLower() }
    }
    if (-not $expected) { throw "pinpoint install: SHA256SUMS has no entry for $asset" }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLower()
    if ($actual -ne $expected) { throw "pinpoint install: checksum mismatch for ${asset}: expected $expected, got $actual. Nothing was installed." }

    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $exe = Join-Path $dir 'pinpoint.exe'
    # A running daemon locks pinpoint.exe, but Windows lets a running program's file be renamed out of the way.
    Get-ChildItem -LiteralPath $dir -Filter 'pinpoint.exe.old-*' | Remove-Item -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $exe) { Rename-Item -LiteralPath $exe -NewName ('pinpoint.exe.old-' + [guid]::NewGuid().ToString('N').Substring(0, 8)) }
    Move-Item -LiteralPath $file -Destination $exe
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
  Write-Host "Installed $exe"

  # A daemon started at login runs a copy of the old binary; reinstalling refreshes the copy and restarts it.
  try {
    if ((& $exe service status) -match '^Installed') { & $exe service install }
  } catch { }

  if (Test-Path 'HKCU:\Environment') {
    # Read the raw value so entries like %USERPROFILE%\bin stay unexpanded when it's written back.
    $key = (Get-Item 'HKCU:\').OpenSubKey('Environment', $true)
    try {
      $raw = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
      if (($raw -split ';') -notcontains $dir) {
        $key.SetValue('Path', ((@($raw.TrimEnd(';'), $dir) | Where-Object { $_ }) -join ';'), 'ExpandString')
        # Setting a variable through the environment API broadcasts the change, so new terminals see the new PATH.
        [Environment]::SetEnvironmentVariable('PINPOINT_INSTALL', '1', 'User')
        [Environment]::SetEnvironmentVariable('PINPOINT_INSTALL', $null, 'User')
        Write-Host "Added $dir to your PATH. Terminals opened from now on will find pinpoint."
      }
    } finally {
      $key.Close()
    }
  } else {
    Write-Host "Add $dir to your PATH to run pinpoint from any terminal."
  }
  if (($env:Path -split [IO.Path]::PathSeparator) -notcontains $dir) { $env:Path = "$env:Path$([IO.Path]::PathSeparator)$dir" }

  if ($env:PINPOINT_SKIP_SETUP -eq '1') { return }
  Write-Host ''
  # setup inherits this console, so its questions work under `irm | iex` too.
  & $exe setup
}
