FROM node:22-bookworm-slim@sha256:d649c27dae7ba0137b3cef5dd75baa422c08dc3d9e3fc0c23dfb172dc3cc6436

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg && \
    install -m 0755 -d /etc/apt/keyrings && \
    curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg && \
    chmod a+r /etc/apt/keyrings/docker.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian bookworm stable" \
      > /etc/apt/sources.list.d/docker.list && \
    apt-get update && \
    apt-get install -y --no-install-recommends \
      docker-ce-cli docker-compose-plugin git make openssh-client python3 && \
    rm -rf /var/lib/apt/lists/*

RUN npm install -g \
    @anthropic-ai/claude-code@2.1.353 \
    @openai/codex@0.179.0

# --dangerously-skip-permissions refuses to run as root/sudo, so run as the
# image's built-in "node" user. Compose adds the host docker socket GID at
# runtime, avoiding a host-specific rebuild.
RUN mkdir -p /home/node/.claude /home/node/.codex && \
    chown -R node:node /home/node/.claude /home/node/.codex

WORKDIR /app
COPY server.js claude-catalog.js model-routing.js history.js usage.js codex-options.js codex-rate-limits.js agent-errors.js local-ai-mcp-health.js local-ai-proxy-repair.js \
  configure-git-workspace.js configure-local-ai-mcp.js bootstrap.js package.json ./
RUN chown -R node:node /app

# Match the host owner for read-only session mounts, including private 0700/0600
# paths created by Codex. Keep the service unprivileged and preserve source modes.
ARG BRIDGE_UID=1000
ARG BRIDGE_GID=1000
RUN test "$BRIDGE_UID" -gt 0 && test "$BRIDGE_GID" -gt 0 && \
    if [ "$(id -g node)" != "$BRIDGE_GID" ]; then groupmod -g "$BRIDGE_GID" node; fi && \
    if [ "$(id -u node)" != "$BRIDGE_UID" ]; then usermod -u "$BRIDGE_UID" -g "$BRIDGE_GID" node; fi && \
    chown -R node:node /home/node /app

USER node

EXPOSE 8099
CMD ["node", "bootstrap.js"]
