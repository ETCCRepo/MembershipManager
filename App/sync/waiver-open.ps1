# Opens a saved insurance waiver PDF on this PC. Windows runs it when a "etccwaiver://open?f=<file name>" link is clicked
# in the Membership Manager (see register-waiver-link.ps1). Only a plain .pdf file name inside the waiver folder is
# opened: anything with a folder part, or not a PDF, or not there, is refused. Nothing is uploaded or changed.
param([string]$Url)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Web
Add-Type -AssemblyName System.Windows.Forms
try {
  if ($Url -match '^etccwaiver://log') { Start-Process -FilePath (Join-Path $PSScriptRoot "sync-members.local.log"); return }
  $dir = if ($env:MEMBERSHIP_WAIVERS_DIR) { $env:MEMBERSHIP_WAIVERS_DIR } else { "Z:\Backup\ETCC\Insurance Waivers" }
  $q = ([Uri]$Url).Query
  $name = [System.Web.HttpUtility]::ParseQueryString($q)["f"]
  if (-not $name -or $name -ne [IO.Path]::GetFileName($name) -or $name -notmatch '\.pdf$') { throw "That is not a waiver PDF name." }
  $path = Join-Path $dir $name
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "The PDF was not found in $dir : $name" }
  Start-Process -FilePath $path
} catch {
  [System.Windows.Forms.MessageBox]::Show($_.Exception.Message, "ETCC insurance waiver") | Out-Null
}
