#!/usr/bin/env bash
set -euo pipefail

repo_root="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
provider_env="${KB_MODEL_GATEWAY_ENV_FILE:-${HOME}/.config/rag-agent-platform/litellm-model-gateway.env}"

if [[ ! -f "${provider_env}" ]]; then
  echo "Real provider environment file not found: ${provider_env}" >&2
  exit 1
fi
if [[ "$(stat -c '%a' "${provider_env}")" != "600" ]]; then
  echo "Real provider environment file must have mode 0600: ${provider_env}" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source "${repo_root}/projects/app/.env.local"
# shellcheck disable=SC1090
source "${provider_env}"
set +a

# The application environment is shared with Compose, while this launcher runs
# Node directly on WSL and reaches the published local ports.
export KB_MONGO_URI="$(
  printf '%s' "${KB_MONGO_URI}" |
    sed -E \
      -e 's#//([^/@]+@)?mongo:#//\1127.0.0.1:#' \
      -e 's#[?&]replicaSet=[^&]+##g' \
      -e 's#$#?directConnection=true#'
)"
export KB_REDIS_URL="$(
  printf '%s' "${KB_REDIS_URL}" | sed -E 's#//([^/@]+@)?redis:#//\1127.0.0.1:#'
)"
export KB_PG_URL="$(
  printf '%s' "${KB_PG_URL}" | sed -E 's#//([^/@]+@)?pgvector:#//\1127.0.0.1:#'
)"

for name in LITELLM_BASE_URL LITELLM_KNOWLEDGE_API_KEY; do
  if [[ -z "${!name:-}" ]]; then
    echo "Missing ${name} in ${provider_env}" >&2
    exit 1
  fi
done

export KB_EXTERNAL_MODEL_MODE=real
export LITELLM_API_KEY_REF="${LITELLM_API_KEY_REF:-env:LITELLM_KNOWLEDGE_API_KEY}"
export KB_MODEL_CATALOG_FILE="${repo_root}/deploy/config/litellm-knowledge-models.json"
export KB_FILE_PUBLIC_BASE_URL=http://127.0.0.1:3010

cd "${repo_root}"
pnpm --filter @kb/app build:workers

worker_ready="${KB_WORKER_READY_FILE:-/tmp/knowledge-worker-ready}"
rm -f "${worker_ready}"
cd "${repo_root}/projects/app"
node "${repo_root}/projects/app/dist/workers/worker.mjs" &
worker_pid=$!
cleanup() {
  kill "${worker_pid}" 2>/dev/null || true
  wait "${worker_pid}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for _ in $(seq 1 30); do
  if [[ -f "${worker_ready}" ]]; then
    break
  fi
  if ! kill -0 "${worker_pid}" 2>/dev/null; then
    echo "Knowledge worker exited before readiness" >&2
    exit 1
  fi
  sleep 1
done
if [[ ! -f "${worker_ready}" ]]; then
  echo "Knowledge worker did not become ready" >&2
  exit 1
fi

pnpm --filter @kb/app dev
