<?php
// api/world.php — GET -> { houses: [ { player_guid, pos_x, pos_y, color } ] }
// Alle Haeuser samt Fraktionsfarbe des Besitzers, fuer die Minimap.
require __DIR__ . '/../db.php';

try {
    $rows = db()->query(
        'SELECT h.player_guid, h.pos_x, h.pos_y, p.color_r, p.color_g, p.color_b
         FROM houses h JOIN players p ON p.guid = h.player_guid'
    )->fetchAll();

    $houses = array_map(fn($r) => [
        'player_guid' => $r['player_guid'],
        'pos_x'       => (int)$r['pos_x'],
        'pos_y'       => (int)$r['pos_y'],
        'color'       => ['r' => (int)$r['color_r'], 'g' => (int)$r['color_g'], 'b' => (int)$r['color_b']],
    ], $rows);

    send_json(['houses' => $houses]);
} catch (Throwable $e) {
    send_json(['error' => $e->getMessage()], 500);
}
