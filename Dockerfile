FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json scoring.mjs rules.mjs store.mjs server.mjs ./
COPY --chown=node:node public ./public
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV PORT=3000 DB_PATH=/app/data/mahjong.db APP_ENV=production
EXPOSE 3000
CMD ["node","server.mjs"]
