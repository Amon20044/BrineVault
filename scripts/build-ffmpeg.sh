#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
file="$context/ffmpeg-9.1.tar.xz"
if [ "$#" -eq 1 ]; then
  cp "$1" "$file"
else
  curl --fail --location --proto '=https' --proto-redir '=https' --retry 2 \
    https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz --output "$file"
fi
cp "$root/Dockerfile.ffmpeg" "$context/Dockerfile"
docker build --tag brinevault-ffmpeg:9.1 "$context"
