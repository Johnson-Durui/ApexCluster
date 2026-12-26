[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [string]$Target = 'all',
  [Parameter(Position = 1)]
  [string]$Action = 'status',
  [string]$Mode = '',
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ExtraArgs = @()
)

$ErrorActionPreference = 'Stop'
$savedPSModulePath = $env:PSModulePath
$systemModules = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules"
$env:PSModulePath = $systemModules
Import-Module "$systemModules\Microsoft.PowerShell.Management\Microsoft.PowerShell.Management.psd1" -DisableNameChecking
Import-Module "$systemModules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -DisableNameChecking
Import-Module "$systemModules\CimCmdlets\CimCmdlets.psd1" -DisableNameChecking

# Support both POSIX-style `--mode <auto|docker|local>` and PowerShell `-Mode <auto|docker|local>`.
$ResolvedMode = if ([string]::IsNullOrWhiteSpace($Mode)) { 'auto' } else { $Mode }
for ($i = 0; $i -lt $ExtraArgs.Count; $i++) {
  $token = $ExtraArgs[$i]
  if ($token -eq '--mode') {
    if ($i + 1 -ge $ExtraArgs.Count) { throw 'Missing value after --mode (expected auto, docker, or local).' }
    $ResolvedMode = $ExtraArgs[++$i]
  } elseif ($token -like '--mode=*') {
    $ResolvedMode = $token.Substring(7)
  } else {
    throw "Unknown argument: $token. Usage: deploy-bots.ps1 <grokbot|muse|all> <deploy|start|stop|status> [--mode <auto|docker|local>]"
  }
}

$ValidTargets = @('grokbot', 'muse', 'all')
$ValidActions = @('deploy', 'start', 'stop', 'status')
$ValidModes = @('auto', 'docker', 'local')

if ($Target -notin $ValidTargets) { throw "Invalid target '$Target'. Expected one of: grokbot, muse, all." }
if ($Action -notin $ValidActions) { throw "Invalid action '$Action'. Expected one of: deploy, start, stop, status." }
if ($ResolvedMode -notin $ValidModes) { throw "Invalid mode '$ResolvedMode'. Expected one of: auto, docker, local." }

$ProjectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$ComposeFile = Join-Path $ProjectRoot 'compose.bots.yaml'
$PidDir = Join-Path $ProjectRoot 'data\chat\bots'

$BotMeta = @{
  grokbot = @{
    PortEnv = 'GROKBOT_PORT'
    DefaultPort = 18782
    Script = Join-Path $ProjectRoot 'services\grokbot\server.mjs'
  }
  muse = @{
    PortEnv = 'MUSE_PORT'
    DefaultPort = 18783
    Script = Join-Path $ProjectRoot 'services\muse\server.mjs'
  }
}

$SelectedBots = if ($Target -eq 'all') { @('grokbot', 'muse') } else { @($Target) }

function Get-BotPort {
  param([string]$BotId)
  $meta = $BotMeta[$BotId]
  $raw = [System.Environment]::GetEnvironmentVariable($meta.PortEnv)
  if ([string]::IsNullOrWhiteSpace($raw)) { return [int]$meta.DefaultPort }
  $parsed = 0
  if (-not [int]::TryParse($raw, [ref]$parsed) -or $parsed -lt 1 -or $parsed -gt 65535) {
    throw "Invalid $($meta.PortEnv): $raw"
  }
  return $parsed
}

function Find-DockerCli {
  $cmd = Get-Command docker -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\DockerDesktop\resources\bin\docker.exe'),
    (Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe')
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
  }
  return $null
}

