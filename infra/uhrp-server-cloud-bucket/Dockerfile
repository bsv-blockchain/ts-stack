# ── Stage 1: build ──────────────────────────────────────────
# Base version 24.22.3-alpine3.24; the digest is the authoritative build input.
FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build

# better-sqlite3 13 has no musl prebuilt for this Node 24 image. Keep the
# compiler toolchain in the disposable build stage so both audited rebuilds
# produce the native binding without adding build tools to the runtime image.
RUN apk add --no-cache g++ make python3

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts \
 && npm rebuild better-sqlite3

COPY tsconfig.json ./
COPY src/ ./src/

RUN npm run build
RUN npm ci --omit=dev --ignore-scripts \
 && npm rebuild better-sqlite3

# ── Stage 2: production ────────────────────────────────────
FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

# Strip npm from the runtime image: the app runs via `node` (see CMD) and
# node:24-alpine's bundled npm ships its own HIGH-CVE deps (picomatch/undici)
# that we don't need at runtime. Install the reviewed Alpine libcrypto3/libssl3
# 3.5.10-r0 pin for CVE-2026-121482 and the BusyBox 1.37.0-r32 pin for CVE-2026-140044 in the same layer.
RUN apk add --no-cache \
    busybox=1.37.0-r32 \
    busybox-binsh=1.37.0-r32 \
    libcrypto3=3.5.10-r0 \
    libssl3=3.5.10-r0 \
    ssl_client=1.37.0-r32 \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

ARG APP_COMMIT
ARG APP_VERSION
ENV APP_COMMIT=${APP_COMMIT} APP_VERSION=${APP_VERSION}

WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/out ./out
COPY --from=build /app/package.json ./
COPY public/ ./public/

# Keep first-party and incorporated-material terms with the deployed image.
COPY LICENSE NOTICE PATENTS THIRD_PARTY_NOTICES.md /usr/share/licenses/ts-stack/
COPY LICENSES /usr/share/licenses/ts-stack/LICENSES
RUN chmod -R a=rX /usr/share/licenses/ts-stack
LABEL org.bsvblockchain.license.notice="/usr/share/licenses/ts-stack/THIRD_PARTY_NOTICES.md"

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "const port=process.env.HTTP_PORT||'8080';fetch('http://127.0.0.1:'+port+'/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

# Preload the OpenTelemetry bootstrap so auto-instrumentation patches modules
# before app code is imported.
CMD ["node", "--require", "./out/src/telemetry.js", "--max-http-header-size=512000", "out/src/index.js"]
