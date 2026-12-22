FROM rust:1.100.1-alpine3.24@sha256:8dff9d92dbf2ec89a5f1dca2cc9f1e8fff245268023e8697a1c219c5c175f31d AS build
RUN apk add --no-cache musl-dev=1.2.6-r3 pkgconf=2.5.1-r0 zlib=1.4-r0 zlib-dev=1.4-r0 libcrypto3=3.5.10-r0 libssl3=3.5.10-r0 openssl-dev=3.5.10-r0
WORKDIR /build
COPY Cargo.lock Cargo.toml ./
COPY crates ./crates
RUN RUSTFLAGS="-C target-feature=-crt-static" cargo build --offline --release --locked --bin bv-engine && \
    mkdir /runtime && cp -L /lib/ld-musl-*.so.1 /usr/lib/libgcc_s.so.1 /usr/lib/libstdc++.so.6 /usr/lib/libcrypto.so.3 /usr/lib/libz.so.1 /runtime/

FROM node:26.15.1-alpine3.24@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f AS node
FROM scratch
COPY --from=build /runtime/ /lib/
COPY --from=node /usr/local/bin/node /bin/node
WORKDIR /app
COPY --from=build /build/target/release/bv-engine ./target/release/bv-engine
COPY src ./src
COPY migrations ./migrations
COPY models ./models
COPY packages/sdk ./packages/sdk
COPY examples/web ./examples/web
COPY brand ./brand
COPY LICENSE ./
COPY deploy/start.mjs ./deploy/start.mjs
COPY --chown=10001:10001 deploy/empty/ /data/
USER 10001:10001
ENV BV_ENGINE=rust
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=4s CMD ["/bin/node","-e","fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1))"]
ENTRYPOINT ["/bin/node","deploy/start.mjs"]
