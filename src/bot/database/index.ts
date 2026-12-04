import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  CapturedGroupMessage,
  DiscoveredGroup,
  GroupSelection,
} from '../whatsapp/types.ts';
import {
  normalizeSourceGroupJids,
  validateGroupPairSelection,
} from '../whatsapp/group-utils.ts';
import {
  decryptCredential,
  encryptCredential,
  maskAffiliateSecret,
  resolveEncryptionKey,
} from './credentials-crypto.ts';
import type {
  PulledMercadoLivreProduct,
  PulledProductSource,
} from '../affiliate/catalog-puller.ts';
import {
  listAppliedMigrations,
  runDatabaseMigrations,
  type AppliedMigrationRecord,
} from './migrations.ts';

const SETTING_SOURCE_GROUP = 'source_group_jid';
const SETTING_SOURCE_GROUPS = 'source_group_jids';
const SETTING_TARGET_GROUP = 'target_group_jid';
const SETTING_MIRROR_ENABLED = 'mirror_enabled';
const SETTING_OPERATION_MODE = 'operation_mode';
const SETTING_AFFILIATE_MODE = 'affiliate_mode';
const SETTING_AFFILIATE_TAG = 'ml_affiliate_tag';
const SETTING_MATT_TOOL = 'ml_matt_tool';
const SETTING_MATT_WORD = 'ml_matt_word';
const SETTING_WEBHOOK_URL = 'ml_webhook_url';
const SETTING_MIN_INTERVAL_MS = 'publisher_min_interval_ms';
const SETTING_DEDUP_HOURS = 'publisher_dedup_hours';
const SETTING_BOT_DESIRED_ACTIVE = 'bot_desired_active';

export type AffiliateProviderMode = 'disabled' | 'linkbuilder' | 'tracking_params' | 'webhook';
export type BotOperationMode = 'mirror' | 'own_posts' | 'both';
export type CustomPostScheduleType = 'now' | 'once' | 'recurring_hours' | 'daily';
export type CustomPostStatus = 'scheduled' | 'published' | 'paused' | 'failed';

export interface CustomPostRecord {
  id: number;
  clientId: string;
  title: string;
  rawText: string;
  productUrl: string;
  convertedUrl: string | null;
  imageUrl: string | null;
  scheduleType: CustomPostScheduleType;
  intervalHours: number | null;
  scheduledAt: string | null;
  nextRunAt: string | null;
  status: CustomPostStatus;
  lastError: string | null;
  externalMessageId: string | null;
  lastPublishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogInboxItemRecord extends PulledMercadoLivreProduct {
  inboxId: number;
  createdAt: string;
}

export interface MirrorRuntimeSettings {
  mirrorEnabled: boolean;
  operationMode?: BotOperationMode;
  affiliateMode: AffiliateProviderMode;
  affiliateTag: string | null;
  mattTool: string | null;
  mattWord: string | null;
  webhookUrl: string | null;
  minIntervalMs: number;
  duplicateWindowHours: number;
}

export type FilterStatus =
  | 'accepted'
  | 'rejected_self'
  | 'rejected_non_source'
  | 'rejected_no_urls'
  | 'rejected_other_store'
  | 'rejected_no_offer_signal';

export type PublicationStatus =
  | 'queued'
  | 'published'
  | 'skipped_duplicate'
  | 'blocked_unverified'
  | 'failed';

export interface ProcessedMessageRecord {
  id?: number;
  messageId: string;
  sourceGroupJid: string;
  senderJid: string | null;
  rawText: string;
  hasMedia: boolean;
  filterStatus: FilterStatus;
  filterReason: string;
  detectedUrls: string[];
  productItemId: string | null;
  productTitle: string | null;
  createdAt: string;
}

export interface LinkConversionRecord {
  id?: number;
  processedMessageId: number;
  originalUrl: string;
  resolvedUrl: string | null;
  convertedUrl: string | null;
  providerMode: AffiliateProviderMode;
  productItemId: string | null;
  productTitle: string | null;
  verified: boolean;
  errorMessage: string | null;
  createdAt: string;
}

export interface PublicationRecord {
  id?: number;
  processedMessageId: number;
  targetGroupJid: string;
  dedupKey: string;
  formattedText: string;
  hasMedia: boolean;
  status: PublicationStatus;
  attempts: number;
  externalMessageId: string | null;
  errorMessage: string | null;
  publishedAt: string | null;
  createdAt: string;
}

export interface MirrorActivityItem {
  id: number;
  messageId: string;
  sourceGroupJid: string;
  rawText: string;
  hasMedia: boolean;
  filterStatus: FilterStatus;
  filterReason: string;
  productItemId: string | null;
  productTitle: string | null;
  originalUrl: string | null;
  resolvedUrl: string | null;
  convertedUrl: string | null;
  conversionVerified: boolean;
  conversionError: string | null;
  publicationStatus: PublicationStatus | null;
  publicationAttempts: number;
  publicationError: string | null;
  publishedAt: string | null;
  createdAt: string;
}

export interface MirrorStats {
  totalProcessed: number;
  acceptedOffers: number;
  rejectedMessages: number;
  verifiedConversions: number;
  publishedCount: number;
  duplicatesSkipped: number;
  blockedOrFailed: number;
}

export interface MercadoLivreCredentialsStatus {
  hasCookie: boolean;
  cookieMask: string | null;
  source: 'database' | 'env' | 'none';
  affiliateTag: string | null;
  updatedAt: string | null;
}

export class BotDatabase {
  private readonly db: Database.Database;
  private readonly encryptionKey: Buffer;

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') {
      const dir = path.dirname(databasePath);
      fs.mkdirSync(dir, { recursive: true });
    }
    this.encryptionKey = resolveEncryptionKey(databasePath);
    this.db = new Database(databasePath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.initializeSchema();
  }

