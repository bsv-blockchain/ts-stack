# Base version 24.22.3-alpine3.24; the digest is the authoritative build input.
FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build

RUN apk add --no-cache g++ make python3

WORKDIR /app

COPY package*.json ./
RUN npm ci --ignore-scripts \
 && npm rebuild better-sqlite3

COPY tsconfig.json ./
COPY src ./src
RUN npm run build \
 && npm prune --omit=dev

FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

# Install the reviewed Alpine libcrypto3/libssl3 3.5.10-r0 pin for
# CVE-2026-121482, and nginx 1.30.9-r0 for the HTTP/2 fixes in
# CVE-2026-123633 and CVE-2026-123007 and the upstream 1.30.9 security fixes.
RUN apk add --no-cache \
    busybox-binsh=1.37.0-r32 \
    busybox=1.37.0-r32 \
    libcrypto3=3.5.10-r0 \
    libssl3=3.5.10-r0 \
    nginx=1.30.9-r0 \
    ssl_client=1.37.0-r32 \
 && chown -R node:node /var/lib/nginx

COPY ./nginx.conf /etc/nginx/nginx.conf

WORKDIR /app

COPY --from=build --chown=root:root --chmod=0444 /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/out ./out

# Keep first-party and incorporated-material terms with the deployed image.
COPY LICENSE NOTICE PATENTS THIRD_PARTY_NOTICES.md /usr/share/licenses/ts-stack/
COPY LICENSES /usr/share/licenses/ts-stack/LICENSES
RUN chmod -R a=rX /usr/share/licenses/ts-stack
LABEL org.bsvblockchain.license.notice="/usr/share/licenses/ts-stack/THIRD_PARTY_NOTICES.md"

# The service starts directly with Node, so the runtime image does not retain
# npm or its unrelated dependency graph.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD ["node", "-e", "const role=(process.env.WALLET_INFRA_ROLE||'all').toLowerCase();const nginx=role!=='monitor'&&(process.env.ENABLE_NGINX??'true')==='true';const port=nginx?'8080':role==='monitor'?(process.env.WALLET_STORAGE_MONITOR_ADMIN_PORT||process.env.ADMIN_PORT):(process.env.HTTP_PORT||'8081');if(!port){process.kill(1,0);process.exit(0)}const path=role==='monitor'?'/healthz':'/';fetch('http://127.0.0.1:'+port+path).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

CMD ["node", "--import", "./out/src/telemetry.js", "out/src/index.js"]
