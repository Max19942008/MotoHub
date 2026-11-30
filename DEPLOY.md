# Deploy

Every push to `master` deploys the API automatically
(`.github/workflows/deploy.yml`):

1. **check**: `npm ci`, typecheck, `nest build`. This also runs on every pull request to `master`.
2. **image**: builds the Docker image on GitHub and pushes it to
   `ghcr.io/<owner>/motohub:<commit>` and `:latest`.
3. **deploy**: connects to the VPS over SSH and runs `scripts/remote-deploy.sh`. The script:
   - fast-forwards the server checkout to `master`, so Caddyfile and compose changes arrive too;
   - pulls the new image and tags it `motohub:latest`;
   - restarts only the `api` container;
   - health-checks `GET /`;
   - if the health check fails, retags `motohub:previous` and restarts the old version.

Caddy, `.env` and `uploads/` on the server are never touched.

## One-time setup

### On the VPS

1. The app folder (the one with `docker-compose.prod.yml` and `.env`) should be a
   git clone of this repo. It must have no local edits, because the deploy only fast-forwards.
2. Create an SSH key just for deploys, and allow it for the user that runs docker:
   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/github_deploy -N "" -C "github-actions-deploy"
   cat ~/.ssh/github_deploy.pub >> ~/.ssh/authorized_keys
   cat ~/.ssh/github_deploy      # copy this private key into the VPS_SSH_KEY secret
   ```
   That user must be able to run `docker` without sudo (`sudo usermod -aG docker $USER`).

### On GitHub

Go to the repo's **Settings → Secrets and variables → Actions → New repository secret**
and add these:

| Secret | Example |
|---|---|
| `VPS_HOST` | `13.125.xx.xx` |
| `VPS_USER` | `ubuntu` |
| `VPS_SSH_KEY` | the private key printed above, including the BEGIN/END lines |
| `VPS_APP_DIR` | `/home/ubuntu/MotoHub` |
| `VPS_PORT` | optional, default `22` |

The image is pushed with the workflow's own `GITHUB_TOKEN`, so no registry
password is needed.

The workflow uses a GitHub environment called `production`. In
**Settings → Environments → production** you can add required reviewers if a
deploy should wait for approval.

## Manual deploy / rollback

- Re-run a deploy from the **Actions** tab with **Run workflow**.
- On the VPS, return to the version before the last deploy:
  ```bash
  docker tag motohub:previous motohub:latest
  docker compose -f docker-compose.prod.yml up -d --no-build --no-deps api
  ```
- If GitHub is down, build on the server instead with `./deploy.sh`.
