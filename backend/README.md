# HexMineGame — Backend (PHP + MySQL)

Login-freies Backend für Spieler-Persistenz + server-autoritative Bewegung
(GUID im LocalStorage des Clients).

## Setup (WAMP)

Live-Verzeichnis: `C:\wamp\www\hexminigame\` — diese `backend/`-Mappe ist die
versionierte Kopie. Bei Änderungen: hier editieren und nach `www` kopieren
(oder umgekehrt — die beiden müssen synchron bleiben).

1. WAMP läuft (Apache + MySQL grün).
2. DB `hexminigame` existiert, User `root`, Passwort `admin` (in [db.php](db.php)).
3. Tabellen anlegen/migrieren: einmal **http://localhost/hexminigame/install.php**
   öffnen (`?fresh=1` = DROP + neu).

## Endpoints (Basis: `http://localhost/hexminigame`)

| Methode | Pfad                        | Zweck |
|---------|-----------------------------|-------|
| GET     | `/install.php[?fresh=1]`    | Tabellen anlegen / neu aufbauen |
| GET     | `/api/player.php?guid=…`    | Live-Status: Spieler (interpolierte Position) + Häuser + Task-Queue, oder 404 |
| POST    | `/api/player.php`           | Spieler + Haus anlegen (GUID wird erzeugt, falls keine mitkommt) |
| POST    | `/api/addtask.php`          | Wegpunkt anhängen `{ guid, end_x, end_y }` |
| POST    | `/api/deletetask.php`       | Wegpunkt löschen `{ guid, task_id }` (Re-Stitch; aktiver Leg → Reset) |
| GET     | `/api/viewport.php`         | Fremde Häuser (Rechteck) + Spieler (live), `?minx&miny&maxx&maxy&exclude=guid` |
| GET     | `/api/world.php`            | Alle Häuser + Fraktionsfarben (Minimap) |
| GET     | `/api/terrain.php`          | Gelände laden: `{generated,cols,rows,data(base64)}` oder `{generated:false}` |
| POST    | `/api/terrain.php`          | Gelände speichern `{ cols, rows, data(base64) }` (1 Byte/Feld, row-striped) |
| POST    | `/api/paint.php`            | Ein Feld färben `{ col, row, type }` (setzt 1 Byte, kein Voll-Upload) |

### Antwortformat (player.php / addtask / deletetask)

```json
{ "player": { "guid":"…", "color":{"r":..,"g":..,"b":..},
              "pos_x":.., "pos_y":.., "moving":true },
  "houses": [ { "id":1, "pos_x":.., "pos_y":.. } ],
  "tasks":  [ { "id":7, "end_x":.., "end_y":.., "dur":12.5, "eta":1780476035.8 } ],
  "now": 1780476023.4 }
```
`pos` = aktuelle (zeitinterpolierte) Position. `tasks` = verbleibende Wegpunkte
mit Dauer (s) und Ankunft `eta` (Server-Unixzeit). `now` = Server-Unixzeit (für
den Uhr-Offset im Client).

## Bewegungs-Modell (wichtig)

- Pro Wegpunkt **ein** `tasks`-Datensatz mit nur dem **Endpunkt**; der Start ist
  implizit der vorige Endpunkt bzw. `players.pos` (Anker). Dadurch schließt sich
  die Kette beim Löschen automatisch.
- `players.pos` rückt nur bei **abgeschlossenen** Legs nach (`progress()` in
  db.php, zeitbasiert über `started_at` + `SPEED_CELLS`).
- **`SPEED_CELLS` (db.php) muss == `MOVE_SPEED_CELLS` (HexGame.ts)** sein.

## Hinweise

- **CORS** offen (`*`) — Preview (`:7456`) vs. Apache (`:80`). Nur lokal gedacht.
- Positionen sind **Weltzellen** (15px-Quadratraster), keine Pixel.
- Zugangsdaten im Klartext in `db.php` — reines Lokal-Setup.

## DB-Schema

```
players(guid PK, color_r/g/b, pos_x, pos_y, created_at, updated_at,
        INDEX(pos_x,pos_y))
houses (id PK, player_guid FK→players, pos_x, pos_y, created_at,
        INDEX(pos_x,pos_y))
tasks  (id PK, player_guid FK→players, seq, end_x, end_y, started_at, created_at,
        INDEX(player_guid,seq))
terrain(ridx PK = Karten-Reihe, cells BLOB = mapCols Bytes, 1 Typ-Byte/Feld)
```
