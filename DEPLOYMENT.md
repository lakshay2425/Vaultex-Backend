# Vaultex CI/CD: GitHub Actions → registry → Coolify

**Status:** Proposed deployment design / documentation only (reviewed 25 December 2026). This file does not install a workflow, configure Coolify, publish an image or deploy the application. The installed Coolify version and server configuration have not been inspected. Test the instructions in an isolated staging environment before enabling production releases.

## 1. Goal and release flow

GitHub Actions owns validation and image creation; Coolify owns pulling that image, starting its container and managing routing. The deployment server should not have to clone the source repository or compile the application for each release.

```mermaid
flowchart TD
    A[PR merged into protected main] --> B[Install locked dependencies]
    B --> C[Lint]
    C --> D[Run tests if available]
    D --> E[Application build or JS syntax check]
    E --> F[Build container image]
    F --> G[Push image and record digest]
    G --> H[Select exact image in Coolify]
    H --> I[POST authenticated deploy webhook]
    I --> J[Pull image and launch replacement]
    J --> K{Ready?}
    K -->|Yes| L[Route to healthy replacement and drain old container]
    K -->|No| M[Remove candidate, retain healthy current version when eligible]
    L --> N[Verify deployment status and live release identity]
```

GitHub must never call Coolify if lint, tests, build or registry publication fails. A successful webhook response merely queues a deployment; it does not mean a release has gone live.

> **Important Vaultex constraint:** PR #3 still has a process-local balance cache and per-user lock. Two backend containers can independently accept writes for the same user, even if each container's health check passes. Do not enable overlapping production writers on this version. Use a maintenance window/stop-first deployment or an external write fence until DB-level locking/transaction integrity is verified. PR #4's MongoDB → PostgreSQL and rupees → paise transition is a breaking migration, not an ordinary rolling update. See section 8.

## 2. What is present in PR #3

| Item | Actual state at `f4682ea` | Prerequisite before enabling deployment |
| --- | --- | --- |
| Runtime | Node.js ESM; `Docker/Dockerfile` uses Node 24 Alpine | Use Node 24 in CI; pin production base image digest and update deliberately |
| Tests | `npm test` (`node --test`) | Run it when present; PR #5 adds broader coverage |
| Lint | No `lint` script in PR #3 | Make lint mandatory; add/configure it before activation (PR #5 is planned to provide it) |
| Build | No `build` script in PR #3; plain JavaScript runs directly | Use a meaningful syntax check here; once `build` is introduced, require it |
| Docker build | File is **`Docker/Dockerfile`**, context is repository root | Make safe image changes below; never use dev Compose for production application deployment |
| Health | `GET /health` checks PostgreSQL and returns `200 {message: "Ok", moneyUnit: "paise"}` or `503` if unavailable/draining | Add release identity and schema compatibility checks separately |
| Shutdown | `server.js` starts listener and eviction timer, no explicit SIGTERM drain | Add graceful termination before rolling deploys |

### Image-publishing safety (blocking)

`Docker/Dockerfile` currently copies the full root into the build and final image. There is a tracked `.env.development` and no root `.dockerignore` in this PR. `Docker/entrypoint.sh` also writes runtime environment variables to `/app/.env`. Do not publish that image as-is, even to a private registry. This finding is based on paths and Docker instructions; the environment file's contents were not needed or inspected.

Create a root `.dockerignore` (or equivalent Dockerfile-specific ignore file) and restrict Docker `COPY` to the required application paths. Example root ignore rules:

```dockerignore
.git
.github
node_modules
.env*
**/.env*
*.pem
*.key
**/*.pem
**/*.key
coverage
*.log
test
Docker/compose.dev.yml
Docker/Dockerfile.dev
```

Keep runtime values in Coolify environment variables and avoid materializing them as a file in the entrypoint. Review image layers, not just the final filesystem; deleting a secret in a later layer is insufficient. Do not copy local build outputs, auth tokens or database credentials. If private package install needs credentials use Docker BuildKit secret mounts, never `ARG`/`ENV`. If actual credentials have been committed previously, rotate them and handle history remediation separately. Run an image vulnerability/secret scan and resolve blocking findings before production promotion.

