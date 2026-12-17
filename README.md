# GPS Relay dla Horyzontu

Mały serwer telemetryczny, który odbiera pozycje GPS od trackerów i przekazuje
je w czasie rzeczywistym do aplikacji Horyzont działającej w przeglądarce.

Serwer jest **jednym procesem Node.js**. Nie ma bazy danych, nie zapisuje
historii pozycji i nie zna kont użytkowników. Trzyma w pamięci RAM wyłącznie
listę aktualnie obserwowanych operacji.

## Dokumentacja

| Plik | Dla kogo | Co zawiera |
|---|---|---|
| **README.md** (ten plik) | osoba wdrażająca | opis systemu, konfiguracja, instalacja, obsługa |
| [docs/PORADNIK_WDROZENIA.md](docs/PORADNIK_WDROZENIA.md) | osoba wdrażająca | pełna droga pozycji od trackera do przeglądarki, krok po kroku, z diagnostyką |
| [docs/KLIENT_HORYZONT.md](docs/KLIENT_HORYZONT.md) | programista Horyzontu | jak napisać odbiornik: połączenie, rejestracja, heartbeat, parsowanie pozycji, reconnect |
| [docs/NADAJNIK_TRACKER.md](docs/NADAJNIK_TRACKER.md) | konfigurujący trackery | przyjmowane parametry, różnice wobec standardu OsmAnd, odpowiedzi HTTP, checklist nadajnika |
| [docs/DOCKER.md](docs/DOCKER.md) | wdrażający w Dockerze / Portainerze | cały stack (relay + Caddy) w dwóch kontenerach, stack z repozytorium Git w Portainerze, diagnostyka |
| [docs/MIKRUS.md](docs/MIKRUS.md) | wdrażający na VPS Mikrus | wariant bez Caddy: jaki port wpisać w panelu Mikrusa, subdomena z automatycznym HTTPS, IPv6 |
| [PROTOCOL_TODO.md](PROTOCOL_TODO.md) | programista / projektant | wszystkie nieustalone kwestie protokołów i miejsca w kodzie |
| [test-client/index.html](test-client/index.html) | tester | strona testowa: rejestracja operacji i podgląd pozycji na żywo |

---

## 1. Do czego to służy

- **Tracker GPS** wysyła pozycję zwykłym adresem HTTP (protokół OsmAnd).
- **Serwer** sprawdza, czy ktoś tę pozycję obserwuje, i jeśli tak — przekazuje
  ją przez WebSocket do właściwego klienta Horyzontu.
- **Horyzont** (przeglądarka) rejestruje operację i dostaje na żywo pozycje
  wszystkich trackerów przypisanych do tej operacji.

Czego serwer **nie robi**: nie przechowuje historii, nie rysuje tras, nie
zarządza kontami, nie wysyła powiadomień. Od tego jest aplikacja.

---

## 2. Jak to działa — przepływ danych

### Pozycja z trackera do przeglądarki

```text
Tracker GPS
   │  HTTP GET  https://gps.twoja-domena.pl/osmand?id=KOD&lat=...&lon=...
   ▼
Caddy (HTTPS, certyfikat)
   │  przekazuje lokalnie na 127.0.0.1:3000
   ▼
Serwer Node.js
   1. czy to GET i czy ścieżka się zgadza?        → nie: 404 / 405
   2. czy kod trackera jest poprawny?             → nie: 400
   3. czy tracker nie przesadza z liczbą pakietów?→ tak: 429
   4. czy kod należy do obserwowanej operacji?    → nie: 200 „zignorowano”
   5. czy dane są sensowne (współrzędne, czas)?   → nie: 400
   6. odśwież termin ważności operacji
   7. wyślij pozycję do wszystkich klientów tej operacji
   ▼
WebSocket → Horyzont (przeglądarka)
```

Punkt 4 jest celowy: tracker nie wie, czy ktoś teraz patrzy. Gdy nikt nie
obserwuje, serwer odpowiada „200, zignorowano” — tracker nie wchodzi w pętlę
błędów, a dane po prostu nie są nigdzie wysyłane.

### Rejestracja operacji przez przeglądarkę

```text
Horyzont (przeglądarka)
   │  WebSocket: { type: "register", operation: "transport-123",
   │               group: "logistyka", user: "wojtek", trackers: [...] }
   ▼
Serwer
   1. zapisuje operację w pamięci z terminem ważności (domyślnie 2 minuty)
   2. przypisuje kody trackera do operacji (lub generuje kod, jeśli brak)
   3. podłącza to połączenie do operacji
   ▼
Odpowiedź: { type: "registered", operation: "...", trackers: [...] }
```

