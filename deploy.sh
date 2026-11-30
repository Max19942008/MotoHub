#!/bin/bash
# MANUAL fallback deploy, run on the VPS from the repo folder.
# Normal deploys are automatic: every push to master runs
# .github/workflows/deploy.yml (see DEPLOY.md).
#
# This builds the image on the VPS itself, which is slow and needs ~3 GB RAM.
set -euo pipefail

git fetch origin master
git checkout master
git merge --ff-only origin/master

docker compose -f docker-compose.prod.yml up -d --build api
docker compose -f docker-compose.prod.yml ps
