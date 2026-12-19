FROM node:24-bookworm-slim AS dependencies
ARG TARGETARCH
WORKDIR /app
COPY package*.json ./
# Use npm's prebuilt SQLite binary when available. Compile locally if the
# upstream download is unavailable. The compiler stays in this stage.
RUN --mount=type=cache,target=/root/.npm,id=homeworkhub-npm-${TARGETARCH} \
    npm ci --omit=dev --no-audit || ( \
      apt-get update && apt-get install -y --no-install-recommends python3 make g++ && \
      npm_config_nodedir=/usr/local npm_config_build_from_source=true npm ci --omit=dev --no-audit )

FROM node:24-bookworm-slim

ARG APP_VERSION=dev
ENV NODE_ENV=production
ENV PORT=4174
ENV TZ=Asia/Shanghai
ENV APP_VERSION=${APP_VERSION}

WORKDIR /app

COPY package*.json ./
COPY --from=dependencies /app/node_modules ./node_modules

COPY server.mjs db.mjs ./
COPY lib ./lib
COPY scripts/backup-db.mjs scripts/reset-admin.mjs ./scripts/
COPY public ./public
COPY fonts ./fonts
COPY LICENSE THIRD_PARTY_NOTICES.md ./

RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 4174

CMD ["node", "server.mjs"]
