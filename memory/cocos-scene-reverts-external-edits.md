---
name: cocos-scene-reverts-external-edits
description: Cocos editor re-serializes .scene files and overrides external edits to @property values
metadata:
  type: project
---

Der Cocos-Editor besitzt die `.scene`-Datei und re-serialisiert sie. Externe Edits an serialisierten `@property`-Werten (z.B. `minZoom`/`maxZoom` der HexGame-Komponente in `assets/Game.scene`) werden vom laufenden Editor wieder auf die alten Werte zurückgesetzt.

**Why:** Beim ersten Anlauf wurde der Zoom-Limit nur in der Scene geändert (0.05→0.75); der Editor revertete das → extremes Rauszoomen kam zurück → Graphics-Vertex-Überlauf (`RangeError: Invalid typed array length`) → Absturz.

**How to apply:** Sicherheitskritische Werte (Zoom-Grenzen, Limits) im Code in `onLoad` erzwingen (`clamp` auf Design-Fenster), nicht auf Scene/Inspector-Werte verlassen. Scene-Edit zusätzlich machen ist nur Kosmetik fürs Inspector-Display. Siehe `MAX_VISIBLE_TILES`/`MIN_ZOOM_FLOOR`/`MAX_ZOOM_CEIL` in [[hexgame-architecture]].
