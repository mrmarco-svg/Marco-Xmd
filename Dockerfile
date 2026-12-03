# Image multi-architecture immuable; cible amd64 explicitement pour des artefacts système constants.
FROM --platform=linux/amd64 node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PORT=10000 \
    PATH="/app/.venv/bin:${PATH}" \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1

# Le timestamp fige les métadonnées Debian (y compris toutes les dépendances apt).
# Mise à jour de sécurité: avancer le snapshot après revue, pas vers un dépôt flottant.
RUN rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
    && printf '%s\n' \
       'deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://snapshot.debian.org/archive/debian/20261128T000000Z bookworm main' \
       'deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://snapshot.debian.org/archive/debian-security/20261128T000000Z bookworm-security main' \
       > /etc/apt/sources.list \
    && apt-get -o Acquire::Check-Valid-Until=false update \
    && apt-get install -y --no-install-recommends ca-certificates=20230311+deb12u1 \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
    && printf '%s\n' \
       'Types: deb' \
       'URIs: https://snapshot.debian.org/archive/debian/20261128T000000Z/' \
       'Suites: bookworm bookworm-updates' \
       'Components: main' \
       'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
       > /etc/apt/sources.list.d/debian.sources \
    && printf '%s\n' \
       'Types: deb' \
       'URIs: https://snapshot.debian.org/archive/debian-security/20261128T000000Z/' \
       'Suites: bookworm-security' \
       'Components: main' \
       'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
       > /etc/apt/sources.list.d/debian-security.sources \
    && apt-get -o Acquire::Check-Valid-Until=false update \
    && apt-get install -y --no-install-recommends \
       python3.11=3.11.2-6+deb12u9 \
       python3.11-venv=3.11.2-6+deb12u9 \
       ffmpeg=7:5.1.9-0+deb12u1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY requirements.in requirements.lock.txt requirements.txt ./
COPY build.sh start.sh .node-version ./
COPY frontend/public/tools/remove-bg/models/selfie_segmenter.tflite ./frontend/public/tools/remove-bg/models/selfie_segmenter.tflite
RUN chmod 0755 build.sh start.sh && ./build.sh

COPY --chown=node:node . .
RUN node --check backend/server.js \
    && node --check frontend/public/tools/remove-bg/app.mjs
RUN chown -R node:node /app
USER node

EXPOSE 10000
CMD ["./start.sh"]
