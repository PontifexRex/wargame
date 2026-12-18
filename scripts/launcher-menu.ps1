param(
  [string]$RepoDir = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = 'Continue'
$ManagerScript = Join-Path $RepoDir 'scripts\env-manager.mjs'
$script:LastManagerExitCode = 0

if (-not (Test-Path $ManagerScript)) {
  Write-Host "[ERROR] Could not find env-manager.mjs at: $ManagerScript" -ForegroundColor Red
  Read-Host 'Press Enter to exit'
  exit 1
}

function Invoke-EnvManager {
  param([string[]]$ManagerArgs)
  # Stream node output directly to console/stdout (never capture into return pipeline)
  & node $ManagerScript @ManagerArgs
  $script:LastManagerExitCode = $LASTEXITCODE
}

function Wait-ReturnToMenu {
  Write-Host ''
  Write-Host 'Press Enter to return to the menu' -ForegroundColor DarkGray
  try {
    $null = Read-Host
  } catch {
    # Non-interactive EOF
  }
}

try {
  $Host.UI.RawUI.WindowTitle = 'Aethelgard Local Environment Manager (ADM-01A)'
} catch {
  # Non-interactive host without RawUI window title support
}

while ($true) {
  Write-Host ''
  Write-Host '============================================================' -ForegroundColor Yellow
  Write-Host '   AETHELGARD — LOCAL ENVIRONMENT MANAGER (ADM-01A)' -ForegroundColor Yellow
  Write-Host '============================================================' -ForegroundColor Yellow
  Write-Host "  Repository : $RepoDir" -ForegroundColor DarkGray
  Write-Host ''
  Write-Host '  [1] Start Environment & Open Game (Authoritative)' -ForegroundColor Green
  Write-Host '  [2] Stop Environment (does NOT pause campaign time)' -ForegroundColor Red
  Write-Host '  [3] Restart Environment (does NOT pause campaign time)' -ForegroundColor Cyan
  Write-Host '  [4] Show Environment Status' -ForegroundColor White
  Write-Host '  [5] Open Game (Authoritative Server)' -ForegroundColor White
  Write-Host '  [6] Open Legacy Offline Prototype (Temporary)' -ForegroundColor White
  Write-Host '  [7] View Recent Logs' -ForegroundColor White
  Write-Host '  [8] Exit Manager (leaves game services running)' -ForegroundColor DarkYellow
  Write-Host '  [9] Open Administration Console (ADM-01B)' -ForegroundColor Magenta
  Write-Host ''

  $choice = $null
  try {
    $choice = Read-Host 'Select an option (1-9)'
  } catch {
    exit 0
  }
  if ($null -eq $choice) {
    exit 0
  }
  $choice = ($choice + '').Trim()

  switch ($choice) {
    '1' {
      Write-Host ''
      Write-Host 'Starting PostgreSQL -> Authoritative Backend -> Vite Frontend...' -ForegroundColor Green
      Invoke-EnvManager @('start', '--open')
      if ($script:LastManagerExitCode -ne 0) {
        Write-Host "Start returned exit code $($script:LastManagerExitCode). Review diagnostics above or select [7] View Recent Logs." -ForegroundColor Red
      }
      Wait-ReturnToMenu
    }
    '2' {
      Write-Host ''
      Write-Host 'Note: Stopping processes does NOT administratively pause campaign time.' -ForegroundColor Yellow
      Invoke-EnvManager @('stop')
      if ($script:LastManagerExitCode -ne 0) {
        Write-Host "Stop returned exit code $($script:LastManagerExitCode). Review notes/errors above." -ForegroundColor Red
      }
      Wait-ReturnToMenu
    }
    '3' {
      Write-Host ''
      Write-Host 'Note: Restarting processes does NOT administratively pause campaign time.' -ForegroundColor Yellow
      Invoke-EnvManager @('restart')
      if ($script:LastManagerExitCode -ne 0) {
        Write-Host "Restart returned exit code $($script:LastManagerExitCode). Review diagnostics above." -ForegroundColor Red
      }
      Wait-ReturnToMenu
    }
    '4' {
      Write-Host ''
      Invoke-EnvManager @('status')
      Wait-ReturnToMenu
    }
    '5' {
      Write-Host ''
      Invoke-EnvManager @('open')
      Wait-ReturnToMenu
    }
    '6' {
      Write-Host ''
      Invoke-EnvManager @('open', '--local')
      Wait-ReturnToMenu
    }
    '7' {
      Write-Host ''
      Invoke-EnvManager @('logs')
      Wait-ReturnToMenu
    }
    '8' {
      Write-Host ''
      Write-Host 'Closing Environment Manager. Any running game services remain active in the background.' -ForegroundColor Yellow
      exit 0
    }
    '9' {
      Write-Host ''
      Invoke-EnvManager @('open-admin')
      Wait-ReturnToMenu
    }
    default {
      Write-Host 'Invalid selection. Please enter a number from 1 to 9.' -ForegroundColor Red
    }
  }
}
