<?php
// api/player.php
//   GET  ?guid=XXX  -> { player(live pos+moving), houses, tasks[], now }  oder 404
//   POST { guid?, color, pos_x, pos_y, house_x, house_y } -> anlegen (idempotent)
require __DIR__ . '/../db.php';

try {
    $pdo    = db();
    $method = $_SERVER['REQUEST_METHOD'];

    if ($method === 'GET') {
        $guid = $_GET['guid'] ?? '';
        if ($guid === '') send_json(['error' => 'guid_required'], 400);
        $state = player_state($pdo, $guid);
        if (!$state) send_json(['error' => 'not_found'], 404);
        send_json($state);
    }

    if ($method === 'POST') {
        $body = read_json_body();
        $guid = (isset($body['guid']) && $body['guid'] !== '') ? $body['guid'] : guidv4();

        $existing = player_state($pdo, $guid);
        if ($existing) send_json($existing); // idempotent

        $color = $body['color'] ?? ['r' => 128, 'g' => 128, 'b' => 128];
        $px = (int)($body['pos_x']   ?? 0);
        $py = (int)($body['pos_y']   ?? 0);
        $hx = (int)($body['house_x'] ?? $px);
        $hy = (int)($body['house_y'] ?? $py);

        $pdo->beginTransaction();
        $pdo->prepare(
            'INSERT INTO players (guid, color_r, color_g, color_b, pos_x, pos_y)
             VALUES (:guid, :r, :g, :b, :px, :py)'
        )->execute([
            ':guid'=>$guid, ':r'=>(int)$color['r'], ':g'=>(int)$color['g'], ':b'=>(int)$color['b'],
            ':px'=>$px, ':py'=>$py,
        ]);
        $pdo->prepare('INSERT INTO houses (player_guid, pos_x, pos_y) VALUES (:guid, :hx, :hy)')
            ->execute([':guid'=>$guid, ':hx'=>$hx, ':hy'=>$hy]);
        $pdo->commit();

        send_json(player_state($pdo, $guid), 201);
    }

    send_json(['error' => 'method_not_allowed'], 405);
} catch (Throwable $e) {
    if (isset($pdo) && $pdo->inTransaction()) $pdo->rollBack();
    send_json(['error' => $e->getMessage()], 500);
}
