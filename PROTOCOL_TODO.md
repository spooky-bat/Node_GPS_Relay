# GPS Relay dla Horyzontu — kwestie protokołów do ustalenia

Ten plik zbiera **wszystko, co nie jest jeszcze ustalone** w komunikacji
trackerów z serwerem i serwera z Horyzontem. Serwer działa poprawnie bez tych
ustaleń, bo każde miejsce jest oznaczone w kodzie komentarzem `TODO PROTOKOL`.
Gdy decyzje zapadną, poprawiamy wskazane niżej pliki — bez przebudowy reszty.

## Zasada trzech „szwów”

Cały format zewnętrzny dotyka tylko trzech plików:

| Plik | Co zawiera |
|---|---|
| `src/http/osmand.js` | ścieżka URL trackera, nazwy parametrów, format odpowiedzi |
| `src/core/idCodec.js` | reguły poprawności kodu trackera |
| `src/websocket/protocol.js` | wszystkie komunikaty JSON w obie strony |

Moduły `normalizer.js`, `registry.js` i `hub.js` nie wiedzą, jak wygląda HTTP
ani JSON — dostają gotowe obiekty. Dlatego zmiana protokołu to edycja jednego
pliku plus ewentualnie trzech funkcji budujących odpowiedzi.

---

## A. Protokół OsmAnd (tracker → serwer)

### USTALONE

- Trackery łączą się przez zwykłe zapytanie `GET` z parametrami w adresie.
- Kod trackera przychodzi w parametrze `id` i jest tylko walidowany —
  serwer niczego w nim nie zaszywa.
- Odpowiedź dla nieznanej operacji: HTTP 200 z informacją o zignorowaniu.
- Odrzucenie błędnych danych: HTTP 400. Przekroczenie limitu: HTTP 429.

### DO USTALENIA

| # | Kwestia | Miejsce w kodzie | Uwagi |
|---|---|---|---|
| A1 | Ścieżka endpointu (`/osmand`?) | `config.osmandPath` | Zmiana jedną zmienną ENV |
| A2 | Znaczenie `id` | `core/idCodec.js` | Zamknięte: kod = identyfikator trackera |
| A3 | Grupa i użytkownik | rejestracja w Horyzoncie | Zamknięte: przychodzą z rejestracji, nie z URL-a |
| A4 | Format czasu (s / ms) i nazwa parametru (`time` / `timestamp`) | `core/normalizer.js` → `parseTimestamp` | Obecnie: heurystyka + akceptacja obu nazw |
| A5 | Jednostki: prędkość, wysokość, bateria, kierunek | `core/normalizer.js` → `RAW_SPEED_UNIT` | Obecnie: prędkość jak w API OsmAnd, bateria 0–100, kierunek 0–360 |
| A5a | Punkt odniesienia wysokości (`alt`) | `core/normalizer.js` | Do decyzji: nad poziomem morza / nad elipsoidą / nad gruntem. Obecnie serwer przekazuje wartość bez przeliczania i nic nie deklaruje. AGL nie da się wyliczyć bez modelu terenu — to zadanie aplikacji, nie serwera. |
| A6 | Parametry opcjonalne i ich brak | `core/normalizer.js` | Obecnie: brak = `null`, nie `0` |
| A7 | Treść odpowiedzi HTTP | `http/osmand.js` → `sendAccepted` | Obecnie: JSON `{"status":"ok"}` |
| A8 | Limit rozmiaru URL | `MAX_URL_LENGTH` | Obecnie 2048 bajtów |

Pytania, na które trzeba odpowiedzieć przy A4–A6: czy tracker wysyła prędkość
w m/s, km/h czy węzłach? Czy wysokość to metry? Czy bateria to procenty
(0–100) czy ułamek (0–1)? Czy brak wysokości oznacza „nie wiem” czy „0 m”?

---

## B. Protokół WebSocket (Horyzont ↔ serwer)

### PROPOZYCJA ROBOCZA (nie zatwierdzona)

Komunikaty są tekstem JSON. Minimalny zestaw pól:

**Klient → serwer**

```json
{ "type": "register", "operation": "transport-123", "group": "logistyka",
  "user": "wojtek", "trackers": [ { "code": "kontener-04", "label": "Kontener 04" } ] }

{ "type": "heartbeat", "operation": "transport-123" }
```

**Serwer → klient**

```json
{ "type": "registered", "operation": "transport-123", "trackers": [ ... ] }
{ "type": "position", "operation": "transport-123", "tracker": "kontener-04", ... }
{ "type": "operation_expired", "operation": "transport-123" }
{ "type": "error", "code": "invalid_json", "reason": "..." }
```

### DO USTALENIA

| # | Kwestia | Uwagi |
|---|---|---|
| B1 | Koperta komunikatu: `type` czy krótkie klucze | Krótkie = mniej bajtów, trudniejsze w diagnozie |
| B2 | Rejestracja: lista trackerów czy pojedynczy | Obecnie: lista, maks. 20 |
| B3 | Heartbeat: JSON, ramki ping/pong, czy oba | Obecnie: oba (ramki pilnują martwych połączeń, JSON odświeża TTL) |
| B4 | Nazwy pól pozycji (`battery` vs `batt`) | Obecnie: model serwera (`battery`) |
| B5 | Format błędów | Obecnie: `{ type, code, reason }` |
| B6 | Zachowanie po reconnect | Obecnie: rejestracja jest idempotentna, brak historii do odtworzenia |
| B7 | Czy przy wygaśnięciu zamykać połączenie | Obecnie: tylko komunikat, połączenie zostaje |
| B8 | Limity: rozmiar komunikatu, liczba operacji na połączenie | Obecnie: 4096 bajtów, bez limitu operacji (limit połączeń globalny) |
| B9 | Wysyłanie pozycji przez klienta | Obecnie: jawnie odrzucane (`not_implemented`) |
| B10 | Sposób przekazania tokenu (przyszłe uwierzytelnianie) | Rekomendacja: pierwszy komunikat rejestracji, nie URL |

---

## C. Bezpieczeństwo (do decyzji, nie wdrożone)

Ryzyka:

1. **Podsłuch** — kto zna kod trackera, ten dostaje jego pozycje.
2. **Podszycie się** — każdy może wysłać fałszywą pozycję z dowolnym kodem.
3. **Zalanie rejestru** — publiczna rejestracja pozwala tworzyć operacje,
   dopóki nie zadziała limit `MAX_OPERATIONS`.

Możliwe minimalne zabezpieczenia:

- **Token operacji** — Horyzont podaje przy rejestracji `token`, tracker musi
  podać ten sam token. Najprostsze, działa z OsmAnd.
- **Allowlista adresów IP** — dla trackerów o stałym adresie.
- **Limit rejestracji na IP** — chroni przed masowym tworzeniem operacji.
- **Kontrola `origin`** — już zaimplementowana, wystarczy ustawić
  `ALLOWED_ORIGINS` w konfiguracji.

Ograniczenie techniczne: tracker OsmAnd nie potrafi liczyć podpisów HMAC,
więc dla trackerów realny jest tylko statyczny token.

---

## D. Eksploatacja

| Kwestia | Obecna wartość | Uwagi |
|---|---|---|
| Port | 3000 | Zmiana przez `PORT` |
| TTL operacji | 120 s | `OPERATION_TTL_MS` |
| Heartbeat | 30 s | `WS_HEARTBEAT_INTERVAL_MS` |
| Limit pakietów | 60 / min na tracker | `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS` |
| Domena | `gps.example.com` | Do podmiany w `deploy/Caddyfile` |
| Wersja Node.js | ≥ 20 | Sprawdzone na 24 LTS |
