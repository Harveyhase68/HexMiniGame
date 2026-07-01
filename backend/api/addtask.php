<?php
// api/addtask.php — POST { guid, end_x, end_y }
// Haengt einen Wegpunkt an die Queue an. Ist der Spieler gerade untaetig, wird
// der neue Leg sofort aktiv (started_at = jetzt). Antwort = voller player_state.
require __DIR__ . '/../db.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') send_json(['error' => 'method_not_allowed'], 405);

try {
    $pdo  = db();
    $b    = read_json_body();
    $guid = $b['guid'] ?? '';
    if ($guid === '') send_json(['error' => 'guid_required'], 400);
    $ex = (int)($b['end_x'] ?? 0);
    $ey = (int)($b['end_y'] ?? 0);

    // Erst aktuellen Stand festschreiben (abgeschlossene Legs raus).
    if (!player_state($pdo, $guid)) send_json(['error' => 'not_found'], 404);

    // Naechste seq + ob die Queue (nach dem Settle) leer ist.
    $seq    = (int)$pdo->query("SELECT COALESCE(MAX(seq),-1)+1 FROM tasks WHERE player_guid="
              . $pdo->quote($guid))->fetchColumn();
    $count  = (int)$pdo->query("SELECT COUNT(*) FROM tasks WHERE player_guid=" . $pdo->quote($guid))->fetchColumn();
    $active = ($count === 0);

    if ($active) {
        $pdo->prepare('INSERT INTO tasks (player_guid, seq, end_x, end_y, started_at)
                       VALUES (:g, :s, :x, :y, NOW(3))')
            ->execute([':g'=>$guid, ':s'=>$seq, ':x'=>$ex, ':y'=>$ey]);
    } else {
        $pdo->prepare('INSERT INTO tasks (player_guid, seq, end_x, end_y, started_at)
                       VALUES (:g, :s, :x, :y, NULL)')
            ->execute([':g'=>$guid, ':s'=>$seq, ':x'=>$ex, ':y'=>$ey]);
    }

    send_json(player_state($pdo, $guid));
} catch (Throwable $e) {
    send_json(['error' => $e->getMessage()], 500);
}
