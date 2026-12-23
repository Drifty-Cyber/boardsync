# Boardsync web app and API (Next.js). Server-side settings (database, realtime
# URL, TRUST_PROXY) are read at request time, so one image fits every environment.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json /app/next.config.ts ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/public ./public
# Migrations and the clean-up command: node db/cli.mjs migrate|prune
COPY --from=build --chown=node:node /app/db ./db
USER node
EXPOSE 3000
CMD ["node_modules/.bin/next", "start"]
