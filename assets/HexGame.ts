// HexGame.ts  —  Cocos Creator 3.8.x
// -----------------------------------------------------------------------------
// MVP fuer ein hex-basiertes Aufbau-/Erkundungsspiel mit GROSSER Welt.
//
// Wichtig fuer Performance bei 1000x1000 (= 1 Mio Felder):
//  - VIEWPORT-CULLING: es wird nur der sichtbare Ausschnitt gezeichnet,
//    und nur dann neu gezeichnet, wenn sich der sichtbare Bereich aendert.
//  - PROZEDURALES GELAENDE: der Typ jedes Feldes wird aus seinen Koordinaten
//    berechnet (Hash-Noise). Es liegen also KEINE 1 Mio Objekte im Speicher.
//  - PICKING per FORMEL: Klick -> Feld wird gerechnet, nicht alle durchsucht.
//
// Features:
//  - 20..1000+ grosse Hex-Map (Pointy-Top), zoom-/verschiebbar
//  - 4 Gelaendetypen: Gras/Wueste (begehbar), Wasser/Berg (nicht begehbar)
//  - Burg/Startpunkt in Spielerfarbe; Maxerl startet dort
//  - "Suchen"-Button: 20-30s -> zufaellige Mine (oder nichts), markiert das Feld
//  - "Home"-Button: Maxerl laeuft zur Burg zurueck
//
// Bedienung: Mausrad = Zoom | Ziehen = verschieben | Klick = Maxerl schicken
// -----------------------------------------------------------------------------

import {
    _decorator, Component, Node, Graphics, Color, Vec3, Label,
    UITransform, view, clamp, EventTouch, EventMouse, sys,
    Sprite, SpriteFrame, resources,
} from 'cc';
const { ccclass, property } = _decorator;

// Backend (lokales WAMP). Die Cocos-Preview spricht per fetch mit diesen
// Endpoints. Login-frei: jeder Spieler bekommt eine GUID im localStorage.
const API_BASE = 'http://localhost/hexminigame/api';
const GUID_KEY = 'hexmine_guid';

// fetch ambient deklarieren (Function-Declaration-Merging -> kollisionsfrei,
// falls die Cocos-TS-Config die DOM-lib ohnehin mitbringt).
declare function fetch(input: any, init?: any): Promise<any>;

// Sekunden zwischen zwei Abfragen fremder Spieler/Haeuser (Polling).
const FOREIGN_POLL = 3;

// Bewegungsgeschwindigkeit in Weltzellen/Sekunde. MUSS zu SPEED_CELLS in der
// db.php passen (Server rechnet ETAs damit). Bewusst langsam: ~1 Hex in ~2.5s.
const MOVE_SPEED_CELLS = 0.8;
const VISIBLE_TASKS = 6; // wie viele Task-Eintraege gleichzeitig sichtbar sind (Rest: scrollen)

interface Tile { col: number; row: number; cx: number; cy: number; type: string; index: number; }
interface Loot { name: string; weight: number; color: Color | null; }
interface Range { minCol: number; maxCol: number; minRow: number; maxRow: number; }

// Es wird nur der sichtbare Ausschnitt gezeichnet (Viewport-Culling) und nur
// dann neu, wenn sich der Bereich aendert. Der Zoom ist bewusst eng begrenzt
// (siehe minZoom/maxZoom) -> die sichtbare Feldzahl bleibt klein, jede
// Graphics-Komponente bleibt unter dem 16-Bit-Vertexlimit (~65535), und die
// Kacheln skalieren SAUBER mit dem echten Zoom (kein LOD/Stride mehr).
// Welt-Ueberblick gibt es stattdessen ueber die Minimap.
const TILE_FILL = 0.93; // Hex etwas kleiner -> schwarze Fugen = Gitter (gratis)

// Object-Layer: ein quadratisches Weltkoordinaten-System, FEINER als der
// Hex-Raster. Haeuser/Spieler werden in ganzzahligen Weltzellen (wx,wy)
// gespeichert (-> DB) und liegen im selben mapRoot wie die Hexe, also immer
// deckungsgleich. CELL = Kantenlaenge einer Weltzelle in Karten-Pixeln.
const CELL = 15;

// Harter Sicherheits-Deckel: nie mehr Felder pro Frame zeichnen als hier.
// Eine Graphics-Fuellung pro Hex braucht ~12 Indizes; bei 16-Bit-Indizes
// (max 65535) sind das ~5400 Hexe je Layer. Faellt im EINEN Layer (alle
// Felder gleicher Typ) sonst genau der Absturz an. Bleibt der sichtbare
// Bereich groesser, wird er um die Mitte herum beschnitten statt zu crashen.
// Bei zugelassenem Zoom (>=0.75) wird das im Normalfall nie erreicht.
const MAX_VISIBLE_TILES = 5000;

// Sichere Zoom-Huelle, im Code erzwungen: der Cocos-Editor re-serialisiert
// die .scene und kann die Inspector-Werte ueberschreiben -> hier kappen wir
// auf das Design-Fenster, damit extremes Rauszoomen (Absturzgefahr) nie geht.
const MIN_ZOOM_FLOOR = 0.75;
const MAX_ZOOM_CEIL = 3;

@ccclass('HexGame')
export class HexGame extends Component {

    @property({ tooltip: 'Anzahl Spalten' })
    mapCols = 1000;
    @property({ tooltip: 'Anzahl Zeilen' })
    mapRows = 1000;
    @property({ tooltip: 'Groesse eines Hex (Umkreisradius in px)' })
    hexRadius = 18;
    @property({ tooltip: 'Laufgeschwindigkeit in px/Sek (im Kartenmassstab)' })
    maxerlSpeed = 200;
    @property({ tooltip: 'kleinster Zoom (75% - kein extremes Rauszoomen, Ueberblick via Minimap)' })
    minZoom = 0.75;
    @property({ tooltip: 'groesster Zoom (180% - Burg gut sichtbar)' })
    maxZoom = 1.8;

    // --- Knoten/Zeichner ---
    private mapRoot!: Node;
    private mapRootUT!: UITransform;
    private tileGraphics: { [key: string]: Graphics } = {}; // Fallback-Renderer

    // PNG-Tiles (Sprites mit Pooling). Sobald die 4 Texturen geladen sind,
    // wird statt der tileGraphics dieser Layer gezeichnet.
    private tileLayer!: Node;
    private tileTypeNodes: { [key: string]: Node } = {};   // 1 Parent je Typ -> Batching
    private tilePools: { [key: string]: Sprite[] } = {};   // wiederverwendbare Sprites
    private tilePoolUsed: { [key: string]: number } = {};  // wie viele je Typ aktiv
    private tileFrames: { [key: string]: SpriteFrame } = {};
    private tilesReady = false;
    private markerGfx!: Graphics;
    private foreignGfx!: Graphics; // fremde Spieler/Haeuser (andere Fraktionen)
    private castleGfx!: Graphics;
    private pathGfx!: Graphics;
    private maxerlGfx!: Graphics;
    private statusLabel!: Label;
    private searchBtn!: Node;
    private searchBtnLabel!: Label;
    private homeBtn!: Node;
    private taskListNode!: Node; // Container fuer die Reise-Taskliste (rechts unten)
    private taskScrollOffset = 0; // erster sichtbarer Task-Index (Mausrad-Scroll)

