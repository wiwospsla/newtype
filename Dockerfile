# NewType 笼子网关生产镜像：零外部 npm 依赖，只拷运行所需目录（不带 data/、黑板、聊天记录等）
FROM node:24-alpine

ENV NODE_ENV=production \
    CAGE_HOST=0.0.0.0 \
    CAGE_PORT=18900 \
    CAGE_DATA_DIR=/app/data

WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node cage-app ./cage-app
COPY --chown=node:node core ./core
COPY --chown=node:node tools ./tools
RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 18900
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:18900/api/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# 上游地址从环境变量 CAGE_UPSTREAM 读取（见 .env.example）
CMD ["node", "cage-app/proxy.mjs"]
