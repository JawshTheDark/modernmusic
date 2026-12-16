# Builds the Linux packages (AppImage, .deb and Arch .pacman) from Windows, inside a Linux
# container. Needs Docker Desktop running. The packages land in dist\ next to the Windows
# installers.
#
#   powershell -File build\build-linux.ps1
#
# The first run downloads a Node image and the Linux copies of the dependencies; those are
# kept in Docker volumes (modern-music-*) so later runs are quick. On a Linux machine none of
# this is needed: `npm ci && npm run dist:linux` does the same thing directly.

$ErrorActionPreference = 'Stop'
# A stray quote anywhere in PATH hides every later folder from Docker (it then fails with
# "docker-credential-desktop: executable file not found"), so drop quotes for this run.
$env:PATH = $env:PATH.Replace('"', '')
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null

# The project is copied into the container rather than built in place: the Windows node_modules
# hold Windows binaries, and files seen through the mount all look executable.
$steps = @(
  'mkdir -p /work'
  'find /work -mindepth 1 -maxdepth 1 -not -name node_modules -exec rm -rf {} +'
  'tar -C /src --exclude=./node_modules --exclude=./dist --exclude=./out --exclude=./.git -cf - . | tar -C /work --no-same-owner -xf -'
  'find /work -path /work/node_modules -prune -o -type f -exec chmod 644 {} +'
  'find /work -path /work/node_modules -prune -o -type d -exec chmod 755 {} +'
  'cd /work'
  # bsdtar is what assembles the Arch package
  '(command -v bsdtar > /dev/null || (apt-get update -qq && apt-get install -y -qq libarchive-tools > /dev/null))'
  'npm ci --no-audit --no-fund'
  'npm run build'
  'npx electron-builder --linux --publish never'
  'cp dist/*.AppImage dist/*.deb dist/*.pacman dist/latest-linux.yml /out/'
) -join ' && '

docker run --rm `
  -e ELECTRON_SKIP_BINARY_DOWNLOAD=1 `
  -v "${root}:/src:ro" `
  -v "${dist}:/out" `
  -v modern-music-node-modules:/work/node_modules `
  -v modern-music-cache:/root/.cache `
  -v modern-music-npm:/root/.npm `
  node:24-bookworm bash -c $steps

if ($LASTEXITCODE -ne 0) { throw "The Linux build failed (exit code $LASTEXITCODE)." }
Get-ChildItem $dist -File | Where-Object { $_.Extension -in '.AppImage', '.deb', '.pacman' } | Select-Object Name, Length, LastWriteTime