## 3. Registry decision

| Registry | GitHub CI authentication | Coolify pull authentication | Trade-off |
| --- | --- | --- | --- |
| GitHub Container Registry (GHCR) | Job-scoped `GITHUB_TOKEN`, `packages: write` | Anonymous for public images; a dedicated classic PAT with `read:packages` and package read access for private images | **Recommended:** one provider for source and image, no long-lived CI push secret |
| Docker Hub | Docker Hub read/write access token stored as a GitHub secret; username as variable | Separate read-only token for private repository | Familiar and portable; manage credentials and check current plan/pull limits |
| AWS ECR / GCP Artifact Registry | Prefer short-lived identity federation where supported | Registry login/credential refresh designed for that provider | Useful when already operating in that cloud; more setup |
| Self-hosted OCI registry | Registry-scoped push credential | Registry-scoped pull credential | Control retention and storage yourself; extra backups, TLS and maintenance |

For Vaultex use `ghcr.io/lakshay2425/vaultex-backend:<full-commit-sha>-<run-id>-<run-attempt>` as the example image reference. The run suffix makes each build addressable even when retrying the same commit. Set visibility intentionally (private for private builds); link the package to the GitHub repo via the OCI source label and verify the workflow has package write access. A public repository does not automatically make the package public.

Keep the commit-specific run tag for discoverability and the returned `sha256:...` manifest digest as the release identity. Never overwrite an existing release tag. A rerun can produce different content for the same source commit, which is why the run suffix and the exact manifest digest matter. Pinning the digest protects even if someone changes a tag. Keep at least the current and previous known-good digests/tags available in the registry (and set retention according to storage budget). Avoid deploying `latest` for exact staging/production promotion.

## 4. Coolify configuration (one-time)

1. In a dedicated staging project/environment, create a **Docker Image** application, rather than Git source/Nixpacks or Dockerfile build. Set image name to `ghcr.io/lakshay2425/vaultex-backend`; pick a known-good image tag/digest for the initial deployment. An existing Git-based resource may require creating a new Docker Image resource; do not point two unrelated applications at the same production domain. Test on a staging domain first.
2. In Registries, log the actual destination server into GHCR using a read-only package credential (Docker Hub is similar). Coolify pulls as its configured server user; CI registry login does not authenticate the server. Verify it can pull the immutable image from that machine. Set an internal exposed port of `3000` (ensure `PORT=3000`); let the proxy handle HTTPS and do **not** publish a fixed host port.
3. Supply runtime env variables in Coolify, including `NODE_ENV=production`, `PORT`, `DB_URI` for PR #3 (or the appropriate PostgreSQL connection setting after PR #4), `AUTH_URL`, and `FRONTEND_URL`. Never use production secrets in CI tests. Keep `BYPASS_AUTH` off; use separate staging database, auth/CORS origin and verified server-side identity allowlist. Store DB data outside application containers.
4. Disable redundant git/provider auto-deploy webhooks. For a Docker Image app, Coolify does not build on a source push; use only the CI deploy request after the image is ready. Keep local development `Docker/compose.dev.yml` separate. A database can be hosted as its own persistent Coolify resource.
5. Enable API access on self-hosted Coolify (Settings → Advanced → API and MCP); Cloud has it enabled. Create a short-lived token under Keys & Tokens → API Tokens. Scope to the specific app/environment. For a webhook alone grant `deploy`; for deployment status polling add `read`; for updating the exact image reference add `write`. Do not grant root/delete/read:sensitive. Treat the write token as privileged; use distinct staging/production credentials and preferably separate servers if isolation is important.
6. Copy *Deploy webhook URL* from the application's Webhooks section. Store it as an Actions environment secret, together with a token. Coolify's current API uses an authenticated **POST** (not GET). Do not embed the token in a URL, source, or logs.
7. Configure and enable readiness (section 7). Ensure generated unique container names, no custom IP, sufficient capacity to run both instances, and no PR-preview deployment mode for the permanent application. Do not switch to rolling on PR #3 until the application-level write-safety gate is met.

