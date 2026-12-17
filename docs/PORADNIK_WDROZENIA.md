# Poradnik wdrożenia — od pustego serwera do pierwszej pozycji

Ten dokument opisuje **całą drogę**, jaką przechodzi pozycja GPS: od trackera,
przez serwer, do przeglądarki. Każdy krok ma sposób sprawdzenia, czy zadziałał.
Jeśli coś nie działa, przejdź do sekcji 9 (diagnostyka) — opisuje, co widać
na każdym etapie.

Dokument dla osoby wdrażającej: zakłada, że umiesz zalogować się na VPS
i uruchomić polecenie w terminalu.

---

## 1. Mapa systemu — kto z kim rozmawia

```text
  ┌─────────────┐        ┌───────────┐        ┌──────────────┐        ┌─────────────┐
  │  TRACKER    │  HTTP  │   CADDY   │  HTTP  │  SERWER      │   WS   │  HORYZONT   │
  │  (urządzenie│───────▶│  (HTTPS)  │───────▶│  Node.js     │◀──────▶│  (przeglą-  │
  │  lub telefon)│       │           │        │  127.0.0.1   │        │   darka)    │
  └─────────────┘        └───────────┘        └──────────────┘        └─────────────┘
        │                                            ▲                        │
        │                                            │                        │
        └── wysyła pozycję z kodem trackera ─────────┘                        │
                                                                              │
             rejestruje operację, wysyła heartbeat, odbiera pozycje ──────────┘
```

Trzy role, trzy różne zadania:

| Rola | Co robi | Czego nie robi |
|---|---|---|
| **Tracker** | cyklicznie wysyła pozycję z kodem | nie wie, kto ją odbiera |
| **Serwer** | sprawdza dane, pilnuje rejestru operacji, rozsyła | nie zapisuje historii, nie zna kont |
| **Horyzont** | rejestruje operację, rysuje pozycje | nie kontaktuje się z trackerem |

Kluczowe pojęcie: **operacja**. To „pokój rozmówny”. Tracker nie wie o pokoju —
zna tylko swój **kod**. Serwer łączy kod z pokojem. Przeglądarka siada w pokoju
i słucha.

---

## 2. Krok 1 — serwer działa na VPS

Pełna instalacja (DNS, Node.js, Caddy, systemd, firewall) jest w
`README.md`, sekcja 7. Tutaj tylko punkt kontrolny.

**Sprawdzenie:**

```bash
systemctl is-active gps-relay        # powinno: active
curl "http://127.0.0.1:3000/osmand?id=test&lat=52&lon=21&time=1765195200"
```

Oczekiwana odpowiedź:

```json
{"status":"ignored","reason":"brak aktywnej operacji dla tego kodu"}
```

**Co to znaczy:** serwer żyje, odebrał pakiet, sprawdził kod i odpowiedział
„nie mam gdzie tego wysłać”. To jest **poprawna** odpowiedź. Jeśli zamiast niej
widzisz błąd połączenia — coś nie działa, wróć do README §7.

**Druga próba, przez domenę** (czyli czy Caddy i certyfikat działają):

```bash
curl "https://gps.twoja-domena.pl/osmand?id=test&lat=52&lon=21&time=1765195200"
```

Ta sama odpowiedź = HTTPS działa.

---

## 3. Krok 2 — strona testowa

Otwórz plik `test-client/index.html` (dwuklik). To narzędzie deweloperskie:
jeden plik, bez instalacji, nie jest częścią produkcji.

**Ustawienia na stronie:**

| Pole | Co wpisać |
|---|---|
| Adres serwera | `ws://127.0.0.1:3000` (lokalnie) albo `wss://gps.twoja-domena.pl` |
| Operacja | dowolna nazwa, np. `test-1` |
| Grupa / użytkownik | dowolne, opcjonalne |
| Kod trackera | puste = serwer wygeneruje kod |

Kliknij **„Połącz i zarejestruj”**. Powinno pojawić się:

- status „połączono i zarejestrowano: test-1” (zielony),
- karta trackera z kodem, np. `k7m2pq`,
- przykładowy adres do wklejenia w trackerze.

**Co się właśnie stało pod spodem:**

