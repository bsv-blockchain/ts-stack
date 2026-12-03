# ---- Build stage ----
# Base version 24.22.3-alpine3.24; the digest is the authoritative build input.
FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS builder

WORKDIR /app

# Native deps (better-sqlite3) compile from source on Alpine (musl, no prebuilt
# binaries) — needs python3/make/g++.
RUN apk add --no-cache g++ make python3

# Copy package files first for better layer caching
COPY package*.json ./
COPY tsconfig*.json ./
COPY knexfile.ts ./

# Install without running arbitrary dependency lifecycle scripts, then compile
# the one allowlisted native module required by the service.
RUN npm ci --ignore-scripts \
 && npm rebuild better-sqlite3

# Copy source code required for compilation
COPY src ./src

# Build the TypeScript project
RUN npm run build

# Copy compiled knexfile.js to /app root (where imports like '../../knexfile.js' expect it)
RUN cp out/knexfile.js ./knexfile.js

# ---- Production stage ----
FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

WORKDIR /app

# Copy package files and install production deps only.
# better-sqlite3 compiles from source on Alpine; add the toolchain just for the
# install, then remove it in the same layer to keep the image slim. Keep the
# reviewed Alpine libcrypto3/libssl3 3.5.10-r0 pin for CVE-2026-121482 and the BusyBox 1.37.0-r32 pin for CVE-2026-140044 after
# removing the disposable toolchain.
COPY --chown=root:root --chmod=0444 package*.json ./
RUN apk add --no-cache --virtual .build-deps g++ make python3 \
 && apk add --no-cache \
    busybox=1.37.0-r32 \
    busybox-binsh=1.37.0-r32 \
    libcrypto3=3.5.10-r0 \
    libssl3=3.5.10-r0 \
    ssl_client=1.37.0-r32 \
 && npm ci --omit=dev --ignore-scripts \
 && npm rebuild better-sqlite3 \
 && apk del .build-deps \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# Copy built output from builder
COPY --from=builder --chown=root:root --chmod=0555 /app/out ./out
COPY --from=builder --chown=root:root --chmod=0444 /app/knexfile.js ./knexfile.js

# Keep first-party and incorporated-material terms with the deployed image.
COPY LICENSE NOTICE PATENTS THIRD_PARTY_NOTICES.md /usr/share/licenses/ts-stack/
COPY LICENSES /usr/share/licenses/ts-stack/LICENSES
RUN chmod -R a=rX /usr/share/licenses/ts-stack
LABEL org.bsvblockchain.license.notice="/usr/share/licenses/ts-stack/THIRD_PARTY_NOTICES.md"

# The Node process serves HTTP and WebSocket traffic directly. Operators can
# place a platform/load-balancer proxy in front of the container.
EXPOSE 8080

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "const port=process.env.PORT||process.env.HTTP_PORT||'8080';fetch('http://127.0.0.1:'+port+'/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

# Start the app with the OpenTelemetry bootstrap preloaded (ESM --import) so
# auto-instrumentation patches modules before they are imported.
CMD [ "node", "--import", "./out/src/telemetry.js", "out/src/index.js" ]
