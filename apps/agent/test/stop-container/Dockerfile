FROM node:22.23.3-bookworm-slim@sha256:3ed98443660ff48413b5af19ecefce3b9d50845a901a43420d47cc63a9fddbe9
WORKDIR /app
COPY engine.mjs probe.mjs ./
USER node
EXPOSE 8080
ENTRYPOINT ["node", "probe.mjs"]
