# Makes the "etccwaiver://" links in the Membership Manager open waiver PDFs on this PC (for the signed-in user only,
# no administrator rights). -Uninstall removes it. The first click shows the browser's "open this app?" question.
param([switch]$Uninstall)
$ErrorActionPreference = "Stop"
$key = "HKCU:\Software\Classes\etccwaiver"
if ($Uninstall) {
  if (Test-Path $key) { Remove-Item $key -Recurse -Force; Write-Host "Removed the etccwaiver:// link handler." }
  return
}
$script = Join-Path $PSScriptRoot "waiver-open.ps1"
New-Item -Path "$key\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $key -Name "(default)" -Value "URL:ETCC insurance waiver"
Set-ItemProperty -Path $key -Name "URL Protocol" -Value ""
$cmd = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $script + '" "%1"'
Set-ItemProperty -Path "$key\shell\open\command" -Name "(default)" -Value $cmd
Write-Host "Waiver PDF links will open on this PC."