1. przeglądarka otworzyła połączenie WebSocket z serwerem,
2. wysłała komunikat rejestracji z nazwą operacji,
3. serwer utworzył wpis w pamięci z terminem ważności 2 minuty,
4. ponieważ kod był pusty — wygenerował losowy kod i przypisał go do operacji,
5. odesłał potwierdzenie z listą kodów,
6. strona co 25 sekund wysyła „heartbeat”, żeby wpis nie wygasł.

Zostaw tę kartę otwartą. Za chwilę będzie tu widać pozycje.

---

## 4. Krok 3 — pierwsza pozycja bez trackera

Zanim skonfigurujesz urządzenie, sprawdź całą drogę „ręcznie”, udając tracker.
W terminalu na VPS (albo na swoim komputerze, jeśli łączysz się z lokalnym
serwerem) wykonaj:

```bash
curl "http://127.0.0.1:3000/osmand?id=TWOJ_KOD&lat=52.2297&lon=21.0122&alt=110&speed=12.5&bearing=90&batt=80&time=$(date +%s)"
```

`TWOJ_KOD` zastąp kodem z karty na stronie testowej.
`time=$(date +%s)` wstawia aktualny czas w sekundach.

**Efekt:**

- curl zwraca `{"status":"ok"}`,
- w tabeli „Ostatnie pozycje” pojawia się wiersz z szerokością 52.2297,
- w dzienniku stronie nic się nie pojawia (pozycje nie są logowane, żeby nie
  zaśmiecać widoku).

Jeśli tak jest — **cała ścieżka działa**. Zostało tylko podłączyć prawdziwe
urządzenie, które ma wysyłać dokładnie taki adres.

---

## 5. Krok 4 — skonfigurowanie trackera

### Wariant A: telefon z aplikacją (OsmAnd lub aplikacja Horyzontu)

1. Skopiuj kod z karty trackera (przycisk „Kopiuj kod”).
2. W aplikacji włącz wysyłanie pozycji na serwer i podaj adres:

   ```text
   https://gps.twoja-domena.pl/osmand?id=twoj-kod&lat=%lat&lon=%lon&time=%timestamp
   ```

   Dokładna postać zależy od aplikacji — jedne podstawiają wartości same,
   inne wymagają podania nazw parametrów.

3. Interwał wysyłania: 10–30 sekund to rozsądny start.

### Wariant B: tracker zewnętrzny (np. Teltonika, urządzenie w pojeździe)

Tutaj uwaga: **tracker musi mówić protokołem OsmAnd (HTTP)**. Teltonika domyślnie
używa własnego protokołu binarnego po TCP — taki tracker nie połączy się z tym
serwerem bez osobnej integracji (patrz README, sekcja 10).

Jeśli tracker obsługuje HTTP GET:

1. W panelu urządzenia ustaw serwer: `gps.twoja-domena.pl`, port 443, HTTPS.
2. Jako ścieżkę/adres raportowania wpisz `/osmand`.
3. Jako identyfikator urządzenia wpisz **kod trackera** z serwera — jeśli
   urządzenie ma własny, niezmienny identyfikator (np. IMEI), wpisz jego
   wartość jako kod przy rejestracji w Horyzoncie, żeby oba się zgadzały.

Zasada jest jedna: **kod widoczny w Horyzoncie musi być identyczny z tym, co
wysyła tracker.** Serwer nie tłumaczy jednego na drugie.

---

## 6. Krok 5 — co powinno się wydarzyć po pierwszym pakiecie

Przejdźmy przez każdą warstwę po kolei. Jeśli któryś punkt się nie zgadza,
zatrzymaj się — tam jest problem.

**1. Tracker**
Wysyła zapytanie i oczekuje odpowiedzi 200. Wiele urządzeń pokazuje historię
transmisji w swoim panelu.

**2. Caddy**
Przyjmuje HTTPS, sprawdza certyfikat, przekazuje dalej na `127.0.0.1:3000`.
Błędy Caddy widać w `journalctl -u caddy`.

**3. Serwer — walidacja**

| Warunek | Gdy nie spełniony |
|---|---|
| metoda GET | 405 |
| ścieżka `/osmand` | 404 |
| kod poprawny (litery, cyfry, `. _ : -`) | 400 |
| limit pakietów nie przekroczony | 429 |
| kod należy do aktywnej operacji | 200 „ignored” |
| współrzędne w zakresie, czas nie starszy niż 24 h | 400 |
| sukces | 200 „ok” |

