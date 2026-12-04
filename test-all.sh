#!/usr/bin/env bash
# Runs every test in the project. Needs: Docker (Postgres) and the .NET 8 SDK.
set -euo pipefail
export PATH="$HOME/.dotnet:$PATH" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
root="$(cd "$(dirname "$0")" && pwd)"

echo "== backend (needs Postgres) =="
cd "$root/backend"
npm run db:up >/dev/null
npm run migrate
npm run typecheck
npm test

echo "== connector =="
cd "$root/connector"
dotnet build Orvia.sln -warnaserror --nologo -v q
dotnet test Orvia.Connector.Tests --nologo
dotnet build Orvia.Connector -c Release --nologo -v q
echo "== end to end: real backend + real connector (send PDF, approve delete, download notice) =="
(cd "$root/backend" && npx tsx scripts/e2e.ts)
echo "== phone app (typecheck + logic tests; screens are not run without a phone) =="
cd "$root/app"
[ -d node_modules ] || npm ci --silent
npm run typecheck
npm test

echo "== Windows scripts (they must parse; hash/URL helpers tested; the installer itself needs Windows) =="
"$root/deploy/windows/tests/run.sh"

echo "== all tests passed =="