Od tej chwili każda pozycja z tych kodów trafia tylko do połączeń tej operacji.

### Termin ważności (TTL)

Operacja żyje, dopóki coś daje znak życia:

- **heartbeat** z przeglądarki (co ~30 s), **albo**
- **pakiet z trackera**.

Brak jednego i drugiego przez `OPERATION_TTL_MS` (2 minuty) = operacja znika,
klient dostaje komunikat `operation_expired` i może zarejestrować ją ponownie.

---

## 3. Słownik pojęć

| Pojęcie | Znaczenie |
|---|---|
| **Operacja** | Jedna akcja/obserwacja, np. „transport-123”. Klient rejestruje ją przy połączeniu. |
| **Kod trackera** | Identyfikator, który tracker wysyła w parametrze `id`. Jeden kod = jeden tracker. |
| **Tracker** | Fizyczne urządzenie albo telefon. Operacja może mieć wiele trackerów. |
| **Nazwa trackera (`label`)** | Czytelna nazwa, np. „Kontener 04”. Opcjonalna, tylko do wyświetlania. |
| **TTL** | Czas, po którym nieużywana operacja znika z pamięci. |
| **Rate limit** | Limit liczby pakietów od jednego trackera w ciągu minuty. |

**Ważne:** kod trackera jest tym, co wysyła samo urządzenie. Serwer nie
przepisuje go na inny. Horyzont może poprosić o wygenerowanie kodu (wygodne dla
telefonu) albo przyjąć kod podany ręcznie (np. identyfikator trackera
Teltonika).

### Wiele trackerów w jednej operacji

```text
operacja "transport-123" (grupa: logistyka, user: wojtek)
├── kod kontener-04  → nazwa "Kontener 04"
├── kod pojazd-07    → nazwa "Pojazd 07"
└── połączenia WebSocket: przeglądarka biura, telefon kierowcy
```

Pozycje trafiają do wszystkich połączeń operacji i zawierają pole `tracker`,
więc aplikacja wie, od którego urządzenia pochodzą.

---

## 4. Szybki start (lokalnie)

Wymagania: Node.js w wersji 20 lub nowszej.

```bash
cd Node_GPS_Relay
npm install
npm start
```

Serwer nasłuchuje na `http://127.0.0.1:3000`. Sprawdzenie, czy żyje:

```bash
curl "http://127.0.0.1:3000/osmand?id=test001&lat=52.23&lon=21.01&time=1765195200"
# odpowiedź: {"status":"ignored","reason":"brak aktywnej operacji dla tego kodu"}
```

Odpowiedź „ignored” jest poprawna — nikt nie zarejestrował operacji dla tego
kodu, więc serwer nie ma gdzie przekazać pozycji.

Aby uruchomić z plikiem `.env`:

```bash
cp .env.example .env
npm run start:env
```

Testy:

```bash
npm test
```

---

## 5. Konfiguracja

Wszystkie ustawienia są opcjonalne — bez pliku `.env` serwer wystartuje na
wartościach domyślnych. Pełny opis z komentarzami: `.env.example`.

Najważniejsze:

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `HOST` | `127.0.0.1` | Adres nasłuchu. Nie zmieniaj na produkcji. |
| `PORT` | `3000` | Port lokalny (Caddy przekazuje tu ruch). |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |
| `OSMAND_PATH` | `/osmand` | Ścieżka, pod którą trackery wysyłają pozycje. |
| `OPERATION_TTL_MS` | `120000` | Czas życia operacji bez sygnału (2 min). |
| `RATE_LIMIT_MAX` | `60` | Pakiety na minutę od jednego trackera. |
| `MAX_OPERATIONS` | `1000` | Bezpiecznik pamięci: maks. operacji w RAM. |
| `MAX_TRACKERS_PER_OPERATION` | `20` | Bezpiecznik: maks. trackerów w operacji. |
| `MAX_WS_MESSAGE_BYTES` | `4096` | Maks. rozmiar komunikatu z przeglądarki. |
| `ALLOWED_ORIGINS` | puste | Lista dozwolonych adresów strony Horyzontu. |

Jeśli konfiguracja zawiera błąd (np. literówkę w liczbie), serwer **nie
wystartuje po cichu** — wypisze listę problemów i zakończy pracę.

