<?php
// db.php — DB-Verbindung, CORS, JSON-Helfer + Bewegungs-/Task-Logik.

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
header('Content-Type: application/json; charset=utf-8');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') { http_response_code(204); exit; }

const DB_HOST = 'localhost';
const DB_NAME = 'hexminigame';
const DB_USER = 'root';
const DB_PASS = 'admin';

// Bewegungsgeschwindigkeit in Weltzellen/Sekunde. BEWUSST LANGSAM:
// 0.8 Zellen/s -> ein Hex (~2 Zellen) in ~2.5s.
const SPEED_CELLS = 0.8;

function db(): PDO {
    static $pdo = null;
    if ($pdo === null) {
        $dsn = 'mysql:host=' . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4';
        $pdo = new PDO($dsn, DB_USER, DB_PASS, [
            PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES   => false,
        ]);
    }
    return $pdo;
}

function send_json($data, int $code = 200): void {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function read_json_body(): array {
    $raw = file_get_contents('php://input');
    if ($raw === '' || $raw === false) return [];
    $data = json_decode($raw, true);
    return is_array($data) ? $data : [];
}

function guidv4(): string {
    $data = random_bytes(16);
    $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
    $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
}

// Server-Zeit als Unix-Sekunden (mit Millisekunden).
function server_now(PDO $pdo): float {
    return (float)$pdo->query('SELECT UNIX_TIMESTAMP(NOW(3))')->fetchColumn();
}

// Tasks (Wegpunkte) eines Spielers, geordnet. start eines Legs = voriger
// Endpunkt (bzw. players.pos beim ersten Leg) -> wir speichern nur den Endpunkt.
function load_tasks(PDO $pdo, string $guid): array {
    $stmt = $pdo->prepare(
        'SELECT id, end_x, end_y, UNIX_TIMESTAMP(started_at) AS started
         FROM tasks WHERE player_guid = :g ORDER BY seq ASC, id ASC'
    );
    $stmt->execute([':g' => $guid]);
    return $stmt->fetchAll();
}

// Kern: aus players.pos (Anker) + Task-Kette die Live-Position rechnen.
// $persist=true schreibt abgeschlossene Legs/Anker/Startzeiten fort.
// Rueckgabe: ['x','y','moving','tasks'=>[{id,end_x,end_y,dur,eta}],'now'].
function progress(PDO $pdo, array $player, array $tasks, float $now, bool $persist): array {
    $guid = $player['guid'];
    $px = (float)$player['pos_x']; $py = (float)$player['pos_y'];
    $liveX = $px; $liveY = $py; $moving = false;
    $remaining = []; $deletedIds = [];
    $anchorX = (int)round($px); $anchorY = (int)round($py);

    $n = count($tasks); $i = 0; $carryStart = null;
    while ($i < $n) {
        $leg = $tasks[$i];
        $start = $leg['started'] !== null ? (float)$leg['started'] : ($carryStart ?? $now);
        if ($leg['started'] === null && $persist) {
            $pdo->prepare('UPDATE tasks SET started_at = FROM_UNIXTIME(:t) WHERE id = :id')
                ->execute([':t' => $start, ':id' => $leg['id']]);
        }
        $ex = (float)$leg['end_x']; $ey = (float)$leg['end_y'];
        $dx = $ex - $px; $dy = $ey - $py;
        $dist = sqrt($dx * $dx + $dy * $dy);
        $dur = $dist > 0 ? $dist / SPEED_CELLS : 0.0;

        if ($now >= $start + $dur) {            // Leg fertig
            $px = $ex; $py = $ey;
            $anchorX = (int)round($ex); $anchorY = (int)round($ey);
            $carryStart = $start + $dur;
            $deletedIds[] = $leg['id'];
            $i++;
            continue;
        }
        // aktives Leg -> interpolieren, restliche Tasks mit eta sammeln
        $frac = $dur > 0 ? ($now - $start) / $dur : 1.0;
        $liveX = $px + $dx * $frac; $liveY = $py + $dy * $frac; $moving = true;
        $prevEta = $start + $dur; $cx = $ex; $cy = $ey;
        $remaining[] = ['id'=>(int)$leg['id'], 'end_x'=>(int)$ex, 'end_y'=>(int)$ey, 'dur'=>$dur, 'eta'=>$prevEta];
        for ($j = $i + 1; $j < $n; $j++) {
            $lg = $tasks[$j];
            $ddx = (float)$lg['end_x'] - $cx; $ddy = (float)$lg['end_y'] - $cy;
            $d = sqrt($ddx * $ddx + $ddy * $ddy);
            $du = $d > 0 ? $d / SPEED_CELLS : 0.0;
            $prevEta += $du;
            $remaining[] = ['id'=>(int)$lg['id'], 'end_x'=>(int)$lg['end_x'], 'end_y'=>(int)$lg['end_y'], 'dur'=>$du, 'eta'=>$prevEta];
            $cx = (float)$lg['end_x']; $cy = (float)$lg['end_y'];
        }
        break;
    }
    if ($i >= $n) { $liveX = $px; $liveY = $py; $moving = false; }

    if ($persist) {
        if (!empty($deletedIds)) {
            $in = implode(',', array_fill(0, count($deletedIds), '?'));
            $pdo->prepare("DELETE FROM tasks WHERE id IN ($in)")->execute($deletedIds);
        }
        $pdo->prepare('UPDATE players SET pos_x = :x, pos_y = :y WHERE guid = :g')
            ->execute([':x' => $anchorX, ':y' => $anchorY, ':g' => $guid]);
    }

    return ['x'=>(int)round($liveX), 'y'=>(int)round($liveY), 'moving'=>$moving, 'tasks'=>$remaining, 'now'=>$now];
}

// Vollstaendiger Spieler-Status (Live-Position + Haeuser + Task-Queue).
function player_state(PDO $pdo, string $guid): ?array {
    $stmt = $pdo->prepare('SELECT * FROM players WHERE guid = :g');
    $stmt->execute([':g' => $guid]);
    $player = $stmt->fetch();
    if (!$player) return null;

    $now = server_now($pdo);
    $st  = progress($pdo, $player, load_tasks($pdo, $guid), $now, true);

    $h = $pdo->prepare('SELECT id, pos_x, pos_y FROM houses WHERE player_guid = :g');
    $h->execute([':g' => $guid]);
    $houses = $h->fetchAll();

    return [
        'player' => [
            'guid'  => $player['guid'],
            'color' => ['r'=>(int)$player['color_r'], 'g'=>(int)$player['color_g'], 'b'=>(int)$player['color_b']],
            'pos_x' => $st['x'], 'pos_y' => $st['y'], 'moving' => $st['moving'],
        ],
        'houses' => array_map(fn($x)=>['id'=>(int)$x['id'],'pos_x'=>(int)$x['pos_x'],'pos_y'=>(int)$x['pos_y']], $houses),
        'tasks'  => $st['tasks'],
        'now'    => $st['now'],
    ];
}