    // --- Daten ---
    private typeColors: { [key: string]: Color } = {};
    private walkable: { [key: string]: boolean } = {};
    private lootTable: Loot[] = [];
    private playerColor = new Color(220, 60, 60); // Spieler 1 = rot
    private tileResult: { [index: number]: Loot } = {}; // nur durchsuchte Felder (sparse)

    // --- Layout-Konstanten (in onLoad gesetzt) ---
    private hexW = 0;   // Hex-Breite (Spaltenabstand)
    private hexH = 0;   // Reihenabstand
    private offX = 0;   // Versatz, damit Karte um (0,0) zentriert ist
    private offY = 0;
    private homeCol = 0;
    private homeRow = 0;

    // --- Weltkoordinaten-System (Object-Layer, 15px-Quadratraster) ---
    private objectLayer!: Node;   // Container fuer alle Objekte, in mapRoot
    private worldLeft = 0;        // Karten-Pixel-X der linken Kante von Zelle wx=0
    private worldTop = 0;         // Karten-Pixel-Y der oberen Kante von Zelle wy=0
    private worldCols = 0;        // Anzahl Weltzellen horizontal
    private worldRows = 0;        // Anzahl Weltzellen vertikal
    private homeWX = 0;           // Weltzelle der Burg
    private homeWY = 0;
    private playerWX = 0;         // aktuelle Weltzelle von Maxerl (fuer Persistenz)
    private playerWY = 0;

    // --- Zustand ---
    private zoom = 1;
    private maxerlX = 0;
    private maxerlY = 0;
    // Bewegungs-Warteschlange (Wegpunkte). legs[0] ist der aktive Leg.
    private legs: Array<{ id: number, wx: number, wy: number, dur: number, eta: number }> = [];
    private serverOffset = 0;       // Server-Unixzeit - Client-Unixzeit (Sekunden)
    private localTaskId = -1;       // negative IDs fuer Offline-Tasks
    private arrivedTile: Tile | null = null;
    private searching = false;
    private searchRemaining = 0;
    private dragMoved = 0;
    private lastRange: Range = { minCol: 1, maxCol: 0, minRow: 1, maxRow: 0 }; // ungueltig
    private foreignPending = false; // laeuft gerade eine viewport-Abfrage?
    private foreignTimer = 0;       // Sekunden seit letzter Fremd-Objekt-Abfrage

    // === Lebenszyklus ========================================================

    onLoad() {
        const vs = view.getVisibleSize();

        this.node.setPosition(0, 0, 0);
        const rootUT = this.node.getComponent(UITransform) || this.node.addComponent(UITransform);
        rootUT.setAnchorPoint(0.5, 0.5);
        rootUT.setContentSize(vs.width, vs.height);

        this.typeColors = {
            grass:  new Color(106, 190,  89),
            desert: new Color(222, 200, 110),
            water:  new Color( 80, 140, 210),
            stone:  new Color(130, 130, 140),
        };
        this.walkable = { grass: true, desert: true, water: false, stone: false };
        this.lootTable = [
            { name: 'Kein Fund',  weight: 35, color: null },
            { name: 'Eisenmine',  weight: 25, color: new Color(110, 110, 120) },
            { name: 'Bleimine',   weight: 20, color: new Color( 90, 110, 140) },
            { name: 'Kupfermine', weight: 12, color: new Color(205, 130,  70) },
            { name: 'Goldmine',   weight:  8, color: new Color(235, 205,  70) },
        ];

        // Layout berechnen
        const s = this.hexRadius;
        this.hexW = Math.sqrt(3) * s;
        this.hexH = 1.5 * s;
        this.offX = -(this.mapCols - 1) * this.hexW / 2;
        this.offY =  (this.mapRows - 1) * this.hexH / 2;
        this.homeCol = Math.floor(this.mapCols / 2);
        this.homeRow = Math.floor(this.mapRows / 2);

        // Weltkoordinaten-System aufspannen (15px-Quadratraster, deckungsgleich
        // mit dem Hex-Layer). Der Ursprung wird so gelegt, dass die Burg EXAKT
        // auf einer Zellmitte sitzt -> Burg/Maxerl verschieben sich optisch nicht.
        const homeCx = this.offX + this.hexW * (this.homeCol + 0.5 * (this.homeRow & 1));
        const homeCy = this.offY - this.hexH * this.homeRow;
        this.worldCols = Math.ceil(this.hexW * (this.mapCols + 0.5) / CELL);
        this.worldRows = Math.ceil(this.hexH * this.mapRows / CELL);
        this.homeWX = Math.floor(this.worldCols / 2);
        this.homeWY = Math.floor(this.worldRows / 2);
        this.worldLeft = homeCx - (this.homeWX + 0.5) * CELL;
        this.worldTop  = homeCy + (this.homeWY + 0.5) * CELL;
        this.playerWX = this.homeWX;
        this.playerWY = this.homeWY;

        // Zoom-Grenzen auf das sichere Design-Fenster kappen (s.o.), egal was
        // in der Scene/Inspector steht. Schuetzt vor revertierten Scene-Werten.
        this.minZoom = clamp(this.minZoom, MIN_ZOOM_FLOOR, 1.0);
        this.maxZoom = clamp(this.maxZoom, 1.0, MAX_ZOOM_CEIL);

        this.buildScene();
        this.registerInput();
        this.loadTileFrames(); // PNG-Tiles laden (async); bis dahin Graphics-Fallback
        // Spieler aus dem Backend laden (oder neu anlegen) -> platziert Burg/
        // Maxerl und zeichnet dann erstmalig. Async, blockt onLoad nicht.
        this.initPlayer();
    }

    update(dt: number) {
        if (this.legs.length > 0) this.updateQueue(dt);
        if (this.searching) this.updateSearch(dt);
        // Fremde Spieler/Haeuser periodisch nachladen (falls jemand laeuft).
        this.foreignTimer += dt;
        if (this.foreignTimer >= FOREIGN_POLL) { this.foreignTimer = 0; this.drawForeignObjects(); }
    }

    onDestroy() {
        this.node.off(Node.EventType.TOUCH_START, this.onTouchStart, this);
        this.node.off(Node.EventType.TOUCH_MOVE, this.onTouchMove, this);
        this.node.off(Node.EventType.TOUCH_END, this.onTouchEnd, this);
        this.node.off(Node.EventType.TOUCH_CANCEL, this.onTouchEnd, this);
        this.node.off(Node.EventType.MOUSE_WHEEL, this.onWheel, this);
    }

    // === Backend / Spieler-Persistenz ========================================

