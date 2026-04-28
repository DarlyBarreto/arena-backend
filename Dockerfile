FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --production
COPY . .
EXPOSE 8080
# OpenShift corre contenedores con usuario no-root por seguridad
USER 1001
CMD ["node", "server.js"]
