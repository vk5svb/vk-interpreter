# Sabha Interpreter as a container: for Google Cloud Run (the "Firebase" route), a Google Compute Engine
# machine, or any other host that runs containers. Render does not need this file.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY public ./public
# where the saved conversation and guide actions are kept; mount a disk here to keep them across restarts
RUN mkdir -p /data && chown node:node /data
ENV PORT=8080 DATA_DIR=/data
EXPOSE 8080
USER node
CMD ["node", "server/index.js"]
