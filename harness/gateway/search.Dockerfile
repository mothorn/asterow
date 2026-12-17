# syntax=docker/dockerfile:1
# Brave's own MCP server (@brave/brave-search-mcp-server 2.2.0, pinned by harness/mcp/brave/bun.lock) in its stateless HTTP
# mode. The Brave key is never in the image: the server reads it at start from the secret file BRAVE_API_KEY_FILE names.
FROM oven/bun:1.4.5-alpine AS deps
WORKDIR /brave
COPY mcp/brave/package.json mcp/brave/bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts

FROM node:26-alpine
WORKDIR /brave
COPY --from=deps /brave/node_modules ./node_modules
USER node
ENV NODE_ENV=production \
    BRAVE_MCP_TRANSPORT=http \
    BRAVE_MCP_HOST=0.0.0.0 \
    BRAVE_MCP_PORT=8080 \
    BRAVE_MCP_STATELESS=true \
    BRAVE_MCP_LOG_LEVEL=error \
    BRAVE_MCP_ENABLED_TOOLS="brave_llm_context brave_web_search" \
    BRAVE_MCP_ALLOWED_HOSTS=search \
    NODE_USE_ENV_PROXY=1
CMD ["node", "node_modules/@brave/brave-search-mcp-server/dist/index.js"]
