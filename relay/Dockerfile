FROM node:24-bookworm-slim
WORKDIR /opt/baton-relay
COPY --chmod=0644 server.mjs wire.mjs ./
RUN install -d -m 0755 /etc/baton-relay
COPY --chmod=0444 default.json /etc/baton-relay/relay.json
USER node
EXPOSE 9583
ENTRYPOINT ["node", "server.mjs"]
CMD ["/etc/baton-relay/relay.json"]
