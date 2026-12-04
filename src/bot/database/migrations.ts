import type Database from 'better-sqlite3';

export interface DatabaseMigration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

export interface AppliedMigrationRecord {
  version: number;
  name: string;
  appliedAt: string;
}

export const DATABASE_MIGRATIONS: DatabaseMigration[] = [
  {
    version: 1,
    name: 'baseline_core_tables',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS whatsapp_groups (
          jid TEXT PRIMARY KEY,
          subject TEXT NOT NULL,
          participant_count INTEGER NOT NULL DEFAULT 0,
          is_announce INTEGER NOT NULL DEFAULT 0,
          is_locked INTEGER NOT NULL DEFAULT 0,
          owner_jid TEXT,
          description TEXT,
          can_bot_post_heuristic INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS captured_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_id TEXT NOT NULL,
          group_jid TEXT NOT NULL,
          group_name TEXT,
          sender_jid TEXT,
          text_preview TEXT,
          has_media INTEGER NOT NULL DEFAULT 0,
          is_from_selected_source INTEGER NOT NULL DEFAULT 0,
          captured_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_captured_events_captured_at
          ON captured_events (captured_at DESC);

        CREATE TABLE IF NOT EXISTS processed_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_id TEXT NOT NULL UNIQUE,
          source_group_jid TEXT NOT NULL,
          sender_jid TEXT,
          raw_text TEXT NOT NULL,
          has_media INTEGER NOT NULL DEFAULT 0,
          filter_status TEXT NOT NULL,
          filter_reason TEXT NOT NULL,
          detected_urls_json TEXT NOT NULL DEFAULT '[]',
          product_item_id TEXT,
          product_title TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_processed_messages_created_at
          ON processed_messages (created_at DESC);

        CREATE TABLE IF NOT EXISTS link_conversions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          processed_message_id INTEGER NOT NULL REFERENCES processed_messages(id) ON DELETE CASCADE,
          original_url TEXT NOT NULL,
          resolved_url TEXT,
          converted_url TEXT,
          provider_mode TEXT NOT NULL,
          product_item_id TEXT,
          product_title TEXT,
          verified INTEGER NOT NULL DEFAULT 0,
          error_message TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_link_conversions_processed_id
          ON link_conversions (processed_message_id);

        CREATE TABLE IF NOT EXISTS publications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          processed_message_id INTEGER NOT NULL REFERENCES processed_messages(id) ON DELETE CASCADE,
          target_group_jid TEXT NOT NULL,
          dedup_key TEXT NOT NULL,
          formatted_text TEXT NOT NULL,
          has_media INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          external_message_id TEXT,
          error_message TEXT,
          published_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_publications_dedup
          ON publications (dedup_key, status, published_at DESC);
      `);
    },
  },
  {
    version: 2,
    name: 'affiliate_credentials_table',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS affiliate_credentials (
          provider TEXT PRIMARY KEY,
          affiliate_tag TEXT,
          encrypted_cookie TEXT,
          cookie_mask TEXT,
          csrf_token TEXT,
          source TEXT NOT NULL DEFAULT 'database',
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 3,
    name: 'custom_posts_table',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS custom_posts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_id TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL DEFAULT '',
          raw_text TEXT NOT NULL,
          product_url TEXT NOT NULL,
          converted_url TEXT,
          image_url TEXT,
          schedule_type TEXT NOT NULL,
          interval_hours INTEGER,
          scheduled_at TEXT,
          next_run_at TEXT,
          status TEXT NOT NULL,
          last_error TEXT,
          external_message_id TEXT,
          last_published_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_custom_posts_due
          ON custom_posts (status, next_run_at);
      `);
    },
  },
  {
    version: 4,
    name: 'catalog_inbox_table',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS catalog_inbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          item_key TEXT NOT NULL UNIQUE,
          item_id TEXT,
          title TEXT NOT NULL,
          price REAL,
          original_price REAL,
          discount_percent INTEGER,
          currency_id TEXT NOT NULL DEFAULT 'BRL',
          image_url TEXT,
          permalink TEXT NOT NULL,
          free_shipping INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT 'chrome_extension',
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_catalog_inbox_created_at
          ON catalog_inbox (id DESC);
      `);
    },
  },
];

export function runDatabaseMigrations(db: Database.Database): AppliedMigrationRecord[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const existingRows = db
    .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number; name: string; applied_at: string }>;

  const appliedVersions = new Set(existingRows.map((row) => row.version));
  const newlyApplied: AppliedMigrationRecord[] = [];

  for (const migration of DATABASE_MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    const applyTx = db.transaction(() => {
      migration.up(db);
      const appliedAt = new Date().toISOString();
      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at)
         VALUES (?, ?, ?)`,
      ).run(migration.version, migration.name, appliedAt);
      newlyApplied.push({
        version: migration.version,
        name: migration.name,
        appliedAt,
      });
    });

    applyTx();
  }

  return newlyApplied;
}

export function listAppliedMigrations(db: Database.Database): AppliedMigrationRecord[] {
  const rows = db
    .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number; name: string; applied_at: string }>;

  return rows.map((row) => ({
    version: row.version,
    name: row.name,
    appliedAt: row.applied_at,
  }));
}
