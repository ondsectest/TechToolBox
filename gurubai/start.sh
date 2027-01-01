#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js is not installed."
  echo "Install it on macOS with Homebrew:  brew install node"
  echo "Or download from:                   https://nodejs.org/"
  echo ""
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo ""
  echo "Node.js 18 or newer is required (found $(node -v))."
  echo "Upgrade with:  brew upgrade node   or   https://nodejs.org/"
  echo ""
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install
fi

PORT="${PORT:-4747}"
URL="http://127.0.0.1:${PORT}"

# Open browser after server starts (macOS 'open', Linux 'xdg-open')
(
  sleep 1.2
  if command -v open >/dev/null 2>&1; then
    open "$URL"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  fi
) &

echo "Starting GuruBai on $URL ..."
exec node server.js
