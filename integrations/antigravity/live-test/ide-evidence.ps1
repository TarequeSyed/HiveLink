# Collects evidence for the two-window IDE live test. Prints no tokens.
$ErrorActionPreference = 'Continue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$server = 'http://127.0.0.1:4777'
$tok = (Get-Content "$root\.hivelink\dev\sess-bo-1.token" -Raw).Trim()
"=== Server items (author and revision assigned by server)"
try {
  $r = Invoke-RestMethod "$server/v1/items?limit=50" -Headers @{ authorization = "Bearer $tok" }
  "room revision: $($r.revision)"
  $r.items | ForEach-Object { "r$($_.revision) $($_.createdAt) $($_.kind) by $($_.author.sessionId): $($_.title) | $($_.body)" }
} catch { "server unreachable: $($_.Exception.Message)" }
foreach ($w in 'A', 'B') {
  "=== Hook log HiveLink-Test-$w"
  Get-Content "C:\Tareque Files\HiveLink-Test-$w\.hivelink\hook.log" -ErrorAction SilentlyContinue
}
foreach ($who in 'ada', 'bo') {
  "=== Adapter log $who"
  Get-Content "$root\.hivelink\ide\adapter-$who.log" -ErrorAction SilentlyContinue
}
