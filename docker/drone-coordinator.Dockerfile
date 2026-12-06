# Dockerfile for Drone Coordinator
# Uses multi-stage build: first build with pnpm, then copy artifacts

# Stage 1: Build all packages
FROM node:22-alpine AS builder

# Install build dependencies for native Node.js modules (node-pty, better-sqlite3)
RUN apk add --no-cache python3 make g++

WORKDIR /app

# Copy package files
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./

# Copy all package sources
COPY drone-core ./drone-core
COPY drone-common ./drone-common
COPY drone-swarm-common ./drone-swarm-common
COPY drone-extension-ui-types ./drone-extension-ui-types
COPY drone-coordinator-ui ./drone-coordinator-ui
COPY drone-coordinator ./drone-coordinator
COPY drone-beacon ./drone-beacon
COPY drone-agent ./drone-agent

# Install and build using pnpm
RUN corepack enable pnpm && pnpm install --frozen-lockfile && pnpm build

# Stage 2: Runtime
FROM node:22-alpine

# Install openssl for TLS certificate generation
RUN apk add --no-cache openssl

WORKDIR /app

# Copy ALL artifacts from builder
COPY --from=builder /app/drone-coordinator ./drone-coordinator
COPY --from=builder /app/drone-beacon ./drone-beacon
COPY --from=builder /app/drone-agent ./drone-agent
COPY --from=builder /app/drone-core ./drone-core
COPY --from=builder /app/drone-common ./drone-common
COPY --from=builder /app/drone-swarm-common ./drone-swarm-common
COPY --from=builder /app/node_modules ./node_modules

# The coordinator serves its web UI from the bundled drone-coordinator/dist/ui
# directory (written by scripts/copy-ui.mjs in the build stage). The
# drone-coordinator-ui package is not published and is not copied into this
# stage, so drop the dangling workspace symlink the wholesale coordinator copy
# carries from the builder's pnpm install.
RUN rm -rf /app/drone-coordinator/node_modules/drone-coordinator-ui \
    /app/node_modules/.pnpm/node_modules/drone-coordinator-ui

# Create config directory and set ownership
RUN mkdir -p /config && chown -R node:node /config

# Set working directory
WORKDIR /app/drone-coordinator

# Expose the port
EXPOSE 3456

# Run the coordinator via the bin shim (ADR 154: shims are the canonical
# entry point; the module itself does not self-invoke).
CMD ["node", "bin/drone-coordinator", "--config-dir", "/config"]