# GPS Relay na Mikrusie — port, subdomena, HTTPS

Ten dokument odpowiada na pytanie: **jaki port wpisać w panelu Mikrusa i na
jakim porcie słucha nasz serwer.**

## 1. Krótka odpowiedź

| Miejsce | Port | Co to jest |
|---|---|---|
| Adres publiczny (trackery, Horyzont) | **443** | `https://horizongps.bieda.it` — obsługuje Mikrus (HTTPS/WSS automatycznie) |
| Wpis w panelu Mikrusa / komenda `domena` | **Twój wybrany port, np. 40255** | port, na którym serwer słucha na VPS (IPv6) |
| Ustawienie w `docker-compose.mikrus.yml` | `RELAY_PORT` (domyślnie `40255`) | ten sam numer wpisujesz w panelu Mikrusa |

Czyli: **w formularzu „Dodaj subdomenę” wpisujesz numer portu, na którym
słucha Twój serwer na VPS** (np. `40255`). Nie wpisujesz tam 80 ani 443 —
tych portów Mikrus nie udostępnia Twojemu VPS; ich rolę pełni reverse proxy
Mikrusa.

Kontener działa z `network_mode: host` i nasłuchuje bezpośrednio na
`HOST=::` (IPv6) — bez mapowania portów Dockera. Powód: mapowanie portów
w Dockerze na Mikrusie potrafi wystawić port tylko na IPv4, a Mikrus łączy
się z aplikacją **wyłącznie po IPv6** (błąd: „Nie znaleziono serwera HTTP
nasłuchującego na adresie [2a01:...] i porcie 40255”).

## 2. Jak to działa na Mikrusie

```text
Tracker / Horyzont
   │  https://horizongps.bieda.it  (port 443, certyfikat Mikrusa)
   ▼
Reverse proxy Mikrusa  (robi HTTPS, przekazuje dalej po IPv6)
   │  http://[2a01:4f9:3a:4044::165]:40255
   ▼
Serwer GPS Relay w kontenerze (network_mode: host, HOST=::, PORT=40255)
   │  zwykły HTTP + WebSocket, bez TLS
   ▼
Odpowiada tym samym portem 40255 na IPv6 VPS
```

Konsekwencje:

- **Caddy nie jest używany** w wariancie mikrusowym. HTTPS robi Mikrus.
  Dlatego w Portainerze podajesz compose path `docker-compose.mikrus.yml`
  (tylko kontener `relay`), a nie `docker-compose.yml`.
- **Checkbox „Port źródłowy podaje dane szyfrowane w HTTPS” zostaw
  ODZNACZONY** — nasz serwer podaje zwykły HTTP, Mikrus szyfruje na zewnątrz.
- Aplikacja **musi słuchać na IPv6**. Dlatego compose używa
  `network_mode: host` i `HOST=::`, a serwer słucha na porcie VPS bezpośrednio
  (bez `ports:`/mapowania Dockera).
- Domena w panelu może wskazać **dowolny port TCP** (nie musi być z puli
  portów IPv4 z panelu).
- Subdomena działa **tylko dla HTTP/HTTPS** — nie dla SSH itp.

## 3. Wybór portu

1. Wybierz wolny port TCP, np. `40255` (obok `40254` użytego dla
   `omnittrack.bieda.it`).
2. Sprawdź na VPS, czy nikt na nim nie słucha:

```bash
ss -ltnp | grep :40255
```

Pusto = port wolny. Jeśli coś wypisze — wybierz inny.

## 4. Wdrożenie w Portainerze (Stack z repozytorium Git)

1. Wypchnij obecny stan repo: `git push`.
2. Portainer → **Stacks → Add stack** → Name `gps-relay` (lub inna nazwa).
3. **Build method:** Repository.
4. Wypełnij:
   - **Repository URL:** adres repo,
   - **Repository reference:** `refs/heads/main`,
   - **Compose path:** `docker-compose.mikrus.yml`.
5. **Environment variables** — dodaj:

   | Nazwa | Wartość |
   |---|---|
   | `RELAY_PORT` | `40255` (Twój wybrany port) |
   | `ALLOWED_ORIGINS` | opcjonalnie, np. `https://horyzont.twoja-domena.pl` |
6. **Deploy the stack** (albo po `git push` na istniejącym stacku:
   **Update the stack → Pull and redeploy**).
7. Sprawdź Logs kontenera `relay`: powinno być `serwer uruchomiony` z
   `host: "::"`, `port: 40255`.