---

## 6. Protokoły — co jest ustalone, a co nie

Protokoły komunikacji nie są jeszcze ostatecznie zatwierdzone. Serwer działa,
ale formaty są **propozycją roboczą**. Wszystkie otwarte kwestie wraz
z dokładnym wskazaniem plików: **[PROTOCOL_TODO.md](PROTOCOL_TODO.md)**.

Miejsca oznaczone w kodzie komentarzem `TODO PROTOKOL`:

1. `src/http/osmand.js` — ścieżka i nazwy parametrów HTTP,
2. `src/core/idCodec.js` — reguły kodu trackera,
3. `src/websocket/protocol.js` — wszystkie komunikaty JSON.

Zmiana formatu wymaga edycji tych plików, a nie przebudowy serwera.

### 6.1. Strona testowa

Plik `test-client/index.html` to samodzielne narzędzie testowe: otwierasz go
dwuklikiem w przeglądarce, wpisujesz adres serwera i widzisz na żywo pozycje
z trackerów.

Co robi:

- rejestruje operację dokładnie tak, jak zrobi to Horyzont,
- pokazuje nadane kody trackerów i gotowy przykład adresu do wklejenia
  w urządzeniu,
- wysyła heartbeat co 25 s i automatycznie odnawia operację po wygaśnięciu,
- wyświetla ostatnie pozycje i dziennik zdarzeń.

To **nie jest** część produkcji — nie ma tam logowania ani historii. Gdy
protokół się zmieni, trzeba zaktualizować ten plik razem z
`src/websocket/protocol.js`.

Uwaga: przy ustawionym `ALLOWED_ORIGINS` strona otwarta z dysku (`file://`)
wyśle origin `null` i zostanie odrzucona. Wtedy albo otwórz ją z tego samego
adresu, albo tymczasowo wyczyść listę dozwolonych źródeł.

---

## 7. Wdrożenie na VPS (Debian / Ubuntu)

> **Wariant Docker / Portainer:** cały stack (relay + Caddy) w dwóch kontenerach,
> dodawany jako Stack z repozytorium Git w Portainerze — opis krok po kroku:
> **[docs/DOCKER.md](docs/DOCKER.md)**. Pliki: `Dockerfile`, `docker-compose.yml`,
> `.dockerignore`. Sekcje 7.1–7.7 poniżej opisują wariant systemd (bez Dockera).
>
> Pełna droga „od pustego serwera do pierwszej pozycji”, z punktami kontrolnymi
> na każdym etapie, jest w osobnym pliku:
> **[docs/PORADNIK_WDROZENIA.md](docs/PORADNIK_WDROZENIA.md)**. Poniżej skrót
> instalacyjny.

Poniższe kroki wykonujesz jako `root` albo przez `sudo`. Zakładamy Debian 12
lub Ubuntu 22.04/24.04.

### 7.1. DNS

U rejestratora domeny dodaj rekord:

```text
Typ: A
Nazwa: gps            (albo pełna: gps.twoja-domena.pl)
Wartość: ADRES_IP_VPS
TTL: 300
```

Sprawdzenie po kilku minutach:

```bash
dig +short gps.twoja-domena.pl
```

### 7.2. Node.js

```bash
apt update && apt upgrade -y
apt install -y curl ca-certificates

curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs

node --version   # powinno pokazać v22.x lub nowszą
```

### 7.3. Użytkownik i katalog

Dedykowany użytkownik bez praw administratora — gdyby serwer został
przejęty, intruz nie dostaje dostępu do systemu.

```bash
useradd --system --home /opt/gps-relay --shell /usr/sbin/nologin gpsrelay
mkdir -p /opt/gps-relay
```

Skopiuj pliki projektu do `/opt/gps-relay` **z własnego komputera** (PowerShell
na Windows, terminal na Linuksie/macOS):

```powershell
scp -r O:\OPENCODE-CODEBASE\Node_GPS_Relay\* root@ADRES_IP:/opt/gps-relay/
```

`ADRES_IP` zastąp adresem swojego VPS. Zamiast `root@` możesz użyć swojego
konta z prawem `sudo` — wtedy po skopiowaniu uruchamiaj poniższe polecenia
przez `sudo`.

Następnie **na VPS** usuń zależności skopiowane z Windows (są zbudowane pod
inny system i nie zadziałają na Linuksie) i zainstaluj je od nowa:

