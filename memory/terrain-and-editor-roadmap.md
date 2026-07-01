---
name: terrain-and-editor-roadmap
description: Geplante nächste Features - Minimap, Gelände in DB, In-Game-Editor (Entscheidungen des Users)
metadata:
  type: project
---

Roadmap nach der Wegpunkt-Queue (User-Entscheidungen 2026-07-01) — Stand: alle drei erledigt:

1. **Minimap** ✅ — rechts oben, Gelände-Übersicht + Häuser in Fraktionsfarben + Viewport-Rechteck + Klick-zum-Springen. Wichtig wegen des begrenzten Zooms.
2. **Gelände in die DB** ✅ — "Alles in die DB". `terrain`-Tabelle (row-striped BLOBs, `ridx` PK, 1 Byte/Feld), Client hält ~1 MB `Uint8Array` (`terrainData`), `terrainAt()` liest daraus (Fallback: `terrainAtProcedural`). `loadTerrain()` lädt oder generiert+lädt hoch; bei Größen-Mismatch (cols/rows ≠ mapCols/mapRows) → Neugenerierung → **Weltgröße frei änderbar**.
3. **In-Game-Mal-Editor** ✅ — "Editor"-Button über "Home" schaltet `editMode`; Palette (`buildPalette`/`drawPalette`) wählt `paintType`, Klick → `paintAt` schreibt Byte + POST `paint.php` (MySQL `INSERT()`, Einzel-Byte, kein Voll-Upload). Kein Login → Button immer sichtbar.

**Nächste Ausbau-Ideen (User-Interesse, noch offen):** zusätzliche **Terrain-Layer** (Ressourcen/Erz, feste Questgeber) als weitere BLOB-Spalte/Tabelle mit gleicher Struktur (1000 Reihen × 1 Byte, 0–255 Typen) — Client liest `terrainData` + z. B. `overlayData` parallel. Bewegliche/echte Objekte bleiben dagegen im 15px-Weltraster als eigene Datensätze.

Siehe [[movement-task-queue]], [[cocos-scene-reverts-external-edits]].
