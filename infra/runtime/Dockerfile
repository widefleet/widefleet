FROM rust:1.99.0-bookworm@sha256:59037199c44290f2befcdd58dcc540164763fc296950255aaefeef096a1866b0 AS toolchain

FROM toolchain AS sources
WORKDIR /source
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates

FROM sources AS native
RUN cargo build --locked --release --package platform-agent --bin platform-runtime

FROM sources AS wasm
# The app builder's service documentation, workflow graph and app icon modules.
RUN rustup target add wasm32-wasip1 \
    && cargo build --locked --profile wasm --package platform-service-docs-wasm --package platform-app-icons-wasm --package platform-workflow-graph-wasm --target wasm32-wasip1

FROM node:26.8.2-bookworm-slim@sha256:cd9f682fa2885cd1056e830424764158570061c59736a1da836bc3d73df095ae AS build
WORKDIR /source
RUN npm install --global pnpm@12.4.2
COPY tools/install-workerd.sh tools/
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && bash tools/install-workerd.sh
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm fetch
COPY . .
COPY --from=wasm /source/target/wasm32-wasip1/wasm/platform_service_docs_wasm.wasm /source/target/wasm32-wasip1/wasm/platform_app_icons_wasm.wasm /source/target/wasm32-wasip1/wasm/platform_workflow_graph_wasm.wasm target/wasm32-wasip1/wasm/
RUN pnpm install --offline --frozen-lockfile \
    && pnpm --filter @platform/app-runtime build \
    && pnpm --filter @platform/app-builder build

FROM debian:bookworm-slim@sha256:3783cc01769c7b2b1b83a5c5ad96c815348e28ed7da68e2e3687004faa906251
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY --from=build /source/.tools/workerd /usr/local/bin/workerd
COPY LICENSE /usr/share/licenses/widefleet/LICENSE
COPY infra/runtime/licenses/workerd /usr/share/licenses/workerd
COPY infra/runtime/licenses/celld /usr/share/licenses/celld-ltx
COPY crates/platform-cli/licenses/tsrs-LICENSE.txt /usr/share/licenses/tsrs/LICENSE
COPY crates/platform-cli/licenses/tsrs-NOTICE.txt /usr/share/licenses/tsrs/NOTICE
COPY --from=native /source/target/release/platform-runtime /usr/local/bin/platform-runtime
COPY --from=build /source/packages/app-runtime/dist/release.json /opt/widefleet-runtime/release.json
# The app builder runs from this image as its own Compose service.
COPY --from=build /source/packages/app-builder/dist /opt/widefleet-builder
RUN groupadd --gid 1000 widefleet && useradd --uid 1000 --gid widefleet --no-create-home widefleet \
    && mkdir -p /state /runtime-config && chown widefleet:widefleet /state /runtime-config
WORKDIR /state
USER widefleet
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/platform-runtime"]
