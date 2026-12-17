# GPS Relay w Dockerze przez Portainer — krok po kroku

Ten wariant uruchamia **cały stack w dwóch kontenerach** na zewnętrznym
Dockerze zarządzanym przez Portainer:

| Kontener | Co robi | Porty na zewnątrz |
|---|---|---|
| `caddy` | odbiera ruch z internetu, robi HTTPS/WSS, auto-certyfikat Let's Encrypt | 80, 443 |
| `relay` | nasz serwer: odbiera pozycje z trackerów i wysyła je do Horyzontu | brak (widoczny tylko dla Caddy) |

Na hostcie Dockera nie musisz instalować Node.js ani nic kopiować ręcznie —
Portainer sam pobierze repozytorium i zbuduje obraz z `Dockerfile`.

> **VPS na Mikrusie?** Mikrus sam robi HTTPS dla subdomeny, więc Caddy nie
> jest potrzebny. Instrukcja w osobnym pliku: **[docs/MIKRUS.md](MIKRUS.md)**
> (compose path `docker-compose.mikrus.yml`).

Dokument opisuje też wariant awaryjny: ręczne `docker compose` na VPS
(sekcja 8).

---

## 1. Co musisz mieć

1. **Host Dockera** zarządzany przez Portainer (dostęp do Portainera w przeglądarce).
2. **Repozytorium Git z projektem** (GitHub / GitLab / inne), widoczne dla Portainera.
3. **Domenę** z rekordem DNS typu A wskazującym na IP hosta Dockera,
   np. `gps.twoja-domena.pl`.
4. **Wolne porty 80 i 443** na hoscie Dockera (TCP; 443 także UDP dla HTTP/3).
   Jeśli stoi tam już coś na tych portach (np. inny reverse proxy), trzeba to
   zwolnić albo zmienić porty w compose.

---

## 2. Wrzucenie projektu do repozytorium Git

Repo lokalne już istnieje (commit na gałęzi `main`). Dodaj zdalne
repozytorium — utwórz puste repozytorium na GitHubie/GitLabie i wykonaj
z katalogu `Node_GPS_Relay`:

```bash
git remote add origin https://github.com/TWOJ_LOGIN/node-gps-relay.git
git push -u origin main
```

Plik `.env` NIE jest w repozytorium (jest w `.gitignore`) — konfigurację
przekażesz przez zmienne środowiskowe stacka w Portainerze.

---

## 3. Utworzenie stacka w Portainerze

1. Zaloguj się do Portainera i wybierz **środowisko (Environment)** hosta
   Dockera.
2. W menu po lewej: **Stacks → Add stack**.
3. **Name:** `gps-relay`.
4. **Build method:** wybierz **Repository**.
5. Wypełnij:
   - **Repository URL:** adres repozytorium z projektu (np. `https://github.com/TWOJ_LOGIN/node-gps-relay.git`).
   - **Repository reference:** `refs/heads/main`.
   - **Compose path:** `docker-compose.yml`.
   - Jeśli repo jest prywatne — podaj **credentials** (login/token).
6. Sekcja **Environment variables** — dodaj co najmniej:

   | Nazwa | Wartość |
   |---|---|
   | `GPS_DOMAIN` | `gps.twoja-domena.pl` (Twoja domena) |

   Opcjonalnie inne ustawienia serwera, np. `ALLOWED_ORIGINS=https://horyzont.twoja-domena.pl`.
   Puste = wartości domyślne.
7. Kliknij **Deploy the stack**.

Portainer sklonuje repozytorium na host Dockera, zbuduje obraz z `Dockerfile`
i uruchomi oba kontenery (budowa trwa ok. 1–2 minuty).

---

## 4. Sprawdzenie w Portainerze

1. W widoku stacka powinny być dwa kontenery ze statusem **running**:
   `relay` i `caddy`.
2. Otwórz **Logs** kontenera `caddy` — po kilkunastu sekundach powinna pojawić
   się informacja o pobraniu certyfikatu dla Twojej domeny.
3. Otwórz **Logs** kontenera `relay` — powinno być `serwer uruchomiony` z
   `host: "0.0.0.0"`, `port: 3000`.

Sprawdzenie z zewnątrz (z dowolnego komputera):

```bash
curl "https://gps.twoja-domena.pl/osmand?id=test&lat=52&lon=21&time=$(date +%s)"
```

Oczekiwana odpowiedź (JSON):

```json
{"status":"ignored","reason":"brak aktywnej operacji dla tego kodu"}
```

To jest **poprawna** odpowiedź — serwer działa, HTTPS działa, po prostu
nikt jeszcze nie nasłuchuje operacji `test`.

---

## 5. Aktualizacja po zmianach w repozytorium

1. Wypchnij zmiany: `git push`.
2. W Portainerze: stack `gps-relay` → **Editor** / **Update the stack** →
   **Pull and redeploy** (albo **Re-pull image and redeploy**, jeśli obraz jest
   budowany z repo — wtedy Portainer zrobi pull i build od nowa).

