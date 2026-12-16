# Build stages run on $BUILDPLATFORM: safe only while no production dependency is native.
# If one is added, move the deps stage back to the target platform.
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Numeric, not `USER node`: Kubernetes runAsNonRoot cannot verify a user name.
USER 1000:1000
EXPOSE 3000
ENV SERVARR_MCP_TRANSPORT=http
# `*` listens on every interface, IPv4 and IPv6, so a port mapping or Service can reach it.
ENV SERVARR_MCP_HOST=*
CMD ["node", "dist/index.js"]
