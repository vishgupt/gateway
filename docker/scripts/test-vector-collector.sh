#!/usr/bin/env bash
set -euo pipefail

VECTOR_IMAGE="${VECTOR_IMAGE:-timberio/vector:0.39.0-alpine}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONFIG_PATH="${VECTOR_CONFIG:-docker/logging/vector/vector.yaml}"

docker run --rm \
  -v "${ROOT}/${CONFIG_PATH}:/etc/vector/vector.yaml:ro" \
  --entrypoint vector "$VECTOR_IMAGE" \
  validate --no-environment /etc/vector/vector.yaml

docker run --rm \
  -v "${ROOT}/${CONFIG_PATH}:/etc/vector/vector.yaml:ro" \
  --entrypoint vector "$VECTOR_IMAGE" \
  test /etc/vector/vector.yaml
