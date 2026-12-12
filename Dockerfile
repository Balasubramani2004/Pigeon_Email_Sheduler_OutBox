FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit
COPY server ./server
COPY shared ./shared
COPY web ./web
COPY index.html tsconfig.json vite.config.ts postcss.config.cjs tailwind.config.cjs ./
RUN npm run build
USER node
CMD ["node","--import","tsx","server/api.ts"]
