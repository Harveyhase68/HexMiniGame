<?php
// install.php — Tabellen anlegen / migrieren.
//   http://localhost/hexminigame/install.php          -> anlegen + fehlende ergaenzen
//   http://localhost/hexminigame/install.php?fresh=1  -> DROP + neu
require __DIR__ . '/db.php';

try {
    $pdo   = db();
    $fresh = (($_GET['fresh'] ?? '') === '1');

    if ($fresh) {
        $pdo->exec('DROP TABLE IF EXISTS tasks');
        $pdo->exec('DROP TABLE IF EXISTS houses');
        $pdo->exec('DROP TABLE IF EXISTS players');
        $pdo->exec('DROP TABLE IF EXISTS terrain');
    }

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS players (
            guid       CHAR(36)         NOT NULL PRIMARY KEY,
            color_r    TINYINT UNSIGNED NOT NULL,
            color_g    TINYINT UNSIGNED NOT NULL,
            color_b    TINYINT UNSIGNED NOT NULL,
            pos_x      INT              NOT NULL,
            pos_y      INT              NOT NULL,
            created_at DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_players_xy (pos_x, pos_y)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS houses (
            id          INT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
            player_guid CHAR(36) NOT NULL,
            pos_x       INT      NOT NULL,
            pos_y       INT      NOT NULL,
            created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_houses_player (player_guid),
            INDEX idx_houses_xy (pos_x, pos_y),
            CONSTRAINT fk_houses_player FOREIGN KEY (player_guid)
                REFERENCES players(guid) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    // Bewegungs-Warteschlange: ein Datensatz je geplantem Wegpunkt (Endpunkt).
    // start eines Legs = voriger Endpunkt (bzw. players.pos). started_at wird
    // gesetzt, sobald der Leg aktiv wird (zeitbasierte Interpolation).
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS tasks (
            id          INT         NOT NULL AUTO_INCREMENT PRIMARY KEY,
            player_guid CHAR(36)    NOT NULL,
            seq         INT         NOT NULL,
            end_x       INT         NOT NULL,
            end_y       INT         NOT NULL,
            started_at  DATETIME(3) NULL,
            created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
            INDEX idx_tasks_player (player_guid, seq),
            CONSTRAINT fk_tasks_player FOREIGN KEY (player_guid)
                REFERENCES players(guid) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    // Gelaende: eine Zeile je Karten-Reihe, cells = mapCols Bytes (Typ/Feld).
    // BLOB (max 64 KB) reicht fuer 1000 Spalten locker.
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS terrain (
            ridx  INT  NOT NULL PRIMARY KEY,
            cells BLOB NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    send_json(['ok' => true, 'fresh' => $fresh, 'message' => 'Tabellen players, houses, tasks, terrain bereit.']);
} catch (Throwable $e) {
    send_json(['ok' => false, 'error' => $e->getMessage()], 500);
}
