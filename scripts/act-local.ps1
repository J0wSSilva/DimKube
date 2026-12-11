<#
  Pre-validation of the Linux jobs of Checks and Security with nektos/act.

  act is a command-line tool, not a GitHub runner: it receives no job from GitHub. Its result is NOT the
  GitHub CI result and never replaces the green Checks and Security of the exact SHA integrated into main.

  The job runs on a clean clone of the committed HEAD (not on the working folder), because:
    - the exact committed state is what the gate is about;
    - the repository config uses extensions.worktreeConfig, which act's git library rejects;
    - `npm ci` and the Rust build never touch the node_modules/target of the working folder.

  Usage:   pwsh scripts/act-local.ps1 -Job frontend|desktop|security [-KeepClone]
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet('frontend', 'desktop', 'security')][string]$Job,
  [switch]$KeepClone
)

$ErrorActionPreference = 'Stop'
$repo = (git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
$sha = (git -C $repo rev-parse HEAD).Trim()
$short = $sha.Substring(0, 7)

if (-not (Get-Command act -ErrorAction SilentlyContinue)) {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')
}
if (-not (Get-Command act -ErrorAction SilentlyContinue)) { throw 'act not found (winget install nektos.act).' }
docker info --format '{{.ServerVersion}}' *> $null
if ($LASTEXITCODE -ne 0) { throw 'Docker daemon is not answering (start Rancher Desktop).' }

# Local image = catthehacker act image + rustup (the GitHub runner has it). Rebuilt when the pinned channel changes.
$channel = ((Get-Content (Join-Path $repo "rust-toolchain.toml")) | Select-String '^channel\s*=\s*"(.+)"').Matches[0].Groups[1].Value
$image = "dimkube-act-ubuntu:24.04"
$have = docker image inspect $image --format '{{ index .Config.Labels "dimkube.rust-channel" }}' 2>$null
if ($have -ne $channel) {
  Write-Host "Building $image with Rust $channel"
  docker build --pull=false --build-arg "RUST_CHANNEL=$channel" -t $image (Join-Path $repo "scripts/act")
  if ($LASTEXITCODE -ne 0) { throw "image build failed" }
}

if (git -C $repo status --porcelain) {
  Write-Warning 'Working folder has uncommitted changes: act runs the committed HEAD only.'
}

$work = Join-Path ([IO.Path]::GetTempPath()) "dimkube-act-$short-$Job"
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
git clone --quiet --no-hardlinks $repo $work
git -C $work remote set-url origin (git -C $repo remote get-url origin)
Copy-Item (Join-Path $repo '.actrc') $work

$artifacts = Join-Path ([IO.Path]::GetTempPath()) "dimkube-act-artifacts-$short"
$args = @('--trust-project-actrc', '-j', $Job, '--rm', '--artifact-server-path', $artifacts)
if ($Job -ne 'security') { $args += @('--matrix', 'os:ubuntu-24.04') }

Write-Host "act $($args -join ' ')  (HEAD $sha)"
Push-Location $work
$log = Join-Path ([IO.Path]::GetTempPath()) "dimkube-act-$short-$Job.log"
try { & act @args 2>&1 | Tee-Object -FilePath $log; $code = $LASTEXITCODE } finally { Pop-Location }
Write-Host "--- Step summary (log: $log)"
Select-String -Path $log -Pattern '(Success|Failure) - (Main|Pre|Post) ' | ForEach-Object { $_.Line -replace '^\[[^\]]*\]\s+', '' }
if (-not $KeepClone) { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue }
Write-Host "act exit code: $code (local pre-validation only; not the GitHub CI result)"
exit $code
