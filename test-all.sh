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
dotnet build Palmdeck.sln -warnaserror --nologo -v q
dotnet test Palmdeck.Connector.Tests --nologo
dotnet build Palmdeck.Connector -c Release --nologo -v q
echo "== end to end: real backend + real connector (send PDF, approve delete, download notice) =="
(cd "$root/backend" && npx tsx scripts/e2e.ts)
echo "== phone app (typecheck + lint + logic tests; screens are not run without a phone) =="
cd "$root/app"
[ -d node_modules ] || npm ci --silent
npm run typecheck
npm run lint
npm test

echo "== Windows scripts (they must parse; hash/URL helpers tested; the installer itself needs Windows) =="
"$root/deploy/windows/tests/run.sh"

echo "== dependency audit (needs network; fails on HIGH/CRITICAL advisories in anything that ships) =="
(cd "$root/backend" && npm audit --omit=dev --audit-level=high)
# App: Expo's build-time fingerprint tool pins minimatch 10 (moderate advisory, accepted: see SECURITY.md). High or worse fails.
(cd "$root/app" && npm audit --omit=dev --audit-level=high)
vuln="$(cd "$root/connector" && dotnet list Palmdeck.sln package --vulnerable --include-transitive 2>&1)"
if grep -q "has the following vulnerable" <<<"$vuln"; then echo "$vuln"; echo "vulnerable NuGet packages"; exit 1; fi
echo "no vulnerable NuGet packages"

echo "== all tests passed =="
