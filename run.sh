#!/bin/sh
# Start Tern. Uses Node.js 18+ if installed, otherwise the executable built for this system.
# Any options are passed on, e.g. ./run.sh --port 8000 --no-open
cd "$(dirname "$0")" || exit 1

if command -v node >/dev/null 2>&1 && node -e 'process.exit(+process.versions.node.split(".")[0] < 18)'; then
  exec node tern.js "$@"
fi

case "$(uname -s)-$(uname -m)" in
  Darwin-*)                    bin=dist/tern-macos-universal/tern ;;
  Linux-x86_64)                bin=dist/tern-linux-x64/tern ;;
  Linux-aarch64|Linux-arm64)   bin=dist/tern-linux-arm64/tern ;;
  MINGW*|MSYS*|CYGWIN*)        bin=dist/tern-windows-x64/tern.exe ;;
  *)                           bin= ;;
esac

if [ -n "$bin" ] && [ -x "$bin" ]; then
  exec "./$bin" "$@"
fi

echo "Tern needs Node.js 18 or newer (https://nodejs.org), or a built executable in dist/." >&2
exit 1