    // Spieler laden (GUID im localStorage) oder neu anlegen. Setzt am Ende
    // ueber finishInit() Burg/Maxerl und zeichnet erstmalig.
    private async initPlayer() {
        const storedGuid = sys.localStorage.getItem(GUID_KEY);

        // 1) Bekannten Spieler laden.
        if (storedGuid) {
            try {
                const data = await this.apiGet('/player.php?guid=' + encodeURIComponent(storedGuid));
                if (data && data.player) {
                    this.applyPlayer(data);
                    this.finishInit('Willkommen zurueck!');
                    return;
                }
                // null = 404: GUID unbekannt (DB neu) -> als neuer Spieler weiter,
                // dieselbe GUID behalten.
            } catch {
                // Backend nicht erreichbar -> offline mit Zufalls-Spawn, kein Speichern.
                this.computeSpawn();
                this.finishInit('Offline - Fortschritt wird nicht gespeichert.');
                return;
            }
        }

        // 2) Neuer Spieler: sofort lokal spawnen + zeichnen, dann im Hintergrund
        //    anlegen (haengt die Anzeige nicht an die Netz-Antwort).
        this.computeSpawn();
        this.finishInit('Neue Burg gegruendet!');
        this.apiPost('/player.php', {
            guid: storedGuid || undefined,
            color: { r: this.playerColor.r, g: this.playerColor.g, b: this.playerColor.b },
            pos_x: this.playerWX, pos_y: this.playerWY,
            house_x: this.homeWX, house_y: this.homeWY,
        }).then(created => {
            if (created && created.player) sys.localStorage.setItem(GUID_KEY, created.player.guid);
        }).catch(() => this.setStatus('Offline - Fortschritt wird nicht gespeichert.'));
    }

    // Server-Daten beim Laden anwenden (Farbe + Burg), dann Bewegung/Queue.
    private applyPlayer(data: any) {
        const c = data.player.color;
        this.playerColor = new Color(c.r, c.g, c.b, 255);
        const house = (data.houses && data.houses[0])
            ? data.houses[0]
            : { pos_x: data.player.pos_x, pos_y: data.player.pos_y };
        this.homeWX = house.pos_x; this.homeWY = house.pos_y;
        // Hex unter der Burg bestimmen -> homeCol/Row (terrainAt erzwingt dort Gras).
        const hp = this.worldToPixel(this.homeWX, this.homeWY);
        const tile = this.pickTile(hp.x, hp.y);
        if (tile) { this.homeCol = tile.col; this.homeRow = tile.row; }
        this.applyMovementState(data);
    }

    // Server-Bewegungsstatus uebernehmen: Live-Position + Task-Queue + Uhr-Offset.
    // Wird beim Laden und nach jeder Queue-Aenderung (add/delete) aufgerufen.
    private applyMovementState(data: any) {
        if (typeof data.now === 'number') this.serverOffset = data.now - Date.now() / 1000;
        this.playerWX = data.player.pos_x; this.playerWY = data.player.pos_y;
        const pp = this.worldToPixel(this.playerWX, this.playerWY);
        this.maxerlX = pp.x; this.maxerlY = pp.y;
        this.legs = (data.tasks || []).map((t: any) => ({
            id: t.id, wx: t.end_x, wy: t.end_y, dur: t.dur, eta: t.eta,
        }));
        this.arrivedTile = null;
        this.updateMaxerlNode();
        this.redrawPath();
        this.buildTaskList();
        if (this.legs.length === 0) this.onReachedFinal(); // idle -> ggf. Such-Button
    }

    // Zufaellige begehbare Spawn-Weltzelle + zufaellige Fraktionsfarbe.
    private computeSpawn() {
        this.playerColor = this.randomFactionColor();
        const margin = 20; // Abstand vom Weltrand in Zellen
        let wx = this.homeWX, wy = this.homeWY, col = this.homeCol, row = this.homeRow;
        for (let tries = 0; tries < 200; tries++) {
            const cx = margin + Math.floor(Math.random() * (this.worldCols - 2 * margin));
            const cy = margin + Math.floor(Math.random() * (this.worldRows - 2 * margin));
            const p = this.worldToPixel(cx, cy);
            const tile = this.pickTile(p.x, p.y);
            if (tile && this.walkable[tile.type]) { wx = cx; wy = cy; col = tile.col; row = tile.row; break; }
        }
        this.homeWX = wx; this.homeWY = wy;
        this.playerWX = wx; this.playerWY = wy;
        this.homeCol = col; this.homeRow = row; // terrainAt erzwingt hier Gras
        const pix = this.worldToPixel(wx, wy);
        this.maxerlX = pix.x; this.maxerlY = pix.y;
    }

