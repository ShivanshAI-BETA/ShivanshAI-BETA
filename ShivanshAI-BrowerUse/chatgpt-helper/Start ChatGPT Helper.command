#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "Install Node.js LTS from the page opening now."
  echo "Then double-click this launcher again."
  open "https://nodejs.org/en/download"
  read -r -p "Press Enter to close."
  exit 1
fi
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
  echo "Please update Node.js to version 20 or newer."
  open "https://nodejs.org/en/download"
  read -r -p "Press Enter to close."
  exit 1
fi
echo "Return to ShivanshAI and click Continue with ChatGPT."
echo "Keep this window open while using your ChatGPT plan."
node server.mjs
read -r -p "Helper stopped. Press Enter to close."
