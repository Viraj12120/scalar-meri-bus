FROM node:22-bookworm-slim AS frontend-build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js styles.css voice.js ./
COPY src ./src
COPY public ./public
RUN npm run build

FROM node:22-bookworm-slim AS voice-base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libgomp1 libsndfile1 python3 python3-venv \
    && rm -rf /var/lib/apt/lists/*
ENV PATH="/opt/meri-voice/bin:$PATH"
COPY voice-requirements.txt download_voice_models.py ./
RUN python3 -m venv /opt/meri-voice \
    && pip install --no-cache-dir -r voice-requirements.txt \
    && python download_voice_models.py /app/models

FROM voice-base AS recognition-data
COPY download_whisper_small.py ./
RUN --mount=type=bind,source=.,target=/build-context \
    python download_whisper_small.py --cache /build-context/models/whisper-small

FROM voice-base AS transit-data
ARG TRANSIT_REFRESH=initial
COPY import_transit.py ./
RUN python import_transit.py --download --zip /tmp/delhi-gtfs.zip \
    --archive-dir /tmp \
    && rm /tmp/delhi-gtfs.zip /tmp/pune-gtfs.zip /tmp/mumbai-gtfs.zip

FROM voice-base
COPY --from=recognition-data --chown=node:node /app/models/whisper-small /app/models/whisper-small
COPY --from=transit-data --chown=node:node /app/data/transit.json /app/data/transit.json
COPY --from=frontend-build --chown=node:node /app/dist /app/dist
COPY --from=frontend-build --chown=node:node /app/public /app/public
COPY --chown=node:node server.cjs transit.cjs boarding.cjs voice_service.py ./
USER node
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server.cjs"]
