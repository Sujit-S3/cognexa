FROM node:22-alpine AS build
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY Server/package.json Server/package.json
COPY web/package.json web/package.json
RUN pnpm install --frozen-lockfile --filter cognexa-server... --filter web...
COPY Server Server
COPY web web
ENV VITE_API_URL=/api/v1
RUN pnpm --filter cognexa-server build \
  && pnpm --filter web build \
  && pnpm --filter cognexa-server deploy --prod /output

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
ENV APP_ENV=production
ENV REDIS_REQUIRED=true
ENV COOKIE_SECURE=true
ENV COGNEXA_WEB_DIST=/app/web-dist
WORKDIR /app
RUN apk update && apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --from=build --chown=node:node /output ./
COPY --from=build --chown=node:node /workspace/web/dist ./web-dist
USER node
EXPOSE 4000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["sh", "-c", "export COMMIT_SHA=${RENDER_GIT_COMMIT:-${COMMIT_SHA:-development}}; node dist/operations/migrate.js up && exec node dist/server.js"]
