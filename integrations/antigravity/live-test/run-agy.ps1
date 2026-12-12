# Runs one non-interactive Antigravity (agy) turn for the HiveLink live test.
# Usage: run-agy.ps1 -Who ada|bo -PromptFile <file> -OutFile <file> [-Conversation <id>]
# - The MCP allow-rule is scoped to one server via a session-only --settings file, so there is
#   no global permissions change and no blanket auto-approve.
# - stdin is closed and a hard timeout applies, so the interactive TUI can never hang the run.
param(
  [Parameter(Mandatory)][ValidateSet('ada', 'bo')][string]$Who,
  [Parameter(Mandatory)][string]$PromptFile,
  [Parameter(Mandatory)][string]$OutFile,
  [string]$Conversation = '',
  [int]$TimeoutSeconds = 240
)
$ErrorActionPreference = 'Stop'
$live = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\.hivelink\live')).Path
$agy = Join-Path $env:USERPROFILE '.gemini\bin\agy.exe'
$settings = Join-Path $live "$Who-settings.json"
$ws = Join-Path $live "$Who-ws"
[IO.File]::WriteAllText($settings, '{"permissions":{"allow":["mcp(hivelink-' + $Who + '/*)"]}}')
$prompt = (Get-Content $PromptFile -Raw).Trim()
if ($prompt.Contains('"')) { throw 'Prompt must not contain double quotes' }

$argString = "-p `"$prompt`" --model gemini-4-hydrogen-low --effort low --print-timeout ${TimeoutSeconds}s --settings `"$settings`""
if ($Conversation) { $argString += " --conversation $Conversation" }

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $agy
$psi.Arguments = $argString
$psi.WorkingDirectory = $ws
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = [System.Diagnostics.Process]::Start($psi)
$p.StandardInput.Close()
$stdoutTask = $p.StandardOutput.ReadToEndAsync()
$stderrTask = $p.StandardError.ReadToEndAsync()
if (-not $p.WaitForExit(($TimeoutSeconds + 30) * 1000)) { $p.Kill(); $timedOut = $true } else { $timedOut = $false }
$p.WaitForExit()
$report = "exit=$($p.ExitCode) timedOut=$timedOut elapsedSeconds=$([int]$sw.Elapsed.TotalSeconds)`n--- stdout`n$($stdoutTask.Result)`n--- stderr`n$($stderrTask.Result)"
[IO.File]::WriteAllText($OutFile, $report)