function Test-DockerAvailable {
  $docker = Find-DockerCli
  if (-not $docker) { return $false }
  try {
    $null = & $docker info 2>$null
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

function Probe-BotHealth {
  param([int]$Port)
  try {
    return Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -Method Get -UseBasicParsing -TimeoutSec 2
  } catch {
    return $null
  }
}

function Wait-BotHealthy {
  param([string]$BotId, [int]$Port, [int]$TimeoutSec = 15)
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $health = Probe-BotHealth -Port $Port
    if ($health -and $health.ok -eq $true -and $health.bot -eq $BotId) {
      return $health
    }
    Start-Sleep -Milliseconds 250
  }
  throw "Timed out waiting for $BotId health check on http://127.0.0.1:$Port/health"
}

function Get-PidFilePath {
  param([string]$BotId)
  return Join-Path $PidDir "$BotId.pid"
}

function Read-BotPid {
  param([string]$BotId)
  $pidFile = Get-PidFilePath -BotId $BotId
  if (-not (Test-Path -LiteralPath $pidFile -PathType Leaf)) { return $null }
  $text = (Get-Content -Raw -Encoding UTF8 -LiteralPath $pidFile).Trim()
  $parsed = 0
  if (-not [int]::TryParse($text, [ref]$parsed) -or $parsed -le 0) { return $null }
  # Windows hands the number of an ended process to another one. This bot is only the process that runs this bot's script.
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $parsed" -ErrorAction SilentlyContinue
  if ($proc -and ([string]$proc.CommandLine).Replace('/', '\').IndexOf($BotMeta[$BotId].Script, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $parsed }
  return $null
}

function Stop-LocalBot {
  param([string]$BotId)
  $pidFile = Get-PidFilePath -BotId $BotId
  $botPid = Read-BotPid -BotId $BotId
  if ($botPid) {
    Stop-Process -Id $botPid -Force -ErrorAction SilentlyContinue
    # Stop-Process only asks. "Stopped" is said when the process is gone, as in deploy-bots.sh.
    Wait-Process -Id $botPid -Timeout 30 -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $pidFile -PathType Leaf) {
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  }
}

function Start-LocalBot {
  param([string]$BotId)
  $port = Get-BotPort -BotId $BotId
  $existing = Probe-BotHealth -Port $port
  if ($existing -and $existing.ok -eq $true -and $existing.bot -eq $BotId) {
    return $existing
  }

  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { throw 'Node.js 22+ is required for local bot fallback mode.' }

  New-Item -ItemType Directory -Path $PidDir -Force | Out-Null
  $scriptPath = $BotMeta[$BotId].Script
  $outLog = Join-Path $PidDir "$BotId.out.log"
  $errLog = Join-Path $PidDir "$BotId.err.log"
  $pidFile = Get-PidFilePath -BotId $BotId

  $env:PSModulePath = $savedPSModulePath
  $proc = Start-Process `
    -FilePath $nodeCmd.Source `
    -ArgumentList @("`"$scriptPath`"") `
    -WorkingDirectory $ProjectRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $outLog `
    -RedirectStandardError $errLog `
    -PassThru
  $env:PSModulePath = $systemModules

  Set-Content -LiteralPath $pidFile -Value ([string]$proc.Id) -Encoding ASCII
  try {
    return Wait-BotHealthy -BotId $BotId -Port $port -TimeoutSec 15
  } catch {
    Stop-LocalBot -BotId $BotId
    # The server says in one sentence why it did not start.
    $reason = (Get-Content -LiteralPath $errLog -Tail 5 -Encoding UTF8 -ErrorAction SilentlyContinue) -join "`n"
    if ($reason) { throw "$BotId did not start: $reason" }
    throw
  }
}

$UseDocker = $false
if ($ResolvedMode -eq 'docker') {
  if (-not (Test-DockerAvailable)) { throw 'Docker daemon is not reachable. Start Docker or pass --mode local.' }
  $UseDocker = $true
} elseif ($ResolvedMode -eq 'auto') {
  $UseDocker = Test-DockerAvailable
}

$DockerCli = if ($UseDocker) { Find-DockerCli } else { $null }
$Results = @()

foreach ($bot in $SelectedBots) {
  $port = Get-BotPort -BotId $bot
  switch ($Action) {
    { $_ -in @('deploy', 'start') } {
      if ($UseDocker) {
        $args = @('compose', '-f', $ComposeFile, '--profile', $bot, 'up', '-d')
        if ($Action -eq 'deploy') { $args += '--build' }
        & $DockerCli @args
        if ($LASTEXITCODE -ne 0) { throw "docker compose failed for $bot (exit $LASTEXITCODE)" }
        $health = Wait-BotHealthy -BotId $bot -Port $port -TimeoutSec 30
        $Results += [pscustomobject]@{ bot = $bot; mode = 'docker'; endpoint = "http://127.0.0.1:$port"; healthy = $true; health = $health }
      } else {
        $health = Start-LocalBot -BotId $bot
        $botPid = Read-BotPid -BotId $bot
        $Results += [pscustomobject]@{ bot = $bot; mode = 'local'; pid = $botPid; endpoint = "http://127.0.0.1:$port"; healthy = $true; health = $health }
      }
    }
    'stop' {
      Stop-LocalBot -BotId $bot
      if ($UseDocker) {
        & $DockerCli compose -f $ComposeFile --profile $bot stop $bot
        if ($LASTEXITCODE -ne 0) { throw "docker compose stop failed for $bot (exit $LASTEXITCODE)" }
      }
      $health = Probe-BotHealth -Port $port
      $left = [bool]($health -and $health.ok -eq $true -and $health.bot -eq $bot)
      if ($left) { [Console]::Error.WriteLine("$bot still answers on 127.0.0.1:$port. This folder has no record of starting it, so it was left running.") }
      $Results += [pscustomobject]@{ bot = $bot; mode = $(if ($left) { 'external' } else { 'stopped' }); endpoint = "http://127.0.0.1:$port"; healthy = $left }
    }
    'status' {
      $health = Probe-BotHealth -Port $port
      $botPid = Read-BotPid -BotId $bot
      $detectedMode = if ($health -and $health.ok -eq $true) {
        if ($botPid) { 'local' } elseif ($UseDocker) { 'docker' } else { 'external' }
      } else {
        'stopped'
      }
      $Results += [pscustomobject]@{
        bot = $bot
        mode = $detectedMode
        pid = $botPid
        endpoint = "http://127.0.0.1:$port"
        healthy = [bool]($health -and $health.ok -eq $true -and $health.bot -eq $bot)
        health = $health
      }
    }
  }
}

$Results | ConvertTo-Json -Depth 6
