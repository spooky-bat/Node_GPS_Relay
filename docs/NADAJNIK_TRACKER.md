# Nadajnik — jak skonfigurować tracker i co dokładnie przyjmuje serwer

Ten dokument jest dla osoby, która **wysyła** pozycje: konfiguruje telefon,
aplikację albo tracker zewnętrzny.

Najważniejsze zdanie na start: serwer przyjmuje format **osmandopodobny**, ale
to nie jest zweryfikowana implementacja standardu OsmAnd. Zgodne jest ogólne
podejście (zwykłe zapytanie HTTP GET z parametrami w adresie), natomiast
**nazwy części parametrów się różnią**. Sekcja 3 pokazuje dokładnie które.

> Format jest nadal propozycją roboczą (`PROTOCOL_TODO.md`, sekcja A).
> Zmiany będą dotyczyć nazw parametrów i jednostek, nie samej zasady działania.

---

## 1. Kontrakt minimalny

Najkrótszy pakiet, jaki serwer przyjmie:

```text
https://gps.twoja-domena.pl/osmand?id=KOD&lat=52.2297&lon=21.0122&time=1765195200
```

Cztery parametry obowiązkowe:

| Parametr | Znaczenie | Przykład |
|---|---|---|
| `id` | kod trackera | `kontener-04` |
| `lat` | szerokość geograficzna | `52.2297` |
| `lon` | długość geograficzna | `21.0122` |
| `time` | czas pomiaru | `1765195200` (sekundy) |

Bez któregoś z nich serwer zwróci błąd 400.

---

## 2. Wszystkie przyjmowane parametry

| Parametr | Wymagany | Zakres / format | Co się dzieje z brakiem |
|---|---|---|---|
| `id` | tak | litery, cyfry, `.` `_` `:` `-`, maks. 64 znaki | 400 — brak kodu |
| `lat` | tak | −90 … 90 | 400 |
| `lon` | tak | −180 … 180 | 400 |
| `time` **albo** `timestamp` | tak | sekundy albo milisekundy | 400 — brak czasu |
| `alt` | nie | −500 … 10000 (metry) | `null` |
| `speed` | nie | 0 … 1000 | `null` |
| `bearing` | nie | 0 … 360 (stopnie, 360 = 0) | `null` |
| `batt` | nie | 0 … 100 (procenty) | `null` |

Dodatkowe zasady:

- **Przecinek dziesiętny jest akceptowany** (`52,2297` zadziała tak samo jak
  `52.2297`) — przydatne, gdy urządzenie ma polskie ustawienia regionalne.
- **Nieznane parametry są ignorowane.** Możesz wysłać `hdop`, `sats`,
  `ignition` — serwer ich nie odrzuci, po prostu ich nie użyje.
- **Para 0,0 jest odrzucana** jako „brak poprawnego ustalenia pozycji".
  To typowy objaw braku sygnału GPS, a nie realna pozycja na Oceanie
  Atlantyckim.
- **Czas musi być aktualny**: nie starszy niż 24 godziny i nie więcej niż
  5 minut w przyszłość (tolerancja na rozjechany zegar urządzenia).
- **Brak danych to `null`**, nie zero. Zero zawsze oznacza realny pomiar.
- **Wysokość (`alt`) ma jeszcze nieustalony punkt odniesienia** — serwer
  przekazuje wartość bez przeliczania i nie deklaruje, czy to wysokość nad
  poziomem morza, nad elipsoidą czy nad gruntem. Do decyzji w `PROTOCOL_TODO.md`
  (A5a). Wysokości nad gruntem nie da się wyliczyć z samego GPS — potrzebny jest
  model terenu, więc to zadanie aplikacji, a nie serwera.

---

## 3. Różnice wobec standardowego OsmAnd — czytaj uważnie

To jest miejsce, w którym najłatwiej stracić dane bez żadnego błędu.

