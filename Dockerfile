# =============================================================================
# Dockerfile - obraz serwera GPS Relay
#
# Uruchamiany przez docker-compose.yml (razem z Caddy).
# Obraz zawiera tylko to, co potrzebne do dzialania:
#   - Node.js 22 (alpine = mala wersja),
#   - biblioteke "ws" z package-lock.json,
#   - folder src/.
# Testy, dokumentacja, strona testowa i pliki wdrozeniowe NIE trafiaja do obrazu
# (wyklucza je .dockerignore).
# =============================================================================

FROM node:22-alpine

WORKDIR /app

# Najpierw same zaleznosci - Docker zapamietuje ten krok i nie pobiera ich
# ponownie, dopoki package.json/package-lock.json sie nie zmienia.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Kod serwera.
COPY src ./src

ENV NODE_ENV=production
# W kontenerze serwer musi nasluchiwac na wszystkich interfejsach, inaczej
# Caddy z innego kontenera nie siegnie do portu 3000. Na zewnatrz port i tak
# nie jest publikowany - ruch wchodzi wylacznie przez Caddy.
ENV HOST=0.0.0.0
ENV PORT=3000

# Nie uruchamiamy serwera jako root.
USER node

EXPOSE 3000

CMD ["node", "src/server.js"]
