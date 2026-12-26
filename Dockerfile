# syntax=docker/dockerfile:1.7

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS builder
WORKDIR /app

# Cache npm install on manifests.
COPY package.json package-lock.json ./
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/shared/package.json packages/shared/

RUN npm ci --ignore-scripts

# Sources.
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/server packages/server
COPY packages/web packages/web

# Build the SolidJS SPA into packages/web/dist.
RUN npm run build --workspace @plainspace/web

# ---

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS prod-deps
WORKDIR /app

# Install only the server workspace's runtime graph. tsx is intentionally a
# runtime dependency while the server executes TypeScript source; frontend
# build tools, tests, linters, and Drizzle Kit stay out of the final image.
COPY package.json package-lock.json ./
COPY packages/server/package.json packages/server/
COPY packages/shared/package.json packages/shared/
RUN npm ci --omit=dev --ignore-scripts --workspace @plainspace/server && \
    npm cache clean --force

# ---

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    TRUST_PROXY=1 \
    PLAINSPACE_KEYS_DIR=/keys

# Copy the runtime dependency graph and only the source/artifacts needed to
# migrate and serve. The TypeScript runtime remains the KISS choice until the
# shared workspace is published from dist rather than source.
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json packages/shared/
COPY --from=builder /app/packages/shared/src packages/shared/src
COPY --from=builder /app/packages/server/package.json packages/server/
COPY --from=builder /app/packages/server/src packages/server/src
COPY --from=builder /app/packages/server/drizzle packages/server/drizzle
COPY --from=builder /app/packages/web/dist packages/web/dist

COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh

# The app only reads /app, so it stays root-owned: the runtime user can't
# modify its own code or node_modules, and no `chown -R` layer duplicates them.
# Fixed uid/gid: self-host stacks hand the app files (e.g. a database password)
# owned by it. Keys missing from the environment are generated into /keys on
# first boot (docker/entrypoint.sh); mount a volume there and back it up.
RUN chmod +x /usr/local/bin/entrypoint.sh && \
    addgroup -S -g 10001 app && adduser -S -u 10001 -G app app && \
    install -d -o app -g app -m 0700 /keys

USER app

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
