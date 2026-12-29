FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Dateien dem Benutzer "node" geben, sonst kann er sie je nach Rechten auf dem Host nicht lesen
COPY --chown=node:node . .
USER node
EXPOSE 8080
CMD ["node", "server.js"]
