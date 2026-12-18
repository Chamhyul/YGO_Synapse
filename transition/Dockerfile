FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS ui
WORKDIR /source
COPY public/ ./public/
COPY transition/prepare-preview.cjs ./transition/prepare-preview.cjs
COPY transition/api/public-assets.cjs ./transition/api/public-assets.cjs
RUN node transition/prepare-preview.cjs

FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c
WORKDIR /app/api
COPY transition/api/package.json transition/api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --chown=node:node transition/api/ ./
COPY public/backend/inventory-state.js /public/backend/inventory-state.js
COPY public/card-name-autocomplete.js /public/card-name-autocomplete.js
COPY public/vendor/ui/1c892e8a26f8b37e51cd118e4cc61d864de6e4fc1f1df5d3386bdfe5277a0b7f.js /public/vendor/ui/
COPY functions/services/migrationService.js functions/services/inventoryImportRequests.js /functions/services/
COPY functions/services/publicReadTransport.js /functions/services/
COPY card-service/src/services/illustrationAccess.js card-service/src/services/illustrationDelivery.js /card-service/src/services/
COPY functions/services/membershipPolicy.js functions/services/requestAccount.js /functions/services/
COPY functions/services/supabaseMembershipProviders.js functions/services/supabaseMembershipVerification.js functions/services/supabaseMembershipLocks.js functions/services/supabaseMembershipClaimsDispatch.js /functions/services/
COPY functions/integrations/discordMembership.js functions/integrations/youtubeMembership.js /functions/integrations/
COPY functions/config/discordRedirects.js /functions/config/
COPY functions/scrapers/deckScraper.js /functions/scrapers/
COPY functions/integrations/googleSheets.js /functions/integrations/
COPY transition/supabase/migrations/20261030071800_link_existing_images_only.sql /app/migrations/20261030071800_link_existing_images_only.sql
COPY transition/prepare-parser.cjs /app/transition/prepare-parser.cjs
COPY card-service/src/scrapers/cardScraper.js /app/card-service/src/scrapers/cardScraper.js
COPY card-service/src/utils/text.js card-service/src/utils/cardSchema.js /app/card-service/src/utils/
RUN mkdir -p /app/transition/api && node /app/transition/prepare-parser.cjs && cp /app/transition/api/crawler/* /app/api/crawler/
COPY --from=ui --chown=node:node /source/previews/supabase-transition/site/ /app/web/
USER node
ENV NODE_ENV=production PORT=8080 NODE_EXTRA_CA_CERTS=/app/api/supabase-ca.crt
EXPOSE 8080
CMD ["node", "server.cjs"]
