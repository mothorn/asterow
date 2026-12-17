# syntax=docker/dockerfile:1
# The gateway and the egress proxy (one image, two commands). Built from harness/ with gateway/Dockerfile.dockerignore, so only
# the client's shared source and the gateway's own code go in: no secret, config, database or test file.
FROM oven/bun:1.4.5-alpine
WORKDIR /app
COPY package.json tsconfig.json ./
COPY src ./src
COPY gateway/src ./gateway/src
# The database volume mounts here; a new volume takes this folder's owner, so the gateway can write it as bun.
RUN mkdir -p /data && chown bun:bun /data
USER bun
ENV NODE_ENV=production
CMD ["bun", "gateway/src/server.ts"]
