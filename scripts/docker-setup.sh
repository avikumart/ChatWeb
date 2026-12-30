#!/usr/bin/env bash
# Turnkey Docker Compose setup & runner for ChatWeb (full stack or backend-only).
#
# Usage:
#   ./scripts/docker-setup.sh [flags]
#
# Flags:
#   --backend-only   Build and start only the backend API + /ws/voice service
#   --no-cache       Rebuild images without Docker layer cache
#   --extract-ext    Copy packaged chatweb-extension.zip to ./extension/ after start
#   --test           Run backend unit/integration tests inside Docker
#   --logs           Follow service logs
#   --down           Stop and remove Compose services
#   -h, --help       Show this help message
#
# Optional environment variables:
#   PORT             Host port to bind (default: 8080)
#   HEALTH_TIMEOUT   Seconds to wait for /api/health (default: 45)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
COMPOSE_FILE="${ROOT_DIR}/docker-compose.yml"
ENV_FILE="${ROOT_DIR}/.env"
ENV_EXAMPLE="${ROOT_DIR}/.env.example"

PORT="${PORT:-8080}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-45}"
BACKEND_ONLY=0
NO_CACHE=0
EXTRACT_EXT=0
MODE="up"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backend-only) BACKEND_ONLY=1 ;;
    --no-cache)     NO_CACHE=1 ;;
    --extract-ext)  EXTRACT_EXT=1 ;;
    --test)         MODE="test" ;;
    --logs)         MODE="logs" ;;
    --down)         MODE="down" ;;
    -h|--help)
      sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Error: Unknown flag '$1'. Run with --help for usage." >&2
      exit 1
      ;;
  esac
  shift
done

require_docker_compose() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "Error: docker CLI is not installed or not on PATH." >&2
    echo "Install Docker Desktop: https://docs.docker.com/get-docker/" >&2
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "Error: Cannot connect to the Docker daemon." >&2
    case "$(uname -s)" in
      Darwin) echo "Start Docker Desktop from Applications or run: open -a Docker" >&2 ;;
      Linux)  echo "Start the daemon with: sudo systemctl start docker" >&2 ;;
      *)      echo "Start your Docker daemon and retry." >&2 ;;
    esac
    exit 1
  fi
  if docker compose version >/dev/null 2>&1; then
    COMPOSE_CMD=(docker compose)
  elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE_CMD=(docker-compose)
  else
    echo "Error: Docker Compose plugin is not available." >&2
    echo "Install Docker Compose v2: https://docs.docker.com/compose/install/" >&2
    exit 1
  fi
}

bootstrap_env() {
  if [[ ! -f "${ENV_FILE}" && -f "${ENV_EXAMPLE}" ]]; then
    cp "${ENV_EXAMPLE}" "${ENV_FILE}"
    echo "==> Created .env from .env.example."
    echo "    Optional: add GEMINI_API_KEY or OPENAI_API_KEY to .env (defaults to zero-key 'local' engine)."
  fi
}

wait_for_health() {
  local url="http://127.0.0.1:${PORT}/api/health"
  local elapsed=0
  echo "==> Waiting for health check at ${url} (timeout: ${HEALTH_TIMEOUT}s)..."
  while (( elapsed < HEALTH_TIMEOUT )); do
    if command -v curl >/dev/null 2>&1; then
      if curl -fsS --max-time 2 "${url}" >/dev/null 2>&1; then
        echo "==> Service is healthy!"
        return 0
      fi
    elif command -v node >/dev/null 2>&1; then
      if node -e "fetch('${url}').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
        echo "==> Service is healthy!"
        return 0
      fi
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done

  echo "Error: Service did not become healthy within ${HEALTH_TIMEOUT}s." >&2
  "${COMPOSE_CMD[@]}" -f "${COMPOSE_FILE}" logs --tail 40 >&2 || true
  exit 1
}

require_docker_compose

if [[ "${MODE}" == "test" ]]; then
  exec bash "${SCRIPT_DIR}/docker-backend.sh" test
fi

PROFILE_ARGS=()
TARGET_SERVICE="chatweb"
if [[ "${BACKEND_ONLY}" == "1" ]]; then
  PROFILE_ARGS=(--profile backend-only)
  TARGET_SERVICE="backend"
fi

if [[ "${MODE}" == "down" ]]; then
  echo "==> Stopping ChatWeb Compose stack..."
  "${COMPOSE_CMD[@]}" -f "${COMPOSE_FILE}" --profile backend-only down
  exit 0
fi

if [[ "${MODE}" == "logs" ]]; then
  exec "${COMPOSE_CMD[@]}" -f "${COMPOSE_FILE}" "${PROFILE_ARGS[@]}" logs -f "${TARGET_SERVICE}"
fi

bootstrap_env

BUILD_ARGS=()
if [[ "${NO_CACHE}" == "1" ]]; then
  BUILD_ARGS+=(--no-cache)
fi

echo "==> Building ${TARGET_SERVICE} via Docker Compose..."
PORT="${PORT}" "${COMPOSE_CMD[@]}" -f "${COMPOSE_FILE}" "${PROFILE_ARGS[@]}" build "${BUILD_ARGS[@]}" "${TARGET_SERVICE}"

echo "==> Starting ${TARGET_SERVICE}..."
PORT="${PORT}" "${COMPOSE_CMD[@]}" -f "${COMPOSE_FILE}" "${PROFILE_ARGS[@]}" up -d "${TARGET_SERVICE}"

wait_for_health

if [[ "${EXTRACT_EXT}" == "1" && "${BACKEND_ONLY}" == "0" ]]; then
  echo "==> Extracting packaged MV3 extension zip to ./extension/chatweb-extension.zip..."
  docker cp chatweb:/app/extension/chatweb-extension.zip "${ROOT_DIR}/extension/chatweb-extension.zip"
  echo "    Saved: ${ROOT_DIR}/extension/chatweb-extension.zip"
fi

echo ""
echo "==> ChatWeb is running in Docker!"
if [[ "${BACKEND_ONLY}" == "0" ]]; then
  echo "    App UI         : http://localhost:${PORT}/"
  echo "    Extension ZIP  : http://localhost:${PORT}/downloads/chatweb-extension.zip"
fi
echo "    Health Check   : http://localhost:${PORT}/api/health"
echo "    Voice WS       : ws://localhost:${PORT}/ws/voice"
echo "    Stop           : ./scripts/docker-setup.sh --down"
