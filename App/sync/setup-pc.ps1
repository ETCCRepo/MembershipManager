# Sets up this Windows PC to run the member sync and the Dashboard / Membership emails. Not run from here:
# build.js packs it, with the files it installs, into the one-file "Setup-ETCC-PC.cmd" that Admin -> Run on another PC
# downloads. It installs Node.js and Google Chrome if missing, copies the sync files, stores the sync token (typed
# hidden), has an officer sign into ClubExpress, and registers the scheduled task. Safe to run again (that updates it).
# No password, token or member data is inside the setup file.
$ErrorActionPreference = "Stop"

$Root = Join-Path $env:LOCALAPPDATA "ETCC\MembershipManager"
$App = Join-Path $Root "App"
$RepoUrl = "https://github.com/ETCCRepo/MembershipManager.git"
$HomeRepo = "Z:\Backup\websites\MembershipManager" # where the skills' text says the project is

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

# Writes the /ETCCMMCheckpoint and /ETCCMMEnd skills for this Windows user, pointed at this PC's copy of the project.
# A different skill already there is only replaced if you say so.
function Install-Skills($skillsRoot, $repo) {
  $utf8 = New-Object Text.UTF8Encoding($false)
  foreach ($name in $Skills.Keys) {
    $text = $utf8.GetString([Convert]::FromBase64String($Skills[$name])).Replace($HomeRepo, $repo)
    $target = Join-Path $skillsRoot "$name\SKILL.md"
    if ((Test-Path $target) -and ([IO.File]::ReadAllText($target) -ne $text)) {
      if ((Read-Host "The /$name skill on this PC is different. Replace it? (y/N)") -ne "y") { continue }
    }
    New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
    [IO.File]::WriteAllText($target, $text, $utf8)
    Write-Host "Installed the /$name skill."
  }
}

try {
  Write-Host "ETCC Membership Manager - set up this PC (files from version $Version)"

  Write-Step "1 of 6: Node.js and Google Chrome"
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Install-WithWinget "OpenJS.NodeJS.LTS" "Node.js" }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js was installed but is not found yet. Restart the PC and run this setup again." }
  if (-not (Test-Chrome)) { Install-WithWinget "Google.Chrome" "Google Chrome" }
  Write-Host "Node.js and Chrome are ready."

  Write-Host ""
  Write-Host "Optional: also set this PC up for making changes with Claude Code: a full copy of the project from GitHub"
  Write-Host "and the /ETCCMMCheckpoint and /ETCCMMEnd skills. The sync then runs from that copy."
  $dev = (Read-Host "Set that up too? (y/N)") -eq "y"
  if ($dev) {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Install-WithWinget "Git.Git" "Git" }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "Git was installed but is not found yet. Restart the PC and run this setup again." }
    $repo = $HomeRepo
    if (-not (Test-Path "Z:\Backup\websites")) { $repo = Join-Path $env:USERPROFILE "websites\MembershipManager" }
    $answer = Read-Host "Folder for the project (Enter = $repo)"
    if ($answer.Trim()) { $repo = $answer.Trim().Trim('"').TrimEnd("\") }
    if (Test-Path (Join-Path $repo ".git")) {
      Write-Host "The project is already in $repo; it is left as it is."
    } else {
      Write-Host "Copying the project from GitHub. Sign in with an account that can open ETCCRepo/MembershipManager if asked."
      & git clone $RepoUrl $repo
      if ($LASTEXITCODE -ne 0) { throw "The project could not be copied from GitHub." }
    }
    $App = Join-Path $repo "App"
    if (-not (Test-Path (Join-Path $App "sync\sync-members.js"))) { throw "$repo does not look like the Membership Manager project." }
    Install-Skills (Join-Path $env:USERPROFILE ".claude\skills") $repo
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
      if ((Read-Host "Install Claude Code now? Say n if the Claude desktop app is already on this PC (y/N)") -eq "y") { Install-WithWinget "Anthropic.ClaudeCode" "Claude Code" }
    }
  }

  Write-Step "2 of 6: sync files in $App"
  if (-not $dev) {
    foreach ($path in $Files.Keys) {
      $target = Join-Path $App $path
      New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
      [IO.File]::WriteAllBytes($target, [Convert]::FromBase64String($Files[$path]))
    }
  }
  # Where the exported reports are kept on this PC (they hold member data). A folder already chosen is left alone.
  foreach ($pair in @(@("MEMBERSHIP_EXPORTS_DIR", "exports\Additional Member Data Report"), @("MEMBERSHIP_NLI_DIR", "exports\Members Not Logged In"))) {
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

  Write-Host ""
  Write-Host "Done. This PC now runs the sync and the emails. Keep it on, awake and signed in as $env:USERNAME." -ForegroundColor Green
  Write-Host "Check it on the website: Admin -> Daily sync -> Sync now, then wait about 5 minutes."
  if ($dev) {
    Write-Host ""
    Write-Host "Before /ETCCMMCheckpoint can deploy from this PC, do these by hand:" -ForegroundColor Yellow
    Write-Host "  1. Copy deploy\.ftp-credentials and deploy\secrets.php from the old PC into $App\deploy (they hold passwords; never email them)."
    Write-Host "  2. Set your name for commits: git config --global user.name and git config --global user.email."
    Write-Host "  3. Sign into Claude, and open the project folder in it."
  }
} catch {
  Write-Host ""
  Write-Host ("SETUP STOPPED: " + $_.Exception.Message) -ForegroundColor Red
}
