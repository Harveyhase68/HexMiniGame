<?php
// api/terrain.php
//   GET  -> { generated:false }  ODER
//           { generated:true, cols, rows, data:base64 }   (row-striped, cells je Reihe)
//   POST { cols, rows, data:base64 } -> gesamtes Gelaende speichern (ersetzt alles).
// Speicherung: eine Zeile je Karten-Reihe, cells = cols Bytes (1 Typ-Byte/Feld).
require __DIR__ . '/../db.php';

try {
    $pdo    = db();
    $method = $_SERVER['REQUEST_METHOD'];

    if ($method === 'GET') {
        $rows = $pdo->query('SELECT cells FROM terrain ORDER BY ridx ASC')->fetchAll(PDO::FETCH_COLUMN);
        if (!$rows) send_json(['generated' => false]);
        $data = implode('', $rows);
        send_json([
            'generated' => true,
            'cols'      => strlen($rows[0]),
            'rows'      => count($rows),
            'data'      => base64_encode($data),
        ]);
    }

    if ($method === 'POST') {
        $b    = read_json_body();
        $cols = (int)($b['cols'] ?? 0);
        $rows = (int)($b['rows'] ?? 0);
        $data = base64_decode($b['data'] ?? '', true);
        if ($cols <= 0 || $rows <= 0 || $data === false || strlen($data) !== $cols * $rows) {
            send_json(['error' => 'size_mismatch'], 400);
        }

        $pdo->beginTransaction();
        $pdo->exec('DELETE FROM terrain');
        $stmt = $pdo->prepare('INSERT INTO terrain (ridx, cells) VALUES (:r, :c)');
        for ($r = 0; $r < $rows; $r++) {
            $stmt->bindValue(':r', $r, PDO::PARAM_INT);
            $stmt->bindValue(':c', substr($data, $r * $cols, $cols), PDO::PARAM_LOB);
            $stmt->execute();
        }
        $pdo->commit();
        send_json(['ok' => true, 'cols' => $cols, 'rows' => $rows]);
    }

    send_json(['error' => 'method_not_allowed'], 405);
} catch (Throwable $e) {
    if (isset($pdo) && $pdo->inTransaction()) $pdo->rollBack();
    send_json(['error' => $e->getMessage()], 500);
}