## 5. GitHub Actions workflow reference

The example below is intentionally in Markdown, not an active `.github/workflows/` file. **Enable only after the image-publishing, lint, readiness, and overlap prerequisites have been implemented and validated.** Use a separate PR check workflow (`pull_request`) to gate merges without registry/deploy credentials; protect `main` with required check status and no direct pushes. The post-merge `push` trigger runs against the resulting main commit, including squash/rebase merges. It also fires on direct pushes, hence branch protection. Avoid triggering on a PR branch or `pull_request_target` with deploy secrets.

Set these GitHub Actions production environment secrets/variables (use equivalent values in staging):

| Name | Kind | Value |
| --- | --- | --- |
| `COOLIFY_WEBHOOK` | Secret | Exact HTTPS deployment webhook from the chosen app |
| `COOLIFY_TOKEN` | Secret | Narrowly scoped read/write/deploy token for the immutable-reference flow |
| `COOLIFY_API_BASE` | Variable | Trusted Coolify URL including `/api/v1`, no trailing slash |
| `COOLIFY_APP_UUID` | Variable | Application UUID matching the webhook |
| `PUBLIC_READY_URL` | Variable | HTTPS staging/production `/readyz` endpoint returning the running release revision |
| `GITHUB_TOKEN` | Automatically provided | Use packages write in image job only; contents read for check/deploy jobs |

Keep production secrets in the GitHub `production` environment and add required reviewer protection if appropriate/available. Until the migration and release rehearsals are complete, enable the flow only for staging (`staging` branch + its own secrets/app), and leave production promotion manual. Default `cancel-in-progress: false` serializes a running release through verification instead of canceling it partway through a Coolify deployment. GitHub may coalesce pending runs; this is a latest-main-release deployment policy, not a guarantee of deploying every intermediate commit.

