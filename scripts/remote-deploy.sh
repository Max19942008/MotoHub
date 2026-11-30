#!/bin/bash
# Runs ON THE VPS, streamed over SSH by .github/workflows/deploy.yml.
# Inputs (env): APP_DIR, IMAGE, GHCR_USER, GHCR_TOKEN, SHA
#
# 1. Sync docker-compose.prod.yml / Caddyfile with master (if APP_DIR is a git clone).
# 2. Pull the image GitHub Actions built and tag it motohub:latest, the name
#    docker-compose.prod.yml already uses, so a manual `docker compose up -d`
#    later still runs the deployed version.
# 3. Restart only the api container (Caddy, .env and uploads are untouched).
# 4. Health check; on failure the previous image (motohub:previous) is restored.
set -euo pipefail

COMPOSE="docker compose -f docker-compose.prod.yml"
cd "$APP_DIR"

echo "==> Deploying $IMAGE ($SHA) in $APP_DIR"

if [ -d .git ]; then
  # Fast-forward only: never throw away changes someone made on the server.
  git fetch --quiet origin master
  if ! git merge --ff-only --quiet origin/master; then
    echo "!! Local changes on the VPS block a fast-forward to master; fix them by hand."
    git status --short
    exit 1
  fi
fi

echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT

docker pull --quiet "$IMAGE"

# Keep the running version as motohub:previous for rollback.
HAS_PREVIOUS=false
if docker image inspect motohub:latest >/dev/null 2>&1; then
  docker tag motohub:latest motohub:previous
  HAS_PREVIOUS=true
fi
docker tag "$IMAGE" motohub:latest

$COMPOSE up -d --no-build --no-deps api

echo "==> Health check"
healthy=false
for i in $(seq 1 30); do
  if docker exec motohub-api node -e "fetch('http://127.0.0.1:3007/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    healthy=true
    break
  fi
  sleep 2
done

if [ "$healthy" != true ]; then
  echo "!! API did not become healthy. Last logs:"
  docker logs --tail 60 motohub-api || true
  if [ "$HAS_PREVIOUS" = true ]; then
    echo "==> Rolling back to motohub:previous"
    docker tag motohub:previous motohub:latest
    $COMPOSE up -d --no-build --no-deps api
  fi
  exit 1
fi

# The batch container (if someone started it) runs the same image.
if [ -n "$(docker ps -q -f name=^motohub-batch$)" ]; then
  $COMPOSE --profile batch up -d --no-build --no-deps batch
fi

# Stop old images from filling the disk; images in use or tagged latest/previous stay.
docker image prune -f >/dev/null || true
docker images "ghcr.io/*/motohub" --format '{{.Repository}}:{{.Tag}}' 2>/dev/null \
  | grep -v -e ":latest$" -e ":${IMAGE##*:}$" | xargs -r docker rmi >/dev/null 2>&1 || true

echo "==> Deployed $IMAGE"
