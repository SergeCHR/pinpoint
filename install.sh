#!/bin/sh
# Installs the pinpoint CLI on macOS or Linux, then runs `pinpoint setup`:
#   curl -fsSL https://raw.githubusercontent.com/SergeCHR/pinpoint/main/install.sh | sh
# Arguments after `sh -s --` go to setup, e.g. `| sh -s -- --yes`.
#
# PINPOINT_VERSION      a release to install, e.g. 0.1.0 (default: the latest)
# PINPOINT_BASE_URL     where to download the binaries and SHA256SUMS from, instead of the GitHub release
# PINPOINT_INSTALL_DIR  where to put `pinpoint` (default: ~/.local/bin)
# PINPOINT_SKIP_SETUP   set to 1 to only install the binary
set -eu

REPO="SergeCHR/pinpoint" # maintainer: the GitHub owner/repo that publishes the releases

fail() {
  printf 'pinpoint install: %s\n' "$*" >&2
  exit 1
}

version="${PINPOINT_VERSION:-latest}"
base="${PINPOINT_BASE_URL:-}"
if [ -z "$base" ]; then
  if [ "$version" = latest ]; then
    base="https://github.com/$REPO/releases/latest/download"
  else
    base="https://github.com/$REPO/releases/download/v${version#v}"
  fi
fi
dir="${PINPOINT_INSTALL_DIR:-$HOME/.local/bin}"

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  MINGW* | MSYS* | CYGWIN*) fail "on Windows, use install.ps1 from PowerShell instead" ;;
  *) fail "unsupported operating system: $(uname -s) (pinpoint has builds for Linux, macOS and Windows)" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "unsupported architecture: $(uname -m) (pinpoint has builds for x64 and arm64)" ;;
esac
# An x64 shell under Rosetta on Apple Silicon: the native build is the better fit.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi
asset="pinpoint-$os-$arch"

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$2" "$1"
  else
    fail "need curl or wget to download pinpoint"
  fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{ print $1 }'
  else
    fail "need sha256sum or shasum to verify the download"
  fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

printf 'Downloading %s (%s)…\n' "$asset" "$version"
download "$base/$asset" "$tmp/$asset" || fail "could not download $base/$asset"
download "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "could not download $base/SHA256SUMS"
expected="$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$expected" ] || fail "SHA256SUMS has no entry for $asset"
actual="$(sha256 "$tmp/$asset")"
[ "$actual" = "$expected" ] || fail "checksum mismatch for $asset: expected $expected, got $actual. Nothing was installed."

mkdir -p "$dir"
chmod +x "$tmp/$asset"
# mv, not cp: a running daemon keeps the old file, and macOS never sees a signed binary change in place.
mv -f "$tmp/$asset" "$dir/pinpoint"
printf 'Installed %s\n' "$dir/pinpoint"
pinpoint="$dir/pinpoint"

# A daemon started at login still runs the old binary; reinstalling restarts it on the new one.
if "$pinpoint" service status 2>/dev/null | grep -q '^Installed'; then
  "$pinpoint" service install || true
fi

case ":$PATH:" in
  *":$dir:"*) ;;
  *)
    printf '\n%s is not on your PATH. Add it with:\n' "$dir"
    # shellcheck disable=SC2016 # $PATH is meant literally, for the user to paste
    case "$(basename "${SHELL:-sh}")" in
      fish) printf '  fish_add_path %s\n' "$dir" ;;
      zsh) printf '  echo '\''export PATH="%s:$PATH"'\'' >> ~/.zshrc\n' "$dir" ;;
      bash) printf '  echo '\''export PATH="%s:$PATH"'\'' >> ~/.bashrc\n' "$dir" ;;
      *) printf '  export PATH="%s:$PATH"   (in your shell profile)\n' "$dir" ;;
    esac
    ;;
esac

[ "${PINPOINT_SKIP_SETUP:-}" = 1 ] && exit 0
printf '\n'
# Piped into sh, stdin is this script; setup asks its questions on the terminal instead.
if (: </dev/tty) 2>/dev/null; then
  "$pinpoint" setup "$@" </dev/tty
else
  "$pinpoint" setup "$@"
fi
