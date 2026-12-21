#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# The target is the already restored, detached disposable PostgreSQL container.
# This wrapper starts only a one-shot tool, with its network namespace and no
# live app or provider configuration. Use the same candidate image/schema.
container="${1:?Usage: youtube-restore-quarantine.sh TARGET IMAGE PRIVATE_ENV RECEIPTS.json|--quarantine-all}"
image="${2:?Set a local Content Factory image containing this tool}"
environment="${3:?Set a private env file for the restore database only}"
[[ "$#" -eq 4 ]] || exit 1
[[ "$container" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ && "$container" != cf-next-postgres ]] || exit 1
[[ "$(docker inspect --type container --format '{{index .Config.Labels "com.contentfactory.postgres-restore-target"}}' "$container")" == disposable ]] || {
  printf 'YouTube sanitation requires a disposable restore target.\n' >&2; exit 1;
}
network="$(docker inspect --type container --format '{{.HostConfig.NetworkMode}}' "$container")"
ports="$(docker inspect --type container --format '{{json .HostConfig.PortBindings}}' "$container")"
[[ "$network" != host && "$network" != container:* && ( "$ports" == null || "$ports" == '{}' ) ]] || {
  printf 'Restore target must have its own network namespace and no published ports.\n' >&2; exit 1;
}
[[ -f "$environment" ]] || { printf 'Missing private environment file.\n' >&2; exit 1; }
if [[ "$(grep -c '^DATABASE_URL=' "$environment" || true)" != 1 ||
      "$(grep -c '^CF_YOUTUBE_RESTORE_TARGET=' "$environment" || true)" != 1 ]] ||
      grep -qvE '^(DATABASE_URL=|CF_YOUTUBE_RESTORE_TARGET=|#|$)' "$environment"; then
  printf 'Private environment must contain only the two restore connection values.\n' >&2; exit 1
fi
docker image inspect "$image" >/dev/null

mount=()
arguments=(--quarantine-all)
if [[ "$4" != --quarantine-all ]]; then
  receipt="$(realpath -e -- "$4")"
  [[ -f "$receipt" && "$receipt" != *:* ]] || exit 1
  mount=(--volume "$receipt:/run/cf-youtube-receipts.json:ro")
  arguments=(--sanitize /run/cf-youtube-receipts.json)
fi

docker run --rm --pull never --network "container:$container" --env-file "$environment" \
  --env CF_CONFIRM_YOUTUBE_RESTORE=sanitize-disposable-restore \
  --env 'TS_NODE_COMPILER_OPTIONS={"module":"commonjs"}' \
  --entrypoint node "${mount[@]}" "$image" \
  -r ts-node/register/transpile-only -r tsconfig-paths/register \
  /app/scripts/operations/youtube-restore-quarantine.ts "${arguments[@]}"
