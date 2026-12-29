FROM node:26-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production
ENV PORT=3000
ENV RELOOKING_PUBLIC_ACCESS=false
EXPOSE 3000
CMD ["npm", "start"]