  private initializeSchema(): void {
    runDatabaseMigrations(this.db);
  }

  listAppliedMigrations(): AppliedMigrationRecord[] {
    return listAppliedMigrations(this.db);
  }

  private normalizeCookieInput(rawCookie: string): string {
    const trimmed = rawCookie.trim();
    if (!trimmed) return '';
    if (!trimmed.includes('=') && !trimmed.includes(';')) {
      return `ssid=${trimmed}`;
    }
    return trimmed;
  }

  saveMercadoLivreCredentials(input: {
    cookieOrSsid: string;
    affiliateTag?: string | null;
    csrfToken?: string | null;
    source?: 'database' | 'env';
  }): MercadoLivreCredentialsStatus {
    const normalizedCookie = this.normalizeCookieInput(input.cookieOrSsid);
    if (!normalizedCookie) {
      throw new Error('SSID ou Cookie do Mercado Livre não pode ser vazio.');
    }

    const now = new Date().toISOString();
    const encryptedCookie = encryptCredential(normalizedCookie, this.encryptionKey);
    const cookieMask = maskAffiliateSecret(normalizedCookie);
    const trimmedCsrf = input.csrfToken?.trim() || null;
    const encryptedCsrf = trimmedCsrf
      ? encryptCredential(trimmedCsrf, this.encryptionKey)
      : null;
    const trimmedTag = input.affiliateTag?.trim() || null;
    const source = input.source ?? 'database';

    const tx = this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT affiliate_tag FROM affiliate_credentials WHERE provider = ?')
        .get('mercadolivre') as { affiliate_tag: string | null } | undefined;

      const resolvedTag = trimmedTag ?? existing?.affiliate_tag ?? null;

      this.db
        .prepare(
          `INSERT INTO affiliate_credentials (
             provider,
             affiliate_tag,
             encrypted_cookie,
             cookie_mask,
             csrf_token,
             source,
             updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(provider) DO UPDATE SET
             affiliate_tag = COALESCE(excluded.affiliate_tag, affiliate_credentials.affiliate_tag),
             encrypted_cookie = excluded.encrypted_cookie,
             cookie_mask = excluded.cookie_mask,
             csrf_token = excluded.csrf_token,
             source = excluded.source,
             updated_at = excluded.updated_at`,
        )
        .run(
          'mercadolivre',
          resolvedTag,
          encryptedCookie,
          cookieMask,
          encryptedCsrf,
          source,
          now,
        );

      if (resolvedTag) {
        this.setSetting(SETTING_AFFILIATE_TAG, resolvedTag);
      }
    });

    tx();
    return this.getMercadoLivreCredentialsStatus();
  }

  seedMercadoLivreCredentialsFromEnv(input: {
    rawCookie?: string;
    affiliateTag?: string;
    csrfToken?: string;
  }): boolean {
    const trimmed = input.rawCookie?.trim();
    if (!trimmed) {
      return false;
    }

    const existing = this.db
      .prepare('SELECT source, encrypted_cookie FROM affiliate_credentials WHERE provider = ?')
      .get('mercadolivre') as
      | { source: string; encrypted_cookie: string | null }
      | undefined;

    // Preserve explicit dashboard overrides or intentional panel clear
    if (existing && existing.source !== 'env') {
      return false;
    }

    this.saveMercadoLivreCredentials({
      cookieOrSsid: trimmed,
      affiliateTag: input.affiliateTag ?? null,
      csrfToken: input.csrfToken ?? null,
      source: 'env',
    });
    return true;
  }

  getMercadoLivreCredentialsStatus(): MercadoLivreCredentialsStatus {
    const row = this.db
      .prepare(
        `SELECT affiliate_tag, encrypted_cookie, cookie_mask, source, updated_at
         FROM affiliate_credentials
         WHERE provider = ?`,
      )
      .get('mercadolivre') as
      | {
          affiliate_tag: string | null;
          encrypted_cookie: string | null;
          cookie_mask: string | null;
          source: string;
          updated_at: string;
        }
      | undefined;

    if (!row || !row.encrypted_cookie) {
      return {
        hasCookie: false,
        cookieMask: null,
        source: 'none',
        affiliateTag: row?.affiliate_tag ?? this.getSetting(SETTING_AFFILIATE_TAG),
        updatedAt: row?.updated_at ?? null,
      };
    }

    const normalizedSource = row.source === 'env' ? 'env' : 'database';
    return {
      hasCookie: true,
      cookieMask: row.cookie_mask ?? '••••••',
      source: normalizedSource,
      affiliateTag: row.affiliate_tag ?? this.getSetting(SETTING_AFFILIATE_TAG),
      updatedAt: row.updated_at,
    };
  }

  getDecryptedMercadoLivreCookie(): string | null {
    const row = this.db
      .prepare('SELECT encrypted_cookie FROM affiliate_credentials WHERE provider = ?')
      .get('mercadolivre') as { encrypted_cookie: string | null } | undefined;

    if (!row?.encrypted_cookie) {
      return null;
    }
    return decryptCredential(row.encrypted_cookie, this.encryptionKey);
  }

  getDecryptedMercadoLivreCsrfToken(): string | null {
    const row = this.db
      .prepare('SELECT csrf_token FROM affiliate_credentials WHERE provider = ?')
      .get('mercadolivre') as { csrf_token: string | null } | undefined;

    if (!row?.csrf_token) {
      return null;
    }
    return decryptCredential(row.csrf_token, this.encryptionKey);
  }

  clearMercadoLivreCookie(): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO affiliate_credentials (
           provider,
           affiliate_tag,
           encrypted_cookie,
           cookie_mask,
           csrf_token,
           source,
           updated_at
         )
         VALUES (?, ?, NULL, NULL, NULL, 'database', ?)
         ON CONFLICT(provider) DO UPDATE SET
           encrypted_cookie = NULL,
           cookie_mask = NULL,
           csrf_token = NULL,
           source = 'database',
           updated_at = excluded.updated_at`,
      )
      .run('mercadolivre', this.getSetting(SETTING_AFFILIATE_TAG), now);
  }

  getSetting(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setSetting(key: string, value: string | null): void {
    if (value === null) {
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(key, value, new Date().toISOString());
  }

  getGroupSelection(): GroupSelection {
    const legacySingle = this.getSetting(SETTING_SOURCE_GROUP)?.trim() || null;
    const rawList = this.getSetting(SETTING_SOURCE_GROUPS);
    let sourceGroupJids: string[] = [];
    if (rawList) {
      try {
        const parsed = JSON.parse(rawList) as unknown;
        if (Array.isArray(parsed)) {
          sourceGroupJids = normalizeSourceGroupJids({
            sourceGroupJids: parsed.filter((item): item is string => typeof item === 'string'),
          });
        }
      } catch {
        sourceGroupJids = [];
      }
    }
    if (sourceGroupJids.length === 0 && legacySingle) {
      sourceGroupJids = [legacySingle];
    }

    return {
      sourceGroupJid: sourceGroupJids[0] ?? null,
      sourceGroupJids,
      targetGroupJid: this.getSetting(SETTING_TARGET_GROUP)?.trim() || null,
    };
  }

  setGroupSelection(selection: GroupSelection): GroupSelection {
    const validation = validateGroupPairSelection(selection);
    if (!validation.valid) {
      throw new Error(validation.error ?? 'Seleção de grupos inválida.');
    }

    const normalizedSources = normalizeSourceGroupJids(selection);
    const normalizedTarget = selection.targetGroupJid?.trim() || null;

    const tx = this.db.transaction(() => {
      this.setSetting(SETTING_SOURCE_GROUP, normalizedSources[0] ?? null);
      this.setSetting(SETTING_SOURCE_GROUPS, JSON.stringify(normalizedSources));
      this.setSetting(SETTING_TARGET_GROUP, normalizedTarget);
    });
    tx();

    return this.getGroupSelection();
  }

  getBotDesiredActive(defaultValue = true): boolean {
    const raw = this.getSetting(SETTING_BOT_DESIRED_ACTIVE);
    if (raw === null) return defaultValue;
    return raw === 'true';
  }

  setBotDesiredActive(active: boolean): boolean {
    this.setSetting(SETTING_BOT_DESIRED_ACTIVE, active ? 'true' : 'false');
    return active;
  }

  getMirrorSettings(defaults: MirrorRuntimeSettings): MirrorRuntimeSettings {
    const mirrorEnabledRaw = this.getSetting(SETTING_MIRROR_ENABLED);
    const opModeRaw = this.getSetting(SETTING_OPERATION_MODE);
    const modeRaw = this.getSetting(SETTING_AFFILIATE_MODE);
    const minIntervalRaw = this.getSetting(SETTING_MIN_INTERVAL_MS);
    const dedupHoursRaw = this.getSetting(SETTING_DEDUP_HOURS);

    const operationMode: BotOperationMode =
      opModeRaw === 'mirror' || opModeRaw === 'own_posts' || opModeRaw === 'both'
        ? opModeRaw
        : defaults.operationMode ?? 'mirror';

    const affiliateMode: AffiliateProviderMode =
      modeRaw === 'linkbuilder' ||
      modeRaw === 'tracking_params' ||
      modeRaw === 'webhook' ||
      modeRaw === 'disabled'
        ? modeRaw
        : defaults.affiliateMode;

    return {
      mirrorEnabled:
        mirrorEnabledRaw === null
          ? defaults.mirrorEnabled
          : mirrorEnabledRaw === 'true',
      operationMode,
      affiliateMode,
      affiliateTag: this.getSetting(SETTING_AFFILIATE_TAG) ?? defaults.affiliateTag,
      mattTool: this.getSetting(SETTING_MATT_TOOL) ?? defaults.mattTool,
      mattWord: this.getSetting(SETTING_MATT_WORD) ?? defaults.mattWord,
      webhookUrl: this.getSetting(SETTING_WEBHOOK_URL) ?? defaults.webhookUrl,
      minIntervalMs:
        minIntervalRaw && Number.isFinite(Number(minIntervalRaw))
          ? Math.max(500, Math.min(300000, Number(minIntervalRaw)))
          : defaults.minIntervalMs,
      duplicateWindowHours:
        dedupHoursRaw && Number.isFinite(Number(dedupHoursRaw))
          ? Math.max(1, Math.min(720, Number(dedupHoursRaw)))
          : defaults.duplicateWindowHours,
    };
  }

  updateMirrorSettings(
    partial: Partial<MirrorRuntimeSettings>,
    defaults: MirrorRuntimeSettings,
  ): MirrorRuntimeSettings {
    const current = this.getMirrorSettings(defaults);
    const next: MirrorRuntimeSettings = {
      ...current,
      ...partial,
    };

    const tx = this.db.transaction((s: MirrorRuntimeSettings) => {
      this.setSetting(SETTING_MIRROR_ENABLED, s.mirrorEnabled ? 'true' : 'false');
      this.setSetting(SETTING_OPERATION_MODE, s.operationMode ?? 'mirror');
      this.setSetting(SETTING_AFFILIATE_MODE, s.affiliateMode);
      this.setSetting(
        SETTING_AFFILIATE_TAG,
        s.affiliateTag && s.affiliateTag.trim() ? s.affiliateTag.trim() : null,
      );
      this.setSetting(SETTING_MATT_TOOL, s.mattTool && s.mattTool.trim() ? s.mattTool.trim() : null);
      this.setSetting(SETTING_MATT_WORD, s.mattWord && s.mattWord.trim() ? s.mattWord.trim() : null);
      this.setSetting(SETTING_WEBHOOK_URL, s.webhookUrl && s.webhookUrl.trim() ? s.webhookUrl.trim() : null);
      this.setSetting(SETTING_MIN_INTERVAL_MS, String(s.minIntervalMs));
      this.setSetting(SETTING_DEDUP_HOURS, String(s.duplicateWindowHours));
    });

    tx(next);
    return this.getMirrorSettings(defaults);
  }

  upsertGroups(groups: DiscoveredGroup[]): void {
    const stmt = this.db.prepare(`
      INSERT INTO whatsapp_groups (
        jid,
        subject,
        participant_count,
        is_announce,
        is_locked,
        owner_jid,
        description,
        can_bot_post_heuristic,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        subject = excluded.subject,
        participant_count = excluded.participant_count,
        is_announce = excluded.is_announce,
        is_locked = excluded.is_locked,
        owner_jid = excluded.owner_jid,
        description = excluded.description,
        can_bot_post_heuristic = excluded.can_bot_post_heuristic,
        updated_at = excluded.updated_at
    `);

    const tx = this.db.transaction((items: DiscoveredGroup[]) => {
      for (const group of items) {
        stmt.run(
          group.jid,
          group.subject,
          group.participantCount,
          group.isAnnounce ? 1 : 0,
          group.isLocked ? 1 : 0,
          group.ownerJid,
          group.description,
          group.canBotPostHeuristic ? 1 : 0,
          group.updatedAt,
        );
      }
    });

    tx(groups);
  }

  listGroups(): DiscoveredGroup[] {
    const rows = this.db
      .prepare(
        `SELECT
           jid,
           subject,
           participant_count,
           is_announce,
           is_locked,
           owner_jid,
           description,
           can_bot_post_heuristic,
           updated_at
         FROM whatsapp_groups
         ORDER BY participant_count DESC, subject ASC`,
      )
      .all() as Array<{
      jid: string;
      subject: string;
      participant_count: number;
      is_announce: number;
      is_locked: number;
      owner_jid: string | null;
      description: string | null;
      can_bot_post_heuristic: number;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      jid: row.jid,
      subject: row.subject,
      participantCount: row.participant_count,
      isAnnounce: row.is_announce === 1,
      isLocked: row.is_locked === 1,
      ownerJid: row.owner_jid,
      description: row.description,
      canBotPostHeuristic: row.can_bot_post_heuristic === 1,
      updatedAt: row.updated_at,
    }));
  }

  clearGroups(): void {
    this.db.prepare('DELETE FROM whatsapp_groups').run();
  }

  recordCapturedEvent(event: CapturedGroupMessage): CapturedGroupMessage {
    const result = this.db
      .prepare(
        `INSERT INTO captured_events (
           message_id,
           group_jid,
           group_name,
           sender_jid,
           text_preview,
           has_media,
           is_from_selected_source,
           captured_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.messageId,
        event.groupJid,
        event.groupName,
        event.senderJid,
        event.textPreview,
        event.hasMedia ? 1 : 0,
        event.isFromSelectedSource ? 1 : 0,
        event.capturedAt,
      );

    return {
      ...event,
      id: Number(result.lastInsertRowid),
    };
  }

  listCapturedEvents(limit = 40): CapturedGroupMessage[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT
           id,
           message_id,
           group_jid,
           group_name,
           sender_jid,
           text_preview,
           has_media,
           is_from_selected_source,
           captured_at
         FROM captured_events
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(safeLimit) as Array<{
      id: number;
      message_id: string;
      group_jid: string;
      group_name: string | null;
      sender_jid: string | null;
      text_preview: string | null;
      has_media: number;
      is_from_selected_source: number;
      captured_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      messageId: row.message_id,
      groupJid: row.group_jid,
      groupName: row.group_name,
      senderJid: row.sender_jid,
      textPreview: row.text_preview,
      hasMedia: row.has_media === 1,
      isFromSelectedSource: row.is_from_selected_source === 1,
      capturedAt: row.captured_at,
    }));
  }

  clearCapturedEvents(): void {
    this.db.prepare('DELETE FROM captured_events').run();
  }

  hasProcessedMessage(messageId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS found FROM processed_messages WHERE message_id = ?')
      .get(messageId) as { found: number } | undefined;
    return Boolean(row);
  }

  recordProcessedMessage(record: ProcessedMessageRecord): ProcessedMessageRecord {
    const result = this.db
      .prepare(
        `INSERT INTO processed_messages (
           message_id,
           source_group_jid,
           sender_jid,
           raw_text,
           has_media,
           filter_status,
           filter_reason,
           detected_urls_json,
           product_item_id,
           product_title,
           created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.messageId,
        record.sourceGroupJid,
        record.senderJid,
        record.rawText,
        record.hasMedia ? 1 : 0,
        record.filterStatus,
        record.filterReason,
        JSON.stringify(record.detectedUrls),
        record.productItemId,
        record.productTitle,
        record.createdAt,
      );

    return {
      ...record,
      id: Number(result.lastInsertRowid),
    };
  }

  updateProcessedMessageProduct(
    processedMessageId: number,
    productItemId: string | null,
    productTitle: string | null,
  ): void {
    this.db
      .prepare(
        `UPDATE processed_messages
         SET product_item_id = ?, product_title = ?
         WHERE id = ?`,
      )
      .run(productItemId, productTitle, processedMessageId);
  }

  recordLinkConversion(record: LinkConversionRecord): LinkConversionRecord {
    const result = this.db
      .prepare(
        `INSERT INTO link_conversions (
           processed_message_id,
           original_url,
           resolved_url,
           converted_url,
           provider_mode,
           product_item_id,
           product_title,
           verified,
           error_message,
           created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.processedMessageId,
        record.originalUrl,
        record.resolvedUrl,
        record.convertedUrl,
        record.providerMode,
        record.productItemId,
        record.productTitle,
        record.verified ? 1 : 0,
        record.errorMessage,
        record.createdAt,
      );

    return {
      ...record,
      id: Number(result.lastInsertRowid),
    };
  }

  hasRecentPublishedDedupKey(
    dedupKey: string,
    targetGroupJid: string,
    windowHours: number,
  ): boolean {
    const cutoff = new Date(Date.now() - windowHours * 3600 * 1000).toISOString();
    const row = this.db
      .prepare(
        `SELECT 1 AS found
         FROM publications
         WHERE dedup_key = ?
           AND target_group_jid = ?
           AND status = 'published'
           AND published_at >= ?
         LIMIT 1`,
      )
      .get(dedupKey, targetGroupJid, cutoff) as { found: number } | undefined;
    return Boolean(row);
  }

  createPublication(record: PublicationRecord): PublicationRecord {
    const result = this.db
      .prepare(
        `INSERT INTO publications (
           processed_message_id,
           target_group_jid,
           dedup_key,
           formatted_text,
           has_media,
           status,
           attempts,
           external_message_id,
           error_message,
           published_at,
           created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.processedMessageId,
        record.targetGroupJid,
        record.dedupKey,
        record.formattedText,
        record.hasMedia ? 1 : 0,
        record.status,
        record.attempts,
        record.externalMessageId,
        record.errorMessage,
        record.publishedAt,
        record.createdAt,
      );

    return {
      ...record,
      id: Number(result.lastInsertRowid),
    };
  }

  updatePublicationStatus(
    publicationId: number,
    update: {
      status: PublicationStatus;
      attempts: number;
      externalMessageId?: string | null;
      errorMessage?: string | null;
      publishedAt?: string | null;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE publications
         SET status = ?,
             attempts = ?,
             external_message_id = ?,
             error_message = ?,
             published_at = ?
         WHERE id = ?`,
      )
      .run(
        update.status,
        update.attempts,
        update.externalMessageId ?? null,
        update.errorMessage ?? null,
        update.publishedAt ?? null,
        publicationId,
      );
  }

  listMirrorActivity(limit = 50): MirrorActivityItem[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT
           pm.id AS id,
           pm.message_id AS message_id,
           pm.source_group_jid AS source_group_jid,
           pm.raw_text AS raw_text,
           CASE
             WHEN pub.id IS NOT NULL THEN pub.has_media
             ELSE pm.has_media
           END AS has_media,
           pm.filter_status AS filter_status,
           pm.filter_reason AS filter_reason,
           pm.product_item_id AS product_item_id,
           pm.product_title AS product_title,
           lc.original_url AS original_url,
           lc.resolved_url AS resolved_url,
           lc.converted_url AS converted_url,
           lc.verified AS conversion_verified,
           lc.error_message AS conversion_error,
           pub.status AS publication_status,
           pub.attempts AS publication_attempts,
           pub.error_message AS publication_error,
           pub.published_at AS published_at,
           pm.created_at AS created_at
         FROM processed_messages pm
         LEFT JOIN link_conversions lc
           ON lc.id = (
             SELECT id FROM link_conversions
             WHERE processed_message_id = pm.id
             ORDER BY id ASC LIMIT 1
           )
         LEFT JOIN publications pub
           ON pub.id = (
             SELECT id FROM publications
             WHERE processed_message_id = pm.id
             ORDER BY id DESC LIMIT 1
           )
         ORDER BY pm.id DESC
         LIMIT ?`,
      )
      .all(safeLimit) as Array<{
      id: number;
      message_id: string;
      source_group_jid: string;
      raw_text: string;
      has_media: number;
      filter_status: FilterStatus;
      filter_reason: string;
      product_item_id: string | null;
      product_title: string | null;
      original_url: string | null;
      resolved_url: string | null;
      converted_url: string | null;
      conversion_verified: number | null;
      conversion_error: string | null;
      publication_status: PublicationStatus | null;
      publication_attempts: number | null;
      publication_error: string | null;
      published_at: string | null;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      messageId: row.message_id,
      sourceGroupJid: row.source_group_jid,
      rawText: row.raw_text,
      hasMedia: row.has_media === 1,
      filterStatus: row.filter_status,
      filterReason: row.filter_reason,
      productItemId: row.product_item_id,
      productTitle: row.product_title,
      originalUrl: row.original_url,
      resolvedUrl: row.resolved_url,
      convertedUrl: row.converted_url,
      conversionVerified: row.conversion_verified === 1,
      conversionError: row.conversion_error,
      publicationStatus: row.publication_status,
      publicationAttempts: row.publication_attempts ?? 0,
      publicationError: row.publication_error,
      publishedAt: row.published_at,
      createdAt: row.created_at,
    }));
  }

  getMirrorStats(): MirrorStats {
    const pmCounts = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN filter_status = 'accepted' THEN 1 ELSE 0 END) AS accepted
         FROM processed_messages`,
      )
      .get() as { total: number; accepted: number | null };

    const convCounts = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN verified = 1 THEN 1 ELSE 0 END) AS verified
         FROM link_conversions`,
      )
      .get() as { verified: number | null };

    const pubCounts = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published,
           SUM(CASE WHEN status = 'skipped_duplicate' THEN 1 ELSE 0 END) AS skipped,
           SUM(CASE WHEN status IN ('blocked_unverified', 'failed') THEN 1 ELSE 0 END) AS blocked
         FROM publications`,
      )
      .get() as {
      published: number | null;
      skipped: number | null;
      blocked: number | null;
    };

    const total = pmCounts.total ?? 0;
    const accepted = pmCounts.accepted ?? 0;

    return {
      totalProcessed: total,
      acceptedOffers: accepted,
      rejectedMessages: Math.max(0, total - accepted),
      verifiedConversions: convCounts.verified ?? 0,
      publishedCount: pubCounts.published ?? 0,
      duplicatesSkipped: pubCounts.skipped ?? 0,
      blockedOrFailed: pubCounts.blocked ?? 0,
    };
  }

  deleteProcessedMessageByMessageId(messageId: string): void {
    this.db.prepare('DELETE FROM processed_messages WHERE message_id = ?').run(messageId);
  }

  listUnpublishedProcessedMessages(): Array<{
    messageId: string;
    sourceGroupJid: string;
    senderJid: string | null;
    rawText: string;
    hasMedia: boolean;
  }> {
    const rows = this.db
      .prepare(
        `SELECT pm.message_id, pm.source_group_jid, pm.sender_jid, pm.raw_text, pm.has_media
         FROM processed_messages pm
         WHERE NOT EXISTS (
           SELECT 1 FROM publications pub
           WHERE pub.processed_message_id = pm.id AND pub.status = 'published'
         )
         ORDER BY pm.id ASC
         LIMIT 100`,
      )
      .all() as Array<{
      message_id: string;
      source_group_jid: string;
      sender_jid: string | null;
      raw_text: string;
      has_media: number;
    }>;

    return rows.map((r) => ({
      messageId: r.message_id,
      sourceGroupJid: r.source_group_jid,
      senderJid: r.sender_jid,
      rawText: r.raw_text,
      hasMedia: r.has_media === 1,
    }));
  }

  listAcceptedProcessedMessages(): Array<{
    id: number;
    messageId: string;
    sourceGroupJid: string;
    senderJid: string | null;
    rawText: string;
    hasMedia: boolean;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, message_id, source_group_jid, sender_jid, raw_text, has_media
         FROM processed_messages
         WHERE filter_status = 'accepted'
         ORDER BY id ASC`,
      )
      .all() as Array<{
      id: number;
      message_id: string;
      source_group_jid: string;
      sender_jid: string | null;
      raw_text: string;
      has_media: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      messageId: r.message_id,
      sourceGroupJid: r.source_group_jid,
      senderJid: r.sender_jid,
      rawText: r.raw_text,
      hasMedia: r.has_media === 1,
    }));
  }

  listProcessedMessagesByMessageIds(messageIds: string[]): Array<{
    id: number;
    messageId: string;
    sourceGroupJid: string;
    senderJid: string | null;
    rawText: string;
    hasMedia: boolean;
  }> {
    const normalized = Array.from(
      new Set(messageIds.map((id) => id.trim()).filter(Boolean)),
    ).slice(0, 100);
    if (normalized.length === 0) {
      return [];
    }

    const placeholders = normalized.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT id, message_id, source_group_jid, sender_jid, raw_text, has_media
         FROM processed_messages
         WHERE message_id IN (${placeholders})
         ORDER BY id ASC`,
      )
      .all(...normalized) as Array<{
      id: number;
      message_id: string;
      source_group_jid: string;
      sender_jid: string | null;
      raw_text: string;
      has_media: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      messageId: r.message_id,
      sourceGroupJid: r.source_group_jid,
      senderJid: r.sender_jid,
      rawText: r.raw_text,
      hasMedia: r.has_media === 1,
    }));
  }

  listRecentFailedAcceptedMessages(
    maxAgeHours = 6,
    limit = 20,
  ): Array<{
    id: number;
    messageId: string;
    sourceGroupJid: string;
    senderJid: string | null;
    rawText: string;
    hasMedia: boolean;
  }> {
    const cutoff = new Date(Date.now() - Math.max(1, maxAgeHours) * 3600 * 1000).toISOString();
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT pm.id, pm.message_id, pm.source_group_jid, pm.sender_jid, pm.raw_text, pm.has_media
         FROM processed_messages pm
         WHERE pm.filter_status = 'accepted'
           AND pm.created_at >= ?
           AND NOT EXISTS (
             SELECT 1 FROM publications p_ok
             WHERE p_ok.processed_message_id = pm.id
               AND p_ok.status IN ('published', 'skipped_duplicate')
           )
           AND EXISTS (
             SELECT 1 FROM publications p_fail
             WHERE p_fail.processed_message_id = pm.id
               AND p_fail.status IN ('failed', 'queued')
           )
         ORDER BY pm.id ASC
         LIMIT ?`,
      )
      .all(cutoff, safeLimit) as Array<{
      id: number;
      message_id: string;
      source_group_jid: string;
      sender_jid: string | null;
      raw_text: string;
      has_media: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      messageId: r.message_id,
      sourceGroupJid: r.source_group_jid,
      senderJid: r.sender_jid,
      rawText: r.raw_text,
      hasMedia: r.has_media === 1,
    }));
  }

  clearPipelineHistory(): void {
    this.db.exec(`
      DELETE FROM publications;
      DELETE FROM link_conversions;
      DELETE FROM processed_messages;
    `);
  }

  private mapCustomPostRow(row: {
    id: number;
    client_id: string;
    title: string;
    raw_text: string;
    product_url: string;
    converted_url: string | null;
    image_url: string | null;
    schedule_type: CustomPostScheduleType;
    interval_hours: number | null;
    scheduled_at: string | null;
    next_run_at: string | null;
    status: CustomPostStatus;
    last_error: string | null;
    external_message_id: string | null;
    last_published_at: string | null;
    created_at: string;
    updated_at: string;
  }): CustomPostRecord {
    return {
      id: row.id,
      clientId: row.client_id,
      title: row.title,
      rawText: row.raw_text,
      productUrl: row.product_url,
      convertedUrl: row.converted_url,
      imageUrl: row.image_url,
      scheduleType: row.schedule_type,
      intervalHours: row.interval_hours,
      scheduledAt: row.scheduled_at,
      nextRunAt: row.next_run_at,
      status: row.status,
      lastError: row.last_error,
      externalMessageId: row.external_message_id,
      lastPublishedAt: row.last_published_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createCustomPost(input: {
    clientId?: string;
    title: string;
    rawText: string;
    productUrl: string;
    convertedUrl?: string | null;
    imageUrl?: string | null;
    scheduleType: CustomPostScheduleType;
    intervalHours?: number | null;
    scheduledAt?: string | null;
    nextRunAt?: string | null;
    status: CustomPostStatus;
    lastError?: string | null;
    externalMessageId?: string | null;
    lastPublishedAt?: string | null;
  }): CustomPostRecord {
    const now = new Date().toISOString();
    const clientId =
      input.clientId?.trim() ||
      `own_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const res = this.db
      .prepare(
        `INSERT INTO custom_posts (
           client_id,
           title,
           raw_text,
           product_url,
           converted_url,
           image_url,
           schedule_type,
           interval_hours,
           scheduled_at,
           next_run_at,
           status,
           last_error,
           external_message_id,
           last_published_at,
           created_at,
           updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        clientId,
        input.title.trim(),
        input.rawText,
        input.productUrl.trim(),
        input.convertedUrl ?? null,
        input.imageUrl ?? null,
        input.scheduleType,
        input.intervalHours ?? null,
        input.scheduledAt ?? null,
        input.nextRunAt ?? null,
        input.status,
        input.lastError ?? null,
        input.externalMessageId ?? null,
        input.lastPublishedAt ?? null,
        now,
        now,
      );

    return this.getCustomPostById(Number(res.lastInsertRowid))!;
  }

  upsertCustomPostFromCloud(input: {
    clientId: string;
    title: string;
    rawText: string;
    productUrl: string;
    convertedUrl?: string | null;
    imageUrl?: string | null;
    scheduleType: CustomPostScheduleType;
    intervalHours?: number | null;
    scheduledAt?: string | null;
    nextRunAt?: string | null;
    status: CustomPostStatus;
    lastError?: string | null;
    externalMessageId?: string | null;
    lastPublishedAt?: string | null;
  }): CustomPostRecord {
    const now = new Date().toISOString();
    const clientId = input.clientId.trim();
    const existing = this.db
      .prepare('SELECT id FROM custom_posts WHERE client_id = ?')
      .get(clientId) as { id: number } | undefined;

    if (!existing) {
      return this.createCustomPost({
        ...input,
        clientId,
      });
    }

    this.db
      .prepare(
        `UPDATE custom_posts
         SET title = ?,
             raw_text = ?,
             product_url = ?,
             converted_url = COALESCE(?, converted_url),
             image_url = COALESCE(?, image_url),
             schedule_type = ?,
             interval_hours = ?,
             scheduled_at = ?,
             next_run_at = ?,
             status = ?,
             last_error = ?,
             external_message_id = COALESCE(?, external_message_id),
             last_published_at = COALESCE(?, last_published_at),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.title.trim(),
        input.rawText,
        input.productUrl.trim(),
        input.convertedUrl ?? null,
        input.imageUrl ?? null,
        input.scheduleType,
        input.intervalHours ?? null,
        input.scheduledAt ?? null,
        input.nextRunAt ?? null,
        input.status,
        input.lastError ?? null,
        input.externalMessageId ?? null,
        input.lastPublishedAt ?? null,
        now,
        existing.id,
      );

    return this.getCustomPostById(existing.id)!;
  }

  getCustomPostById(id: number): CustomPostRecord | null {
    const row = this.db
      .prepare('SELECT * FROM custom_posts WHERE id = ?')
      .get(id) as Parameters<BotDatabase['mapCustomPostRow']>[0] | undefined;
    return row ? this.mapCustomPostRow(row) : null;
  }

  listCustomPosts(limit = 60): CustomPostRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT * FROM custom_posts ORDER BY id DESC LIMIT ?')
      .all(safeLimit) as Parameters<BotDatabase['mapCustomPostRow']>[0][];
    return rows.map((row) => this.mapCustomPostRow(row));
  }

  listDueCustomPosts(nowIso = new Date().toISOString()): CustomPostRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM custom_posts
         WHERE status = 'scheduled'
           AND next_run_at IS NOT NULL
           AND next_run_at <= ?
         ORDER BY next_run_at ASC
         LIMIT 10`,
      )
      .all(nowIso) as Parameters<BotDatabase['mapCustomPostRow']>[0][];
    return rows.map((row) => this.mapCustomPostRow(row));
  }

  updateCustomPost(
    id: number,
    update: {
      convertedUrl?: string | null;
      status?: CustomPostStatus;
      nextRunAt?: string | null;
      lastError?: string | null;
      externalMessageId?: string | null;
      lastPublishedAt?: string | null;
    },
  ): CustomPostRecord | null {
    const current = this.getCustomPostById(id);
    if (!current) return null;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE custom_posts
         SET converted_url = ?,
             status = ?,
             next_run_at = ?,
             last_error = ?,
             external_message_id = ?,
             last_published_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        update.convertedUrl !== undefined ? update.convertedUrl : current.convertedUrl,
        update.status ?? current.status,
        update.nextRunAt !== undefined ? update.nextRunAt : current.nextRunAt,
        update.lastError !== undefined ? update.lastError : current.lastError,
        update.externalMessageId !== undefined
          ? update.externalMessageId
          : current.externalMessageId,
        update.lastPublishedAt !== undefined
          ? update.lastPublishedAt
          : current.lastPublishedAt,
        now,
        id,
      );

    return this.getCustomPostById(id);
  }

  deleteCustomPost(id: number): boolean {
    const res = this.db.prepare('DELETE FROM custom_posts WHERE id = ?').run(id);
    return res.changes > 0;
  }

  upsertCatalogInboxItems(
    items: PulledMercadoLivreProduct[],
  ): CatalogInboxItemRecord[] {
    if (items.length === 0) return this.listCatalogInboxItems();
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO catalog_inbox (
         item_key,
         item_id,
         title,
         price,
         original_price,
         discount_percent,
         currency_id,
         image_url,
         permalink,
         free_shipping,
         source,
         created_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(item_key) DO UPDATE SET
         item_id = COALESCE(excluded.item_id, catalog_inbox.item_id),
         title = excluded.title,
         price = COALESCE(excluded.price, catalog_inbox.price),
         original_price = COALESCE(excluded.original_price, catalog_inbox.original_price),
         discount_percent = COALESCE(excluded.discount_percent, catalog_inbox.discount_percent),
         currency_id = excluded.currency_id,
         image_url = COALESCE(excluded.image_url, catalog_inbox.image_url),
         permalink = excluded.permalink,
         free_shipping = excluded.free_shipping,
         source = excluded.source,
         created_at = excluded.created_at`,
    );

    const tx = this.db.transaction((batch: PulledMercadoLivreProduct[]) => {
      for (const item of batch) {
        stmt.run(
          item.id,
          item.itemId,
          item.title.trim().slice(0, 200),
          item.price,
          item.originalPrice,
          item.discountPercent,
          item.currencyId || 'BRL',
          item.imageUrl,
          item.permalink.trim(),
          item.freeShipping ? 1 : 0,
          item.source,
          now,
        );
      }
      // Keep inbox bounded to latest 120 items
      this.db
        .prepare(
          `DELETE FROM catalog_inbox
           WHERE id NOT IN (
             SELECT id FROM catalog_inbox ORDER BY id DESC LIMIT 120
           )`,
        )
        .run();
    });

    tx(items);
    return this.listCatalogInboxItems();
  }

  listCatalogInboxItems(limit = 80): CatalogInboxItemRecord[] {
    const safeLimit = Math.max(1, Math.min(120, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT * FROM catalog_inbox ORDER BY id DESC LIMIT ?')
      .all(safeLimit) as Array<{
      id: number;
      item_key: string;
      item_id: string | null;
      title: string;
      price: number | null;
      original_price: number | null;
      discount_percent: number | null;
      currency_id: string;
      image_url: string | null;
      permalink: string;
      free_shipping: number;
      source: PulledProductSource;
      created_at: string;
    }>;

    return rows.map((row) => ({
      inboxId: row.id,
      id: row.item_key,
      itemId: row.item_id,
      title: row.title,
      price: row.price,
      originalPrice: row.original_price,
      discountPercent: row.discount_percent,
      currencyId: row.currency_id,
      imageUrl: row.image_url,
      permalink: row.permalink,
      freeShipping: row.free_shipping === 1,
      source: row.source,
      createdAt: row.created_at,
    }));
  }

  deleteCatalogInboxItem(inboxId: number): boolean {
    const res = this.db.prepare('DELETE FROM catalog_inbox WHERE id = ?').run(inboxId);
    return res.changes > 0;
  }

  clearCatalogInbox(): void {
    this.db.prepare('DELETE FROM catalog_inbox').run();
  }

  close(): void {
    this.db.close();
  }
}
