# ES6 Module Graph Validator & Topological Bundler for Aethelgard
# Validates imports/exports, checks for circular dependencies, and generates dist/bundle.js for file:// support.

param (
    [string]$Entry = "$PSScriptRoot\..\src\main.js",
    [string]$OutFile = "$PSScriptRoot\..\dist\bundle.js",
    [switch]$Quiet
)

$ErrorActionPreference = "Stop"
$entryFull = [System.IO.Path]::GetFullPath($Entry)

$modules = @{}
$visiting = New-Object 'System.Collections.Generic.HashSet[string]'
$visited  = New-Object 'System.Collections.Generic.HashSet[string]'
$topoOrder = New-Object 'System.Collections.Generic.List[string]'

function Parse-ESModule([string]$filePath) {
    if ($modules.ContainsKey($filePath)) { return $modules[$filePath] }
    if (-not (Test-Path $filePath)) {
        throw "Module not found: $filePath"
    }

    $raw = [System.IO.File]::ReadAllText($filePath, [System.Text.Encoding]::UTF8)
    $dir = [System.IO.Path]::GetDirectoryName($filePath)

    $imports = @()
    $localImportBindings = New-Object 'System.Collections.Generic.HashSet[string]'
    $aliasDecls = New-Object 'System.Collections.Generic.List[string]'
    $exports = New-Object 'System.Collections.Generic.HashSet[string]'

    # Parse static import statements (single-line and multi-line)
    $importRegex = [regex]'(?ms)^\s*import\s+\{([^}]+)\}\s+from\s+[''"]([^''"]+)[''"]\s*;?'
    foreach ($m in $importRegex.Matches($raw)) {
        $specList = $m.Groups[1].Value -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' }
        $relTarget = $m.Groups[2].Value
        $targetFull = [System.IO.Path]::GetFullPath((Join-Path $dir $relTarget))
        $names = @()
        foreach ($sp in $specList) {
            if ($sp -match '^(\w+)\s+as\s+(\w+)$') {
                $origName = $Matches[1]
                $localName = $Matches[2]
                if (-not $localImportBindings.Add($localName)) {
                    throw "Native ESM duplicate import binding '$localName' in '$filePath'"
                }
                $names += $origName
                if ($localName -ne $origName) {
                    $aliasDecls.Add("const $localName = $origName;")
                }
            } elseif ($sp -match '^\w+$') {
                if (-not $localImportBindings.Add($sp)) {
                    throw "Native ESM duplicate import binding '$sp' in '$filePath'"
                }
                $names += $sp
            } else {
                throw "Unsupported import specifier '$sp' in '$filePath'"
            }
        }
        $imports += [PSCustomObject]@{
            Target = $targetFull
            Rel    = $relTarget
            Names  = $names
        }
    }

    # Parse named exports: export const/let/var/function/class NAME
    $declExportRegex = [regex]'(?m)^\s*export\s+(?:const|let|var|function|class)\s+(\w+)'
    foreach ($m in $declExportRegex.Matches($raw)) {
        [void]$exports.Add($m.Groups[1].Value)
    }

    # Parse re-exports: export { A, B }
    $reExportRegex = [regex]'(?ms)^\s*export\s+\{([^}]+)\}\s*(?:from\s+[''"]([^''"]+)[''"])?\s*;?'
    foreach ($m in $reExportRegex.Matches($raw)) {
        $items = $m.Groups[1].Value -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' }
        foreach ($it in $items) {
            if ($it -match '^(\w+)\s+as\s+(\w+)$') {
                [void]$exports.Add($Matches[2])
            } else {
                [void]$exports.Add($it)
            }
        }
    }

    # Transform module body for bundle
    $body = $importRegex.Replace($raw, '')
    $body = $reExportRegex.Replace($body, '')
    $body = [regex]::Replace($body, '(?m)^(\s*)export\s+(const|let|var|function|class)\s+', '$1$2 ')
    if ($aliasDecls.Count -gt 0) {
        $body = ($aliasDecls -join "`n") + "`n" + $body
    }

    # Guard against unsupported native ESM syntax left over after stripping named imports/exports
    if ($body -match '(?m)^\s*import\s+' -or $body -match '(?m)^\s*export\s+') {
        throw "Unsupported native ESM import/export syntax in '$filePath' (only named imports/exports are supported by build.ps1)"
    }

    # Collect top-level declarations to guard against cross-module IIFE scope collisions and local import shadowing
    $topDecls = New-Object 'System.Collections.Generic.HashSet[string]'
    $topDeclRegex = [regex]'(?m)^(?:const|let|var|function|class)\s+(\w+)'
    foreach ($m in $topDeclRegex.Matches($body)) {
        $declName = $m.Groups[1].Value
        if ($localImportBindings.Contains($declName) -and -not ($aliasDecls -contains "const $declName =")) {
            # Allow emitted alias declarations; reject local declaration shadowing an imported symbol
            $isEmittedAlias = $false
            foreach ($ad in $aliasDecls) {
                if ($ad.StartsWith("const $declName = ")) { $isEmittedAlias = $true; break }
            }
            if (-not $isEmittedAlias) {
                throw "Native ESM duplicate binding: '$declName' is both imported and declared at top level in '$filePath'"
            }
        }
        [void]$topDecls.Add($declName)
    }

    $info = [PSCustomObject]@{
        Path     = $filePath
        Raw      = $raw
        Body     = $body.Trim()
        Imports  = $imports
        Exports  = $exports
        TopDecls = $topDecls
    }
    $modules[$filePath] = $info
    return $info
}