Zmienne środowiskowe i wolumeny (certyfikaty) zostają nietknięte.

---

## 6. Codzienna obsługa w Portainerze

| Co chcesz zrobić | Gdzie / co |
|---|---|
| Podglądać logi serwera | Containers → `relay` → Logs |
| Podglądać logi Caddy | Containers → `caddy` → Logs |
| Zrestartować serwer | Containers → `relay` → Restart |
| Zatrzymać cały stack | Stacks → `gps-relay` → Stop |
| Zmienić ustawienie (np. `ALLOWED_ORIGINS`) | Stacks → `gps-relay` → Editor → Environment variables → Update the stack |
| Usunąć stack | Stacks → `gps-relay` → Delete |

Po zmianie zmiennych środowiskowych Portainer zwykle odtwarza kontener
sam; jeśli nie — użyj **Restart** na kontenerze `relay`.

Wolumeny `caddy_data` i `caddy_config` przechowują certyfikaty i konfigurację
Caddy — przetrwają restart i aktualizację stacka. **Usunięcie stacka z
`Delete` usuwa też wolumeny**, więc następny deploy pobierze certyfikat od nowa.

---

## 7. Typowe problemy

| Objaw | Przyczyna | Co zrobić |
|---|---|---|
| `port is already allocated` na 80/443 | na hoscie działa już inny web/Caddy/nginx | wyłącz go albo zmień porty w compose (i wtedy Caddy nie dostanie certyfikatu na 80/443 — patrz niżej) |
| Caddy w kółko startuje, w logach błąd certyfikatu | DNS jeszcze nie wskazuje na hosta albo porty 80/443 zamknięte/firewall | sprawdź `dig gps.twoja-domena.pl` na zewnątrz, otwórz porty w firewallu hosta; poczekaj kilka minut |
| `curl` zwraca 502 | kontener `relay` nie wstał | Logs kontenera `relay` — tam jest prawdziwy błąd |
| `curl` zwraca 404 | zła ścieżka | adres musi zawierać `/osmand` |
| Po zmianie domeny stary certyfikat | wolumen Caddy pamięta poprzednią domenę | zmień `GPS_DOMAIN`, zaktualizuj stack; w razie potrzeby usuń wolumen `caddy_data` i zdeployuj ponownie |
| Stack nie startuje: `Dockerfile not found` / brak `deploy/Caddyfile` | zły Compose path albo repo bez tych plików | Compose path musi być `docker-compose.yml` w katalogu głównym repo |
| Portainer: `env file not found` | stara wersja compose | nie występuje — ten compose nie używa `env_file` |

---

## 8. Wariant awaryjny: ręczne `docker compose` na VPS

Jeśli kiedyś uruchomisz stack bez Portainera (Docker + Compose na VPS):

```bash
# na VPS, w katalogu projektu
cp .env.example .env
nano .env            # ustaw GPS_DOMAIN=gps.twoja-domena.pl
docker compose up -d --build
docker compose logs -f relay
```

Pozostałe polecenia:

| Co chcesz zrobić | Polecenie |
|---|---|
| Logi serwera | `docker compose logs -f relay` |
| Logi Caddy | `docker compose logs -f caddy` |
| Restart serwera | `docker compose restart relay` |
| Zatrzymanie | `docker compose down` |
| Aktualizacja | `git pull && docker compose up -d --build` |
| Zmiana `.env` | `docker compose up -d --force-recreate relay` |

**Nie uruchamiaj jednocześnie instalacji systemd i Dockera** na tym samym
hoście — Caddy z Dockera zajmie porty 80/443, a usługa systemd też.

---

## 9. Różnice wobec instalacji systemd

| Element | systemd | Docker / Portainer |
|---|---|---|
| Konfiguracja | `/etc/gps-relay/env` | Environment variables stacka (albo `.env`) |
| Logi | `journalctl -u gps-relay -f` | Logs kontenera `relay` |
| Restart | `systemctl restart gps-relay` | Restart kontenera w Portainerze |
| HTTPS | Caddy na hoscie | kontener `caddy` |
| Node.js na hoscie | musisz zainstalować | nie potrzebujesz |
| HOST serwera | `127.0.0.1` (domyślnie) | `0.0.0.0` (wymuszone w compose) |

---

## 10. Checklist wdrożenia

- [ ] Repozytorium Git z projektem istnieje i jest widoczne dla Portainera.
- [ ] DNS: `gps.twoja-domena.pl` → IP hosta Dockera.
- [ ] Porty 80 i 443 wolne na hoscie Dockera i otwarte w firewallu.
- [ ] Stack `gps-relay` utworzony metodą **Repository**, Compose path `docker-compose.yml`.
- [ ] W Environment variables stacka ustawione `GPS_DOMAIN`.
- [ ] Oba kontenery (`relay`, `caddy`) mają status running.
- [ ] `curl` zwraca `{"status":"ignored",...}`.
- [ ] Strona testowa (`test-client/index.html`) łączy się z `wss://domena`.
