#!/bin/sh
# Run against an exported source tree with already reviewed scanner versions.
set -eu
export TRIVY_DISABLE_TELEMETRY=true TRIVY_NO_PROGRESS=true
gitleaks version | grep -F '8.30.1'
trivy --version | grep -F '0.77.0'
gitleaks dir --redact --no-banner .
trivy fs --scanners vuln --exit-code 1 --skip-dirs target --skip-dirs browser-codec/target .
if [ "${1:-}" = "--images" ]; then
  for name in brinevault:0.1.0 brinevault-ffmpeg:9.1 brinevault-rustfs:1.1.0; do
    trivy image --scanners vuln --image-src docker --exit-code 1 "$name"
  done
fi
