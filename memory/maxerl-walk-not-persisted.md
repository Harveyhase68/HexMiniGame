---
name: movement-task-queue
description: Wegpunkt-/Task-Queue für Maxerl-Bewegung (server-autoritativ, zeitbasiert)
metadata:
  type: project
---

Maxerl-Bewegung läuft über eine **server-autoritative Wegpunkt-Queue** (umgesetzt 2026-06-03).

**Modell:** Tabelle `tasks(id, player_guid, seq, end_x, end_y, started_at, created_at)` — ein Datensatz je Wegpunkt, gespeichert wird nur der **Endpunkt** (start = voriger Endpunkt bzw. `players.pos`). Dadurch schließt sich die Kette beim Löschen automatisch (kein Lücken-Stitching nötig). `players.pos` = Anker (Start des aktiven Legs).

**Server** (db.php `progress()`/`player_state()`): rechnet aus `started_at` + `SPEED_CELLS=0.8` (Zellen/s) die Live-Position, schreibt abgeschlossene Legs fort (löscht sie, setzt `players.pos` + nächste `started_at`), liefert verbleibende Tasks mit `dur`+`eta` (Unixzeit) + `now`. Endpoints: `addtask.php` (anhängen), `deletetask.php` (löschen + bei aktivem Leg Reset auf Anker), `player.php`/`viewport.php` (Live).

**Client** ([[hexgame-architecture]]): `legs[]`-Queue, animiert zeitbasiert per `eta` (kein Speed-Konstante nötig, nur `serverOffset` aus `now`). `addTask`/`deleteTask` → Server → `applyMovementState`. Pfad = durchgehende Polyline Maxerl→leg0→leg1… Task-Liste rechts unten (`buildTaskList`).

**Achtung:** `MOVE_SPEED_CELLS` (Client) muss == `SPEED_CELLS` (db.php) sein. `maxerlSpeed`-@property ist seither ungenutzt. Alte `move.php`/`movestart.php` + `players.target_x/...`-Spalten sind obsolet (liegen brach).