| Standard OsmAnd | Co robi nasz serwer | Skutek |
|---|---|---|
| `timestamp` | przyjmuje **oba**: `timestamp` i `time` | działa |
| `altitude` | przyjmuje tylko `alt` | `altitude` zostanie **zignorowane** → wysokość `null` |
| `speed` | przyjmuje `speed`, ale **jednostka nieustalona** | wartość przejdzie, ale znaczenie może być inne |
| `bearing` | `bearing` | działa |
| `hdop` | ignorowany | brak informacji o jakości pozycji |
| bateria | tylko `batt`, standard OsmAnd jej nie wysyła | bateria `null`, jeśli tracker jej nie poda |

**Wniosek praktyczny:** jeśli podłączasz urządzenie mówiące „czystym" OsmAnd,
ono się połączy i pozycja będzie widoczna, ale **wysokość i bateria mogą być
puste**. Nie jest to błąd — to różnica nazw. Do decyzji w `PROTOCOL_TODO.md`
(A4–A6) należy, czy dodać aliasy (`altitude` → `alt`), czy wymagać od
trackerów naszej nazwy.

---

## 4. Adres — jak go zbudować

```text
https://gps.twoja-domena.pl/osmand?id=KOD&lat=LAT&lon=LON&alt=ALT&speed=SPEED&bearing=BEARING&batt=BATT&time=TIME
```

Zasady:

- **Zawsze HTTPS** (`https://`, port 443) — Caddy przekieruje na lokalny port.
- **Ścieżka `/osmand`** — inna ścieżka daje 404.
- **Tylko metoda GET** — POST daje 405.
- Parametry obligatoryjne muszą być obecne w każdym pakiecie; opcjonalne
  można pominąć.

Przykład kompletny z wartościami:

```text
https://gps.twoja-domena.pl/osmand?id=kontener-04&lat=52.2297&lon=21.0122&alt=110&speed=12.5&bearing=90&batt=80&time=1765195200
```

---

## 5. Test nadajnika bez urządzenia

Zanim wpiszesz adres do trackera, sprawdź go jednym poleceniem z VPS:

```bash
curl "https://gps.twoja-domena.pl/osmand?id=KOD&lat=52.2297&lon=21.0122&time=$(date +%s)"
```

Oczekiwane odpowiedzi:

| Odpowiedź | Znaczenie |
|---|---|
| `{"status":"ok"}` | pakiet przyjęty i przekazany (ktoś obserwuje operację) |
| `{"status":"ignored",...}` | pakiet poprawny, ale nikt tej operacji nie obserwuje — **to nie błąd** |
| `{"status":"error",...}` | dane odrzucone, w polu `reason` jest powód |

Jeśli dostajesz `ignored`, uruchom stronę testową (`test-client/index.html`),
zarejestruj operację z tym kodem i powtórz — wtedy powinno być `ok`.

---

## 6. Konfiguracja konkretnych nadajników

### 6.1. Telefon z aplikacją OsmAnd

W ustawieniach wysyłania pozycji podaj adres z sekcji 4. Aplikacja sama
podstawia wartości — wystarczy wpisać szablon raz, a ona będzie wstawiać
aktualne dane przy każdym pakiecie.

Uwaga na wysokość: OsmAnd użyje `altitude`, więc wysokość będzie pusta
(patrz sekcja 3). Pozycja na mapie i tak się pojawi.

### 6.2. Własna aplikacja (np. Horyzont na telefonie)

Kod trackera najlepiej pobrać z serwera przy rejestracji operacji
(`registered` → `trackers[].code`), a nie wpisywać ręcznie. Wtedy telefon
„sam się skonfiguruje".

### 6.3. Tracker zewnętrzny

Wymagania: obsługa **HTTP GET** i konfigurowalny adres raportowania.
W panelu urządzenia ustawiasz:

- protokół: HTTP / HTTPS,
- serwer i port: `gps.twoja-domena.pl`, `443`,
- ścieżka: `/osmand`,
- identyfikator urządzenia: kod z serwera (albo własny IMEI — wtedy ten sam
  kod musi być zarejestrowany w Horyzoncie),
