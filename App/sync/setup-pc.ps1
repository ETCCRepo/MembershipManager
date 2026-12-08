# Sets up this Windows PC to run the member sync and the Dashboard / Membership emails. Not run from here:
# build.js packs it, with the files it installs, into the one-file "Setup-ETCC-PC.cmd" that Admin -> Run on another PC
# downloads. It installs Node.js and Google Chrome if missing, copies the sync files, stores the sync token (typed
# hidden), has an officer sign into ClubExpress, and registers the scheduled task. Safe to run again (that updates it).
# No password, token or member data is inside the setup file.
$ErrorActionPreference = "Stop"

$Root = Join-Path $env:LOCALAPPDATA "ETCC\MembershipManager"
$App = Join-Path $Root "App"

function Write-Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }

function Update-SessionPath {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}

function Install-WithWinget($id, $name) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw "$name is missing and Windows' installer tool (winget) is not available. Install $name by hand, then run this setup again."
  }
  Write-Host "Installing $name (Windows may ask you to allow it, or to accept the terms)..."
  & winget install --id $id --exact --source winget
  if ($LASTEXITCODE -ne 0) { throw "$name did not install. Install it by hand, then run this setup again." }
  Update-SessionPath
}

function Test-Chrome {
  foreach ($hive in "HKLM:", "HKCU:") {
    $key = Get-ItemProperty "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" -ErrorAction SilentlyContinue
    if ($key -and (Test-Path $key.'(default)')) { return $true }
  }
  return $false
}

function Invoke-Script($name) {
  # Start-Process keeps the script's own prompts and messages on screen; only the exit code is returned.
  $file = Join-Path $App "sync\$name"
  $p = Start-Process powershell -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$file`"" -NoNewWindow -Wait -PassThru
  return ($p.ExitCode -eq 0)
}

try {
  Write-Host "ETCC Membership Manager - set up this PC (files from version $Version)"

  Write-Step "1 of 6: Node.js and Google Chrome"
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Install-WithWinget "OpenJS.NodeJS.LTS" "Node.js" }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js was installed but is not found yet. Restart the PC and run this setup again." }
  if (-not (Test-Chrome)) { Install-WithWinget "Google.Chrome" "Google Chrome" }
  Write-Host "Node.js and Chrome are ready."

  Write-Step "2 of 6: copying the sync files to $App"
  foreach ($path in $Files.Keys) {
    $target = Join-Path $App $path
    New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
    [IO.File]::WriteAllBytes($target, [Convert]::FromBase64String($Files[$path]))
  }
  # Where the exported reports are kept on this PC (they hold member data). A folder already chosen is left alone.
  foreach ($pair in @(@("MEMBERSHIP_EXPORTS_DIR", "exports\Additional Member Data Report"), @("MEMBERSHIP_NLI_DIR", "exports\Members Not Logged In"), @("MEMBERSHIP_WAIVERS_DIR", "exports\Insurance Waivers"))) {
    if (-not [Environment]::GetEnvironmentVariable($pair[0], "User")) {
      $dir = Join-Path $Root $pair[1]
      New-Item -ItemType Directory -Force $dir | Out-Null
      [Environment]::SetEnvironmentVariable($pair[0], $dir, "User")
      Set-Item "Env:\$($pair[0])" $dir
    }
  }

  Write-Step "3 of 6: installing the browser driver (playwright-core)"
  Push-Location $App
  try { & npm.cmd ci --omit=dev --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw "npm could not install the packages. Check the internet connection and run this setup again." } }
  finally { Pop-Location }

  Write-Step "4 of 6: sync token"
  Write-Host "Website: Admin -> Daily sync -> Create (or Replace) sync token. Replacing it also switches off the old PC."
  $have = [Environment]::GetEnvironmentVariable("MEMBERSHIP_SYNC_TOKEN", "User")
  if (-not $have -or (Read-Host "A token is already saved on this PC. Replace it? (y/N)") -eq "y") {
    while (-not (Invoke-Script "set-token.ps1")) {
      if ((Read-Host "Try again? (Y/n)") -eq "n") { throw "No sync token was saved." }
    }
  }
  $env:MEMBERSHIP_SYNC_TOKEN = [Environment]::GetEnvironmentVariable("MEMBERSHIP_SYNC_TOKEN", "User")

  Write-Step "5 of 6: sign into ClubExpress"
  Write-Host "In the window that opens, sign in with 'Remember Me' ticked, wait for CONFIRMED here, then close that window."
  & node (Join-Path $App "sync\clubexpress-login.js")
  if ($LASTEXITCODE -ne 0) { throw "The ClubExpress sign-in was not saved. Run this setup again." }

  Write-Step "6 of 6: scheduled task"
  if (-not (Invoke-Script "install-scheduled-task.ps1")) { throw "The scheduled task could not be registered (see the message above)." }
  Start-ScheduledTask -TaskName "membership-sync-members"
  Invoke-Script "register-waiver-link.ps1" | Out-Null # waiver PDF links in the website open here

  Write-Host ""
  Write-Host "Done. This PC now runs the sync and the emails. Keep it on, awake and signed in as $env:USERNAME." -ForegroundColor Green
  # Insurance waiver job: Python 3 (+ PyMuPDF, Pillow and OpenCV for redacting forms) and the membership mailbox's Gmail app password.
  $py = Get-Command python -ErrorAction SilentlyContinue
  if ($py) {
    Write-Host "Insurance waivers: installing the Python parts (PyMuPDF, Pillow, OpenCV)..."
    & python -m pip install --quiet --disable-pip-version-check pymupdf pillow opencv-python-headless
    if ($LASTEXITCODE -ne 0) { Write-Host "  (pip could not install them; run: python -m pip install pymupdf pillow opencv-python-headless)" -ForegroundColor Yellow }
  } else {
    Write-Host "Insurance waivers: Python 3 is NOT installed on this PC. Install it from python.org (tick 'Add python.exe to PATH'), then run: python -m pip install pymupdf pillow opencv-python-headless" -ForegroundColor Yellow
  }
  $pwFile = Join-Path $App "sync\gmail-membership-app-password.local"
  if (-not (Test-Path $pwFile)) {
    Write-Host "Insurance waivers: still needed - put the membership mailbox's Google app password (one line, nothing else) in:" -ForegroundColor Yellow
    Write-Host "  $pwFile"
  }
  Write-Host "Insurance waiver PDFs and email copies are kept on this PC (MEMBERSHIP_WAIVERS_DIR: $env:MEMBERSHIP_WAIVERS_DIR); nothing is uploaded to the website."
  Write-Host "Check it on the website: Admin -> Daily sync -> Sync now, then wait about 5 minutes."
} catch {
  Write-Host ""
  Write-Host ("SETUP STOPPED: " + $_.Exception.Message) -ForegroundColor Red
}
