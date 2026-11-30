# Aethelgard Wargame Automated Verification Runner (PowerShell)
# Usage: ./scripts/test-wargame.ps1

$ErrorActionPreference = "Stop"
$rootDir = [System.IO.Path]::GetFullPath("$PSScriptRoot\..")

# Step 1: Validate ES6 module graph & generate dist/wargame-bundle.js
& "$PSScriptRoot\build.ps1" -Entry (Join-Path $rootDir "src\wargame\main.js") -OutFile (Join-Path $rootDir "dist\wargame-bundle.js")

# Step 1b: Validate HTML DOM ID Contract (every getElementById in src/wargame/ must exist in wargame.html)
$htmlContent = [System.IO.File]::ReadAllText((Join-Path $rootDir "wargame.html"), [System.Text.Encoding]::UTF8)
$htmlIds = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($m in [regex]::Matches($htmlContent, 'id="([^"]+)"')) {
    [void]$htmlIds.Add($m.Groups[1].Value)
}
$missingDomIds = @()
$srcFiles = Get-ChildItem -Path (Join-Path $rootDir "src\wargame") -Recurse -Filter "*.js"
foreach ($jsFile in $srcFiles) {
    $jsText = [System.IO.File]::ReadAllText($jsFile.FullName, [System.Text.Encoding]::UTF8)
    foreach ($m in [regex]::Matches($jsText, "getElementById\(\s*['""]([^'""`$]+)['""]\s*\)")) {
        $reqId = $m.Groups[1].Value
        if (-not $htmlIds.Contains($reqId) -and ($missingDomIds -notcontains $reqId)) {
            $missingDomIds += "$reqId ($($jsFile.Name))"
        }
    }
}
if ($missingDomIds.Count -gt 0) {
    Write-Host "DOM CONTRACT ERROR: Missing HTML element IDs referenced in src/wargame/: $($missingDomIds -join ', ')" -ForegroundColor Red
    exit 1
}
Write-Host "Validated Wargame HTML DOM contract ($($htmlIds.Count) element IDs verified, 0 missing references)" -ForegroundColor DarkGray

# Step 1c: Validate window.WargameApp Export Contract & Golden Rule / ES2017 Static Gates
$wgMainText = [System.IO.File]::ReadAllText((Join-Path $rootDir "src\wargame\main.js"), [System.Text.Encoding]::UTF8)
$wgApiMatch = [regex]::Match($wgMainText, "const WargameApp\s*=\s*\{([\s\S]*?)\n\};")
$wgApiKeys = New-Object 'System.Collections.Generic.HashSet[string]'
if ($wgApiMatch.Success) {
    foreach ($m in [regex]::Matches($wgApiMatch.Groups[1].Value, "(?m)^\s*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*:")) {
        [void]$wgApiKeys.Add($m.Groups[1].Value)
    }
}
$missingWgApi = @()
foreach ($m in [regex]::Matches($htmlContent, "\bWargameApp\.([a-zA-Z_][a-zA-Z0-9_]*)")) {
    $fnName = $m.Groups[1].Value
    if (-not $wgApiKeys.Contains($fnName) -and ($missingWgApi -notcontains "$fnName (wargame.html)")) {
        $missingWgApi += "$fnName (wargame.html)"
    }
}
foreach ($jsFile in $srcFiles) {
    $jsText = [System.IO.File]::ReadAllText($jsFile.FullName, [System.Text.Encoding]::UTF8)
    foreach ($m in [regex]::Matches($jsText, "\bWargameApp\.([a-zA-Z_][a-zA-Z0-9_]*)")) {
        $fnName = $m.Groups[1].Value
        if (-not $wgApiKeys.Contains($fnName) -and ($missingWgApi -notcontains "$fnName ($($jsFile.Name))")) {
            $missingWgApi += "$fnName ($($jsFile.Name))"
        }
    }
}
if ($missingWgApi.Count -gt 0) {
    Write-Host "WARGAME API CONTRACT ERROR: Missing window.WargameApp exports in src/wargame/main.js: $($missingWgApi -join ', ')" -ForegroundColor Red
    exit 1
}