- interwał: 10–30 sekund.

Trackery używające własnego protokołu binarnego (np. Teltonika domyślnie po
TCP) **nie połączą się** z tym serwerem — to osobna integracja, opisana
w README, sekcja 10.

---

## 7. Odpowiedzi HTTP i co znaczą

| Kod | Kiedy | Co zrobić |
|---|---|---|
| `200 ok` | pakiet przyjęty | nic |
| `200 ignored` | pakiet poprawny, brak aktywnej operacji | sprawdź, czy przeglądarka jest połączona |
| `400` | zły kod, współrzędne, czas albo 0,0 | porównaj pakiet z przykładem z sekcji 5 |
| `404` | zła ścieżka | czy adres zawiera `/osmand` |
| `405` | zła metoda | musi być GET |
| `414` | adres zbyt długi | skróć listę parametrów |
| `429` | przekroczony limit pakietów | wydłuż interwał albo podnieś `RATE_LIMIT_MAX` |

---

## 8. Częstotliwość i limity

- Domyślny limit: **60 pakietów na minutę** na jeden kod trackera.
- Zalecany interwał: 10–30 sekund (czyli 2–6 pakietów na minutę).
- Każdy pakiet **podtrzymuje życie operacji** — dopóki tracker nadaje, wpis nie
  wygaśnie, nawet gdy nikt nie patrzy.
- Zbyt częste nadawanie nie zwiększa dokładności: pozycja i tak jest
  wyświetlana jako punkt, a nie linia ciągła.

---

## 9. Bezpieczeństwo nadajnika

Kod trackera jest jednocześnie kluczem: **kto zna kod, ten może wysłać
fałszywą pozycję** i może odbierać dane (o ile zna nazwę operacji). Dlatego:

- nie publikuj kodów w screenach i zgłoszeniach,
- nie używaj kodów łatwych do odgadnięcia (`test`, `1`, `abc`),
- kod jest widoczny w logach Caddy tylko wtedy, gdy włączysz logi dostępu —
  domyślnie są wyłączone,
- docelowo dojdzie token operacji (`PROTOCOL_TODO.md`, sekcja C).

---

## 10. Checklist nadajnika

- [ ] Adres zaczyna się od `https://` i zawiera `/osmand`.
- [ ] `id` jest identyczny z kodem zarejestrowanym w Horyzoncie.
- [ ] Wysyłane są co najmniej `id`, `lat`, `lon`, `time`.
- [ ] Czas jest w sekundach (albo milisekundach — oba warianty działają).
- [ ] Interwał 10–30 s, poniżej limitu 60/min.
- [ ] Test `curl` zwraca `ok` albo `ignored` (nie 400).
- [ ] Wiesz, że przy różnicach nazw (`altitude`) część danych będzie pusta.
- [ ] Kod nie jest publikowany nigdzie poza konfiguracją urządzenia.

---

## 11. Co jeszcze jest do ustalenia

Punkty z `PROTOCOL_TODO.md`, które dotyczą bezpośrednio nadajnika:

| # | Kwestia | Obecny stan | Wpływ na nadajnik |
|---|---|---|---|
| A4 | format i nazwa czasu | akceptuje `time` i `timestamp`, wykrywa s/mm | dowolny z dwóch wariantów zadziała |
| A5 | jednostka prędkości | przechodzi bez przeliczania | aplikacja może źle interpretować wartość |
| A6 | brak parametru opcjonalnego | `null` | aplikacja musi obsłużyć „brak danych" |
| A7 | treść odpowiedzi HTTP | JSON `{"status":...}` | tracker oczekujący „OK" może zgłaszać błąd |
| A8 | limit długości adresu | 2048 bajtów | bardzo rozbudowane trackery mogą przekroczyć |

Gdy te punkty zostaną zatwierdzone, ten dokument dostanie finalną wersję
tabeli parametrów — bez zmian w sposobie konfiguracji urządzeń.
