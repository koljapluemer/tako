# tako: browser-owned IFC editor + stateless TypeScript MCP bridge

set shell := ["bash", "-euo", "pipefail", "-c"]

port := env_var_or_default("TAKO_PORT", "5173")

# List recipes
default:
    @just --list

# Everything: install if needed, start the viewer in the background, open Claude in the foreground
up: setup
    #!/usr/bin/env bash
    set -euo pipefail
    (cd viewer && exec ./node_modules/.bin/vite --port {{port}} --strictPort > ../work/viewer.log 2>&1) &
    viewer_pid=$!
    trap 'kill $viewer_pid 2>/dev/null || true' EXIT
    for _ in $(seq 1 40); do curl -sf -o /dev/null localhost:{{port}}/ && break; sleep 0.25; done
    echo "viewer: http://localhost:{{port}}  (log: work/viewer.log)"
    command -v xdg-open >/dev/null && xdg-open "http://localhost:{{port}}" >/dev/null 2>&1 || true
    claude

# Install browser and bridge dependencies
setup:
    @[ -d viewer/node_modules ] || (cd viewer && npm ci)
    @[ -d bridge/node_modules ] || (cd bridge && npm ci)
    @cd bridge && npm run build --silent

# Viewer dev server (foreground); it also runs the in-page agent's key proxy and the speech service
viewer: setup
    cd viewer && npx vite --port {{port}} --strictPort

# Viewer over HTTPS on the LAN, for opening in a headset (WebXR needs a secure context)
vr: setup
    cd viewer && TAKO_HTTPS=1 npx vite --host --port {{port}} --strictPort

# Claude Code with the tako-ifc MCP server (start `just viewer` separately)
chat: setup
    claude

# Claude CLI as an agent: pick Claude under Agent on the wrist panel (needs `just vr`, and a USB or wireless adb link to the Quest)
vr-agent: setup
    adb reverse tcp:{{port}} tcp:{{port}}
    adb reverse tcp:47832 tcp:47832
    adb reverse tcp:47833 tcp:47833
    node bridge/dist/vr-agent.js

# Agent traces from real use: `just trace-report` for the newest session, `just trace-report all [days]` for everything aggregated
trace-report *args: setup
    node bridge/dist/trace-report.js {{args}}

# Build the gitignored test corpus in viewer/.corpus for the navigation tests: synthetic edge cases plus openly licensed real models
corpus: setup
    #!/usr/bin/env bash
    set -euo pipefail
    node viewer/scripts/generate-corpus.mjs
    dir=viewer/.corpus/real
    mkdir -p "$dir"
    bsi="https://raw.githubusercontent.com/buildingSMART/Sample-Test-Files/main"
    fetch() { [ -s "$dir/$1" ] || { echo "downloading $1"; curl -sfL "$2" -o "$dir/$1"; }; }
    fetch bsi-arch-ifc2x3.ifc "$bsi/IFC%202.3.0.1%20(IFC%202x3%20TC1)/Simple-Scene/Building-Architecture.ifc"
    fetch bsi-arch-ifc4x3.ifc "$bsi/IFC%204.3.2.0%20(IFC%204.3%20ADD2)/Simple-Scene/Building-Architecture.ifc"
    fetch s-office-archi.ifc "https://raw.githubusercontent.com/ThatOpen/engine_web-ifc/main/tests/ifcfiles/public/S_Office_Integrated%20Design%20Archi.ifc"

# Screenshots of the VR features from an emulated Quest into doc/screenshots: `just shots`, `just shots wrist-panel station`, or `just shots --spots` (see doc/screenshots.md)
shots *args: setup
    cd viewer && npx playwright install chromium >/dev/null
    cd viewer && node shots/run.mjs {{args}}

# Typecheck and build the browser plus the stateless MCP bridge
check: setup
    cd viewer && npm run build
    cd viewer && npm test
    cd bridge && npm run check
    @echo ok

# Production build of the viewer
build: setup
    cd viewer && npm run build

# Deploy committed HEAD to the shared host (see doc/deployment.md)
deploy:
    bash deploy/deploy.sh