```bash
rm -rf /opt/gps-relay/node_modules
cd /opt/gps-relay
npm ci --omit=dev
chown -R gpsrelay:gpsrelay /opt/gps-relay
```

Skąd `rm -rf node_modules` przed `npm ci`: serwer pobiera paczki dopasowane do
swojego systemu, a kopiowanie gotowych bibliotek między systemami jest
najczęstszą przyczyną dziwnych błędów przy starcie.

Jeśli projekt masz w repozytorium Git, możesz zamiast `scp` użyć:

```bash
cd /opt/gps-relay
git clone ADRES_REPOZYTORIUM .
npm ci --omit=dev
chown -R gpsrelay:gpsrelay /opt/gps-relay
```

### 7.4. Konfiguracja

```bash
mkdir -p /etc/gps-relay
cp /opt/gps-relay/.env.example /etc/gps-relay/env
nano /etc/gps-relay/env     # ustaw co najmniej LOG_LEVEL=info
chown root:gpsrelay /etc/gps-relay/env
chmod 640 /etc/gps-relay/env
```

Plik `/etc/gps-relay/env` nie zawiera `export` — to format `NAZWA=WARTOŚĆ`,
czytany bezpośrednio przez systemd.

### 7.5. Usługa systemd

```bash
cp /opt/gps-relay/deploy/gps-relay.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now gps-relay
systemctl status gps-relay --no-pager
```

Test lokalny (z VPS):

```bash
curl "http://127.0.0.1:3000/osmand?id=test&lat=52&lon=21&time=1765195200"
```

Jeśli widać odpowiedź JSON — proces działa.

### 7.6. Caddy (HTTPS/WSS)

```bash
apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | tee /etc/apt/sources.list.d/caddy-stable.list
apt update
apt install -y caddy
```

Podmień domenę w konfiguracji i wgraj ją:

```bash
cp /opt/gps-relay/deploy/Caddyfile /etc/caddy/Caddyfile
sed -i 's/gps.example.com/gps.twoja-domena.pl/g' /etc/caddy/Caddyfile
systemctl reload caddy
```

Caddy sam pobierze certyfikat Let's Encrypt. Po chwili:

```bash
curl "https://gps.twoja-domena.pl/osmand?id=test&lat=52&lon=21&time=1765195200"
```

### 7.7. Firewall

Na zewnątrz mają być widoczne tylko 22 (SSH), 80 i 443. Port 3000 zostaje
zamknięty — Node.js nie jest dostępny z internetu bezpośrednio.

```bash
apt install -y ufw
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw enable
ufw status
```

---

## 8. Codzienna obsługa

### Logi

```bash
journalctl -u gps-relay -f          # na żywo
journalctl -u gps-relay -n 200      # ostatnie 200 linii
journalctl -u gps-relay --since "1 hour ago"
```

Serwer loguje zdarzenia, a nie każdą pozycję: start, nowe połączenia,
rejestracje, wygaśnięcia, odrzucone pakiety, przekroczenia limitów.

### Restart i zatrzymanie

```bash
systemctl restart gps-relay
systemctl stop gps-relay
systemctl start gps-relay
```

Restart czyści rejestr operacji — klienci Horyzontu muszą zarejestrować się
ponownie (aplikacja powinna robić to automatycznie po rozłączeniu).

### Aktualizacja

```bash
cd /opt/gps-relay
git pull            # albo skopiuj nowe pliki
npm ci --omit=dev
chown -R gpsrelay:gpsrelay /opt/gps-relay
systemctl restart gps-relay
systemctl status gps-relay --no-pager
```

### Problemy i szybka diagnoza

| Objaw | Najczęstsza przyczyna |
|---|---|
| `502 Bad Gateway` w Caddy | proces Node.js nie działa: `systemctl status gps-relay` |
| Brak certyfikatu | DNS jeszcze się nie rozpropagował albo port 80 zablokowany |
| Tracker dostaje 404 | zła ścieżka w adresie trackera (`/osmand`) |
| Tracker dostaje 400 | brak lub błędne `lat`/`lon`, zły znacznik czasu |
| Tracker dostaje 429 | przekroczony limit pakietów (`RATE_LIMIT_MAX`) |
| Horyzont nie dostaje pozycji | operacja wygasła albo kod trackera nie należy do operacji |

---

## 9. Testy

```bash
npm test               # wszystkie testy
npm run test:unit      # tylko jednostkowe (szybkie)
npm run test:integration
```