8. Sprawdź na VPS, że nasłuch jest na IPv6:

```bash
ss -ltnp | grep :40255
```

Powinno pokazać linijkę z `:::40255` (albo `[::]:40255`). Jeśli widzisz
tylko `0.0.0.0:40255` — nasłuch jest IPv4 i Mikrus go nie zobaczy; upewnij
się, że stack używa `docker-compose.mikrus.yml` z `network_mode: host`
i `HOST: "::"`, i zredeployuj.

Test lokalny po IPv6 (z VPS):

```bash
curl -g "http://[::1]:40255/osmand?id=test&lat=52&lon=21&time=$(date +%s)"
# {"status":"ignored","reason":"brak aktywnej operacji dla tego kodu"}
```

**Kolejność ma znaczenie:** najpierw uruchom stack, **potem** dodawaj
subdomenę. Mikrus przed utworzeniem subdomeny sprawdza, czy aplikacja na tym
porcie odpowiada.

## 5. Dodanie subdomeny

W panelu Mikrusa (sekcja „Subdomeny (darmowe)”):

- **Nazwa subdomeny:** `horizongps`
- **Domena:** `bieda.it`
- **Numer portu:** `40255`
- **„Port źródłowy podaje dane szyfrowane w HTTPS”:** odznaczone

Albo z terminala VPS:

```bash
domena horizongps.bieda.it 40255
```

Po kilku minutach status powinien zmienić się na zielony („wszystko OK”).
Pomarańczowy („domena działa, ale błąd z backendem”) = Mikrus nie łączy się
z portem — sprawdź, czy kontener działa i czy port to `40255`.

## 6. Sprawdzenie

```bash
curl "https://horizongps.bieda.it/osmand?id=test&lat=52&lon=21&time=$(date +%s)"
```

Oczekiwane:

```json
{"status":"ignored","reason":"brak aktywnej operacji dla tego kodu"}
```

To poprawna odpowiedź — HTTPS działa i serwer odpowiada.

Adres dla Horyzontu (WebSocket):

```text
wss://horizongps.bieda.it
```

Adres dla trackerów:

```text
https://horizongps.bieda.it/osmand?id=KOD&lat=...&lon=...&time=...
```

Dla strony testowej (`test-client/index.html`) wpisz `wss://horizongps.bieda.it`
jako adres serwera i zarejestruj operację.

> **WebSocket przez proxy Mikrusa:** Mikrus nie oficjalnie nie dokumentuje
> przekazywania nagłówka `Upgrade` dla WebSocket. Zwykle reverse proxy HTTP
> przekazuje go dalej, ale **trzeba to sprawdzić** stroną testową po
> wdrożeniu. Jeśli Horyzont nie utrzyma połączenia WSS (status „rozłączono”
> bez błędu TLS), zgłoś to — wtedy szukamy alternatywy (np. tunel przez
> port IPv4 Mikrusa).

## 7. Aktualizacja i obsługa

Bez zmian względem `docs/DOCKER.md`: w Portainerze po `git push` robisz
**Update the stack → Pull and redeploy**. Zmiana `RELAY_PORT` wymaga także
zmiany portu w panelu Mikrusa (usuń i dodaj subdomenę lub `domena` ponownie)
oraz ponownego zdeployowania stacka.

## 8. Typowe problemy

| Objaw | Przyczyna | Co zrobić |
|---|---|---|
| „Nie znaleziono serwera HTTP nasłuchującego na adresie [2a01:...]:PORT” | aplikacja nie działa na tym porcie, słucha tylko na IPv4 albo stack jest wdrożony z `docker-compose.yml` (z Caddy, bez portu 40255) | stack musi używać `docker-compose.mikrus.yml` (`network_mode: host`, `HOST=::`); sprawdź `ss -ltnp \| grep :PORT` — musi być `:::PORT`; najpierw uruchom stack, potem dodaj domenę |
| Status pomarańczowy „błąd z backendem” | Mikrus łączy się, ale port nie odpowiada | zły port w formularzu albo kontener nie wstał |
| TLS/certyfikat | nie dotyczy — Mikrus robi certyfikat sam | nie instaluj Caddy ani certbota |
| `curl` zwraca 404 | zła ścieżka | musi być `/osmand` |
| WSS nie łączy się | proxy Mikrusa może nie przekazywać `Upgrade` | przetestuj `test-client/index.html`; zgłoś wynik |
| Port zajęty na VPS | coś już na nim słucha | `ss -ltnp` i wybierz inny port |
