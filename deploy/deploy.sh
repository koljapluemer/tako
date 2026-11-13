#!/usr/bin/env bash
# Deploy the committed HEAD next to other apps behind an existing Caddy container.
# Safe to re-run. Target settings, the site password and the API keys live in the repository .env (see .env.example).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

host=${TAKO_DEPLOY_HOST:?set TAKO_DEPLOY_HOST in .env}
domain=${TAKO_DOMAIN:?set TAKO_DOMAIN in .env}
proxy_network=${PROXY_NETWORK:?set PROXY_NETWORK in .env}
caddy_container=${CADDY_CONTAINER:?set CADDY_CONTAINER in .env}
caddyfile=${CADDYFILE:?set CADDYFILE in .env}
password=${TAKO_PASSWORD:?set TAKO_PASSWORD in .env}
openai_key=${OPENAI_API_KEY:?set OPENAI_API_KEY in .env}
elevenlabs_key=${ELEVENLABS_API_KEY:?set ELEVENLABS_API_KEY in .env}
remote_dir=${TAKO_REMOTE_DIR:-tako}

tag=$(git rev-parse --short HEAD)

echo "==> building tako-viewer:$tag from committed HEAD"
git archive --format=tar HEAD | docker build -t "tako-viewer:$tag" -
git archive --format=tar HEAD | docker build --target api -t "tako-api:$tag" -

echo "==> loading image on $host"
docker save "tako-viewer:$tag" "tako-api:$tag" | gzip | ssh "$host" docker load

echo "==> starting viewer"
ssh "$host" "mkdir -p '$remote_dir'"
scp -q deploy/compose.yaml "$host:$remote_dir/compose.yaml"
# Over stdin, so secrets never appear in a process list or on a command line.
send_secret() {
  printf '%s' "$2" | ssh "$host" "umask 077 && cat > '$remote_dir/$1' && chmod 600 '$remote_dir/$1'"
}
send_secret tako_password "$password"
send_secret openai_api_key "$openai_key"
send_secret elevenlabs_api_key "$elevenlabs_key"
ssh "$host" "cd '$remote_dir' && umask 077 &&
  printf 'TAKO_TAG=%s\nPROXY_NETWORK=%s\nTAKO_UID=%s\n' '$tag' '$proxy_network' \"\$(id -u)\" > .env &&
  docker compose up -d --wait --wait-timeout 90"

echo "==> ensuring Caddy routes $domain"
# The Caddyfile is a single-file bind mount: write in place (never mv or sed -i),
# otherwise the container keeps seeing the old inode.
ssh "$host" bash -s -- "$domain" "$caddy_container" "$caddyfile" <<'REMOTE'
set -euo pipefail
domain=$1 container=$2 file=$3
if ! grep -qF "$domain {" "$file"; then
  backup="$file.before-tako"
  cp -p "$file" "$backup"
  printf '\n%s {\n  encode zstd gzip\n  reverse_proxy tako-viewer:80\n}\n' "$domain" >> "$file"
  if ! docker exec "$container" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
    cat "$backup" > "$file"
    echo "Caddy rejected the new config; restored the previous file" >&2
    exit 1
  fi
  docker exec "$container" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
fi
REMOTE

echo "==> smoke test https://$domain/"
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null "https://$domain/"; then
    echo "deployed $tag to https://$domain/"
    exit 0
  fi
  sleep 2
done
echo "https://$domain/ did not become healthy" >&2
exit 1
