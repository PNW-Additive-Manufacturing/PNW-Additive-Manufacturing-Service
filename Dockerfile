# Stage 1: Dependencies
FROM node:22-alpine AS deps

WORKDIR /app

# Copy package files
COPY package.json package-lock.json* ./
COPY ./PDFs ./PDFs

# Install all dependencies from package-lock.json (dev + production) and build
RUN npm ci && npm cache clean --force

# Stage 2: Builder
FROM node:22-alpine AS builder

WORKDIR /app

# Copy package files
COPY --from=deps /app ./ 
COPY . .

RUN npm run build

# Stage 3: Runner
FROM node:22-alpine AS runner

WORKDIR /app

# Install curl for healthcheck
RUN apk add --no-cache curl

# Set production environment
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Copy only necessary files. node_modules, public and the config stay owned by root. The built
# app in .next is owned by the unprivileged "node" user (uid 1000) because next start writes
# .next/cache at run time.
COPY --from=builder /app/public ./public
COPY --from=builder /app/package.json ./package.json
# next start reads some options (poweredByHeader among them) from the config file at run time.
# Without the file in this image those options silently fall back to their defaults.
COPY --from=builder /app/next.config.js ./next.config.js
COPY --from=builder /app/node_modules ./node_modules

# Built application. .next/cache (image optimizer and fetch cache) is written at run time.
COPY --from=builder --chown=node:node /app/.next ./.next

# Default upload location. In production UPLOAD_DIR normally points at a mounted volume; that
# volume must be owned by uid 1000 (see the deploy notes) because a mount hides this directory.
RUN mkdir -p /app/uploads && chown node:node /app/uploads

# Run as an unprivileged user
USER node

# Expose port
EXPOSE 3000

# Start the application
ENTRYPOINT ["npm", "run", "start"]
