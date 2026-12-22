FROM node:22-slim
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
ENV NODE_ENV=production PORT=3000 DB_FILE=/data/data.db
RUN mkdir -p /data
EXPOSE 3000
CMD ["node","--no-warnings","server.js"]
