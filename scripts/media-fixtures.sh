#!/bin/sh
# Reproduce original synthetic test fixtures. This external encoder is only used by this script.
set -eu
mkdir -p fixtures/media
generate() {
  docker run --rm --pull=never --network none --read-only --user 65534:65534 --pids-limit 48 \
    --cap-drop ALL --cpus 2 --memory 256m --security-opt no-new-privileges --entrypoint /ffmpeg \
    mwader/static-ffmpeg:9.1@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9 \
    -nostdin -loglevel error -f lavfi -i 'testsrc2=size=160x90:rate=8' -f lavfi -i 'sine=frequency=440:sample_rate=48000' \
    -t 1.5 -threads 2 "$@" pipe:1
}
generate -c:v libvpx-vp9 -c:a libopus -f webm > fixtures/media/signal.webm
generate -c:v libx264 -c:a aac -movflags frag_keyframe+empty_moov -f mp4 > fixtures/media/signal.mp4
tone() {
  docker run --rm --pull=never --network none --read-only --user 65534:65534 --pids-limit 48 \
    --cap-drop ALL --cpus 2 --memory 256m --security-opt no-new-privileges --entrypoint /ffmpeg \
    mwader/static-ffmpeg:9.1@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9 \
    -nostdin -loglevel error -f lavfi -i 'sine=frequency=440:sample_rate=44100' -t 2 -ac 2 -threads 2 "$@" pipe:1
}
tone -c:a flac -f flac > fixtures/media/tone.flac
tone -c:a libmp3lame -f mp3 > fixtures/media/tone.mp3
