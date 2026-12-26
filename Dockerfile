FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PARSER_BIND_HOST=0.0.0.0 \
    PARSER_PORT=8788

RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --chown=node:node package.json ./package.json
COPY --chown=node:node src ./src
USER node
EXPOSE 8788
CMD ["node", "src/main.mjs"]