    // Lebhafte Zufallsfarbe (HSV -> RGB) als Fraktionsfarbe.
    private randomFactionColor(): Color {
        const h = Math.random() * 360, s = 0.65, v = 0.85;
        const cc = v * s, x = cc * (1 - Math.abs((h / 60) % 2 - 1)), m = v - cc;
        let r = 0, g = 0, b = 0;
        if (h < 60) { r = cc; g = x; }
        else if (h < 120) { r = x; g = cc; }
        else if (h < 180) { g = cc; b = x; }
        else if (h < 240) { g = x; b = cc; }
        else if (h < 300) { r = x; b = cc; }
        else { r = cc; b = x; }
        return new Color(Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255), 255);
    }

    // Burg/Maxerl zeichnen, Ansicht auf die Burg zentrieren, erstmalig zeichnen.
    private finishInit(status: string) {
        this.drawCastle();
        this.drawMaxerl();
        this.updateMaxerlNode();
        // Auf den Spieler zentrieren (bei laufender Bewegung steht er nicht daheim).
        const at = this.worldToPixel(this.playerWX, this.playerWY);
        this.centerOn(at.x, at.y);
        this.refresh(true);
        this.redrawPath();
        this.buildTaskList();
        this.setStatus(status + ' Klicke ein Feld (Gras/Wueste).');
    }

    // mapRoot so verschieben, dass (px,py) in Bildschirmmitte liegt.
    private centerOn(px: number, py: number) {
        this.mapRoot.setPosition(-px * this.zoom, -py * this.zoom, 0);
    }

    // Aktuelle Server-Zeit (Unix-Sekunden) ueber den Offset aus den Antworten.
    private serverNow(): number { return Date.now() / 1000 + this.serverOffset; }

    // Einen Wegpunkt anhaengen (Klick/Home). Der Server verwaltet die Queue und
    // gibt den neuen Status zurueck.
    private addTask(wx: number, wy: number) {
        this.searchBtn.active = false;
        this.arrivedTile = null;
        const guid = sys.localStorage.getItem(GUID_KEY);
        if (!guid) { this.addLegLocal(wx, wy); return; } // offline
        this.apiPost('/addtask.php', { guid, end_x: wx, end_y: wy })
            .then(resp => { if (resp && resp.player) this.applyMovementState(resp); })
            .catch(() => this.addLegLocal(wx, wy));
    }

    // Offline-Fallback: Leg lokal anhaengen (Dauer/ETA grob lokal gerechnet).
    private addLegLocal(wx: number, wy: number) {
        const last = this.legs.length ? this.legs[this.legs.length - 1] : null;
        const from = last ? { wx: last.wx, wy: last.wy } : { wx: this.playerWX, wy: this.playerWY };
        const dx = wx - from.wx, dy = wy - from.wy;
        const dur = Math.sqrt(dx * dx + dy * dy) / MOVE_SPEED_CELLS;
        const prevEta = last ? last.eta : this.serverNow();
        this.legs.push({ id: this.localTaskId--, wx, wy, dur, eta: prevEta + dur });
        this.redrawPath(); this.buildTaskList();
    }

    // Einen Wegpunkt loeschen (X in der Task-Liste). Server re-stitcht die Kette
    // und setzt bei Loeschen des AKTIVEN Legs Maxerl auf den Anker zurueck.
    private deleteTask(id: number) {
        const guid = sys.localStorage.getItem(GUID_KEY);
        if (!guid || id < 0) { // offline / lokaler Task
            this.legs = this.legs.filter(l => l.id !== id);
            this.redrawPath(); this.buildTaskList();
            return;
        }
        this.apiPost('/deletetask.php', { guid, task_id: id })
            .then(resp => { if (resp && resp.player) this.applyMovementState(resp); })
            .catch(() => {});
    }

    // --- HTTP-Helfer (nutzt das globale fetch der Web-Plattform) ---
    private async apiGet(path: string): Promise<any | null> {
        const res = await fetch(API_BASE + path);
        if (res.status === 404) return null;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
    }

    private async apiPost(path: string, body: any): Promise<any> {
        const res = await fetch(API_BASE + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
    }

    // === Fremde Spieler/Haeuser ==============================================

    // Sichtbares Rechteck in Weltzellen (aus den vier Bildschirmecken).
    private visibleWorldRect(): { minx: number, miny: number, maxx: number, maxy: number } {
        const vs = view.getVisibleSize();
        const corners = [[0, 0], [vs.width, 0], [0, vs.height], [vs.width, vs.height]];
        let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
        for (const c of corners) {
            const p = this.mapRootUT.convertToNodeSpaceAR(new Vec3(c[0], c[1], 0));
            if (p.x < xMin) xMin = p.x; if (p.x > xMax) xMax = p.x;
            if (p.y < yMin) yMin = p.y; if (p.y > yMax) yMax = p.y;
        }
        const tl = this.pixelToWorld(xMin, yMax); // links-oben: min x, max y
        const br = this.pixelToWorld(xMax, yMin); // rechts-unten: max x, min y
        return { minx: tl.wx, miny: tl.wy, maxx: br.wx, maxy: br.wy };
    }

    // Fremde Haeuser/Spieler im sichtbaren Bereich vom Backend holen + zeichnen.
    private async drawForeignObjects() {
        if (this.foreignPending) return; // keine ueberlappenden Abfragen
        this.foreignPending = true;
        try {
            const guid = sys.localStorage.getItem(GUID_KEY) || '';
            const r = this.visibleWorldRect();
            const data = await this.apiGet(
                `/viewport.php?minx=${r.minx}&miny=${r.miny}&maxx=${r.maxx}&maxy=${r.maxy}`
                + `&exclude=${encodeURIComponent(guid)}`);
            this.renderForeign(data);
        } catch {
            // offline/Fehler -> fremde Objekte einfach nicht aktualisieren
        } finally {
            this.foreignPending = false;
        }
    }

    private renderForeign(data: any) {
        const g = this.foreignGfx;
        g.clear();
        if (!data) return;
        const s = this.hexRadius;
        const outline = new Color(20, 20, 20);
        // Fremde Haeuser = Quadrat in Fraktionsfarbe.
        for (const h of (data.houses || [])) {
            const p = this.worldToPixel(h.pos_x, h.pos_y);
            g.rect(p.x - s * 0.5, p.y - s * 0.5, s, s);
            g.fillColor = new Color(h.color.r, h.color.g, h.color.b, 255);
            g.fill();
            g.strokeColor = outline; g.lineWidth = 2; g.stroke();
        }
        // Fremde Spieler = kleiner Kreis in Fraktionsfarbe.
        for (const pl of (data.players || [])) {
            const p = this.worldToPixel(pl.pos_x, pl.pos_y);
            g.circle(p.x, p.y, s * 0.35);
            g.fillColor = new Color(pl.color.r, pl.color.g, pl.color.b, 255);
            g.fill();
            g.strokeColor = outline; g.lineWidth = 1.5; g.stroke();
        }
    }

    // === Aufbau ==============================================================

    private buildScene() {
        this.mapRoot = new Node('mapRoot');
        this.mapRoot.setParent(this.node);
        this.mapRoot.setPosition(0, 0, 0);
        this.mapRootUT = this.mapRoot.addComponent(UITransform);
        this.mapRootUT.setAnchorPoint(0.5, 0.5);
        this.mapRootUT.setContentSize(0, 0); // 0 -> Picking passt exakt

        // Reihenfolge der Kinder = Zeichenreihenfolge (spaeter = oben).
        // Hex-Tiles = Background, direkt in mapRoot. (Graphics-Fallback)
        ['grass', 'desert', 'water', 'stone'].forEach(type => {
            this.tileGraphics[type] = this.newGfx('tiles_' + type, this.mapRoot);
        });

        // Sprite-Tile-Layer (PNG) darueber. Pro Typ ein Parent-Node, damit alle
        // gleichartigen Tiles in EINEM Draw-Call gebatcht werden.
        this.tileLayer = new Node('tileLayer');
        this.tileLayer.setParent(this.mapRoot);
        this.tileLayer.setPosition(0, 0, 0);
        ['grass', 'desert', 'water', 'stone'].forEach(type => {
            const tn = new Node('tiles_' + type);
            tn.setParent(this.tileLayer);
            tn.setPosition(0, 0, 0);
            this.tileTypeNodes[type] = tn;
            this.tilePools[type] = [];
            this.tilePoolUsed[type] = 0;
        });

        // Object-Layer: eigener Container in mapRoot, ueber den Tiles. Hier
        // leben alle Objekte (Weltkoordinaten). Gleicher Node-Baum -> immer
        // deckungsgleich mit dem Hex-Layer beim Pannen/Zoomen.
        this.objectLayer = new Node('objectLayer');
        this.objectLayer.setParent(this.mapRoot);
        this.objectLayer.setPosition(0, 0, 0);
        this.markerGfx  = this.newGfx('markers', this.objectLayer);
        this.foreignGfx = this.newGfx('foreign', this.objectLayer);
        this.castleGfx  = this.newGfx('castle', this.objectLayer);
        this.pathGfx    = this.newGfx('path', this.objectLayer);
        this.maxerlGfx  = this.newGfx('maxerl', this.objectLayer);

        // Burg/Maxerl werden erst nach dem Laden des Spielers platziert
        // (initPlayer -> finishInit). Bis dahin nur "Lade ..."-Status.

        // UI (bildschirmfest)
        const vs = view.getVisibleSize();
        this.statusLabel = this.newLabel(
            'Lade Spieler ...',
            0, vs.height / 2 - 30, 18, new Color(30, 30, 30));
        this.homeBtn = this.makeButton('Home', -95, -vs.height / 2 + 50,
            new Color(70, 90, 130), () => this.onHomePressed());
        const sb = this.makeButton('Suchen', 95, -vs.height / 2 + 50,
            new Color(60, 120, 60), () => this.onSearchPressed());
        this.searchBtn = sb.node;
        this.searchBtnLabel = sb.label;
        this.searchBtn.active = false;

        // Reise-Taskliste: Container in der rechten unteren Ecke. Eintraege
        // werden relativ dazu nach links/oben gestapelt (siehe buildTaskList).
        this.taskListNode = new Node('taskList');
        this.taskListNode.setParent(this.node);
        this.taskListNode.setPosition(vs.width / 2 - 12, -vs.height / 2 + 12, 0);
    }

    private newGfx(name: string, parent: Node): Graphics {
        const n = new Node(name);
        n.setParent(parent);
        n.setPosition(0, 0, 0);
        return n.addComponent(Graphics);
    }

    private newLabel(text: string, x: number, y: number, size: number, col: Color): Label {
        const n = new Node('label');
        n.setParent(this.node);
        n.setPosition(x, y, 0);
        const lbl = n.addComponent(Label);
        lbl.string = text;
        lbl.fontSize = size;
        lbl.lineHeight = size + 4;
        lbl.horizontalAlign = Label.HorizontalAlign.CENTER;
        lbl.color = col;
        return lbl;
    }

    private makeButton(text: string, x: number, y: number, bg: Color, onClick: () => void): { node: Node, label: Label } {
        const n = new Node('button_' + text);
        n.setParent(this.node);
        n.setPosition(x, y, 0);
        const ut = n.addComponent(UITransform);
        ut.setContentSize(160, 48);
        ut.setAnchorPoint(0.5, 0.5);

        const g = n.addComponent(Graphics);
        g.roundRect(-80, -24, 160, 48, 8);
        g.fillColor = bg;
        g.fill();
        g.strokeColor = new Color(20, 20, 20);
        g.lineWidth = 2;
        g.stroke();

        const lblNode = new Node('text');
        lblNode.setParent(n);
        lblNode.setPosition(0, 0, 0);
        const lbl = lblNode.addComponent(Label);
        lbl.string = text;
        lbl.fontSize = 22;
        lbl.color = new Color(255, 255, 255);

        n.on(Node.EventType.TOUCH_END, (e: EventTouch) => {
            e.propagationStopped = true; // nicht zusaetzlich ein Feld treffen
            onClick();
        }, this);
        return { node: n, label: lbl };
    }

    // === Gelaende (prozedural) ===============================================

    // Stabiler Pseudo-Zufall 0..1 aus zwei Ganzzahlen.
    private hash01(x: number, y: number): number {
        let n = (x * 374761393 + y * 668265263) | 0;
        n = (n ^ (n >>> 13)) * 1274126177 | 0;
        n = (n ^ (n >>> 16)) >>> 0;
        return n / 4294967295;
    }

    private terrainAt(col: number, row: number): string {
        if (col === this.homeCol && row === this.homeRow) return 'grass'; // Burg auf Land
        // grobe "Biome" in 3x3-Bloecken -> zusammenhaengende Berge/Seen
        const big = this.hash01(Math.floor(col / 3), Math.floor(row / 3));
        if (big < 0.10) return 'stone';
        if (big > 0.88) return 'water';
        const small = this.hash01(col, row);
        return small < 0.75 ? 'grass' : 'desert';
    }

    private makeTile(col: number, row: number): Tile {
        const cx = this.offX + this.hexW * (col + 0.5 * (row & 1));
        const cy = this.offY - this.hexH * row;
        return { col, row, cx, cy, type: this.terrainAt(col, row), index: row * this.mapCols + col };
    }

    // === Weltkoordinaten <-> Karten-Pixel ====================================

    // Mittelpunkt einer Weltzelle in Karten-Pixeln (lokal in mapRoot).
    private worldToPixel(wx: number, wy: number): { x: number, y: number } {
        return { x: this.worldLeft + (wx + 0.5) * CELL, y: this.worldTop - (wy + 0.5) * CELL };
    }

    // Karten-Pixel -> umschliessende Weltzelle (auf gueltigen Bereich geklemmt).
    private pixelToWorld(px: number, py: number): { wx: number, wy: number } {
        return {
            wx: clamp(Math.floor((px - this.worldLeft) / CELL), 0, this.worldCols - 1),
            wy: clamp(Math.floor((this.worldTop - py) / CELL), 0, this.worldRows - 1),
        };
    }

    private hexPath(g: Graphics, cx: number, cy: number, r: number) {
        for (let i = 0; i < 6; i++) {
            const a = Math.PI / 180 * (60 * i + 90); // Pointy-Top
            const x = cx + r * Math.cos(a);
            const y = cy + r * Math.sin(a);
            if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.close();
    }

    // === Viewport-Culling ====================================================

    // Sichtbaren Feldbereich aus den vier Bildschirmecken berechnen.
    private computeVisibleRange(): Range {
        const vs = view.getVisibleSize();
        const corners = [[0, 0], [vs.width, 0], [0, vs.height], [vs.width, vs.height]];
        let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
        for (const c of corners) {
            const p = this.mapRootUT.convertToNodeSpaceAR(new Vec3(c[0], c[1], 0));
            if (p.x < xMin) xMin = p.x; if (p.x > xMax) xMax = p.x;
            if (p.y < yMin) yMin = p.y; if (p.y > yMax) yMax = p.y;
        }
        const M = 2; // Rand in Feldern, gegen Pop-in
        let minRow = clamp(Math.floor((this.offY - yMax) / this.hexH) - M, 0, this.mapRows - 1);
        let maxRow = clamp(Math.ceil((this.offY - yMin) / this.hexH) + M, 0, this.mapRows - 1);
        let minCol = clamp(Math.floor((xMin - this.offX) / this.hexW) - M, 0, this.mapCols - 1);
        let maxCol = clamp(Math.ceil((xMax - this.offX) / this.hexW) + M, 0, this.mapCols - 1);

        // Sicherheits-Deckel: waere der Bereich groesser als MAX_VISIBLE_TILES,
        // um die Mitte herum beschneiden (statt Vertex-Ueberlauf -> Absturz).
        // Greift bei erlaubtem Zoom (>=0.75) im Normalfall nie.
        const spanCols = maxCol - minCol + 1;
        const spanRows = maxRow - minRow + 1;
        if (spanCols * spanRows > MAX_VISIBLE_TILES) {
            const f = Math.sqrt(MAX_VISIBLE_TILES / (spanCols * spanRows));
            const halfC = Math.floor(spanCols * f / 2);
            const halfR = Math.floor(spanRows * f / 2);
            const cCol = (minCol + maxCol) >> 1;
            const cRow = (minRow + maxRow) >> 1;
            minCol = clamp(cCol - halfC, 0, this.mapCols - 1);
            maxCol = clamp(cCol + halfC, 0, this.mapCols - 1);
            minRow = clamp(cRow - halfR, 0, this.mapRows - 1);
            maxRow = clamp(cRow + halfR, 0, this.mapRows - 1);
        }
        return { minCol, maxCol, minRow, maxRow };
    }

    private sameRange(a: Range, b: Range): boolean {
        return a.minCol === b.minCol && a.maxCol === b.maxCol
            && a.minRow === b.minRow && a.maxRow === b.maxRow;
    }

    // Neu zeichnen, aber nur wenn sich der sichtbare Bereich geaendert hat.
    private refresh(force = false) {
        const r = this.computeVisibleRange();
        if (!force && this.sameRange(r, this.lastRange)) return;
        this.lastRange = r;
        this.redrawTerrain(r);
        this.redrawMarkers(r);
        this.drawForeignObjects(); // bei Bereichswechsel fremde Objekte aktualisieren
    }

    // Dispatcher: Sprites sobald geladen, sonst Graphics-Fallback.
    private redrawTerrain(r: Range) {
        if (this.tilesReady) this.redrawTerrainSprites(r);
        else this.redrawTerrainGraphics(r);
    }

    // PNG-Variante: pro sichtbarem Feld ein gepooltes Sprite positionieren.
    private redrawTerrainSprites(r: Range) {
        for (const t in this.tilePools) this.tilePoolUsed[t] = 0; // Zaehler reset
        for (let row = r.minRow; row <= r.maxRow; row++) {
            const offset = 0.5 * (row & 1);
            for (let col = r.minCol; col <= r.maxCol; col++) {
                const cx = this.offX + this.hexW * (col + offset);
                const cy = this.offY - this.hexH * row;
                this.acquireTile(this.terrainAt(col, row)).node.setPosition(cx, cy, 0);
            }
        }
        // Ueberzaehlige Sprites je Typ deaktivieren (bleiben im Pool).
        for (const t in this.tilePools) {
            const pool = this.tilePools[t];
            for (let i = this.tilePoolUsed[t]; i < pool.length; i++) pool[i].node.active = false;
        }
    }

    // Naechstes freies Sprite des Typs holen (oder neu erzeugen).
    private acquireTile(type: string): Sprite {
        const pool = this.tilePools[type];
        const used = this.tilePoolUsed[type];
        let s: Sprite;
        if (used < pool.length) s = pool[used];
        else { s = this.createTileSprite(type); pool.push(s); }
        this.tilePoolUsed[type] = used + 1;
        s.node.active = true;
        return s;
    }

    private createTileSprite(type: string): Sprite {
        const n = new Node('t');
        n.setParent(this.tileTypeNodes[type]);
        const ut = n.addComponent(UITransform);
        ut.setContentSize(this.hexW, 2 * this.hexRadius); // Hex-Bounding-Box
        ut.setAnchorPoint(0.5, 0.5);
        const sp = n.addComponent(Sprite);
        sp.sizeMode = Sprite.SizeMode.CUSTOM; // contentSize bestimmt die Groesse
        sp.trim = false;
        sp.spriteFrame = this.tileFrames[type];
        return sp;
    }

    // Graphics-Fallback (wie bisher): flach gefuellte Hexe.
    private redrawTerrainGraphics(r: Range) {
        const rad = this.hexRadius * TILE_FILL; // mit Fuge; identische Groesse fuer alle Felder
        Object.keys(this.tileGraphics).forEach(t => this.tileGraphics[t].clear());
        for (let row = r.minRow; row <= r.maxRow; row++) {
            // EXAKT dieselbe Formel wie makeTile/Burg/pickTile -> alles deckungsgleich.
            const offset = 0.5 * (row & 1);
            for (let col = r.minCol; col <= r.maxCol; col++) {
                const cx = this.offX + this.hexW * (col + offset);
                const cy = this.offY - this.hexH * row;
                this.hexPath(this.tileGraphics[this.terrainAt(col, row)], cx, cy, rad);
            }
        }
        // Nur fuellen (kein stroke) -> viel weniger Vertices, kein Ueberlauf.
        Object.keys(this.tileGraphics).forEach(type => {
            const g = this.tileGraphics[type];
            g.fillColor = this.typeColors[type];
            g.fill();
        });
    }

    // Die 4 PNG-Tiles laden. Bis sie da sind, rendert der Graphics-Fallback.
    private loadTileFrames() {
        const types = ['grass', 'desert', 'water', 'stone'];
        let done = 0;
        types.forEach(t => {
            resources.load('tiles/' + t + '/spriteFrame', SpriteFrame, (err, frame) => {
                if (!err && frame) this.tileFrames[t] = frame as SpriteFrame;
                if (++done === types.length) {
                    this.tilesReady = types.every(tt => !!this.tileFrames[tt]);
                    if (this.tilesReady) {
                        // Fallback-Graphics leeren und auf Sprites umschalten.
                        Object.keys(this.tileGraphics).forEach(tt => this.tileGraphics[tt].clear());
                        this.refresh(true);
                    } else {
                        console.warn('[HexGame] Tile-PNGs nicht geladen - nutze Graphics-Fallback.');
                    }
                }
            });
        });
    }

    private redrawMarkers(r: Range) {
        const g = this.markerGfx;
        g.clear();
        const outline = new Color(20, 20, 20);
        for (const key in this.tileResult) {
            const loot = this.tileResult[key];
            if (!loot.color) continue;
            const index = +key;
            const col = index % this.mapCols;
            const row = Math.floor(index / this.mapCols);
            if (col < r.minCol || col > r.maxCol || row < r.minRow || row > r.maxRow) continue;
            const cx = this.offX + this.hexW * (col + 0.5 * (row & 1));
            const cy = this.offY - this.hexH * row;
            g.circle(cx, cy, this.hexRadius * 0.4);
            g.fillColor = loot.color;
            g.fill();
            g.strokeColor = outline;
            g.lineWidth = 1.5;
            g.stroke();
        }
    }

    // === Eingabe =============================================================

    private registerInput() {
        this.node.on(Node.EventType.TOUCH_START, this.onTouchStart, this);
        this.node.on(Node.EventType.TOUCH_MOVE, this.onTouchMove, this);
        this.node.on(Node.EventType.TOUCH_END, this.onTouchEnd, this);
        this.node.on(Node.EventType.TOUCH_CANCEL, this.onTouchEnd, this);
        this.node.on(Node.EventType.MOUSE_WHEEL, this.onWheel, this);
    }

    private onTouchStart(_e: EventTouch) { this.dragMoved = 0; }

    private onTouchMove(e: EventTouch) {
        const d = e.getDelta();
        this.dragMoved += Math.abs(d.x) + Math.abs(d.y);
        const p = this.mapRoot.position;
        this.mapRoot.setPosition(p.x + d.x, p.y + d.y, 0);
        this.refresh();
    }

    private onTouchEnd(e: EventTouch) {
        if (this.dragMoved > 12) return; // war ein Ziehen
        const ui = e.getUILocation();
        const local = this.mapRootUT.convertToNodeSpaceAR(new Vec3(ui.x, ui.y, 0));
        const tile = this.pickTile(local.x, local.y);
        if (tile) this.onTileClicked(tile);
    }

    private onWheel(e: EventMouse) {
        if (this.handleTaskScroll(e)) return; // ueber der Liste -> scrollen statt zoomen
        const oldZoom = this.zoom;
        const factor = e.getScrollY() > 0 ? 1.1 : 1 / 1.1;
        this.zoom = clamp(this.zoom * factor, this.minZoom, this.maxZoom);
        if (this.zoom === oldZoom) return; // schon am Limit -> nichts tun

        // Um den BILDSCHIRM-MITTELPUNKT zoomen (nicht um den Karten-Ursprung),
        // damit Burg/Maxerl/Minen exakt dort bleiben, wo sie sind. Der Punkt im
        // Bildzentrum liegt bei mapRoot-Local = -position/zoom; den halten wir
        // fest, indem wir die Position mit (neuerZoom / alterZoom) mitskalieren.
        const ratio = this.zoom / oldZoom;
        const p = this.mapRoot.position;
        this.mapRoot.setPosition(p.x * ratio, p.y * ratio, 0);
        this.mapRoot.setScale(this.zoom, this.zoom, 1);
        this.refresh();
    }

    // Klickpunkt -> Feld (per Formel: nur ~9 Kandidaten pruefen).
    private pickTile(px: number, py: number): Tile | null {
        const approxRow = Math.round((this.offY - py) / this.hexH);
        let best: Tile | null = null;
        let bestD = this.hexRadius * this.hexRadius;
        for (let dr = -1; dr <= 1; dr++) {
            const row = approxRow + dr;
            if (row < 0 || row >= this.mapRows) continue;
            const approxCol = Math.round((px - this.offX) / this.hexW - 0.5 * (row & 1));
            for (let dc = -1; dc <= 1; dc++) {
                const col = approxCol + dc;
                if (col < 0 || col >= this.mapCols) continue;
                const cx = this.offX + this.hexW * (col + 0.5 * (row & 1));
                const cy = this.offY - this.hexH * row;
                const d = (cx - px) * (cx - px) + (cy - py) * (cy - py);
                if (d < bestD) { bestD = d; best = this.makeTile(col, row); }
            }
        }
        return best;
    }

    // === Spiel-Logik =========================================================

    private isHome(t: Tile): boolean { return t.col === this.homeCol && t.row === this.homeRow; }

    private onTileClicked(tile: Tile) {
        if (this.searching) return;
        if (!this.walkable[tile.type]) {
            this.setStatus('Dieses Feld ist nicht begehbar (Wasser/Berg).');
            return;
        }
        // Klick haengt einen Wegpunkt an (Start = letzter Wegpunkt bzw. Standort).
        const w = this.pixelToWorld(tile.cx, tile.cy);
        this.addTask(w.wx, w.wy);
        this.setStatus('Reise zu (' + w.wx + ',' + w.wy + ') eingereiht ...');
    }

    private onHomePressed() {
        this.searching = false;            // laufende Suche abbrechen
        this.searchBtn.active = false;
        this.addTask(this.homeWX, this.homeWY); // Wegpunkt zur Burg anhaengen
        this.setStatus('Reise zur Burg eingereiht ...');
    }

    // Pro Frame: Maxerl entlang des aktiven Legs bewegen (zeitbasiert auf eta).
    private updateQueue(dt: number) {
        const leg = this.legs[0];
        const target = this.worldToPixel(leg.wx, leg.wy);
        const remaining = leg.eta - this.serverNow();
        if (remaining <= dt) { // Leg fertig (oder schon vorbei)
            this.maxerlX = target.x; this.maxerlY = target.y;
            this.playerWX = leg.wx; this.playerWY = leg.wy;
            this.legs.shift();
            this.updateMaxerlNode();
            this.redrawPath();
            this.buildTaskList();
            if (this.legs.length === 0) { this.pathGfx.clear(); this.onReachedFinal(); }
        } else {
            const frac = dt / remaining; // konvergiert genau zur eta
            this.maxerlX += (target.x - this.maxerlX) * frac;
            this.maxerlY += (target.y - this.maxerlY) * frac;
            this.updateMaxerlNode();
            this.redrawPath();
        }
    }

    // Endziel erreicht (Queue leer) -> ggf. Such-Button anbieten.
    private onReachedFinal() {
        const tile = this.pickTile(this.maxerlX, this.maxerlY);
        if (tile) { this.arrivedTile = tile; this.onArrived(tile); }
    }

    private onArrived(tile: Tile) {
        if (this.isHome(tile)) {
            this.setStatus('Bei deiner Burg angekommen.');
            return;
        }
        const known = this.tileResult[tile.index];
        if (known) {
            this.setStatus('Hier wurde bereits gesucht: ' + known.name);
            return;
        }
        this.searchBtn.active = true;
        this.searchBtnLabel.string = 'Suchen';
        this.setStatus('Angekommen. Druecke "Suchen", um das Feld zu erkunden.');
    }

    private onSearchPressed() {
        if (this.searching || !this.arrivedTile) return;
        if (this.isHome(this.arrivedTile)) return;
        if (this.tileResult[this.arrivedTile.index]) return;
        this.searching = true;
        this.searchRemaining = 20 + Math.random() * 10; // 20-30 s
        this.setStatus('Suche laeuft ...');
    }

    private updateSearch(dt: number) {
        this.searchRemaining -= dt;
        if (this.searchRemaining > 0) {
            this.searchBtnLabel.string = 'Suche ... ' + Math.ceil(this.searchRemaining) + 's';
            return;
        }
        this.searching = false;
        const loot = this.rollLoot();
        this.tileResult[this.arrivedTile!.index] = loot;
        this.searchBtn.active = false;
        if (loot.color) {
            this.refresh(true); // Marker neu zeichnen
            this.setStatus('Gefunden: ' + loot.name + '!');
        } else {
            this.setStatus('Kein Fund auf diesem Feld.');
        }
    }

    private rollLoot(): Loot {
        const total = this.lootTable.reduce((a, b) => a + b.weight, 0);
        let r = Math.random() * total;
        for (const entry of this.lootTable) {
            r -= entry.weight;
            if (r <= 0) return entry;
        }
        return this.lootTable[0];
    }

    // === Zeichnen: Maxerl, Pfad, Burg ========================================

    private drawMaxerl() {
        const g = this.maxerlGfx;
        g.clear();
        g.rect(-4, -10, 8, 20); // 8 x 20 px
        g.fillColor = this.playerColor;
        g.fill();
        g.strokeColor = new Color(90, 20, 20);
        g.lineWidth = 1;
        g.stroke();
    }

    private updateMaxerlNode() {
        this.maxerlGfx.node.setPosition(this.maxerlX, this.maxerlY, 0);
    }

    private drawCastle() {
        const g = this.castleGfx;
        g.clear();
        const s = this.hexRadius;
        const p = this.worldToPixel(this.homeWX, this.homeWY); // Burg-Weltzelle
        // Burg = grosses Quadrat in Spielerfarbe mit dunklem Rand.
        g.rect(p.x - s * 0.55, p.y - s * 0.55, s * 1.1, s * 1.1);
        g.fillColor = new Color(
            Math.floor(this.playerColor.r * 0.8),
            Math.floor(this.playerColor.g * 0.8),
            Math.floor(this.playerColor.b * 0.8));
        g.fill();
        g.strokeColor = new Color(20, 20, 20);
        g.lineWidth = 2;
        g.stroke();
    }

    // Reise-Linie: gestrichelte Polyline Maxerl -> leg0 -> leg1 -> ... (durch-
    // gehend, kein Abzweig). Strich-Anzahl global begrenzt (Vertex-Schutz).
    private redrawPath() {
        const g = this.pathGfx;
        g.clear();
        if (this.legs.length === 0) return;
        const pts: { x: number, y: number }[] = [{ x: this.maxerlX, y: this.maxerlY }];
        for (const leg of this.legs) pts.push(this.worldToPixel(leg.wx, leg.wy));

        let total = 0;
        for (let i = 1; i < pts.length; i++) {
            const dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y;
            total += Math.sqrt(dx * dx + dy * dy);
        }
        if (total < 1) return;

        const MAX_DASHES = 256;
        let step = 14, dlen = 8;
        if (total / step > MAX_DASHES) { step = total / MAX_DASHES; dlen = step * 0.6; }
        g.strokeColor = new Color(40, 40, 40);
        g.lineWidth = 2;
        for (let d = 0; d < total; d += step) {
            const a = this.pointAtDistance(pts, d);
            const b = this.pointAtDistance(pts, Math.min(d + dlen, total));
            g.moveTo(a.x, a.y); g.lineTo(b.x, b.y);
        }
        g.stroke();
    }

    // Punkt in Distanz d entlang der Polyline.
    private pointAtDistance(pts: { x: number, y: number }[], d: number): { x: number, y: number } {
        let acc = 0;
        for (let i = 1; i < pts.length; i++) {
            const dx = pts[i].x - pts[i - 1].x, dy = pts[i].y - pts[i - 1].y;
            const segLen = Math.sqrt(dx * dx + dy * dy);
            if (acc + segLen >= d) {
                const t = segLen > 0 ? (d - acc) / segLen : 0;
                return { x: pts[i - 1].x + dx * t, y: pts[i - 1].y + dy * t };
            }
            acc += segLen;
        }
        return pts[pts.length - 1];
    }

    // === Task-Liste (rechts unten) ===========================================

    // Die Reise-Liste neu aufbauen: EIN halbtransparentes Panel, darauf eine
    // Mono-Liste der Wegpunkte (Fenster von VISIBLE_TASKS, Rest per Mausrad).
    private buildTaskList() {
        this.taskListNode.removeAllChildren();
        const total = this.legs.length;
        if (total === 0) return;

        const W = 236, EH = 38, FS = 11, pad = 6;
        const visible = Math.min(total, VISIBLE_TASKS);
        const maxOff = Math.max(0, total - VISIBLE_TASKS);
        this.taskScrollOffset = clamp(this.taskScrollOffset, 0, maxOff);
        const off = this.taskScrollOffset;
        const panelH = visible * EH;

        // EIN Panel-Hintergrund hinter allem (halbtransparent) + Trennlinien.
        const bgNode = new Node('panelBg');
        bgNode.setParent(this.taskListNode);
        bgNode.setPosition(0, 0, 0);
        const bg = bgNode.addComponent(Graphics);
        bg.roundRect(-W - pad, -pad, W + 2 * pad, panelH + 2 * pad, 8);
        bg.fillColor = new Color(18, 20, 28, 188);
        bg.fill();
        bg.strokeColor = new Color(150, 155, 170, 200);
        bg.lineWidth = 1;
        bg.stroke();
        bg.strokeColor = new Color(120, 125, 140, 80);
        bg.lineWidth = 1;
        for (let k = 1; k < visible; k++) { bg.moveTo(-W, k * EH); bg.lineTo(0, k * EH); }
        bg.stroke();

        // Eintraege (Fenster legs[off .. off+visible]).
        for (let j = 0; j < visible; j++) {
            const leg = this.legs[off + j];
            const yc = j * EH + EH / 2;
            const lbl = this.addChildLabel(this.taskListNode,
                'Reise nach (' + leg.wx + ',' + leg.wy + ')  (' + this.fmtDur(leg.dur) + ')\n'
                + 'Ankunft ' + this.fmtClock(leg.eta) + ' Uhr',
                -W + 8, yc, FS, new Color(232, 232, 238));
            lbl.horizontalAlign = Label.HorizontalAlign.LEFT;
            lbl.verticalAlign = Label.VerticalAlign.CENTER;
            lbl.lineHeight = FS + 3;
            lbl.node.getComponent(UITransform)!.setAnchorPoint(0, 0.5);

            const id = leg.id;
            const x = new Node('x');
            x.setParent(this.taskListNode);
            x.setPosition(-16, yc, 0);
            x.addComponent(UITransform).setContentSize(24, 24);
            const xg = x.addComponent(Graphics);
            xg.roundRect(-11, -11, 22, 22, 5);
            xg.fillColor = new Color(150, 40, 40, 235);
            xg.fill();
            xg.strokeColor = new Color(255, 255, 255);
            xg.lineWidth = 2;
            xg.moveTo(-5, -5); xg.lineTo(5, 5); xg.moveTo(-5, 5); xg.lineTo(5, -5); xg.stroke();
            x.on(Node.EventType.TOUCH_END, (e: EventTouch) => {
                e.propagationStopped = true;
                this.deleteTask(id);
            }, this);
        }

        // Scroll-Hinweis, wenn mehr Wegpunkte als sichtbar.
        if (total > VISIBLE_TASKS) {
            const info = this.addChildLabel(this.taskListNode,
                'Wegpunkte ' + (off + 1) + '-' + (off + visible) + ' / ' + total + '  (Mausrad)',
                -W / 2, panelH + pad + 9, 10, new Color(205, 205, 215));
            info.horizontalAlign = Label.HorizontalAlign.CENTER;
        }
    }

    // Mausrad ueber dem Task-Panel -> Liste scrollen (statt Karte zoomen).
    private handleTaskScroll(e: EventMouse): boolean {
        if (this.legs.length <= VISIBLE_TASKS) return false;
        const vs = view.getVisibleSize();
        const ui = e.getUILocation();
        const lx = ui.x - vs.width / 2;   // in this.node-lokale Koordinaten
        const ly = ui.y - vs.height / 2;
        const px = this.taskListNode.position.x, py = this.taskListNode.position.y;
        const W = 236, EH = 38, pad = 6;
        const visible = Math.min(this.legs.length, VISIBLE_TASKS);
        if (lx < px - W - pad || lx > px + pad || ly < py - pad || ly > py + visible * EH + pad) return false;
        const dir = e.getScrollY() > 0 ? -1 : 1;
        this.taskScrollOffset = clamp(this.taskScrollOffset + dir, 0, Math.max(0, this.legs.length - VISIBLE_TASKS));
        this.buildTaskList();
        return true;
    }

    // Label als Kind anlegen (Hilfsfunktion fuer Task-Eintraege).
    private addChildLabel(parent: Node, text: string, x: number, y: number, size: number, col: Color): Label {
        const n = new Node('lbl');
        n.setParent(parent);
        n.setPosition(x, y, 0);
        const lbl = n.addComponent(Label);
        lbl.string = text;
        lbl.fontSize = size;
        lbl.lineHeight = size + 4;
        lbl.color = col;
        return lbl;
    }

    // Dauer (s) -> "MM:SS" oder "HH:MM:SS".
    private fmtDur(sec: number): string {
        sec = Math.max(0, Math.round(sec));
        const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
        const p = (v: number) => (v < 10 ? '0' + v : '' + v);
        return (h > 0 ? p(h) + ':' : '') + p(m) + ':' + p(s);
    }

    // Server-Unixzeit -> lokale Uhrzeit "HH:MM:SS".
    private fmtClock(unix: number): string {
        const d = new Date(unix * 1000);
        const p = (v: number) => (v < 10 ? '0' + v : '' + v);
        return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }

    private setStatus(text: string) { this.statusLabel.string = text; }
}