```yaml
name: Vaultex image release
on:
  push:
    branches: [main]

concurrency:
  group: vaultex-production-release
  cancel-in-progress: false

jobs:
  validate:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6
        with:
          persist-credentials: false
      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6
        with:
          node-version: '24'
          cache: npm
      - run: npm ci
      # Deliberately fail if lint has not been introduced yet.
      - name: Lint
        run: npm run lint
      - name: Tests (if configured)
        run: npm run test --if-present
      - name: Application build
        shell: bash
        run: |
          set -euo pipefail
          if node -e 'process.exit(require("./package.json").scripts?.build ? 0 : 1)'; then
            npm run build
          else
            echo 'Plain JS backend; no build script; check syntax instead.'
            node --check app.js
            node --check server.js
            find src -name '*.js' -print0 | xargs -0 -r -n1 node --check
          fi
          # Once PR #5's build script lands, replace this branch with npm run build.

  image:
    needs: validate
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    outputs:
      digest: ${{ steps.publish.outputs.digest }}
    env:
      IMAGE: ghcr.io/lakshay2425/vaultex-backend
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6
        with:
          persist-credentials: false
      - name: Check build context
        run: |
          test -f .dockerignore
          grep -Fxq '.env*' .dockerignore
          grep -Fxq '.git' .dockerignore
        # These are minimum guards, not substitutes for image/layer review.
      - name: Log in to GHCR
        env:
          REGISTRY_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
      - name: Build and publish the image
        id: publish
        shell: bash
        run: |
          set -euo pipefail
          # Use your destination platform (check uname -m on the server).
          # The unique run tag avoids overwriting a previous attempt.
          release_tag="$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
          docker buildx build --platform linux/amd64 \
            --file Docker/Dockerfile \
            --tag "$IMAGE:$release_tag" \
            --label "org.opencontainers.image.source=https://github.com/$GITHUB_REPOSITORY" \
            --label "org.opencontainers.image.revision=$GITHUB_SHA" \
            --build-arg "APP_REVISION=$GITHUB_SHA" \
            --metadata-file "$RUNNER_TEMP/image-metadata.json" \
            --push .
          digest=$(jq -er '."containerimage.digest"' "$RUNNER_TEMP/image-metadata.json")
          [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
          echo "digest=$digest" >> "$GITHUB_OUTPUT"
          echo "Published $IMAGE@$digest"
        # Add your image scan/attestation gate before allowing the deploy job.

  deploy:
    needs: image
    runs-on: ubuntu-latest
    timeout-minutes: 25
    environment: production
    permissions:
      contents: read
    env:
      COOLIFY_API_BASE: ${{ vars.COOLIFY_API_BASE }}
      COOLIFY_APP_UUID: ${{ vars.COOLIFY_APP_UUID }}
      COOLIFY_WEBHOOK: ${{ secrets.COOLIFY_WEBHOOK }}
      COOLIFY_TOKEN: ${{ secrets.COOLIFY_TOKEN }}
      PUBLIC_READY_URL: ${{ vars.PUBLIC_READY_URL }}
      IMAGE_DIGEST: ${{ needs.image.outputs.digest }}
      GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
    steps:
      - name: Reject stale releases
        shell: bash
        run: |
          set -euo pipefail
          head=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)
          test "$head" = "$GITHUB_SHA"
      - name: Select immutable image, deploy, verify
        shell: bash
        run: |
          set -euo pipefail
          : "${COOLIFY_API_BASE:?}" "${COOLIFY_APP_UUID:?}" "${COOLIFY_WEBHOOK:?}"
          : "${COOLIFY_TOKEN:?}" "${PUBLIC_READY_URL:?}"
          [[ "$IMAGE_DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]
          # Coolify stores a digest in Tag or Hash as sha256-<hex>.
          tag="sha256-${IMAGE_DIGEST#sha256:}"
          payload=$(jq -nc --arg tag "$tag" '{docker_registry_image_tag:$tag,instant_deploy:false}')
          curl --fail --silent --show-error --max-time 30 --request PATCH \
            "$COOLIFY_API_BASE/applications/$COOLIFY_APP_UUID" \
            --header "Authorization: Bearer $COOLIFY_TOKEN" \
            --header 'Content-Type: application/json' --data "$payload" >/dev/null

          # Read back only the selected reference, not the full app configuration.
          selected=$(curl --fail --silent --show-error --max-time 30 \
            "$COOLIFY_API_BASE/applications/$COOLIFY_APP_UUID" \
            --header "Authorization: Bearer $COOLIFY_TOKEN" | jq -er '.docker_registry_image_tag')
          test "$selected" = "$tag"

          # A POST returns the queued deployment UUID; do not blindly retry this POST.
          response=$(curl --fail --silent --show-error --max-time 30 --request POST \
            "$COOLIFY_WEBHOOK" --header "Authorization: Bearer $COOLIFY_TOKEN")
          deployment=$(jq -er --arg app "$COOLIFY_APP_UUID" \
            '.deployments | map(select(.resource_uuid == $app)) | if length==1 then .[0].deployment_uuid else error("missing/ambiguous deployment") end' \
            <<< "$response")
          echo "Coolify deployment: $deployment"

          # Poll the exact deployment, not merely the application's general health.
          complete=false
          for ((i=1; i<=90; i++)); do
            record=$(curl --fail --silent --show-error --max-time 15 \
              "$COOLIFY_API_BASE/deployments/$deployment" \
              --header "Authorization: Bearer $COOLIFY_TOKEN")
            status=$(jq -er '.status' <<< "$record")
            case "$status" in
              finished)
                test "$(jq -er '.docker_registry_image_tag' <<< "$record")" = "$tag"
                complete=true; break ;;
              queued|in_progress) sleep 10 ;;
              failed|cancelled-by-user|skipped) echo "Deployment ended: $status"; exit 1 ;;
              *) echo "Unknown deployment state: $status"; exit 1 ;;
            esac
          done
          test "$complete" = true

          # A 200 alone could be the previous version. Require the expected commit.
          for ((i=1; i<=12; i++)); do
            if curl --fail --silent --show-error --max-time 10 \
              --header 'Cache-Control: no-cache' "$PUBLIC_READY_URL" |
              jq -e --arg sha "$GITHUB_SHA" '.status == "ready" and .revision == $sha' >/dev/null; then
              echo "Verified live release $GITHUB_SHA"
              exit 0
            fi
            sleep 5
          done
          echo 'Deployment finished but readiness/revision was not verified; investigate.'
          exit 1
```

