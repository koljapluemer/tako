# Deploy the browser application

The production image is static. It contains the Vite build and `web-ifc` WASM,
served by nginx behind Caddy. It contains no model files, Python runtime, IFC
editing service, or application database.

## On the shared host

Use this when the host already runs a Caddy container that owns ports 80 and
443. Fill in the deployment target in the repository `.env` (see `.env.example`;
all of tako's secrets and settings live in that one file, at mode 600), and run
`just deploy` to publish committed `HEAD`. Tako publishes no ports. `deploy/deploy.sh` builds
the image locally, loads it on the host, starts `deploy/compose.yaml` in `~/tako`
on Caddy's network, and on first run adds a site block to the shared Caddyfile
and reloads Caddy gracefully. Uncommitted changes are not deployed.

### Password and API keys

The static page is public, but everything that costs money sits behind one shared
password. The `api` container (`api/server.mjs`) handles all of `/api/`:

- `POST /api/login` checks `TAKO_PASSWORD` and sets an `HttpOnly`, `Secure`,
  `SameSite=Strict` cookie that lasts 180 days, so each headset logs in once.
  The cookie is signed with the password: changing the password logs everyone
  out. After 10 wrong passwords from one address in an hour, logins from it are
  refused for the rest of that hour.
- Without a valid cookie, every other `/api/` route answers 401.
- The OpenAI agent's calls go to `/api/openai/v1/responses`, which the service
  forwards with `OPENAI_API_KEY` and nothing else from the browser. No other OpenAI
  endpoint is reachable.
- Voice goes to `/api/transcribe`, forwarded with `ELEVENLABS_API_KEY`. Clips are
  capped at 2 MiB, and usage at 60 requests per address per hour and 500 per day
  (`STT_MAX_PER_ADDRESS_PER_HOUR`, `STT_MAX_PER_DAY`, in memory, reset on restart).

Put `TAKO_PASSWORD`, `OPENAI_API_KEY` and `ELEVENLABS_API_KEY` in `.env`. `just
deploy` sends each over SSH stdin to a mode-600 file in `~/tako` on the host
(`tako_password`, `openai_api_key`, `elevenlabs_api_key`), and the container reads
them as Docker secrets, so they are not in git, the image, or `docker inspect`. To
rotate one, change `.env` and deploy again.

Anyone with the password can spend on both keys, so keep spending limits on them
in the OpenAI and ElevenLabs dashboards.

To roll back, set `TAKO_TAG` in `~/tako/.env` on the host to an earlier commit's
short hash and run `docker compose up -d` there. Earlier images stay on the host
until removed.

## On a dedicated host

Set `TAKO_DOMAIN` in `.env`, write the password and keys to `./tako_password`,
`./openai_api_key` and `./elevenlabs_api_key` with mode 600, set `TAKO_UID` in
`.env` to the files' owner's uid, then run:

```sh
docker compose up -d --build
docker compose ps
```

Caddy terminates HTTPS, which WebXR and browser storage require. Each visitor
imports IFC files into that browser's OPFS and downloads IFC backups from the
start page.
Removing a container does not affect browser projects; clearing browser site
data does.

The desktop MCP bridge is not deployed. Claude Code starts it from `.mcp.json`,
and it accepts only a local browser origin. Remote or headset agent access needs
a future authenticated rendezvous/API adapter.

Before changing scheme, hostname, or port, export every project: browser storage
is isolated by origin. Roll back by checking out the previous revision and
rebuilding the image.
