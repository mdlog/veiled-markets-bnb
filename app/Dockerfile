# Build context: the app/ folder.   docker build -t veiled-app app
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# The chain build: BNB Smart Chain testnet. VITE_FAUCET_URL is the keeper's public URL + /faucet (optional).
# The build records the content security policy that fits these values in dist/csp.json; server.mjs sends it.
ARG VITE_FAUCET_URL=
ARG VITE_RPC_URL=
ENV VITE_API=chain VITE_NETWORK=bsc-testnet VITE_FAUCET_URL=$VITE_FAUCET_URL VITE_RPC_URL=$VITE_RPC_URL
RUN npm run build

FROM node:22-slim
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY server.mjs csp.mjs ./
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server.mjs"]