Notes for adapting the reference:

- `APP_REVISION` must be accepted by the final Dockerfile stage (`ARG APP_REVISION` then `ENV APP_REVISION=$APP_REVISION`) and returned by the readiness handler; the current Dockerfile/handler do not do this. Build app output inside the Dockerfile if a compiler is introduced. The OCI revision label is useful for inspection but cannot by itself tell a running process its revision. Use `node server.js` as the container command for straightforward signal handling.
- The pinned Action commits were resolved from the upstream v6 refs when this document was written; review and update pins regularly. Test the YAML and shell commands in staging; this reference has not been executed against your registry/Coolify.
- The example uses `buildx --push` to record the manifest digest. Enforce registry-side immutable tags where available; the sample uses a distinct run-specific tag. A retry of promotion can reuse an already-verified digest rather than rebuild. Never promote unreviewed bytes under an existing release tag. A build/push or scan failure must prevent promotion. To scan before registry publication, use a build-and-load then scan-and-push approach compatible with the target architecture, and resolve the final registry digest.
- If using Docker Hub, change the `IMAGE` to your namespace/repo, log in with a repository-specific read/write token via `docker login --username ... --password-stdin` and change the Coolify image name/server pull credential. The rest of the release flow stays the same.
- PR #5 enables Husky pre-commit lint/test and pre-push build. Those hooks complement, but do not replace, CI. If running DB-dependent tests, provision isolated test services; never target staging/production DB from CI.
- A failed PATCH or request timeout may have changed the configured image or queued a deploy. Inspect Coolify history before retrying. Do not automatically restore the saved reference while an earlier deployment is still in progress.

### Simpler first iteration: deploy-only webhook

To use a narrower token, configure one fixed mutable tag such as `staging` in Coolify. Have CI push the commit-specific tag and, only after checks, advance `staging` to the verified artifact. Then request deployment:

```bash
curl --fail --silent --show-error --request POST "$COOLIFY_WEBHOOK" \
  --header "Authorization: Bearer $COOLIFY_TOKEN"
```

Coolify uses the image reference saved in the application; this request does **not** pass an arbitrary production image tag. `docker_tag` is documented for PR previews, not a general production tag override. With a mutable tag the image may change before Coolify pulls it, and restarts can pull a newer image. Serializing promotion and waiting for verification reduces this race. Prefer the digest-pinned flow for production; if your installed Coolify version does not support hash updates via API, use an immutable commit-specific tag with the documented PATCH or update the saved reference manually and deploy. Do not assume a tag argument on the webhook works.

## 6. What Coolify does after the webhook

For an eligible **Docker Image** app with a working readiness check and Traefik proxy:

1. Coolify queues the deployment, contacts the destination Docker server and pulls the saved tag/digest. No app source rebuild is required. If a pull fails and a local copy of that reference exists, Coolify may start the cached image with a warning. If none exists, it fails. The digest/reference plus runtime revision verification protects against calling a cached previous release a successful new release.
2. Coolify creates a replacement container with runtime env, internal port, network and routing labels. The existing container continues serving while the new container starts. A health check runs *inside* the new container, so it is not accidentally testing the old one via the public load balancer.
3. If the replacement fails health checks during the rolling transition, it can be removed and the healthy current container retained. If it is healthy, the proxy can route to it; Coolify waits through the configured drain window (both versions may briefly serve traffic) then stops the old container. No DNS change should be necessary.
4. Inspect deployment UUID/status, image identity and runtime logs; run a smoke test against the configured domain. The reported commit proves source revision, not the exact container bytes for two builds of that same revision: confirm the actual deployed image reference/digest from the server or deployment logs as well. A healthy replacement is not proof that every API flow works or that it will remain healthy indefinitely. Failures after the old container is removed need alerting and rollback; no automatic rollback to a removed old container is promised.