function Visit-Module([string]$filePath, [string[]]$stack) {
    if ($visited.Contains($filePath)) { return }
    if ($visiting.Contains($filePath)) {
        $cycle = ($stack + $filePath) -join " -> "
        throw "Circular dependency detected: $cycle"
    }

    [void]$visiting.Add($filePath)
    $mod = Parse-ESModule $filePath

    foreach ($imp in $mod.Imports) {
        $depMod = Parse-ESModule $imp.Target
        foreach ($sym in $imp.Names) {
            if (-not $depMod.Exports.Contains($sym)) {
                throw "Import contract error in '$filePath': symbol '$sym' is not exported by '$($imp.Target)'"
            }
        }
        Visit-Module $imp.Target ($stack + $filePath)
    }

    [void]$visiting.Remove($filePath)
    [void]$visited.Add($filePath)
    $topoOrder.Add($filePath)
}

Visit-Module $entryFull @()

$outDir = [System.IO.Path]::GetDirectoryName([System.IO.Path]::GetFullPath($OutFile))
if (-not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}

$sb = [System.Text.StringBuilder]::new()
[void]$sb.AppendLine("/* Auto-generated from modular ES6 sources in src/ via scripts/build.ps1 */")
[void]$sb.AppendLine("(function () {")
[void]$sb.AppendLine("  'use strict';")
[void]$sb.AppendLine("")

$rootDir = [System.IO.Path]::GetFullPath("$PSScriptRoot\..")
$globalSymbolOwners = @{}
foreach ($modPath in $topoOrder) {
    $relLabel = $modPath.Substring($rootDir.Length + 1) -replace '\\', '/'
    foreach ($sym in $modules[$modPath].TopDecls) {
        if ($globalSymbolOwners.ContainsKey($sym)) {
            throw "Top-level scope collision: identifier '$sym' is declared in both '$($globalSymbolOwners[$sym])' and '$relLabel'"
        }
        $globalSymbolOwners[$sym] = $relLabel
    }
    [void]$sb.AppendLine("  // --- Module: $relLabel ---")
    [void]$sb.AppendLine($modules[$modPath].Body)
    [void]$sb.AppendLine("")
}

[void]$sb.AppendLine("})();")

[System.IO.File]::WriteAllText([System.IO.Path]::GetFullPath($OutFile), $sb.ToString(), [System.Text.UTF8Encoding]::new($false))

if (-not $Quiet) {
    Write-Host "Validated $($topoOrder.Count) ES6 modules (0 circular dependencies) -> dist/bundle.js" -ForegroundColor DarkGray
}
