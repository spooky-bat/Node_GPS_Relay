# Odbiornik GPS w aplikacji Horyzont

Ten dokument opisuje, jak napisać **stronę odbierającą** pozycje z serwera GPS
Relay: jak się połączyć, co wysłać, jak czytać odpowiedzi i co robić, gdy coś
się rozłączy.

Nie jest to dokumentacja gotowej biblioteki — to opis zachowania, które musi
mieć każdy klient: aplikacja webowa, mobilna, skrypt testowy.

> **Uwaga:** format komunikatów jest nadal **propozycją roboczą**
> (`PROTOCOL_TODO.md`, sekcja B). Wszystko poniżej opisuje stan obecny.
> Gdy protokół się zmieni, zmienią się nazwy pól — nie zmieni się natomiast
> kolejność zdarzeń ani zasady opisane w sekcjach 4–11.

---

## 1. Rola odbiornika: nasłuchiwanie, nie pobieranie

Serwer **wypycha** dane. Aplikacja nie pyta „daj pozycje" — ona mówi
„jestem operacją X" i czeka na strumień.

```text
Aplikacja                         Serwer
    │                                │
    │──── połączenie WebSocket ─────▶│
    │──── rejestracja operacji ─────▶│
    │◀─── potwierdzenie + kody ──────│
    │──── heartbeat (co ~25 s) ─────▶│
    │◀─── pozycja trackera A ────────│
    │◀─── pozycja trackera B ────────│
    │◀─── pozycja trackera A ────────│
```

Konsekwencje, które trzeba zaakceptować w projekcie aplikacji:

- **Brak historii.** Serwer nie ma „ostatnich 100 punktów". Po połączeniu
  aplikacja zobaczy tylko pozycje wysłane **od tej chwili**.
- **Brak zapytań o konkretny zakres czasu.** Nie ma „daj trasę z ostatniej
  godziny" — trasa musi być budowana w aplikacji na bieżąco.
- **Stan jest ulotny.** Restart serwera = pusta lista operacji; aplikacja musi
  się zarejestrować od nowa.

---

## 2. Adresy

| Środowisko | Adres WebSocket |
|---|---|
| Produkcja (VPS + Caddy) | `wss://gps.twoja-domena.pl` |
| Lokalnie (serwer na tym samym komputerze) | `ws://127.0.0.1:3000` |
| Lokalnie z telefonu w sieci Wi-Fi | `ws://192.168.x.x:3000` (uwaga: serwer domyślnie słucha tylko na 127.0.0.1) |

Wersja z `wss://` jest wymagana, gdy aplikacja działa na stronie HTTPS
(przeglądarki blokują niezaszyfrowane połączenia z bezpiecznych stron).

---

## 3. Cykl życia połączenia — krok po kroku

**Krok 1. Otwórz połączenie.**
Nowe połączenie WebSocket na adres z tabeli powyżej.

**Krok 2. Wyślij rejestrację.**
Jeden komunikat tekstowy JSON z nazwą operacji, grupą, użytkownikiem i listą
trackerów. Nazwa operacji jest dowolna, ale **musi być taka sama**, jakiej
używa reszta zespołu — to ona decyduje, kto widzi te same pozycje.

**Krok 3. Poczekaj na potwierdzenie.**
Serwer odpowiada komunikatem `registered` z listą kodów trackerów. Dopiero
od tego momentu warto pokazywać użytkownikowi „połączono".

**Krok 4. Uruchom heartbeat.**
Co 25–30 sekund wysyłaj krótki komunikat `heartbeat`. Bez niego operacja
wygasa po 2 minutach (o ile nie przychodzą pakiety z trackerów). Serwer
odpowiada `pong`.

**Krok 5. Odbieraj pozycje.**
Każdy komunikat `position` to jedna pozycja jednego trackera. Aktualizuj
znacznik na mapie i zapisuj punkt do trasy w pamięci aplikacji.

**Krok 6. Reaguj na `operation_expired`.**
Operacja wygasła (np. karta przeglądarki była uśpiona). Wyślij rejestrację
ponownie — bez zmiany danych.

**Krok 7. Reaguj na rozłączenie.**
Połącz się ponownie po 1–2 sekundach, potem z rosnącym opóźnieniem
(2 s, 4 s, 8 s… maksymalnie 30 s) i po każdej próbie wyślij rejestrację.
Nie ponawiaj natychmiast w pętli — to obciąża serwer i sieć.

---

## 4. Komunikaty — co wysyła aplikacja

### 4.1. Rejestracja operacji

```json
{
  "type": "register",
  "operation": "transport-123",
  "group": "logistyka",
  "user": "wojtek",
  "trackers": [
    { "code": "kontener-04", "label": "Kontener 04" },
    { "code": null, "label": "Mój telefon" }
  ]
}
```

| Pole | Wymagane | Znaczenie |
|---|---|---|
| `operation` | tak | nazwa operacji (1–64 znaki) |
| `group` | nie | grupa, tylko do wyświetlania |
| `user` | nie | użytkownik, tylko do wyświetlania |
| `trackers` | nie | lista trackerów; brak listy = jeden tracker z wygenerowanym kodem |
| `trackers[].code` | nie | kod trackera; `null` = „wygeneruj" |
| `trackers[].label` | nie | nazwa do wyświetlania (maks. 32 znaki) |