**Eligibility matters:** fixed host-port mappings, consistent/custom container names, assigned custom IP and preview deployments can cause stop-first replacement. Docker Compose uses its own reconciliation rather than the single-application rolling sequence; Swarm behavior depends on stack configuration. Do not claim guaranteed zero downtime just because a health check is configured. Confirm rolling behavior on the installed Coolify/Traefik version and deployment destination.

## 7. Health, readiness, and graceful shutdown

The PostgreSQL backend now uses `GET /health` as the readiness endpoint and existing frontend paise handshake. The server starts listening after database initialization, checks PostgreSQL with a bounded `SELECT 1` probe (2-second deadline), and returns `503` if the database cannot be reached or the server is draining. It makes no production data mutations, exposes no connection details, and requires no login. Release identity, schema compatibility checks, and any separate liveness route remain future enhancements; `SELECT 1` does not prove every dependency or table works.

Configure Coolify's Healthcheck page for `HTTP GET /health`, port `3000`, expected status `200`, with an initial example of interval 10s, timeout 3s, retries 5, start period 30s; tune based on measured startup. For dashboard HTTP check install `curl` or `wget` in the *final* image. Alternatively use a CMD check or a Dockerfile healthcheck using Node 24, e.g.:

```dockerfile
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/health',{signal:AbortSignal.timeout(2800)}).then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"
```

Only use browser-independent readiness internally; when dashboard Healthcheck is enabled it overrides the Dockerfile check for non-Compose applications. Validate the exact command in the candidate container.

On `SIGTERM`/`SIGINT`, `server.js` marks not-ready, stops accepting new HTTP requests, drains in-flight requests, and closes the PostgreSQL pool. The default total deadline is 10 seconds (`SHUTDOWN_TIMEOUT_MS` in milliseconds); the final portion is reserved for forced socket/pool cleanup. Graceful completion exits 0; failure or timeout exits 1. The runtime image starts Node directly so the existing exec entrypoint forwards container signals to the server. Configure Coolify's Stop Grace Period above the total deadline (start at 30s and tune), and choose an appropriate Rolling update drain time (default 5s). Do not depend on the grace period alone to implement application shutdown. With rolling releases, both containers' database updates, idempotency, rate limits, queue workers and shared state must be concurrency-safe.

## 8. Vaultex-specific staging and PostgreSQL migration

