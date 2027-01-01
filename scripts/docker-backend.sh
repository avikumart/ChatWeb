#!/usr/bin/env bash
# Install, build, run, test, and manage the ChatWeb backend container via Docker.
#
# Usage:
#   ./scripts/docker-backend.sh <command>
#
# Commands:
#   install   Bootstrap .env (if missing) and build the backend Docker image
#   start     Run the backend container detached and wait for /api/health
#   stop      Stop and remove the backend container
#   restart   Restart the backend container
#   status    Show container status and live /api/health response
#   logs      Follow container logs
#   test      Run backend unit & integration tests inside Docker (--target test)
#   clean     Remove the container and local image tag
#
# Optional environment variables:
#   PORT            Host port to bind (default: 8080)
#   IMAGE_NAME      Image name (default: chatweb-backend)
#   IMAGE_TAG       Image tag (default: local)
#   CONTAINER_NAME  Container name (default: chatweb-backend)
#   PLATFORM        Optional docker build --platform (e.g. linux/amd64)
#   NO_CACHE        Set to 1 to pass --no-cache to docker build
#   HEALTH_TIMEOUT  Seconds to wait for /api/health (default: 30)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
BACKEND_DIR="${ROOT_DIR}/backend"
ENV_FILE="${ROOT_DIR}/.env"
ENV_EXAMPLE="${ROOT_DIR}/.env.example"

PORT="${PORT:-8080}"
IMAGE_NAME="${IMAGE_NAME:-chatweb-backend}"
IMAGE_TAG="${IMAGE_TAG:-local}"
IMAGE_REF="${IMAGE_NAME}:${IMAGE_TAG}"
CONTAINER_NAME="${CONTAINER_NAME:-chatweb-backend}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-30}"

require_docker() {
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
}

bootstrap_env() {
  if [[ ! -f "${ENV_FILE}" && -f "${ENV_EXAMPLE}" ]]; then
    cp "${ENV_EXAMPLE}" "${ENV_FILE}"
    echo "==> Created .env from .env.example (edit it to add optional GEMINI_API_KEY or OPENAI_API_KEY)."
    echo "    Leaving API keys blank uses the built-in zero-key 'local' grounded engine."
  fi
}

wait_for_health() {
  local url="http://127.0.0.1:${PORT}/api/health"
  local elapsed=0
  echo "==> Waiting for backend health at ${url} (timeout: ${HEALTH_TIMEOUT}s)..."
  while (( elapsed < HEALTH_TIMEOUT )); do
    if command -v curl >/dev/null 2>&1; then
      if curl -fsS --max-time 2 "${url}" >/dev/null 2>&1; then
        echo "==> Backend is healthy!"
        return 0
      fi
    elif command -v node >/dev/null 2>&1; then
      if node -e "fetch('${url}').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
        echo "==> Backend is healthy!"
        return 0
      fi
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done

  echo "Error: Backend did not become healthy within ${HEALTH_TIMEOUT}s." >&2
  echo "==> Recent container logs:" >&2
  docker logs --tail 40 "${CONTAINER_NAME}" >&2 || true
  exit 1
}

cmd_install() {
  require_docker
  bootstrap_env

  local build_args=(-t "${IMAGE_REF}" --target runtime -f "${BACKEND_DIR}/Dockerfile")
  if [[ -n "${PLATFORM:-}" ]]; then
    build_args+=(--platform "${PLATFORM}")
  fi
  if [[ "${NO_CACHE:-0}" == "1" ]]; then
    build_args+=(--no-cache)
  fi

  echo "==> Building backend image ${IMAGE_REF}..."
  docker build "${build_args[@]}" "${BACKEND_DIR}"
  echo "==> Backend image ready: ${IMAGE_REF}"
  echo "    Start with: ./scripts/docker-backend.sh start"
}