Testy jednostkowe sprawdzają normalizator, rejestr z TTL, limiter i protokół.
Testy integracyjne uruchamiają prawdziwy serwer na wolnym porcie i przechodzą
całą drogę: HTTP od „trackera” → serwer → klient WebSocket.

Stan na dziś: **82 testy, wszystkie przechodzą**.

---

## 10. Bezpieczeństwo — stan obecny i ryzyka

Na tym etapie **nie ma kont ani autoryzacji** (świadoma decyzja projektowa).

Znane ryzyka:

1. Kto zna kod trackera, ten może odbierać jego pozycje.
2. Każdy może wysłać fałszywą pozycję, podając dowolny kod.
3. Rejestracja operacji jest otwarta dla każdego, kto zna adres serwera
   (ograniczają ją limity `MAX_OPERATIONS` i `MAX_SOCKETS`).

Co już jest zrobione:

- walidacja wszystkich danych wejściowych (współrzędne, czas, zakresy),
- limity rozmiaru adresu URL, komunikatu WebSocket i liczby połączeń,
- limiter pakietów per tracker,
- twarde limity rozmiaru rejestru (pamięć nie rośnie bez końca),
- opcjonalna kontrola adresu strony przez `ALLOWED_ORIGINS`,
- serwer nie jest wystawiony bezpośrednio do internetu (tylko przez Caddy),
- proces działa jako użytkownik bez uprawnień, z limitem pamięci w systemd.

Co można dodać później (opis w `PROTOCOL_TODO.md`, sekcja C): token operacji,
allowlista adresów IP trackerów, limit rejestracji na IP.

**Uwaga o Teltonice:** trackery Teltonika nie mówią protokołem OsmAnd — używają
własnego, binarnego protokołu po TCP. To osobna integracja, nieobjęta tym
serwerem. Architektura jest na nią przygotowana: normalizator i rejestr nie
wiedzą, skąd przyszły dane, więc wystarczy dodać kolejne wejście
(`src/tcp/teltonika.js`) i podłączyć je w `server.js`.

---

## 11. Struktura projektu

```text
Node_GPS_Relay/
├── package.json              zależności i skrypty (jedyna zależność: ws)
├── .env.example              wzór konfiguracji z komentarzami
├── PROTOCOL_TODO.md          wszystkie nieustalone kwestie protokołów
├── src/
│   ├── server.js             składa moduły, startuje i zatrzymuje serwer
│   ├── config.js             czyta i sprawdza konfigurację
│   ├── http/osmand.js        odbiera pozycje od trackerów
│   ├── websocket/hub.js      zarządza połączeniami i rozsyła pozycje
│   ├── websocket/protocol.js format komunikatów JSON (szew protokołu)
│   ├── core/registry.js      rejestr operacji i TTL
│   ├── core/normalizer.js    zamienia dane trackera na wspólny model
│   ├── core/rateLimiter.js   limiter pakietów
│   ├── core/idCodec.js       walidacja kodu trackera (szew protokołu)
│   └── utils/logger.js       proste logowanie na stdout
├── test/
│   ├── unit/                 testy jednostkowe
│   └── integration/          testy całej ścieżki danych
├── test-client/
│   └── index.html            strona testowa (rejestracja + podgląd pozycji)
├── docs/
│   ├── PORADNIK_WDROZENIA.md  pełny poradnik: od serwera do pierwszej pozycji
│   ├── KLIENT_HORYZONT.md    jak napisać odbiornik w aplikacji
│   ├── NADAJNIK_TRACKER.md   jak skonfigurować tracker (parametry, różnice)
│   ├── DOCKER.md             wdrożenie w Dockerze / Portainerze (relay + Caddy)
│   └── MIKRUS.md             wariant Mikrus: subdomena + HTTPS Mikrusa, bez Caddy
├── Dockerfile                 obraz serwera (Node.js 22 alpine)
├── docker-compose.yml         stack: relay + Caddy (Portainer / docker compose)
├── docker-compose.mikrus.yml  wariant Mikrus: tylko relay z opublikowanym portem
├── .dockerignore              co nie trafia do obrazu
└── deploy/
    ├── gps-relay.service     usługa systemd
    └── Caddyfile             reverse proxy z HTTPS/WSS (systemd i Docker)
```

Każdy moduł ma komentarz w języku polskim wyjaśniający, za co odpowiada.
