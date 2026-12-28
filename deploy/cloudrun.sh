#!/usr/bin/env bash
# Idempotent Google Cloud Run deployment script for ChatWeb.
#
# Usage:
#   ./deploy/cloudrun.sh
#
# Optional environment variables:
#   PROJECT_ID   GCP project ID (defaults to active gcloud config project)
#   REGION       Cloud Run & Artifact Registry region (default: us-central1)
#   REPO         Artifact Registry repository name (default: chatweb)
#   SERVICE      Cloud Run service name (default: chatweb)
#   MEMORY       Cloud Run memory limit (default: 512Mi)
#   CPU          Cloud Run CPU allocation (default: 1)
#   MIN_INSTANCES Minimum instances (default: 0)
#   MAX_INSTANCES Maximum instances (default: 10)
#   CORS_ORIGINS Comma-separated extra CORS origins
#   GEMINI_SECRET Optional Secret Manager secret name for GEMINI_API_KEY
#   OPENAI_SECRET Optional Secret Manager secret name for OPENAI_API_KEY

set -euo pipefail

REGION="${REGION:-us-central1}"
REPO="${REPO:-chatweb}"
SERVICE="${SERVICE:-chatweb}"
MEMORY="${MEMORY:-512Mi}"
CPU="${CPU:-1}"
MIN_INSTANCES="${MIN_INSTANCES:-0}"
MAX_INSTANCES="${MAX_INSTANCES:-10}"

if ! command -v gcloud >/dev/null 2>&1; then
  echo "Error: gcloud CLI is not installed or not on PATH." >&2
  echo "Install it from: https://cloud.google.com/sdk/docs/install" >&2
  exit 1
fi

ACTIVE_ACCOUNT="$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null || true)"
if [[ -z "${ACTIVE_ACCOUNT}" ]]; then
  echo "Error: No active gcloud account found." >&2
  echo "Run: gcloud auth login" >&2
  exit 1
fi

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
if [[ -z "${PROJECT_ID}" || "${PROJECT_ID}" == "(unset)" ]]; then
  echo "Error: No GCP project configured." >&2
  echo "Set PROJECT_ID=<your-project-id> or run: gcloud config set project <your-project-id>" >&2
  exit 1
fi

echo "==> Deploying ChatWeb"
echo "    Account : ${ACTIVE_ACCOUNT}"
echo "    Project : ${PROJECT_ID}"
echo "    Region  : ${REGION}"
echo "    Service : ${SERVICE}"
echo "    Repo    : ${REPO}"

echo "==> Ensuring required GCP APIs are enabled..."
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  --project="${PROJECT_ID}"

echo "==> Ensuring Artifact Registry repository exists..."
if ! gcloud artifacts repositories describe "${REPO}" \
  --location="${REGION}" \
  --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud artifacts repositories create "${REPO}" \
    --repository-format=docker \
    --location="${REGION}" \
    --description="ChatWeb container images" \
    --project="${PROJECT_ID}"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
IMAGE_TAG="$(date -u +%Y%m%d%H%M%S)"
IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/${SERVICE}:${IMAGE_TAG}"

echo "==> Building and pushing image via Cloud Build: ${IMAGE_URI}"
gcloud builds submit "${ROOT_DIR}" \
  --project="${PROJECT_ID}" \
  --config="${ROOT_DIR}/cloudbuild.yaml" \
  --substitutions="_REGION=${REGION},_REPO=${REPO},_SERVICE=${SERVICE},_IMAGE_TAG=${IMAGE_TAG},_MIN_INSTANCES=${MIN_INSTANCES},_MAX_INSTANCES=${MAX_INSTANCES},_MEMORY=${MEMORY},_CPU=${CPU}"

# Apply optional runtime env vars / secrets idempotently
UPDATE_ARGS=()
ENV_VARS=()
if [[ -n "${CORS_ORIGINS:-}" ]]; then
  ENV_VARS+=("CORS_ORIGINS=${CORS_ORIGINS}")
fi
if [[ ${#ENV_VARS[@]} -gt 0 ]]; then
  JOINED_ENV="$(IFS=,; echo "${ENV_VARS[*]}")"
  UPDATE_ARGS+=(--update-env-vars="${JOINED_ENV}")
fi

SECRETS=()
if [[ -n "${GEMINI_SECRET:-}" ]]; then
  SECRETS+=("GEMINI_API_KEY=${GEMINI_SECRET}:latest")
fi
if [[ -n "${OPENAI_SECRET:-}" ]]; then
  SECRETS+=("OPENAI_API_KEY=${OPENAI_SECRET}:latest")
fi
if [[ ${#SECRETS[@]} -gt 0 ]]; then
  JOINED_SECRETS="$(IFS=,; echo "${SECRETS[*]}")"
  UPDATE_ARGS+=(--update-secrets="${JOINED_SECRETS}")
fi

if [[ ${#UPDATE_ARGS[@]} -gt 0 ]]; then
  echo "==> Applying optional environment variables / secrets..."
  gcloud run services update "${SERVICE}" \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    "${UPDATE_ARGS[@]}"
fi

SERVICE_URL="$(gcloud run services describe "${SERVICE}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --format='value(status.url)')"

echo "==> Deployment complete!"
echo "    App URL        : ${SERVICE_URL}"
echo "    Health Check   : ${SERVICE_URL}/api/health"
echo "    Extension ZIP  : ${SERVICE_URL}/downloads/chatweb-extension.zip"
