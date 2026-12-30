#!/usr/bin/env bash
# Build multi-architecture Docker images (linux/amd64, linux/arm64) for ChatWeb.
#
# Usage:
#   ./scripts/docker-buildx.sh [full|backend] [tag]
#
# Optional environment variables:
#   PLATFORMS   Comma-separated platforms (default: linux/amd64,linux/arm64)
#   PUSH        Set to 1 to push the manifest list to the registry (default: 0)
#   BUILDER     Buildx builder name (default: chatweb-builder)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

TARGET="${1:-full}"
TAG="${2:-chatweb:multiarch}"
PLATFORMS="${PLATFORMS:-linux/amd64,linux/arm64}"
PUSH="${PUSH:-0}"
BUILDER="${BUILDER:-chatweb-builder}"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker CLI is not installed or not on PATH." >&2
  exit 1
fi
if ! docker buildx version >/dev/null 2>&1; then
  echo "Error: docker buildx plugin is not available." >&2
  exit 1
fi

case "${TARGET}" in
  full)
    CONTEXT="${ROOT_DIR}"
    DOCKERFILE="${ROOT_DIR}/Dockerfile"
    ;;
  backend)
    CONTEXT="${ROOT_DIR}/backend"
    DOCKERFILE="${ROOT_DIR}/backend/Dockerfile"
    ;;
  *)
    echo "Error: First argument must be 'full' or 'backend' (got '${TARGET}')." >&2
    exit 1
    ;;
esac

if ! docker buildx inspect "${BUILDER}" >/dev/null 2>&1; then
  echo "==> Creating buildx builder ${BUILDER}..."
  docker buildx create --name "${BUILDER}" --use >/dev/null
else
  docker buildx use "${BUILDER}" >/dev/null
fi

OUTPUT_FLAG=()
if [[ "${PUSH}" == "1" ]]; then
  OUTPUT_FLAG=(--push)
else
  echo "==> PUSH=0: validating multi-arch build without pushing to registry."
fi

echo "==> Building ${TARGET} image (${TAG}) for ${PLATFORMS}..."
docker buildx build \
  --platform "${PLATFORMS}" \
  -f "${DOCKERFILE}" \
  -t "${TAG}" \
  "${OUTPUT_FLAG[@]}" \
  "${CONTEXT}"

echo "==> Multi-arch build complete for ${TAG}."
