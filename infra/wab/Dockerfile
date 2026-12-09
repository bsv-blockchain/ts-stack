# ------------------------------------------------------------------------------
# 1) Builder Stage: builds TypeScript and compiles native modules
# ------------------------------------------------------------------------------
# Base version 24.22.3-alpine3.24; the digest is the authoritative build input.
FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS builder

# Install build tools for native modules (better-sqlite3)
RUN apk add --no-cache g++ make python3

WORKDIR /app

# Copy only the manifest files first for better caching
COPY package*.json ./
COPY tsconfig.json ./
RUN npm ci --ignore-scripts \
 && npm rebuild better-sqlite3

# Copy the source needed for the build
COPY src ./src

# Build the TypeScript project
RUN npm run build \
 && npm prune --omit=dev --ignore-scripts

# ------------------------------------------------------------------------------
# 2) Production Stage: minimal runtime image
# ------------------------------------------------------------------------------
FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

# Strip npm from the runtime image: the app runs via `node` (see CMD) and
# node:24-alpine's bundled npm ships its own HIGH-CVE deps (picomatch/undici)
# that we don't need at runtime. Install the reviewed Alpine libcrypto3/libssl3
# 3.5.10-r0 pin for CVE-2026-121482 and the BusyBox 1.37.0-r32 pin for CVE-2026-140044 in the same layer.
RUN apk add --no-cache \
    busybox-binsh=1.37.0-r32 \
    busybox=1.37.0-r32 \
    libcrypto3=3.5.10-r0 \
    libssl3=3.5.10-r0 \
    ssl_client=1.37.0-r32 \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

WORKDIR /app

# Copy package files for reference
COPY --chown=root:root --chmod=0444 package*.json ./

# Copy the compiled TypeScript output
COPY --from=builder --chown=root:root --chmod=0555 /app/dist ./dist

# Copy production node_modules from the pruned builder (including the compiled
# native bindings, but excluding compilers, test runners, and other dev tools).
COPY --from=builder --chown=root:root --chmod=0555 /app/node_modules ./node_modules

# Keep first-party and incorporated-material terms with the deployed image.
COPY LICENSE NOTICE PATENTS THIRD_PARTY_NOTICES.md /usr/share/licenses/ts-stack/
COPY LICENSES /usr/share/licenses/ts-stack/LICENSES
RUN chmod -R a=rX /usr/share/licenses/ts-stack
LABEL org.bsvblockchain.license.notice="/usr/share/licenses/ts-stack/THIRD_PARTY_NOTICES.md"

# Expose port
EXPOSE 8080

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "const port=process.env.PORT||'8080';fetch('http://127.0.0.1:'+port+'/info').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

# Start command — preload the OpenTelemetry bootstrap so auto-instrumentation
# patches modules before app code is imported.
CMD ["node", "--require", "./dist/telemetry.js", "dist/server.js"]
