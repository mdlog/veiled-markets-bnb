# Build context: the repository root (the keeper reads abi/ and contracts/deployments/).
#   docker build -f keeper/Dockerfile -t veiled-keeper .
FROM node:22-slim
WORKDIR /app
COPY keeper/package.json keeper/package-lock.json ./keeper/
RUN cd keeper && npm ci --omit=optional
COPY abi ./abi
COPY contracts/deployments ./contracts/deployments
COPY keeper ./keeper
WORKDIR /app/keeper
ENV NETWORK=bsc-testnet PORT=8787
EXPOSE 8787
# node runs the file itself (not through npx), so a stop signal reaches it and the loop ends cleanly
CMD ["node", "--import", "tsx", "src/main.ts"]
