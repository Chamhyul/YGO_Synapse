FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c
WORKDIR /app
COPY transition/api/package.json transition/api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY transition/api/supabase-ca.crt ./
COPY operations/artwork-intake/*.cjs ./operations/artwork-intake/
COPY operations/wifi-preview/match-overframes.cjs ./operations/wifi-preview/
COPY public/vendor/opencv.js ./public/vendor/
COPY functions/services/artworkObjects.js ./functions/services/
USER node
ENV NODE_ENV=production NODE_EXTRA_CA_CERTS=/app/supabase-ca.crt
CMD ["node","operations/artwork-intake/cloud-job.cjs"]
