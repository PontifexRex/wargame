# Aethelgard Pre-Commit Verification Gate
# Invoked by Git pre-commit hook before any commit is finalized.

$ErrorActionPreference = "Stop"
$rootDir = [System.IO.Path]::GetFullPath("$PSScriptRoot\..")

Write-Host "=== Aethelgard Pre-Commit Verification Gate ===" -ForegroundColor Cyan

# 1. Run BOTH full verification suites (Roguelike + Wargame: Module Graph, DOM IDs, API Exports, ES2017 Gates, Self-Tests, UI Smoke)
$testScript = Join-Path $rootDir "scripts\test.ps1"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $testScript
if ($LASTEXITCODE -ne 0) {
    Write-Host "`n[PRE-COMMIT BLOCKED] Roguelike verification failed. Fix the issues above before committing." -ForegroundColor Red
    exit 1
}

$wgTestScript = Join-Path $rootDir "scripts\test-wargame.ps1"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $wgTestScript
if ($LASTEXITCODE -ne 0) {
    Write-Host "`n[PRE-COMMIT BLOCKED] Wargame verification failed. Fix the issues above before committing." -ForegroundColor Red
    exit 1
}

# 2. Verify Engineering Knowledge Base indexes & doc references against staged commit contents (read-only)
& npm.cmd run index:engineering:check -- --staged
if ($LASTEXITCODE -ne 0) {
    Write-Host "`n[PRE-COMMIT BLOCKED] Engineering index check failed. Run 'npm.cmd run index:engineering' and stage updated index files." -ForegroundColor Red
    exit 1
}

# 3. Ensure dist/bundle.js and dist/wargame-bundle.js are up-to-date and staged if src/ or HTML shells were modified
$stagedFiles = git diff --cached --name-only
$srcStaged = $stagedFiles | Where-Object { $_ -like "src/*" -or $_ -eq "index.html" -or $_ -eq "wargame.html" }
if ($srcStaged) {
    foreach ($bundleRel in @("dist/bundle.js", "dist/wargame-bundle.js")) {
        $bundleStatus = git status --porcelain $bundleRel
        if ($bundleStatus -match " M ") {
            Write-Host "Auto-staging freshly compiled $bundleRel..." -ForegroundColor Yellow
            git add (Join-Path $rootDir ($bundleRel -replace '/', '\'))
        }
    }
}

Write-Host "[PRE-COMMIT PASSED] All gates passed. Commit proceeding.`n" -ForegroundColor Green
exit 0
