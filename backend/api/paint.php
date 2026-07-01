<?php
// api/paint.php
//   POST { col, row, type } -> ein einzelnes Gelaende-Feld setzen (1 Byte).
// Aktualisiert genau ein Byte im BLOB der betreffenden Karten-Reihe, ohne das
// gesamte Gelaende neu hochzuladen (fuer den In-Game-Mal-Editor).
require __DIR__ . '/../db.php';

try {
    $pdo = db();
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') send_json(['error' => 'method_not_allowed'], 405);

    $b    = read_json_body();
    $col  = (int)($b['col']  ?? -1);
    $row  = (int)($b['row']  ?? -1);
    $type = (int)($b['type'] ?? -1);
    if ($col < 0 || $row < 0 || $type < 0 || $type > 255) {
        send_json(['error' => 'bad_params'], 400);
    }

    // INSERT(str, pos, len, newstr): 1-basiert -> pos = col+1, len = 1.
    // Liegt col ausserhalb der Reihe, bleibt cells unveraendert (kein Fehler).
    $stmt = $pdo->prepare(
        'UPDATE terrain SET cells = INSERT(cells, :pos, 1, :byte) WHERE ridx = :r'
    );
    $stmt->bindValue(':pos',  $col + 1, PDO::PARAM_INT);
    $stmt->bindValue(':byte', chr($type), PDO::PARAM_LOB);
    $stmt->bindValue(':r',    $row, PDO::PARAM_INT);
    $stmt->execute();

    send_json(['ok' => true, 'col' => $col, 'row' => $row, 'type' => $type]);
} catch (Throwable $e) {
    send_json(['error' => $e->getMessage()], 500);
}