$wgStaticFiles = @()
$wgStaticFiles += $srcFiles
$wgStaticFiles += Get-ChildItem -Path (Join-Path $rootDir "src\core") -Recurse -Filter "*.js"
$wgStaticFiles += Get-ChildItem -Path (Join-Path $rootDir "src\progression") -Recurse -Filter "*.js"
$wgStaticViolations = @()
foreach ($jsFile in $wgStaticFiles) {
    $lines = [System.IO.File]::ReadAllLines($jsFile.FullName, [System.Text.Encoding]::UTF8)
    for ($i = 0; $i -lt $lines.Length; $i++) {
        $line = $lines[$i]
        $trimmed = $line.Trim()
        if ($trimmed.StartsWith("//") -or $trimmed.StartsWith("/*") -or $trimmed.StartsWith("*")) { continue }
        $codeOnly = [regex]::Replace($line, "('([^'\\]|\\.)*'|""([^""\\]|\\.)*""|`([^`\\]|\\.)*`)", "''")
        $codeOnly = [regex]::Replace($codeOnly, "//.*$", "")
        if ($codeOnly -match "\b(window\.)?(alert|confirm|prompt)\s*\(") {
            $wgStaticViolations += "$($jsFile.Name):$($i + 1) - Native browser dialog forbidden by Golden Rule #7"
        }
        if ($codeOnly -match "\?\.") {
            $wgStaticViolations += "$($jsFile.Name):$($i + 1) - Optional chaining (?.) forbidden by ADR-0001 (Chakra ES2017)"
        }
    }
}
if ($wgStaticViolations.Count -gt 0) {
    Write-Host "WARGAME STATIC GATE ERROR: Architectural or ES2017 syntax violation detected:" -ForegroundColor Red
    foreach ($v in $wgStaticViolations) {
        Write-Host "  - $v" -ForegroundColor Yellow
    }
    exit 1
}
Write-Host "Validated window.WargameApp API contract ($($wgApiKeys.Count) exports) & Golden Rule/ES2017 static gates" -ForegroundColor DarkGray

