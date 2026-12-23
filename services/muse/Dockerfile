FROM node:22-alpine

ENV NODE_ENV=production \
    MUSE_HOST=0.0.0.0 \
    BOT_ALLOW_REMOTE=1 \
    MUSE_PORT=18783 \
    MUSE_MODEL=muse-spark-1.3 \
    MUSE_UPSTREAM_URL=https://api.meta.ai/v1 \
    HOME=/tmp \
    TMPDIR=/tmp

WORKDIR /app
COPY --chown=node:node server.mjs /app/server.mjs

USER node
EXPOSE 18783

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.MUSE_PORT || '18783') + '/health').then(r => r.ok ? r.json() : Promise.reject(new Error('bad status'))).then(d => { if (!d.ok) process.exit(1); }).catch(() => process.exit(1))"]

CMD ["node", "/app/server.mjs"]
