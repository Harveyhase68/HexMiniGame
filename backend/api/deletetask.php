<?php
// api/deletetask.php — POST { guid, task_id }
// Loescht einen Wegpunkt. Da start = voriger Endpunkt (implizit), schliesst
// sich die Kette automatisch (keine Luecke). War es der AKTIVE Leg, startet der
// neue erste Leg frisch vom Anker (players.pos) -> Maxerl wird zurueckgesetzt.
require __DIR__ . '/../db.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') send_json(['error' => 'method_not_allowed'], 405);

try {
    $pdo  = db();
    $b    = read_json_body();
    $guid = $b['guid'] ?? '';
    $tid  = (int)($b['task_id'] ?? 0);
    if ($guid === '') send_json(['error' => 'guid_required'], 400);

    // Erst Stand festschreiben.
    if (!player_state($pdo, $guid)) send_json(['error' => 'not_found'], 404);

    $tasks = load_tasks($pdo, $guid);
    if (!empty($tasks)) {
        $wasActive = ((int)$tasks[0]['id'] === $tid);

        $pdo->prepare('DELETE FROM tasks WHERE id = :id AND player_guid = :g')
            ->execute([':id'=>$tid, ':g'=>$guid]);

        if ($wasActive) {
            // Neuen ersten Leg neu starten lassen (started_at -> NULL).
            $rest = load_tasks($pdo, $guid);
            if (!empty($rest)) {
                $pdo->prepare('UPDATE tasks SET started_at = NULL WHERE id = :id')
                    ->execute([':id'=>$rest[0]['id']]);
            }
        }
    }

    send_json(player_state($pdo, $guid));
} catch (Throwable $e) {
    send_json(['error' => $e->getMessage()], 500);
}
