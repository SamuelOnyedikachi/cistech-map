FROM node:20-alpine

WORKDIR /app

# Create non-root user; su-exec drops to it after the entrypoint fixes volume ownership
RUN addgroup -g 1001 -S nodejs && adduser -S nodejs -u 1001 && apk add --no-cache su-exec

# Install dependencies
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy application code
COPY --chown=nodejs:nodejs . .

# Pristine copy of the bundled data, used to seed an empty data volume on first start
RUN cp -a /app/data /app/data-seed && chmod +x /app/docker-entrypoint.sh

# Data lives on the Coolify volume
VOLUME ["/app/data"]

ENV NODE_ENV=production
ENV PORT=3847

EXPOSE 3847

# Healthcheck for Coolify
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3847/health || exit 1

# Starts as root to chown /app/data, then runs the server as "nodejs" (uid 1001)
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