# Step 2: Execute Headless Automated Self-Test Suite inside Chakra JSRT Engine
if (-not ("AethelgardChakraRunner" -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class AethelgardChakraRunner {
    [DllImport("chakra.dll", CharSet = CharSet.Unicode)] static extern int JsCreateRuntime(int attrs, IntPtr threadService, out IntPtr runtime);
    [DllImport("chakra.dll", CharSet = CharSet.Unicode)] static extern int JsCreateContext(IntPtr runtime, out IntPtr context);
    [DllImport("chakra.dll", CharSet = CharSet.Unicode)] static extern int JsSetCurrentContext(IntPtr context);
    [DllImport("chakra.dll", CharSet = CharSet.Unicode)] static extern int JsRunScript(string script, UIntPtr sourceContext, string sourceUrl, out IntPtr result);
    [DllImport("chakra.dll", CharSet = CharSet.Unicode)] static extern int JsGetAndClearException(out IntPtr exception);
    [DllImport("chakra.dll", CharSet = CharSet.Unicode)] static extern int JsConvertValueToString(IntPtr value, out IntPtr strVal);
    [DllImport("chakra.dll", CharSet = CharSet.Unicode)] static extern int JsStringToPointer(IntPtr value, out IntPtr strPtr, out UIntPtr len);
    [DllImport("chakra.dll", CharSet = CharSet.Unicode)] static extern int JsDisposeRuntime(IntPtr runtime);

    static string ValToString(IntPtr val) {
        IntPtr strVal, ptr; UIntPtr len;
        if (JsConvertValueToString(val, out strVal) != 0) return "<unconvertible>";
        if (JsStringToPointer(strVal, out ptr, out len) != 0) return "<bad_ptr>";
        return Marshal.PtrToStringUni(ptr, (int)len);
    }

    public static string Execute(string script) {
        IntPtr rt, ctx, res;
        JsCreateRuntime(0, IntPtr.Zero, out rt);
        JsCreateContext(rt, out ctx);
        JsSetCurrentContext(ctx);
        int hr = JsRunScript(script, UIntPtr.Zero, "wargame_bundle_test.js", out res);
        if (hr != 0) {
            IntPtr ex;
            if (JsGetAndClearException(out ex) == 0 && ex != IntPtr.Zero) {
                string msg = ValToString(ex);
                JsDisposeRuntime(rt);
                return "JS_EXCEPTION: " + msg;
            }
            JsDisposeRuntime(rt);
            return "JS_ERROR_CODE: 0x" + hr.ToString("X");
        }
        string output = ValToString(res);
        JsDisposeRuntime(rt);
        return output;
    }
}
'@
}

$idsArray = @($htmlIds)
$idsJson = ($idsArray | ConvertTo-Json -Compress)
$bundleCode = [System.IO.File]::ReadAllText((Join-Path $rootDir "dist\wargame-bundle.js"), [System.Text.Encoding]::UTF8)

$harness = @"
var __missingRuntimeIds = [];
var __knownIds = {};
var __idList = $idsJson;
for (var __i = 0; __i < __idList.length; __i++) {
  __knownIds[__idList[__i]] = true;
}

function __makeMockCtx() {
  return {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left',
    save: function(){}, restore: function(){}, translate: function(){}, scale: function(){},
    clearRect: function(){}, fillRect: function(){}, strokeRect: function(){},
    beginPath: function(){}, closePath: function(){}, moveTo: function(){}, lineTo: function(){},
    arc: function(){}, ellipse: function(){}, quadraticCurveTo: function(){},
    createRadialGradient: function(){ return { addColorStop: function(){} }; },
    fill: function(){}, stroke: function(){}, fillText: function(){}, setLineDash: function(){}
  };
}

function __makeMockEl(id) {
  var classes = { hidden: id === 'wgTitleScreenOverlay' || id === 'wgPanelCity' || id === 'wgPanelGuild' };
  return {
    id: id, tagName: 'DIV',
    width: id === 'wgOverworldCanvas' ? 672 : 200,
    height: id === 'wgOverworldCanvas' ? 480 : 200,
    value: '', textContent: '', innerHTML: '', className: '', style: {}, children: [], firstChild: null,
    dataset: {},
    appendChild: function(c){ this.children.push(c); this.firstChild = this.children[0]; },
    removeChild: function(){ this.children.shift(); this.firstChild = this.children[0] || null; },
    addEventListener: function(){},
    getBoundingClientRect: function(){ return { left: 0, top: 0, width: this.width, height: this.height }; },
    getContext: function(){ return __makeMockCtx(); },
    click: function(){},
    classList: {
      add: function(c){ classes[c] = true; },
      remove: function(c){ delete classes[c]; },
      toggle: function(c, force){
        if (force === undefined) classes[c] = !classes[c];
        else if (force) classes[c] = true;
        else delete classes[c];
      },
      contains: function(c){ return !!classes[c]; }
    }
  };
}

var __elements = {};
var __storage = {};
var localStorage = {
  getItem: function(k){ return __storage.hasOwnProperty(k) ? __storage[k] : null; },
  setItem: function(k, v){ __storage[k] = String(v); }
};

var document = {
  readyState: 'complete',
  body: __makeMockEl('body'),
  addEventListener: function(){},
  createElement: function(tag){ var e = __makeMockEl(tag); e.tagName = tag.toUpperCase(); return e; },
  getElementById: function(id){
    if (id === 'fullMapModal' || id === 'fullMapCanvas') return null;
    if (!__knownIds[id] && __missingRuntimeIds.indexOf(id) === -1) {
      __missingRuntimeIds.push(id);
    }
    if (!__elements[id]) __elements[id] = __makeMockEl(id);
    return __elements[id];
  }
};

var __windowListeners = {};
var window = {
  location: { protocol: 'http:', href: 'wargame.html' },
  addEventListener: function(type, fn){
    if (!__windowListeners[type]) __windowListeners[type] = [];
    __windowListeners[type].push(fn);
  },
  dispatchEvent: function(evt){
    var list = __windowListeners[evt.type] || [];
    for (var i = 0; i < list.length; i++) list[i](evt);
  },
  requestAnimationFrame: function(){}
};
var requestAnimationFrame = function(){};

$bundleCode

(function () {
  var results = window.WargameApp.evaluateWargameSelfTests();
  var app = window.WargameApp;

  // Exercise full UI smoke pass: View transitions, Hero Sheet modal rendering, and Overworld [Q] spellbook toggle
  app.handleStartNewCampaignSubmit();
  app.handleSwitchView('overworld');
  app.handleStepOverworld(1, 0);
  app.handleSetSimSpeed(5);
  app.handleFoundCity();
  app.handleSwitchView('city');
  app.handleQueueBuilding(1, 'sawmill');
  // Seed a hero and actually render Hero Sheet modal + exercise Overworld [Q] keydown (AR-01-03)
  var smokeCity = app.simHost.state.world && app.simHost.state.world.cities[app.simHost.state.world.activeCityId];
  if (smokeCity) {
    smokeCity.stockpile.gold = 500;
    smokeCity.stockpile.food = 500;
    smokeCity.stockpile.ore = 100;
    smokeCity.buildings.rangers_lodge = 1;
    smokeCity.buildings.apothecary = 1;
    app.simHost.dispatch({ type: 'CMD_RECRUIT_HERO', payload: { classId: 'scout', heroName: 'Smoke Pathfinder' } });
    app.simHost.stepClock(70000);
  }
  app.handleSwitchView('overworld');
  app.syncWargameUI();
  var smokeHero = (app.simHost.state.world && app.simHost.state.world.heroes && app.simHost.state.world.heroes[0]) || null;
  var smokeCdBefore = smokeHero ? JSON.stringify(smokeHero.abilityCooldownUntilSimMs || {}) : '{}';
  // Trigger real keydown 'q' -> must open Hero Sheet Spellbook without casting any Overworld ability
  window.dispatchEvent({ type: 'keydown', key: 'q', preventDefault: function(){}, target: { tagName: 'BODY', id: '' } });
  var sheetOpenedByQ = Boolean(app.simHost.state._openHeroSheetId);
  var sheetHtmlRendered = Boolean(document.getElementById('wgSheetStatsGrid').innerHTML.indexOf('Abilities') !== -1);
  var smokeCdAfterOpen = smokeHero ? JSON.stringify(smokeHero.abilityCooldownUntilSimMs || {}) : '{}';
  // Second 'q' closes Hero Sheet without casting
  window.dispatchEvent({ type: 'keydown', key: 'q', preventDefault: function(){}, target: { tagName: 'BODY', id: '' } });
  var sheetClosedByQ = !app.simHost.state._openHeroSheetId;
  if (!sheetOpenedByQ || !sheetHtmlRendered || !sheetClosedByQ || smokeCdBefore !== smokeCdAfterOpen) {
    throw new Error('Smoke Hero Sheet / Overworld [Q] toggle failed (open=' + sheetOpenedByQ + ', html=' + sheetHtmlRendered + ', close=' + sheetClosedByQ + ')');
  }
  // Exercise integrated UI City resupply (AR-02.3) + helm unequip -> Recall to Overworld (no city visit) -> Hero Sheet projection -> re-enter -> re-equip (AR-02.1)
  var smokeUnit = app.simHost.state.world && app.simHost.state.world.overworld && app.simHost.state.world.overworld.units.find(function(u){ return u && u.leaderHeroId === smokeHero.id; });
  var smokePoi = app.simHost.state.world && app.simHost.state.world.overworld && app.simHost.state.world.overworld.pois.find(function(p){ return p && p.type === 'dungeon_entrance'; });
  if (app.simHost.state.world && app.simHost.state.world.overworld && Array.isArray(app.simHost.state.world.overworld.militaryTargets)) {
    app.simHost.state.world.overworld.militaryTargets.forEach(function(mt){ if (mt) mt.status = 'cleared'; });
  }
  if (smokeHero && smokeUnit && smokePoi) {
    // Explicitly brew 1 extra Recall Scroll at City and transfer 2 Recall Scrolls + 1 Potion to present hero via normal UI handler
    app.handleBrewProvision('recalls');
    app.handleTransferCityProvision(smokeHero.id, 'recalls', 2, 'to_hero');
    app.handleTransferCityProvision(smokeHero.id, 'potions', 1, 'to_hero');
    smokeHero.equipment.helm = { uid: 'smoke_crown_1', name: 'Smoke Crown', slot: 'helm', rarity: 'rare', def: 6, maxSockets: 1, sockets: ['topaz'], value: 80, isSecured: true };
    smokeUnit.x = smokePoi.x; smokeUnit.y = smokePoi.y;
    // Remote UI resupply attempt while away at POI must be rejected without minting
    app.handleTransferCityProvision(smokeHero.id, 'potions', 1, 'to_hero');
    var smokeRemoteRejected = Boolean(app.simHost.state._provisionFeedback && app.simHost.state._provisionFeedback.ok === false);
    app.simHost.state.world.overworld.selectedUnitId = smokeUnit.id;
    app.handleEnterDungeon(smokePoi.id);
    app.handleDungeonUnequipItem('helm');
    app.handleToggleDungeonInventory(true);
    var dngInvHasCrown = document.getElementById('wgDungeonInventoryBody').innerHTML.indexOf('Smoke Crown') !== -1;
    app.handleToggleDungeonInventory(false);
    app.handleDungeonRecall();
    var recallsAfterFirst = smokeHero.consumables ? smokeHero.consumables.recalls : -1;
    app.handleOpenHeroSheet(smokeHero.id);
    var owSheetHasCrown = document.getElementById('wgSheetBagList').innerHTML.indexOf('Smoke Crown') !== -1;
    var owSheetHasResupply = document.getElementById('wgSheetCityStorageList').innerHTML.indexOf('City Provisions Resupply') !== -1;
    app.handleCloseHeroSheet();
    app.handleEnterDungeon(smokePoi.id);
    app.handleDungeonEquipItem('smoke_crown_1');
    app.handleDungeonRecall();
    var recallsAfterSecond = smokeHero.consumables ? smokeHero.consumables.recalls : -1;
    var reEquippedOnHero = Boolean(smokeHero.equipment.helm && smokeHero.equipment.helm.uid === 'smoke_crown_1' && !smokeHero.bagGear.some(function(g){ return g && g.uid === 'smoke_crown_1'; }));
    if (!dngInvHasCrown || !owSheetHasCrown || !owSheetHasResupply || !reEquippedOnHero || !smokeRemoteRejected || recallsAfterFirst !== 1 || recallsAfterSecond !== 0) {
      throw new Error('Smoke AR-02.1/02.3 UI inventory & consumable round-trip failed (dng=' + dngInvHasCrown + ', ow=' + owSheetHasCrown + ', resup=' + owSheetHasResupply + ', reEq=' + reEquippedOnHero + ', remRej=' + smokeRemoteRejected + ', r1=' + recallsAfterFirst + ', r2=' + recallsAfterSecond + ')');
    }

    // Exercise TR-02 UI Smoke: Training Hub filters, Character Sheet Lore/Proficiency card, Dev Console Training tab & Practice Hall Banner
    smokeCity.buildings.fighters_guild = 1;
    smokeCity.stockpile.gold = 500;
    smokeUnit.x = smokeCity.x; smokeUnit.y = smokeCity.y; smokeUnit.status = 'idle';
    app.handleOpenTrainingHub({ domain: 'fighters', sourceFacilityId: 'fighters_guild', heroId: smokeHero.id });
    var trModalHasQueue = document.getElementById('wgTrainingBody').innerHTML.indexOf('Combined Hero Development Queue') !== -1;
    var trModalNoDeprecated = document.getElementById('wgTrainingBody').innerHTML.indexOf('train_shield_wall') === -1;
    app.handleSetTrainingFilter('category', 'lore');
    var trLoreFilterRendered = document.getElementById('wgTrainingBody').innerHTML.indexOf('Lore') !== -1;
    app.handleClearTrainingSourceFilter();
    app.handleCloseTrainingHub();

    app.handleOpenHeroSheet(smokeHero.id);
    var sheetHasProfLore = document.getElementById('wgSheetStatsGrid').innerHTML.indexOf('Proficiency, Lore') !== -1;
    app.handleCloseHeroSheet();

    app.handleOpenDevTrainingTab();
    var devTrTabRendered = document.getElementById('wgDevConsolePanelBody').innerHTML.indexOf('Guild Practice Hall') !== -1;
    app.handleToggleDevConsole(false);

    // Practice Hall UI banner + TR-02.2 Use [Ability] button placement & detail card smoke
    app.handleStartHeroTraining(smokeHero.id, 'course_cleave');
    app.handleDevStepClock(35);
    app.handleEnterTrainingPractice(smokeHero.id, 'course_cleave');
    var practiceBannerHtml = document.getElementById('wgPracticeHallBanner').innerHTML;
    var practiceBannerRendered = practiceBannerHtml.indexOf('GUILD PRACTICE HALL') !== -1 && practiceBannerHtml.indexOf('wgBtnPracticeTrialAbility') === -1;
    var trialBtnEl = document.getElementById('wgBtnPracticeTrialAbility');
    var skillBtnEl = document.getElementById('wgBtnDungeonSkill');
    var trialDetEl = document.getElementById('wgPracticeTrialDetails');
    var tr022UiOk = Boolean(
      trialBtnEl && trialBtnEl.textContent.indexOf('Use Cleave') !== -1 &&
      skillBtnEl && skillBtnEl.textContent.indexOf('[Q] Abilities') !== -1 &&
      trialDetEl && trialDetEl.innerHTML.indexOf('Cleave') !== -1
    );
    app.handleResetPracticeHall();
    app.handleExitPracticeHall();
    if (!trModalHasQueue || !trModalNoDeprecated || !trLoreFilterRendered || !sheetHasProfLore || !devTrTabRendered || !practiceBannerRendered || !tr022UiOk) {
      throw new Error('Smoke TR-02/TR-02.2 Training/Practice UI check failed (q=' + trModalHasQueue + ', noDep=' + trModalNoDeprecated + ', lore=' + trLoreFilterRendered + ', sheet=' + sheetHasProfLore + ', devTr=' + devTrTabRendered + ', prac=' + practiceBannerRendered + ', tr022=' + tr022UiOk + ')');
    }
  }

  var allPass = true;
  for (var i = 0; i < results.length; i++) {
    if (!results[i].pass) allPass = false;
  }

  return JSON.stringify({
    allPass: allPass,
    results: results,
    missingRuntimeIds: __missingRuntimeIds
  });
})();
"@

$rawJson = [AethelgardChakraRunner]::Execute($harness)
if ($rawJson.StartsWith("JS_")) {
    Write-Host "FATAL ERROR DURING HEADLESS WARGAME TEST EXECUTION:" -ForegroundColor Red
    Write-Host $rawJson -ForegroundColor Red
    exit 1
}

$report = $rawJson | ConvertFrom-Json
Write-Host "=== Aethelgard Wargame Automated Verification Suite ===" -ForegroundColor Cyan
$passCount = 0
foreach ($r in $report.results) {
    if ($r.pass) {
        $passCount += 1
        Write-Host "[PASS] $($r.name)" -ForegroundColor Green
    } else {
        Write-Host "[FAIL] $($r.name)" -ForegroundColor Red
        Write-Host "       Detail: $($r.detail)" -ForegroundColor Yellow
    }
}

if ($report.missingRuntimeIds.Count -gt 0) {
    Write-Host "[FAIL] Headless UI Smoke Suite: Missing runtime DOM IDs: $($report.missingRuntimeIds -join ', ')" -ForegroundColor Red
    exit 1
} else {
    Write-Host "[PASS] Headless UI Smoke Suite (All DOM controls and view transitions verified)" -ForegroundColor Green
}

Write-Host "--------------------------------------------------" -ForegroundColor DarkGray
if ($report.allPass -and ($passCount -eq $report.results.Count)) {
    Write-Host "Result: $passCount/$($report.results.Count) Wargame Self-Tests + UI Smoke Suite Passed. Standalone build is healthy!" -ForegroundColor Green
    exit 0
} else {
    Write-Host "Result: $passCount/$($report.results.Count) Wargame Tests Passed. REGRESSION DETECTED!" -ForegroundColor Red
    exit 1
}
