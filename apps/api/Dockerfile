FROM node:20-slim AS build
WORKDIR /app
COPY apps/api/package.json apps/api/yarn.lock ./
RUN yarn install --frozen-lockfile
COPY apps/api/tsconfig.json ./
COPY apps/api/src ./src
RUN yarn build

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production
COPY apps/api/package.json apps/api/yarn.lock ./
RUN yarn install --frozen-lockfile --production
COPY --from=build /app/dist ./dist
VOLUME ["/app/data"]
ENV DATABASE_PATH=/app/data/payments.json
EXPOSE 8787
CMD ["node", "dist/index.js"]
