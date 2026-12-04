FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server ./server
COPY shared ./shared
COPY config ./config
COPY runtime ./runtime
ENV EASYREMOTE_PORT=9446
EXPOSE 9446
CMD ["node", "server/index.mjs"]
