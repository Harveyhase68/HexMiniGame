# HexMineGame

Ein hex-basiertes Aufbau-/Erkundungsspiel auf einer sehr großen, prozedural
generierten Welt (Standard 1000×1000 Hex-Felder). Gebaut mit **Cocos Creator
3.8.8** (TypeScript), mit einem kleinen **PHP + MySQL**-Backend für login-freie
Multiplayer-Persistenz.

> Work in progress. Quelltext-Kommentare und UI sind auf Deutsch.

## Features

- **Riesige Welt** – prozedural erzeugt, in der DB gespeichert und editierbar;
  der Client hält sie kompakt im Speicher (1 Byte je Feld, ~1 MB bei 1000×1000).
  Viewport-Culling zeichnet nur den sichtbaren Ausschnitt; texturierte
  Hex-Kacheln (4 Typen) via Sprite-Pooling. Weltgröße frei änderbar (`mapCols`/
  `mapRows`) – bei Änderung wird das Gelände automatisch neu generiert.
- **Login-frei** – jeder Spieler bekommt eine GUID im LocalStorage; beim
  Wiederkommen steht er dort, wo er aufgehört hat.
- **Multiplayer-Sicht** – fremde Spieler und Häuser erscheinen im Ausschnitt in
  ihrer Fraktionsfarbe und bewegen sich live mit.
- **Zeitgesteuerte Bewegung mit Wegpunkt-Warteschlange** – Klick reiht einen
  Wegpunkt an, die Route verbindet sich durchgehend. Der Server rechnet die
  Position zeitbasiert (läuft auch weiter, während der Browser zu ist). Eine
  Task-Liste rechts unten zeigt Ziel, Dauer und Ankunftszeit; einzelne Wegpunkte
  lassen sich löschen (die Kette schließt sich automatisch).
- **Erkunden & Loot** – auf erreichten Feldern kann gesucht werden (Minen o. Ä.).

## Steuerung

Mausrad = Zoom · Ziehen = verschieben · Klick = Wegpunkt setzen · X in der
Liste = Wegpunkt löschen · „Home" = zur Burg.

## Projektstruktur

```
assets/HexGame.ts        Das gesamte Spiel (eine Komponente)
assets/Game.scene        Szene
assets/resources/tiles/  Die 4 Hex-Tile-PNGs
backend/                 PHP-Backend (versionierte Kopie) — siehe backend/README.md
```

## Client starten

Es gibt keinen CLI-Build – das Projekt ist editor-getrieben:

1. Ordner in **Cocos Creator 3.8.8** öffnen.
2. Über **Preview ▶** im Browser starten.

(`temp/`, `library/`, `build/`, `node_modules/` werden vom Editor erzeugt und
sind ausgeschlossen.)

## Backend starten (WAMP)

1. WAMP (Apache + MySQL) läuft, Datenbank `hexminigame` existiert.
2. Die Dateien aus [backend/](backend/) nach `C:\wamp\www\hexminigame\` kopieren.
3. Einmal `http://localhost/hexminigame/install.php` im Browser öffnen (legt die
   Tabellen an).

Details & Endpoint-Übersicht: [backend/README.md](backend/README.md).

## Tech-Stack

Cocos Creator 3.8.8 · TypeScript · PHP · MySQL (WAMP)
