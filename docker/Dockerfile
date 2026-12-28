# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:24.22.1-bookworm-slim@sha256:1681862882da07ee5476fee047bcf34138833f1df42633bb25bcb0f438d5bf3d

FROM ${NODE_IMAGE} AS web
# The pinned wallet core is a public Git dependency. Resolve npm's GitHub
# SSH URL through HTTPS so clean builds need neither SSH keys nor a login.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN git config --global url."https://github.com/".insteadOf ssh://git@github.com/ && git config --global --add url."https://github.com/".insteadOf git@github.com:
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM ${NODE_IMAGE} AS server
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# The engine and its packages for each architecture, as engine/package-lock.json pins them.
FROM ${NODE_IMAGE} AS engine
WORKDIR /opt/beignet
COPY engine/package.json engine/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
# Asset wallets run with a module beside the engine. Its two packages are not on
# npm yet: a local build takes their tarballs from vendor/, which Git ignores.
# Without them the app offers no asset wallet. The engine loads no module that
# its group or anyone else could write.
COPY engine/assets/loader.js vendor* /tmp/assets/
RUN if ls /tmp/assets/*.tgz 2>/dev/null; then \
      npm install --no-save --omit=dev --no-audit --no-fund /tmp/assets/*.tgz \
      && install -D -m 0644 /tmp/assets/loader.js assets/loader.js; \
    fi
# The lock does not cover SQLite's binary, which its install script downloads from GitHub.
# These sums change with better-sqlite3 and with Node's major version.
RUN echo "$(node -p "({ arm64: '9205c98574900414ce2f9c74b1c3b77054c99e90eef1bd23e44a8854e347ce18', x64: '45cb92a176fb758533db6d9a343acdfc73e4de27ac4c20a0cb2a6fb5be3e84f2' })[process.arch]")  node_modules/better-sqlite3/build/Release/better_sqlite3.node" | sha256sum -c
# Both native modules are optional packages, and npm leaves out one it cannot
# install without failing. Load them here, not at a wallet's first start.
RUN node -e "const load = name => require(require.resolve(name, { paths: [require.resolve('beignet')] })); new (load('better-sqlite3'))(':memory:').prepare('select 1').get(); load('@number0/iroh/index.js')"
COPY scripts/apply-engine-patches.mjs scripts/engine-startup.mjs ./
RUN node ./apply-engine-patches.mjs /opt/beignet/node_modules/beignet
COPY scripts/check-asset-module.mjs ./
RUN node ./check-asset-module.mjs /opt/beignet

FROM ${NODE_IMAGE}
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION} BIND_HOST=0.0.0.0 NODE_ENV=production PUBLIC_DIR=/app/dist DATA_DIR=/data BEIGNET_BIN=/opt/beignet/node_modules/beignet/dist/cli/cli.js
# Use umbrelOS's LAN resolver for .local names and Docker DNS for other services.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates gosu libnss-mdns \
    && sed -i 's/^hosts:.*/hosts:          files mdns4_minimal dns/' /etc/nsswitch.conf \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=server /app/server/node_modules ./server/node_modules
COPY server ./server
COPY --from=engine /opt/beignet /opt/beignet
COPY --from=web /app/dist ./dist
COPY --from=web /app/package.json ./package.json
COPY --from=web /app/node_modules/@beignet/wallet-core ./node_modules/@beignet/wallet-core
COPY --from=web /app/web/platform/walletClient.ts ./web/platform/walletClient.ts
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