- Preserve permanent staging frontend/backend and separate staging data. Allow only the verified owner's identity server-side (not just hiding the login form). Use HTTPS and separate auth origin configuration as needed. Check auth, transaction queries, edit/create/delete, rate limits and ownership using safe synthetic accounts/fixtures.
- The MongoDB version's process-local cached balance and locks are not distributed. PR #4 proposes DB row locks plus atomic updates and unique scoped idempotency. Verify concurrent writes across separate processes against PostgreSQL before trusting overlapping writers. Consider shared/persistent rate-limiting state if multiple instances must enforce one limit.
- Mongo → PostgreSQL migration plus integer paise API is incompatible with simultaneous old and new writing versions. Take a verified backup, rehearse script against copied/synthetic data, verify user IDs/profile fields and total user counts, exactly one default Online balance initialized at zero per imported user, and empty transaction/category/idempotency tables on a fresh target. Stop/fence all old writers and stale frontend versions before cutover; import users via a separate controlled job (not every replica's startup). The old transaction history remains in MongoDB and is intentionally not imported. Reconcile the user and balance counts again; bring up the new backend and its compatible frontend together, smoke-test, then admit writes. Do not run routine rolling deployment for this conversion. Keep the original Mongo source intact for rollback; if new writes have occurred, rollback requires a data reconciliation/recovery plan and cannot be achieved by changing an image alone.
- Later migrations should be expand/contract (backward-compatible additions first, deploy compatible code, contract only when old instances are gone). Runtime image should not need a migration CLI installed as dev dependency; use a separate pinned migration job with minimal permissions and backups.
- Promote the **same verified digest** tested on staging rather than rebuilding on the production host. If staging and production use separate image names (Coolify may require unique image names), verify the exact promoted content/digest in both registries. Use explicit approval for significant changes. The automatic `main` workflow above is for routine backward-compatible releases once the deployment design is ready.

## 9. Verification, failed release and rollback runbook

| Scenario | Expected safe outcome |
| --- | --- |
| PR or merge CI lint/test/build fails | No publish/deploy; main protected by PR check |
| Image push or registry auth fails | No deploy request |
| Queued webhook succeeds but replacement unhealthy | In an eligible rolling deployment, healthy old container stays; CI reports failure |
| Registry pull falls back to cached image | Deployment log warning; version/digest verification must fail for an unexpected version |
| Deployment status times out | Unknown deployment state, inspect queue/logs; don't fire another webhook blindly |
| Readiness check passes but functional smoke fails | Mark release failure; investigate or intentionally roll back |
| DB migration is incompatible | Block routine rolling update; follow maintenance/migration runbook |

Rehearse in staging: (1) record the old digest and version; (2) continuously request a safe endpoint, including revision; (3) deploy a compatible new image and verify readiness gates, routing/drain and no failed requests; (4) deploy an intentionally unready synthetic image; ensure old version remains healthy, failed candidate is removed and CI fails; (5) test a registry/auth failure, concurrent transaction correctness, and a real rollback; (6) record timings and logs. Do not induce failures in production.

After a failed attempt, confirm what container actually serves requests. If the old one remains, keep it running and restore the last known-good saved image reference once the failed deployment has settled; a failed deploy may leave the new reference in the settings, so a later restart could retry it. If a bad release is live, select the last known-good digest/tag in General → Docker Registry and Redeploy (or use a supported rollback control where available), then verify the running revision and a safe critical workflow. Retain both the image and compatible runtime/schema/configuration, plus DB backups. Never roll back across an incompatible money-unit or DB migration without a data recovery plan.

## Sources (official documentation / upstream source)

- [Coolify: GitHub Actions](https://coolify.io/docs/applications/sources/github/actions)
- [Coolify: Docker Image deployments](https://coolify.io/docs/applications/deployments/docker-image) and [Docker registries](https://coolify.io/docs/applications/builds/docker-registries)
- [Coolify: deploy webhooks](https://coolify.io/docs/core/automation/deploy-webhooks), [update application](https://coolify.io/docs/api/endpoints/applications/update-application-by-uuid), [deployment status](https://coolify.io/docs/api/endpoints/deployments/get-deployment-by-uuid), [API permissions](https://coolify.io/docs/api/permissions), [deployment status enum](https://github.com/coollabsio/coolify/blob/main/app/Enums/ApplicationDeploymentStatus.php)
- [Coolify: rolling updates](https://coolify.io/docs/applications/deployments/rolling-updates), [health checks](https://coolify.io/docs/applications/configuration/health-checks), [rollbacks](https://coolify.io/docs/applications/deployments/rollbacks)
- [GitHub Actions: publishing Docker images](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images), [GHCR authentication](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry), [workflow concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)
- [Docker: build context and ignore rules](https://docs.docker.com/build/concepts/context/), [build secrets](https://docs.docker.com/build/building/secrets/), [buildx metadata/digests](https://docs.docker.com/reference/cli/docker/buildx/build/), [Docker Hub access tokens](https://docs.docker.com/security/access-tokens/)
