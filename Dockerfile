FROM node:22-bookworm-slim

WORKDIR /app/applet

RUN apt-get update && apt-get install -y --no-install-recommends \
  ca-certificates \
  python3 \
  make \
  g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm ci || npm install

COPY . .

RUN NODE_OPTIONS="--max-old-space-size=768" npm run build && mkdir -p /app/applet/data

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/applet/data
ENV WA_AUTO_CONNECT=true
ENV MIRROR_AUTO_START=true
ENV WA_PRINT_QR_IN_TERMINAL=false

VOLUME ["/app/applet/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.ts"]
