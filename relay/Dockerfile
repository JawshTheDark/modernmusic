FROM node:24-alpine
WORKDIR /relay
COPY relay.mjs server.mjs ./
USER node
EXPOSE 8790
CMD ["node", "server.mjs"]
