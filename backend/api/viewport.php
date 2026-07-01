<?php
// api/viewport.php — GET ?minx&miny&maxx&maxy[&exclude=guid]
// Haeuser: rechteck-gefiltert (Index). Spieler: alle ausser self, Live-Position
// aus der Task-Queue interpoliert (read-only, kein Schreiben).
require __DIR__ . '/../db.php';

try {
    $pdo     = db();
    $minx    = (int)($_GET['minx'] ?? 0);
    $miny    = (int)($_GET['miny'] ?? 0);
    $maxx    = (int)($_GET['maxx'] ?? 0);
    $maxy    = (int)($_GET['maxy'] ?? 0);
    $exclude = $_GET['exclude'] ?? '';

    $hstmt = $pdo->prepare(
        'SELECT h.player_guid, h.pos_x, h.pos_y, p.color_r, p.color_g, p.color_b
         FROM houses h JOIN players p ON p.guid = h.player_guid
         WHERE h.pos_x BETWEEN :minx AND :maxx AND h.pos_y BETWEEN :miny AND :maxy
           AND h.player_guid <> :exclude'
    );
    $hstmt->execute([':minx'=>$minx, ':maxx'=>$maxx, ':miny'=>$miny, ':maxy'=>$maxy, ':exclude'=>$exclude]);
    $houses = array_map(fn($r) => [
        'player_guid' => $r['player_guid'],
        'pos_x' => (int)$r['pos_x'], 'pos_y' => (int)$r['pos_y'],
        'color' => ['r'=>(int)$r['color_r'], 'g'=>(int)$r['color_g'], 'b'=>(int)$r['color_b']],
    ], $hstmt->fetchAll());

    $now   = server_now($pdo);
    $prows = $pdo->prepare('SELECT * FROM players WHERE guid <> :exclude LIMIT 500');
    $prows->execute([':exclude' => $exclude]);
    $players = [];
    foreach ($prows->fetchAll() as $row) {
        $st = progress($pdo, $row, load_tasks($pdo, $row['guid']), $now, false); // read-only
        $players[] = [
            'guid'  => $row['guid'],
            'pos_x' => $st['x'], 'pos_y' => $st['y'],
            'color' => ['r'=>(int)$row['color_r'], 'g'=>(int)$row['color_g'], 'b'=>(int)$row['color_b']],
        ];
    }

    send_json(['houses' => $houses, 'players' => $players]);
} catch (Throwable $e) {
    send_json(['error' => $e->getMessage()], 500);
}
