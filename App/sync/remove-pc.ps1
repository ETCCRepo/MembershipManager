# Turns the member sync and the Dashboard / Membership emails off on this PC. build.js packs this into the one-file
# "Remove-ETCC-PC.cmd" that Admin -> Run on another PC downloads. It removes the scheduled task and, if you say so,
# the saved sync token. It deletes no files: Node.js, Chrome, the ClubExpress sign-in (shared with the Car Show and
# Vette Fest syncs) and the exported reports all stay.
$ErrorActionPreference = "Stop"
$TaskName = "membership-sync-members"

try {
  Write-Host "ETCC Membership Manager - remove from this PC ($env:COMPUTERNAME)"
  Write-Host ""
  if ((Read-Host "Stop the member sync and the scheduled emails on THIS PC? (y/N)") -ne "y") {
    Write-Host "Nothing was changed."
    return
  }
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed the scheduled task '$TaskName'." -ForegroundColor Green
  } else {
    Write-Host "There is no scheduled task '$TaskName' on this PC."
  }
  if (Test-Path "HKCU:SoftwareClassesetccwaiver") { Remove-Item "HKCU:SoftwareClassesetccwaiver" -Recurse -Force; Write-Host "Removed the waiver PDF link handler." }
  if ([Environment]::GetEnvironmentVariable("MEMBERSHIP_SYNC_TOKEN", "User")) {
    if ((Read-Host "Also delete the sync token saved on this PC? (y/N)") -eq "y") {
      [Environment]::SetEnvironmentVariable("MEMBERSHIP_SYNC_TOKEN", $null, "User")
      Write-Host "Deleted the saved sync token."
    }
  }
  Write-Host ""
  Write-Host "No files were deleted. Exported reports hold member data: delete them by hand if this PC is leaving the club."
} catch {
  Write-Host ""
  Write-Host ("REMOVE STOPPED: " + $_.Exception.Message) -ForegroundColor Red
}
