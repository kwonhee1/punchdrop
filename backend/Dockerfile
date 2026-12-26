FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
USER node
# Node 24는 TypeScript를 빌드 없이 바로 실행한다
CMD ["node", "src/main.ts"]
