<#
  HomeNet agent installer for Windows. Downloads the agent from YOUR HomeNet server, checks its
  SHA-256, pairs it with a one-time code and installs the "HomeNetAgent" Windows service.
  Run in an elevated PowerShell:

    iwr http://homenet.lan:8080/dl/agent/install.ps1 -UseBasicParsing -OutFile $env:TEMP\hn-install.ps1
    powershell -ExecutionPolicy Bypass -File $env:TEMP\hn-install.ps1 -Server http://homenet.lan:8080 -Code ABCD-2345
#>
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [Parameter(Mandatory = $true)][string]$Code,
  [switch]$Insecure,
  [switch]$NoService
)
$ErrorActionPreference = 'Stop'
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this from an elevated (Administrator) PowerShell.'
}
$Server = $Server.TrimEnd('/')
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
$name = "homenet-agent-windows-$arch.exe"
$dir = Join-Path $env:ProgramFiles 'HomeNet'
$bin = Join-Path $dir 'homenet-agent.exe'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
if ($Insecure) {
  # Self-signed certificate on the LAN: requests are still signed by the agent.
  [System.Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$tmp = Join-Path $env:TEMP $name
Write-Host "Downloading $name from $Server ..."
$res = Invoke-WebRequest -UseBasicParsing -Uri "$Server/dl/agent/$name" -OutFile $tmp -PassThru
$want = $res.Headers['x-checksum-sha256']
$got = (Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower()
if ($want -and ($want -ne $got)) { throw "Checksum mismatch (expected $want, got $got); not installing." }
$svc = Get-Service -Name HomeNetAgent -ErrorAction SilentlyContinue
if ($svc) { & $bin uninstall | Out-Null; Start-Sleep -Seconds 2 }
Move-Item -Force $tmp $bin
Write-Host "Installed $bin ($(& $bin version))"

$state = Join-Path $env:ProgramData 'HomeNet\agent.json'
if (Test-Path $state) {
  Write-Host "Already paired ($state); keeping that identity."
} else {
  $pairArgs = @('pair', '--server', $Server, '--code', $Code)
  if ($Insecure) { $pairArgs += '--insecure' }
  & $bin @pairArgs
  if ($LASTEXITCODE -ne 0) { throw 'Pairing failed.' }
  # Only SYSTEM and Administrators may read the agent's key.
  icacls $state /inheritance:r /grant:r 'SYSTEM:F' 'Administrators:F' | Out-Null
}
if (-not $NoService) {
  & $bin install
  & $bin status
}