cmd_start() {
  require_docker

  if ! docker image inspect "${IMAGE_REF}" >/dev/null 2>&1; then
    echo "==> Image ${IMAGE_REF} not found; building first..."
    cmd_install
  fi

  if docker ps -a --format '{{.Names}}' | grep -Fxq "${CONTAINER_NAME}"; then
    echo "==> Removing existing container ${CONTAINER_NAME}..."
    docker rm -f "${CONTAINER_NAME}" >/dev/null
  fi

  local run_args=(
    -d
    --name "${CONTAINER_NAME}"
    -p "${PORT}:8080"
    -e "NODE_ENV=production"
    -e "PORT=8080"
    --restart unless-stopped
    --read-only
    --tmpfs /tmp
    --cap-drop ALL
    --security-opt no-new-privileges:true
  )
  if [[ -f "${ENV_FILE}" ]]; then
    run_args+=(--env-file "${ENV_FILE}")
  fi

  echo "==> Starting container ${CONTAINER_NAME} on http://localhost:${PORT}..."
  docker run "${run_args[@]}" "${IMAGE_REF}" >/dev/null

  wait_for_health
  echo "    Health Check : http://localhost:${PORT}/api/health"
  echo "    Voice WS     : ws://localhost:${PORT}/ws/voice"
  echo "    Logs         : ./scripts/docker-backend.sh logs"
}

cmd_stop() {
  require_docker
  if docker ps -a --format '{{.Names}}' | grep -Fxq "${CONTAINER_NAME}"; then
    echo "==> Stopping container ${CONTAINER_NAME}..."
    docker stop --time 10 "${CONTAINER_NAME}" >/dev/null
    docker rm "${CONTAINER_NAME}" >/dev/null
    echo "==> Stopped and removed ${CONTAINER_NAME}."
  else
    echo "==> Container ${CONTAINER_NAME} is not present."
  fi
}

cmd_restart() {
  cmd_stop
  cmd_start
}

cmd_status() {
  require_docker
  docker ps -a --filter "name=^/${CONTAINER_NAME}$" --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"
  local url="http://127.0.0.1:${PORT}/api/health"
  if command -v curl >/dev/null 2>&1; then
    echo ""
    curl -fsS --max-time 3 "${url}" && echo "" || echo "(health endpoint unreachable at ${url})"
  fi
}

cmd_logs() {
  require_docker
  docker logs -f "${CONTAINER_NAME}"
}

cmd_test() {
  require_docker
  local build_args=(-t "${IMAGE_NAME}:test" --target test -f "${BACKEND_DIR}/Dockerfile")
  if [[ -n "${PLATFORM:-}" ]]; then
    build_args+=(--platform "${PLATFORM}")
  fi
  if [[ "${NO_CACHE:-0}" == "1" ]]; then
    build_args+=(--no-cache)
  fi
  echo "==> Running backend test suite inside Docker (--target test)..."
  docker build "${build_args[@]}" "${BACKEND_DIR}"
  echo "==> Backend Docker tests passed!"
}

cmd_clean() {
  cmd_stop
  if docker image inspect "${IMAGE_REF}" >/dev/null 2>&1; then
    echo "==> Removing image ${IMAGE_REF}..."
    docker rmi "${IMAGE_REF}" >/dev/null
  fi
  if docker image inspect "${IMAGE_NAME}:test" >/dev/null 2>&1; then
    docker rmi "${IMAGE_NAME}:test" >/dev/null || true
  fi
  echo "==> Cleanup complete."
}

usage() {
  sed -n '2,23p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

ACTION="${1:-}"
case "${ACTION}" in
  install) cmd_install ;;
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_restart ;;
  status)  cmd_status ;;
  logs)    cmd_logs ;;
  test)    cmd_test ;;
  clean)   cmd_clean ;;
  -h|--help|help|"") usage; [[ -n "${ACTION}" ]] && exit 0 || exit 1 ;;
  *)
    echo "Error: Unknown command '${ACTION}'." >&2
    usage >&2
    exit 1
    ;;
esac
