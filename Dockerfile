# The garage system online. Render builds this file from the GitHub repository at every update.
# Only the program goes in: records live in Neon (DATABASE_URL), settings on Render's Environment page.
FROM oven/bun:1
WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
# Render gives the port in PORT; the program listens on every address inside the container.
ENV HOST=0.0.0.0 GARAGE_NO_OPEN=1
EXPOSE 8787
CMD ["bun", "server.js"]