Zasada: **kod `null` oznacza prośbę o wygenerowanie kodu.** Kod podany
zostaje bez zmian — tak wpisuje się tracker zewnętrzny z własnym
identyfikatorem.

### 4.2. Heartbeat

```json
{ "type": "heartbeat", "operation": "transport-123" }
```

Pole `operation` jest opcjonalne — bez niego serwer odświeża wszystkie
operacje tego połączenia.

---

## 5. Komunikaty — co wysyła serwer

### 5.1. Potwierdzenie rejestracji

```json
{
  "type": "registered",
  "operation": "transport-123",
  "group": "logistyka",
  "user": "wojtek",
  "trackers": [
    { "code": "kontener-04", "label": "Kontener 04" },
    { "code": "k7m2pq", "label": "Mój telefon" }
  ]
}
```

To jedyne miejsce, w którym aplikacja poznaje **faktyczne kody trackerów**
(gdy poprosiła o wygenerowanie). Warto je zapamiętać i pokazać użytkownikowi:
to one trafiają do konfiguracji urządzenia.

### 5.2. Pozycja

```json
{
  "type": "position",
  "operation": "transport-123",
  "group": "logistyka",
  "user": "wojtek",
  "tracker": "kontener-04",
  "label": "Kontener 04",
  "lat": 52.2297,
  "lon": 21.0122,
  "alt": 110,
  "speed": 12.5,
  "bearing": 90,
  "battery": 80,
  "timestamp": "2026-12-08T12:00:00.000Z",
  "receivedAt": "2026-12-08T12:00:00.412Z",
  "source": "osmand"
}
```

| Pole | Znaczenie | Uwagi przy wyświetlaniu |
|---|---|---|
| `tracker` | kod trackera | klucz do rozróżniania urządzeń |
| `label` | nazwa trackera | może być `null` — wtedy pokaż kod |
| `lat`, `lon` | współrzędne | zawsze liczby |
| `alt` | wysokość | może być `null` |
| `speed` | prędkość | **jednostka jeszcze nieustalona** — nie podpisuj jej bez decyzji |
| `bearing` | kierunek 0–360° | `null` gdy tracker nie podał |
| `battery` | bateria | `null` gdy tracker nie podał |
| `timestamp` | czas pomiaru z trackera | do osi czasu i wykrywania opóźnień |
| `receivedAt` | czas przyjęcia przez serwer | różnica = opóźnienie transmisji |
| `source` | źródło danych (`osmand`) | przydatne, gdy dojdą inne protokoły |

**Brak danych to `null`, nie zero.** Zero oznacza realny pomiar (np. pojazd
stoi). `null` oznacza „tracker nie podał tej informacji". Mieszanie tych
dwóch rzeczy prowadzi do błędnych wykresów i alarmów.

### 5.3. Operacja wygasła

```json
{ "type": "operation_expired", "operation": "transport-123" }
```

Połączenie zostaje otwarte. Należy natychmiast wysłać rejestrację ponownie.

### 5.4. Błąd

```json
{ "type": "error", "code": "invalid_operation", "reason": "brak identyfikatora operacji" }
```

Kod błędu mówi, co poprawić. Pełna lista w sekcji 8.

---

## 6. Jak parsować pozycję — kolejność czynności

1. **Sprawdź `type`.** Nieznany typ ignoruj — serwer może w przyszłości
   wysyłać nowe komunikaty, a starsza aplikacja nie powinna się wywracać.
2. **Sprawdź, czy to twoja operacja.** Przy jednym połączeniu obsługującym
   kilka operacji to pole decyduje, do którego widoku trafia pozycja.
3. **Ustal klucz trackera.** `tracker` to unikalny kod w całym serwerze.
4. **Sprawdź, czy pozycja jest nowsza.** Porównaj `timestamp` z ostatnim
   znanym dla tego trackera. Spóźnione pakiety (sieć potrafi przestawić
   kolejność) nie mogą cofać znacznika na mapie.
5. **Zaktualizuj znacznik** i dopisz punkt do trasy w pamięci aplikacji.
6. **Zaktualizuj „wiek"** pozycji na podstawie `receivedAt` — to informuje
   użytkownika, czy dane są świeże.

Nie zakładaj, że pola będą zawsze obecne. Obsłuż `null` i brak klucza bez
błędu — to normalna sytuacja, nie awaria.

---

## 7. Ograniczenia, które trzeba znać

| Ograniczenie | Wartość | Skutek dla aplikacji |
|---|---|---|
| Maks. rozmiar komunikatu | 4096 bajtów | nie wysyłaj dużych obiektów; serwer zamknie połączenie |
| TTL operacji | 120 s bez sygnału | heartbeat co ~25 s jest obowiązkowy |
| Kody trackerów | unikalne w całym serwerze | ten sam kod nie może należeć do dwóch operacji |
| Trackery na operację | 20 | więcej wymaga podniesienia `MAX_TRACKERS_PER_OPERATION` |
| Połączenia | 500 | limit serwera, nie aplikacji |
| Historia | brak | trasa żyje tylko w pamięci aplikacji |

