FROM node:22-bookworm-slim

ARG APP_VERSION=dev
ENV NODE_ENV=production
ENV PORT=4174
ENV TZ=Asia/Shanghai
ENV APP_VERSION=${APP_VERSION}

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY server.mjs db.mjs ./
COPY lib ./lib
COPY scripts/backup-db.mjs ./scripts/backup-db.mjs
COPY public ./public
COPY fonts ./fonts
COPY LICENSE THIRD_PARTY_NOTICES.md ./

RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 4174

CMD ["node", "server.mjs"]
