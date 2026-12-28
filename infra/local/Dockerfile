FROM rust:1.99.0-bookworm@sha256:59037199c44290f2befcdd58dcc540164763fc296950255aaefeef096a1866b0 AS cli
WORKDIR /source
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
COPY packages/app-runtime/types ./packages/app-runtime/types
RUN cargo build --locked --release --package platform-cli

FROM node:26.8.2-bookworm-slim@sha256:cd9f682fa2885cd1056e830424764158570061c59736a1da836bc3d73df095ae
RUN npm install --global pnpm@12.4.2
WORKDIR /workspace
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @platform/control-plane build
COPY --from=cli /source/target/release/widefleet /tmp/widefleet
COPY --from=app-platform-runtime:0.1.0 /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN archive="$(node tools/package-cli.ts --binary /tmp/widefleet --output /opt/widefleet)" \
    && ln -s "${archive%.tar.gz}/widefleet" /usr/local/bin/widefleet \
    && /usr/local/bin/widefleet --version
WORKDIR /workspace/apps/control-plane