**4. Rejestr**
Serwer odświeża termin ważności operacji (pakiet z trackera też podtrzymuje
operację przy życiu — nie tylko heartbeat przeglądarki).

**5. WebSocket**
Pozycja trafia do wszystkich połączeń tej operacji. W tabeli na stronie
testowej pojawia się nowy wiersz, a kolumna „Wiek” liczy sekundy od przyjęcia.

---

## 7. Krok 6 — rejestracja w Horyzoncie (docelowo)

Strona testowa robi to samo, co docelowo zrobi aplikacja. Kontrakt jest prosty:

1. Horyzont łączy się z `wss://gps.twoja-domena.pl`.
2. Wysyła rejestrację: nazwa operacji, grupa, użytkownik, lista trackerów
   (kody i nazwy).
3. Dostaje potwierdzenie z listą kodów.
4. Co ~25–30 s wysyła heartbeat.
5. Odbiera komunikaty `position` i rysuje je na mapie.
6. Po komunikacie `operation_expired` — rejestruje się ponownie.

Dokładny format komunikatów jest jeszcze **propozycją roboczą** i może się
zmienić. Wszystkie otwarte punkty: `PROTOCOL_TODO.md`.

---

## 8. Checklist produkcyjny

Przed przekazaniem serwera użytkownikom:

- [ ] `systemctl is-enabled gps-relay` zwraca `enabled` (start po reboocie).
- [ ] Domena ma rekord A wskazujący na VPS, `curl` po HTTPS działa.
- [ ] Firewall: otwarte tylko 22, 80, 443; port 3000 zamknięty z zewnątrz.
- [ ] `ALLOWED_ORIGINS` ustawione na adres Horyzontu (np.
      `https://horyzont.vercel.app`), żeby inne strony nie mogły się podłączać.
- [ ] `LOG_LEVEL=info` (nie `debug` — debug loguje każdy odrzucony pakiet).
- [ ] Logi są czytelne: `journalctl -u gps-relay -n 50`.
- [ ] Wiesz, jak zrestartować: `systemctl restart gps-relay`.
- [ ] Wiesz, że restart **czyści rejestr operacji** — klienci muszą zarejestrować
      się ponownie (aplikacja powinna robić to sama).
- [ ] Znasz limit pakietów (`RATE_LIMIT_MAX`, domyślnie 60/min na tracker)
      i wiesz, jak go podnieść, jeśli trackery wysyłają częściej.

---

## 9. Diagnostyka — co widzi każda warstwa

| Objaw | Prawdopodobna przyczyna | Co sprawdzić |
|---|---|---|
| Tracker: brak połączenia / timeout | zły adres, DNS jeszcze nie działa, port 443 zamknięty | `dig +short twoja-domena.pl`, `curl -v https://...` |
| Tracker: błąd certyfikatu | Caddy nie wystawił certyfikatu | `journalctl -u caddy -n 50` |
| Tracker: 404 | zła ścieżka w adresie | czy adres zawiera `/osmand` |
| Tracker: 400 | brak `lat`/`lon`, zły czas, współrzędne 0,0 | porównaj z przykładem z sekcji 4 |
| Tracker: 429 | za dużo pakietów | podnieś `RATE_LIMIT_MAX` albo wydłuż interwał |
| Tracker: 200, ale nic nie widać | operacja wygasła lub kod nie należy do niej | czy strona/Horyzont jest połączony i zarejestrowany |
| Strona: „operacja wygasła” | brak heartbeatu lub przerwa w połączeniu | strona odnawia sama; sprawdź, czy karta nie jest uśpiona |
| Strona: brak połączenia do `wss://` | `ALLOWED_ORIGINS` nie zawiera adresu strony albo Caddy nie działa | `journalctl -u gps-relay`, `journalctl -u caddy` |
| Strona z pliku nie łączy się | origin `null` odrzucony przez `ALLOWED_ORIGINS` | otwórz stronę pod tym samym adresem co serwer albo wyczyść listę |
| Pozycje przychodzą, ale do złej operacji | ten sam kod przypisany gdzie indziej | kod jest unikalny w całym serwerze |

**Zasada diagnozy:** najpierw sprawdź, **co odpowiedział serwer** (curl albo
panel trackera). Odpowiedź 200/400/429 mówi więcej niż jakiekolwiek logi.