---

## 8. Kody błędów i co z nimi zrobić

| Kod | Znaczenie | Reakcja aplikacji |
|---|---|---|
| `invalid_json` | serwer nie zrozumiał komunikatu | błąd programisty — popraw wysyłany JSON |
| `invalid_message` | przysłano tablicę zamiast obiektu | jak wyżej |
| `missing_type` | brak pola `type` | jak wyżej |
| `invalid_operation` | brak lub zła nazwa operacji | poproś użytkownika o nazwę |
| `invalid_trackers` | zła lista trackerów | sprawdź format listy |
| `operation_rejected` | limit operacji na serwerze | odczekaj i spróbuj ponownie |
| `tracker_rejected` | kod zajęty lub zły format | pokaż użytkownikowi który tracker |
| `too_large` | komunikat przekroczył limit | skróć dane; połączenie zostanie zamknięte |
| `unknown_type` | nieznany typ komunikatu | błąd programisty |
| `not_implemented` | funkcja jeszcze nieobsługiwana | nie wysyłaj tego komunikatu |
| `binary_not_supported` | wysłano dane binarne | wysyłaj tekst JSON |
| `internal_error` | błąd po stronie serwera | poinformuj, spróbuj ponownie później |

Błąd **nie zamyka** połączenia (wyjątek: `too_large`). Można kontynuować.

---

## 9. Wiele operacji na jednym połączeniu

Jedno połączenie może obsługiwać kilka operacji — np. aplikacja pokazuje dwie
akcje jednocześnie. Wtedy:

- wysyłasz rejestrację dla każdej operacji osobno,
- heartbeat bez pola `operation` odświeża wszystkie naraz,
- pozycje rozróżniasz po polu `operation`.

Nie ma potrzeby otwierania wielu połączeń.

---

## 10. Obsługa rozłączeń i reconnect

Typowe przyczyny rozłączenia: brak internetu, uśpienie laptopa, restart serwera,
wygaszenie połączenia przez sieć.

Zalecany schemat ponawiania:

| Próba | Opóźnienie |
|---|---|
| 1 | 1 s |
| 2 | 2 s |
| 3 | 4 s |
| 4 i kolejne | 8 s, 16 s, maks. 30 s |

Po każdym udanym połączeniu: **wyślij rejestrację ponownie**. Połączenie nie
pamięta poprzedniej operacji — serwer widzi nowe gniazdo i czeka na
rejestrację.

Warto dodać niewielką losowość opóźnienia (np. ±20%), żeby po restarcie serwera
wszyscy klienci nie walili w niego w tej samej milisekundzie.

---

## 11. Bezpieczeństwo po stronie aplikacji

- Traktuj przychodzące dane jako **nieznane**. `label` to tekst od użytkownika —
  wyświetlaj go jako tekst, nigdy jako HTML.
- Nie ufaj współrzędnym: sprawdź zakresy przed narysowaniem (serwer już to
  robi, ale aplikacja nie powinna zakładać, że trafił się poprawny serwer).
- Nie umieszczaj kodu operacji w adresie URL — trafia do logów przeglądarki
  i serwera. Obecny protokół i tak przesyła go w komunikacie.
- Pamiętaj, że dziś **każdy** może zarejestrować dowolną operację. Token
  operacji nie jest jeszcze zaimplementowany (patrz `PROTOCOL_TODO.md`, C).

---

## 12. Checklist implementacyjny

- [ ] Połączenie na `wss://`, obsługa `ws://` tylko lokalnie.
- [ ] Rejestracja po każdym otwarciu połączenia, nie tylko przy starcie aplikacji.
- [ ] Ekran „łączę / połączono / błąd" oparty na `registered`, nie na samym
      otwarciu gniazda.
- [ ] Heartbeat co 25–30 s, także gdy karta jest w tle (albo ponowna
      rejestracja po powrocie).
- [ ] Parsowanie `position` bez wywracania się na `null`.
- [ ] Sortowanie po `timestamp`, odrzucanie pakietów starszych od ostatniego.
- [ ] Obsługa `operation_expired` → rejestracja.
- [ ] Reconnect z rosnącym opóźnieniem i rejestracją.
- [ ] Ograniczenie liczby punktów trasy w pamięci (np. ostatnie 500 na tracker).
- [ ] Wyświetlanie „wieku" pozycji, żeby użytkownik widział, czy dane są świeże.

---

## 13. Gdzie szukać wzorca

| Plik | Co pokazuje |
|---|---|
| `test-client/index.html` | pełny, działający odbiornik: rejestracja, heartbeat, reconnect, obsługa wygaśnięcia |
| `src/websocket/protocol.js` | jedyne źródło prawdy o formatach komunikatów w serwerze |
| `PROTOCOL_TODO.md` | co jest propozycją, a co ustalone |

Strona testowa jest napisana w jednym pliku i bez bibliotek — można ją
potraktować jako specyfikację zachowania, choć nie jako wzorzec architektury.
