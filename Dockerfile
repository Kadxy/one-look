FROM denoland/deno:2.9.9 AS builder

WORKDIR /app

COPY deno.json deno.lock ./
RUN deno install --frozen

COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src
RUN deno task build:web

FROM denoland/deno:alpine-2.9.9 AS runner

WORKDIR /app

ENV PORT=3000 \
    HOSTNAME=0.0.0.0

COPY server/deno.json server/deno.lock ./server/

USER deno

RUN deno install --frozen --config server/deno.json

COPY server/main.ts server/vault-store.ts ./server/
COPY src/lib/constants.ts src/lib/types.ts ./src/lib/

RUN deno install --frozen --cached-only --config server/deno.json --entrypoint server/main.ts

COPY --from=builder /app/dist ./dist

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
    CMD ["deno", "eval", "--no-config", "--no-lock", "fetch('http://127.0.0.1:' + (Deno.env.get('PORT') || '3000') + '/').then(r => Deno.exit(r.ok ? 0 : 1), () => Deno.exit(1));"]

CMD ["deno", "run", "--config", "server/deno.json", "--cached-only", "--allow-net", "--allow-read=/app/dist", "--allow-env=PORT,HOSTNAME,REDIS_URL,MAX_UPLOAD_SIZE_MB,NEXT_PUBLIC_MAX_UPLOAD_SIZE_MB,REDIS_DEBUG_MAINTENANCE,REDIS_EMIT_DIAGNOSTICS", "server/main.ts"]
