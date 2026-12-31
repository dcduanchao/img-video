# Stage 1: 构建 Vue 3 前端
FROM node:24-bookworm-slim AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
COPY server/dramaPatch.mjs ./server/dramaPatch.mjs
COPY server/comfyEndpoints.mjs ./server/comfyEndpoints.mjs
COPY server/assetExtraction.mjs ./server/assetExtraction.mjs
COPY server/productionScenes.mjs ./server/productionScenes.mjs
COPY server/referenceBindings.mjs ./server/referenceBindings.mjs
RUN npm run build

# Stage 2: 轻量生产运行镜像（仅依赖 Node 24 内置模块与 ffmpeg）
FROM node:24-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    TZ=Asia/Shanghai

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates tzdata \
  && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY server.mjs ./
COPY server ./server
COPY --from=builder /app/dist ./dist
COPY skills ./skills-builtin

RUN mkdir -p /app/storage /app/skills

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
