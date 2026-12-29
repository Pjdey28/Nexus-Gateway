FROM node:22-alpine AS build
WORKDIR /workspace

RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
RUN pnpm install --frozen-lockfile
COPY prisma ./prisma
RUN pnpm prisma:generate
RUN pnpm build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

RUN corepack enable \
    && addgroup -S nexus && adduser -S nexus -G nexus

COPY --from=build --chown=nexus:nexus /workspace/node_modules ./node_modules
COPY --from=build --chown=nexus:nexus /workspace/apps/gateway ./apps/gateway
COPY --from=build --chown=nexus:nexus /workspace/apps/worker ./apps/worker
COPY --from=build --chown=nexus:nexus /workspace/packages ./packages
COPY --from=build --chown=nexus:nexus /workspace/package.json ./package.json
COPY --from=build --chown=nexus:nexus /workspace/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=build --chown=nexus:nexus /workspace/tsconfig.base.json ./tsconfig.base.json
COPY --from=build --chown=nexus:nexus /workspace/prisma ./prisma

USER nexus
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["sh", "-c", "pnpm prisma:migrate:deploy && node apps/gateway/dist/index.js"]