---

## 10. Co przekazać osobie konfigurującej tracker

Krótka instrukcja do skopiowania i wysłania:

```text
Serwer pozycji:  https://gps.twoja-domena.pl/osmand
Metoda:          GET (HTTP)
Kod urządzenia:  <WKLEJ KOD>
Wymagane pola:   id, lat, lon, time
Opcjonalne:      alt, speed, bearing, batt
Interwał:        10-30 sekund
Odpowiedź OK:    200 z {"status":"ok"}
```

---

## 11. Utrzymanie

| Czynność | Polecenie |
|---|---|
| Podgląd logów na żywo | `journalctl -u gps-relay -f` |
| Restart serwera | `systemctl restart gps-relay` |
| Sprawdzenie stanu | `systemctl status gps-relay --no-pager` |
| Aktualizacja kodu | `cd /opt/gps-relay && git pull && npm ci --omit=dev && systemctl restart gps-relay` |
| Test po aktualizacji | `npm test` (na VPS potrzebne zależności deweloperskie: `npm ci`) |

Serwer nie zapisuje nic na dysk, więc **nie ma czego backupować** — poza samą
konfiguracją (`/etc/gps-relay/env` i `/etc/caddy/Caddyfile`).

---

## 12. Zbieranie logów do analizy

Logi serwera są jednoliniowe, bez kolorów i bez znaków specjalnych — można je
skopiować z terminala i wkleić bez psucia formatowania.

Przykład:

```text
2026-12-08T12:00:01.204Z INFO  serwer uruchomiony {"host":"127.0.0.1","port":3000}
2026-12-08T12:00:15.881Z INFO  nowe polaczenie WebSocket {"total":1}
2026-12-08T12:00:16.002Z INFO  operacja zarejestrowana {"operation":"test-1","group":"test"}
2026-12-08T12:00:31.517Z INFO  operacja wygasla {"operation":"test-1"}
```

### Dwa poziomy, dwa zastosowania

| Poziom | Co pokazuje | Kiedy używać |
|---|---|---|
| `INFO` | start, połączenia, rejestracje, wygaśnięcia, przekroczenia limitów | normalna praca, produkcja |
| `DEBUG` | dodatkowo każdy odrzucony pakiet z powodem i liczba odbiorców pozycji | tylko podczas diagnozy |

Włączenie trybu diagnostycznego:

```bash
nano /etc/gps-relay/env      # ustaw LOG_LEVEL=debug
systemctl restart gps-relay
```

Po zakończeniu diagnozy **wróć do `LOG_LEVEL=info`** — tryb debug zapisuje
znacznie więcej i przy dużym ruchu zapełnia dziennik.

### Przydatne polecenia

```bash
# ostatnie 200 linii
journalctl -u gps-relay -n 200 --no-pager

# wszystko od konkretnej godziny
journalctl -u gps-relay --since "10 minutes ago" --no-pager

# tylko problemy
journalctl -u gps-relay -n 500 --no-pager | grep -E "WARN|ERROR"

# podgląd na żywo podczas testu z urządzeniem
journalctl -u gps-relay -f
```

### Co dołączyć do zgłoszenia

1. Fragment logu obejmujący moment testu (kilkanaście linii przed i po).
2. Co odpowiedział serwer trackerowi (`200 ok`, `200 ignored`, `400`, `429`).
3. Godzinę testu i strefę czasową (logi są w UTC).
4. Czego oczekiwałeś, a co się stało.

### Czego nie wklejać publicznie

- kodów trackerów (podmień na `KOD1`, `KOD2`),
- adresów IP serwera i swojej sieci,
- zawartości `/etc/gps-relay/env` (może zawierać przyszłe tokeny).

### Uwaga na przyszłość: protokoły binarne

Ruch binarny (np. Teltonika po TCP) **nie pojawi się** w logach tekstowych,
bo nie jest tekstem. Do diagnozy takiego urządzenia potrzebny będzie osobny
tryb: zrzut pierwszych kilkudziesięciu bajtów pakietu w postaci szesnastkowej,
z limitem rozmiaru i wyłączony domyślnie. To wymaga decyzji przed
zaimplementowaniem obsługi nowego protokołu — nie jest jeszcze zrobione.

