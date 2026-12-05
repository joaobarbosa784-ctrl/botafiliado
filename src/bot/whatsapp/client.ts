import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  WAMessageStatus,
  type AuthenticationState,
  type ConnectionState as BaileysConnectionState,
  type GroupMetadata,
  type proto,
  type WAMessageKey,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import QRCode from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';
import {
  pullMercadoLivreProductsBySearch,
  pullMercadoLivreProductsFromBulkText,
  pullMercadoLivreProductsFromUrl,
  type CatalogPullResult,
  type PulledMercadoLivreProduct,
} from '../affiliate/catalog-puller.ts';
import {
  assertSafeExternalUrl,
  convertToAffiliateLink,
  fetchOpenGraphMedia,
  prepareWhatsAppImageBuffer,
  resolveEffectiveAffiliateCookie,
  validateMercadoLivreSession,
  verifyAffiliateUrl,
  type AffiliateConversionResult,
  type FetchLike,
  type MercadoLivreSessionValidation,
} from '../affiliate/index.ts';
import type { AppConfig } from '../config/env.ts';
import type {
  BotDatabase,
  BotOperationMode,
  CatalogInboxItemRecord,
  CustomPostRecord,
  CustomPostScheduleType,
  MirrorRuntimeSettings,
} from '../database/index.ts';
import { formatOfferMessage } from '../formatter/index.ts';
import type { LogBuffer } from '../logger/index.ts';
import { MirrorPipeline, type MirrorPipelineResult } from '../mirror/pipeline.ts';
import { OfferPublisherQueue } from '../publisher/index.ts';
import {
  buildSandboxDemoGroups,
  extractCapturedMessage,
  extractMessageText,
  extractMessageTimestampMs,
  formatPhoneFromJid,
  isGroupJid,
  normalizeGroupMetadata,
  normalizeSourceGroupJids,
} from './group-utils.ts';
import { installLibsignalConsoleFilter } from './signal-console-filter.ts';
import type {
  CapturedGroupMessage,
  ConnectionState,
  DiscoveredGroup,
  GroupSelection,
  MinimalWAMessage,
  RawBaileysGroupMetadata,
  SessionMode,
  WhatsAppSnapshot,
} from './types.ts';

export interface OwnPostPreviewResult {
  originalUrl: string;
  resolvedUrl: string | null;
  convertedUrl: string | null;
  verified: boolean;
  title: string | null;
  price: number | null;
  currencyId: string | null;
  imagePreviewDataUrl: string | null;
  suggestedText: string;
  error?: string;
}

export interface ExportedWhatsAppAuthBundle {
  bundleJson: string;
  hash: string;
  fileCount: number;
  phoneLabel: string;
}

export interface SocketWsLike {
  readyState?: number;
  isOpen?: boolean;
  isClosed?: boolean;
  isClosing?: boolean;
  isConnecting?: boolean;
  socket?: { readyState?: number; terminate?: () => void } | null;
  close?: () => Promise<void> | void;
  removeAllListeners?: (event?: string) => void;
}

export interface SocketAdapter {
  user?: { id?: string; name?: string } | undefined;
  ws?: SocketWsLike;
  ev: {
    on(event: string, listener: (...args: any[]) => void): void;
    removeAllListeners?(event?: string): void;
  };
  groupFetchAllParticipating(): Promise<Record<string, RawBaileysGroupMetadata>>;
  sendMessage?(
    jid: string,
    content: {
      text?: string;
      image?: Buffer;
      caption?: string;
      mimetype?: string;
      jpegThumbnail?: Buffer;
      width?: number;
      height?: number;
    },
  ): Promise<{ key?: { id?: string | null }; message?: unknown } | undefined>;
  sendPresenceUpdate?(
    type: 'available' | 'unavailable',
    toJid?: string,
  ): Promise<void>;
  updateMediaMessage?(message: unknown): Promise<unknown>;
  end(error?: Error): Promise<void> | void;
  logout?(msg?: string): Promise<void>;
}

export interface BaileysFactoryDeps {
  createAuthState?: (authDir: string) => Promise<{
    state: AuthenticationState;
    saveCreds: () => Promise<void>;
  }>;
  fetchVersion?: () => Promise<{ version: [number, number, number] }>;
  createSocket?: (options: {
    version: [number, number, number];
    auth: AuthenticationState;
    logger: Logger;
    connectTimeoutMs: number;
    keepAliveIntervalMs?: number;
    cachedGroupMetadata?: (jid: string) => Promise<RawBaileysGroupMetadata | undefined>;
    getMessage?: (key: WAMessageKey) => Promise<proto.IMessage | undefined>;
  }) => SocketAdapter;
  qrToDataUrl?: (qr: string) => Promise<string>;
  fetchFn?: FetchLike;
  watchdogIntervalMs?: number;
  reconnectBaseDelayMs?: number;
  stableConnectionResetMs?: number;
}

const MAX_RECONNECT_ATTEMPTS = 5;
const AUTO_GROUP_SYNC_COOLDOWN_MS = 10 * 60 * 1000;
const RATE_LIMIT_COOLDOWN_MS = 15 * 60 * 1000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 18000;
const DEFAULT_WATCHDOG_INTERVAL_MS = 8000;
const OWN_POST_SCHEDULER_INTERVAL_MS = 15000;
const DEFAULT_STABLE_RESET_MS = 120000;
const VERSION_FETCH_TIMEOUT_MS = 4000;
const VERSION_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const SEND_MESSAGE_TIMEOUT_MS = 60000;
const DEFAULT_QUERY_TIMEOUT_MS = 60000;
const STALE_CONNECTING_LOCK_MS = 35000;
const ACTIVE_PING_IDLE_MS = 20000;
const ACTIVE_PING_TIMEOUT_MS = 8000;
const PROACTIVE_SESSION_REFRESH_MS = 45 * 60 * 1000;
const OFFLINE_APPEND_MAX_AGE_MS = 15 * 60 * 1000;
const MAX_AUTH_BUNDLE_JSON_BYTES = 95000;
const FALLBACK_WA_VERSION: [number, number, number] = [2, 3000, 1043857760];

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function isSocketClosed(sock: SocketAdapter | null): boolean {
  if (!sock?.ws) {
    return false;
  }
  const ws = sock.ws;
  if (ws.isClosed === true || ws.isClosing === true) {
    return true;
  }
  if (typeof ws.isOpen === 'boolean' && ws.isOpen === false && ws.isConnecting !== true) {
    return true;
  }
  if (typeof ws.readyState === 'number' && ws.readyState >= 2) {
    return true;
  }
  if (ws.socket && typeof ws.socket.readyState === 'number' && ws.socket.readyState >= 2) {
    return true;
  }
  return false;
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && err.toLowerCase().includes('rate-overlimit');
  }
  const candidate = err as {
    message?: unknown;
    data?: unknown;
    output?: { statusCode?: unknown };
  };
  const msg = typeof candidate.message === 'string' ? candidate.message.toLowerCase() : '';
  return (
    msg.includes('rate-overlimit') ||
    candidate.data === 429 ||
    candidate.output?.statusCode === 429
  );
}

export class WhatsAppConnectionService {
  private readonly config: AppConfig;
  private readonly db: BotDatabase;
  private readonly logger: Logger;
  private readonly logBuffer: LogBuffer;
  private readonly deps: BaileysFactoryDeps;
  private readonly publisher: OfferPublisherQueue;
  private readonly pipeline: MirrorPipeline;

  private socket: SocketAdapter | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private ownPostsTimer: NodeJS.Timeout | null = null;
  private ownPostsInFlight = false;
  private manualDisconnect = false;
  private isConnecting = false;
  private connectionAttemptSeq = 0;
  private lastGroupsSyncAt = 0;
  private groupsRateLimitedUntil = 0;
  private cachedWaVersion: { version: [number, number, number]; fetchedAt: number } | null = null;
  private lastSocketActivityAt = 0;
  private lastPresencePingAt = 0;
  private lastProactiveRefreshAt = 0;
  private presencePingInFlight = false;
  private retryFailedInFlight = false;
  private warnedMissingSelection = false;
  private cachedAuthRevisionHash: string | null = null;
  private credsSaveChain: Promise<void> = Promise.resolve();
  private readonly rawGroupMetadataCache = new Map<string, RawBaileysGroupMetadata>();
  private readonly sentMessagesCache = new Map<string, proto.IMessage>();
  private readonly connectionWaiters = new Set<(ready: boolean) => void>();

  private readonly serverStartedAt = new Date().toISOString();
  private state: ConnectionState = 'disconnected';
  private mode: SessionMode = 'idle';
  private connectedSince: string | null = null;
  private lastHeartbeatAt: string | null = null;
  private qrDataUrl: string | null = null;
  private qrUpdatedAt: string | null = null;
  private connectedPhone: string | null = null;
  private connectedName: string | null = null;
  private lastError: string | null = null;
  private reconnectAttempt = 0;
  private conflictAttempt = 0;
  private connectingStartedAt = 0;

  constructor(options: {
    config: AppConfig;
    db: BotDatabase;
    logger: Logger;
    logBuffer: LogBuffer;
    deps?: BaileysFactoryDeps;
  }) {
    this.config = options.config;
    this.db = options.db;
    this.logger = options.logger;
    this.logBuffer = options.logBuffer;
    this.deps = options.deps ?? {};

    // Seed initial group selection from environment if DB has none yet
    const existing = this.db.getGroupSelection();
    if (!existing.sourceGroupJid && !existing.targetGroupJid) {
      if (this.config.WA_SOURCE_GROUP_JID || this.config.WA_TARGET_GROUP_JID) {
        this.db.setGroupSelection({
          sourceGroupJid: this.config.WA_SOURCE_GROUP_JID ?? null,
          targetGroupJid: this.config.WA_TARGET_GROUP_JID ?? null,
        });
      }
    }

    // Seed ML_AFFILIATE_COOKIE from environment into encrypted SQLite storage when present
    if (this.config.ML_AFFILIATE_COOKIE) {
      this.db.seedMercadoLivreCredentialsFromEnv({
        rawCookie: this.config.ML_AFFILIATE_COOKIE,
        affiliateTag:
          this.config.ML_AFFILIATE_TAG ?? this.config.ML_AFFILIATE_MATT_WORD,
        csrfToken: this.config.ML_AFFILIATE_CSRF_TOKEN,
      });
    }

    const initialSettings = this.getMirrorSettings();
    this.publisher = new OfferPublisherQueue({
      db: this.db,
      logger: this.logger,
      logBuffer: this.logBuffer,
      minIntervalMs: initialSettings.minIntervalMs,
      duplicateWindowHours: initialSettings.duplicateWindowHours,
      maxRetries: this.config.PUBLISHER_MAX_RETRIES,
      waitForReady: (timeoutMs) => this.waitForConnected(timeoutMs),
      sender: async (targetGroupJid, payload) => {
        if (this.mode === 'sandbox') {
          return { externalMessageId: `sandbox-pub-${Date.now()}` };
        }
        if (!this.socket || this.state !== 'connected' || !this.socket.sendMessage) {
          throw new Error('Sessão WhatsApp não está conectada para enviar mensagens.');
        }
        const activeSocket = this.socket;
        if (payload.imageBuffer) {
          try {
            const sent = await withTimeout(
              activeSocket.sendMessage!(targetGroupJid, {
                image: payload.imageBuffer,
                caption: payload.text,
                mimetype: payload.imageMimetype ?? 'image/jpeg',
                ...(payload.jpegThumbnail ? { jpegThumbnail: payload.jpegThumbnail } : {}),
                ...(payload.imageWidth ? { width: payload.imageWidth } : {}),
                ...(payload.imageHeight ? { height: payload.imageHeight } : {}),
              }),
              SEND_MESSAGE_TIMEOUT_MS,
              'Tempo esgotado ao enviar mídia pelo socket WhatsApp.',
            );
            this.lastSocketActivityAt = Date.now();
            this.cacheSentMessage(sent);
            return { externalMessageId: sent?.key?.id ?? null };
          } catch (err) {
            const msgLower = (
              err instanceof Error ? err.message : String(err)
            ).toLowerCase();
            const isTransientSocketErr =
              this.state !== 'connected' ||
              this.socket !== activeSocket ||
              msgLower.includes('connection') ||
              msgLower.includes('closed') ||
              msgLower.includes('tempo esgotado') ||
              msgLower.includes('timed out') ||
              msgLower.includes('timeout');
            if (isTransientSocketErr) {
              throw err;
            }
            this.pushLog(
              'warn',
              `Falha ao enviar com imagem anexada (${String(err)}); reenviando como texto formatado.`,
            );
          }
        }
        const sent = await withTimeout(
          activeSocket.sendMessage!(targetGroupJid, {
            text: payload.text,
          }),
          SEND_MESSAGE_TIMEOUT_MS,
          'Tempo esgotado ao enviar mensagem pelo socket WhatsApp.',
        );
        this.lastSocketActivityAt = Date.now();
        this.cacheSentMessage(sent);
        return { externalMessageId: sent?.key?.id ?? null };
      },
    });

    this.pipeline = new MirrorPipeline({
      db: this.db,
      logger: this.logger,
      logBuffer: this.logBuffer,
      publisher: this.publisher,
      getSettings: () => this.getMirrorSettings(),
      getWebhookToken: () => this.config.ML_AFFILIATE_WEBHOOK_TOKEN,
      getLinkBuilderAuth: () => this.getEffectiveLinkBuilderAuth(),
      fetchFn: this.deps.fetchFn,
    });

    this.refreshAuthRevisionHash();
    this.startOwnPostsScheduler();
  }

  getEffectiveLinkBuilderAuth(): { cookie?: string; csrfToken?: string } {
    const status = this.db.getMercadoLivreCredentialsStatus();
    const dbCookie = status.hasCookie ? this.db.getDecryptedMercadoLivreCookie() : null;
    const dbCsrf = status.hasCookie ? this.db.getDecryptedMercadoLivreCsrfToken() : null;

    // If explicitly cleared in DB (`source === 'database' && !hasCookie`), respect the operator's removal
    const envCookieFallback =
      status.source === 'database' && !status.hasCookie
        ? null
        : this.config.ML_AFFILIATE_COOKIE ?? null;

    const effectiveCookie = resolveEffectiveAffiliateCookie({
      dbCookie,
      envCookie: envCookieFallback,
    });

    return {
      cookie: effectiveCookie ?? undefined,
      csrfToken: dbCsrf ?? this.config.ML_AFFILIATE_CSRF_TOKEN ?? undefined,
    };
  }

  async saveAffiliateCredentials(input: {
    cookieOrSsid?: string | null;
    affiliateTag?: string | null;
    clearCookie?: boolean;
    validateSession?: boolean;
  }): Promise<{ validation: MercadoLivreSessionValidation | null }> {
    const requestedTag = input.affiliateTag?.trim() || null;

    if (input.clearCookie) {
      this.db.clearMercadoLivreCookie();
      if (requestedTag !== null) {
        this.updateMirrorSettings({ affiliateTag: requestedTag });
      }
      this.pushLog('info', 'SSID do Mercado Livre removido do armazenamento criptografado.');
      return { validation: null };
    }

    const rawCookie = input.cookieOrSsid?.trim() ?? '';
    let validation: MercadoLivreSessionValidation | null = null;

    if (rawCookie) {
      if (input.validateSession !== false) {
        validation = await validateMercadoLivreSession(rawCookie, requestedTag, {
          fetchFn: this.deps.fetchFn,
        });
        if (!validation.valid) {
          throw new Error(
            validation.error ?? 'Não foi possível validar o SSID no Link Builder do Mercado Livre.',
          );
        }
      }

      const resolvedTag =
        requestedTag ?? validation?.activeTag ?? this.getMirrorSettings().affiliateTag;

      const savedStatus = this.db.saveMercadoLivreCredentials({
        cookieOrSsid: rawCookie,
        affiliateTag: resolvedTag,
        source: 'database',
      });

      this.updateMirrorSettings({
        affiliateTag: resolvedTag,
        affiliateMode: 'linkbuilder',
      });

      this.pushLog(
        'info',
        `Credenciais do Mercado Livre salvas e validadas (${savedStatus.cookieMask ?? 'SSID ativo'}${resolvedTag ? ` · etiqueta ${resolvedTag}` : ''}).`,
      );
      return { validation };
    }

    // No new cookie submitted: optionally validate existing stored cookie or just update tag
    const existingAuth = this.getEffectiveLinkBuilderAuth();
    if (input.validateSession && existingAuth.cookie) {
      validation = await validateMercadoLivreSession(existingAuth.cookie, requestedTag, {
        fetchFn: this.deps.fetchFn,
      });
      if (!validation.valid) {
        throw new Error(
          validation.error ?? 'Sessão armazenada inválida ou expirada no Mercado Livre.',
        );
      }
    }

    const resolvedTag = requestedTag ?? validation?.activeTag ?? null;
    if (resolvedTag) {
      this.updateMirrorSettings({ affiliateTag: resolvedTag });
    }
    return { validation };
  }

  getDefaultMirrorSettings(): MirrorRuntimeSettings {
    return {
      mirrorEnabled: this.config.MIRROR_AUTO_START,
      operationMode: 'mirror',
      affiliateMode: this.config.ML_AFFILIATE_MODE,
      affiliateTag:
        this.config.ML_AFFILIATE_TAG ?? this.config.ML_AFFILIATE_MATT_WORD ?? null,
      mattTool: this.config.ML_AFFILIATE_MATT_TOOL ?? null,
      mattWord: this.config.ML_AFFILIATE_MATT_WORD ?? null,
      webhookUrl: this.config.ML_AFFILIATE_WEBHOOK_URL ?? null,
      minIntervalMs: this.config.PUBLISHER_MIN_INTERVAL_MS,
      duplicateWindowHours: this.config.PUBLISHER_DUPLICATE_WINDOW_HOURS,
    };
  }

  getMirrorSettings(): MirrorRuntimeSettings {
    return this.db.getMirrorSettings(this.getDefaultMirrorSettings());
  }

  updateMirrorSettings(partial: Partial<MirrorRuntimeSettings>): MirrorRuntimeSettings {
    const updated = this.db.updateMirrorSettings(partial, this.getDefaultMirrorSettings());
    this.publisher.updateTiming({
      minIntervalMs: updated.minIntervalMs,
      duplicateWindowHours: updated.duplicateWindowHours,
    });
    this.pushLog(
      'info',
      `Configurações atualizadas (espelhamento: ${updated.mirrorEnabled ? 'sim' : 'não'}, modo: ${updated.operationMode ?? 'mirror'}, afiliado: ${updated.affiliateMode}).`,
    );
    return updated;
  }

  private refreshAuthRevisionHash(): string | null {
    try {
      const credsPath = path.join(this.config.resolvedAuthDir, 'creds.json');
      if (!fs.existsSync(credsPath)) {
        this.cachedAuthRevisionHash = null;
        return null;
      }
      const raw = fs.readFileSync(credsPath, 'utf8');
      this.cachedAuthRevisionHash = crypto
        .createHash('sha256')
        .update(raw)
        .digest('hex')
        .slice(0, 24);
      return this.cachedAuthRevisionHash;
    } catch {
      return this.cachedAuthRevisionHash;
    }
  }

  exportAuthBundle(): ExportedWhatsAppAuthBundle | null {
    const authDir = this.config.resolvedAuthDir;
    const credsPath = path.join(authDir, 'creds.json');
    if (!fs.existsSync(credsPath)) {
      return null;
    }

    const entries = fs
      .readdirSync(authDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name);

    const priorityScore = (name: string): number => {
      if (name === 'creds.json') return 0;
      if (name.startsWith('app-state-sync-key-')) return 1;
      if (name.startsWith('app-state-sync-version-')) return 2;
      if (name.startsWith('session-')) return 3;
      if (name.startsWith('sender-key-')) return 4;
      if (name.startsWith('lid-mapping-') || name.startsWith('device-list-')) return 5;
      return 6;
    };

    entries.sort((a, b) => priorityScore(a) - priorityScore(b) || a.localeCompare(b));

    const files: Record<string, string> = {};
    let totalBytes = 32;
    let fileCount = 0;

    for (const fileName of entries) {
      if (!/^[a-zA-Z0-9._-]+$/.test(fileName)) continue;
      const fullPath = path.join(authDir, fileName);
      const content = fs.readFileSync(fullPath, 'utf8');
      const entryCost = fileName.length + content.length + 12;
      if (fileName !== 'creds.json' && totalBytes + entryCost > MAX_AUTH_BUNDLE_JSON_BYTES) {
        continue;
      }
      files[fileName] = content;
      totalBytes += entryCost;
      fileCount += 1;
    }

    if (!files['creds.json']) {
      return null;
    }

    const bundleJson = JSON.stringify({ v: 1, files });
    const hash = crypto
      .createHash('sha256')
      .update(files['creds.json'])
      .digest('hex')
      .slice(0, 24);
    this.cachedAuthRevisionHash = hash;

    return {
      bundleJson,
      hash,
      fileCount,
      phoneLabel: this.connectedPhone ?? 'WhatsApp conectado',
    };
  }

  restoreAuthBundle(bundleJson: string, force = false): boolean {
    if (!bundleJson || typeof bundleJson !== 'string') {
      return false;
    }
    if (this.hasPersistedAuthFiles() && !force) {
      return false;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bundleJson);
    } catch {
      return false;
    }

    if (!parsed || typeof parsed !== 'object') {
      return false;
    }

    const candidate = parsed as { v?: number; files?: Record<string, unknown> };
    if (candidate.v !== 1 || !candidate.files || typeof candidate.files !== 'object') {
      return false;
    }

    const credsRaw = candidate.files['creds.json'];
    if (typeof credsRaw !== 'string' || !credsRaw.trim()) {
      return false;
    }

    fs.mkdirSync(this.config.resolvedAuthDir, { recursive: true });
    let restoredCount = 0;
    for (const [fileName, content] of Object.entries(candidate.files)) {
      if (
        !/^[a-zA-Z0-9._-]+\.json$/.test(fileName) ||
        fileName.includes('..') ||
        typeof content !== 'string'
      ) {
        continue;
      }
      const targetPath = path.join(this.config.resolvedAuthDir, fileName);
      fs.writeFileSync(targetPath, content, 'utf8');
      restoredCount += 1;
    }

    if (restoredCount === 0) {
      return false;
    }

    this.refreshAuthRevisionHash();
    this.pushLog(
      'info',
      `Sessão WhatsApp (${restoredCount} arquivo(s)) restaurada automaticamente da nuvem sem precisar de novo QR Code.`,
    );
    return true;
  }

  async hydrateFromCloud(input: {
    mirrorEnabled?: boolean;
    operationMode?: BotOperationMode;
    affiliateMode?: MirrorRuntimeSettings['affiliateMode'];
    affiliateTag?: string | null;
    mattTool?: string | null;
    mattWord?: string | null;
    webhookUrl?: string | null;
    minIntervalMs?: number;
    duplicateWindowHours?: number;
    sourceGroupJid?: string | null;
    sourceGroupJids?: string[];
    targetGroupJid?: string | null;
    botDesiredActive?: boolean;
    cookieOrSsid?: string | null;
    whatsappAuthBackupJson?: string | null;
    customPosts?: Array<{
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
      status: 'scheduled' | 'published' | 'paused' | 'failed';
      lastError?: string | null;
      externalMessageId?: string | null;
      lastPublishedAt?: string | null;
    }>;
  }): Promise<WhatsAppSnapshot> {
    if (input.whatsappAuthBackupJson && !this.hasPersistedAuthFiles()) {
      this.restoreAuthBundle(input.whatsappAuthBackupJson, false);
    }

    const currentSelection = this.db.getGroupSelection();
    const nextSources =
      input.sourceGroupJids !== undefined
        ? normalizeSourceGroupJids({ sourceGroupJids: input.sourceGroupJids })
        : input.sourceGroupJid !== undefined
          ? normalizeSourceGroupJids({ sourceGroupJid: input.sourceGroupJid })
          : normalizeSourceGroupJids(currentSelection);
    const nextTarget =
      input.targetGroupJid !== undefined
        ? input.targetGroupJid?.trim() || null
        : currentSelection.targetGroupJid;

    const validSources = nextTarget
      ? nextSources.filter((jid) => jid !== nextTarget)
      : nextSources;

    this.db.setGroupSelection({
      sourceGroupJid: validSources[0] ?? null,
      sourceGroupJids: validSources,
      targetGroupJid: nextTarget,
    });
    this.warnedMissingSelection = false;

    const partialSettings: Partial<MirrorRuntimeSettings> = {};
    if (typeof input.mirrorEnabled === 'boolean') partialSettings.mirrorEnabled = input.mirrorEnabled;
    if (input.operationMode !== undefined) partialSettings.operationMode = input.operationMode;
    if (input.affiliateMode !== undefined) partialSettings.affiliateMode = input.affiliateMode;
    if (input.affiliateTag !== undefined) {
      partialSettings.affiliateTag = input.affiliateTag?.trim() || null;
    }
    if (input.mattTool !== undefined) partialSettings.mattTool = input.mattTool?.trim() || null;
    if (input.mattWord !== undefined) partialSettings.mattWord = input.mattWord?.trim() || null;
    if (input.webhookUrl !== undefined) {
      partialSettings.webhookUrl = input.webhookUrl?.trim() || null;
    }
    if (typeof input.minIntervalMs === 'number') partialSettings.minIntervalMs = input.minIntervalMs;
    if (typeof input.duplicateWindowHours === 'number') {
      partialSettings.duplicateWindowHours = input.duplicateWindowHours;
    }

    if (Object.keys(partialSettings).length > 0) {
      this.updateMirrorSettings(partialSettings);
    }

    if (input.cookieOrSsid?.trim()) {
      this.db.saveMercadoLivreCredentials({
        cookieOrSsid: input.cookieOrSsid.trim(),
        affiliateTag:
          input.affiliateTag?.trim() ||
          this.getMirrorSettings().affiliateTag ||
          null,
        source: 'database',
      });
    }

    if (Array.isArray(input.customPosts)) {
      for (const post of input.customPosts) {
        if (!post.clientId || !post.rawText || !post.productUrl) continue;
        this.db.upsertCustomPostFromCloud(post);
      }
    }

    if (typeof input.botDesiredActive === 'boolean') {
      this.db.setBotDesiredActive(input.botDesiredActive);
      if (input.botDesiredActive && this.state === 'disconnected' && this.hasPersistedAuthFiles()) {
        this.autoStartIfDesired();
      }
    }

    this.pushLog(
      'info',
      'Sessão, IDs de afiliado, grupos e postagens hidratados a partir da nuvem (Firebase Firestore).',
    );
    return this.getSnapshot();
  }

  async testAffiliateConversion(url: string): Promise<AffiliateConversionResult> {
    const settings = this.getMirrorSettings();
    const linkBuilderAuth = this.getEffectiveLinkBuilderAuth();
    return convertToAffiliateLink(
      url,
      {
        mode: settings.affiliateMode,
        affiliateTag: settings.affiliateTag,
        linkBuilderCookie: linkBuilderAuth.cookie ?? null,
        linkBuilderCsrfToken: linkBuilderAuth.csrfToken ?? null,
        mattTool: settings.mattTool,
        mattWord: settings.mattWord,
        webhookUrl: settings.webhookUrl,
        webhookToken: this.config.ML_AFFILIATE_WEBHOOK_TOKEN ?? null,
      },
      { fetchFn: this.deps.fetchFn },
    );
  }

  hasPersistedSession(): boolean {
    return this.hasPersistedAuthFiles();
  }

  private hasPersistedAuthFiles(): boolean {
    const credsPath = path.join(this.config.resolvedAuthDir, 'creds.json');
    return fs.existsSync(credsPath);
  }

  private hasRegisteredCreds(): boolean {
    const credsPath = path.join(this.config.resolvedAuthDir, 'creds.json');
    try {
      if (!fs.existsSync(credsPath)) {
        return false;
      }
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8')) as {
        registered?: boolean;
      };
      return parsed?.registered === true;
    } catch {
      return false;
    }
  }

  private pushLog(level: 'info' | 'warn' | 'error' | 'debug', message: string): void {
    this.logBuffer.push(level, 'whatsapp', message);
    this.logger[level]({ module: 'whatsapp' }, message);
  }

  isBotDesiredActive(): boolean {
    const defaultActive =
      this.config.WA_AUTO_CONNECT &&
      this.config.MIRROR_AUTO_START &&
      this.hasPersistedAuthFiles();
    return this.db.getBotDesiredActive(defaultActive);
  }

  getSnapshot(): WhatsAppSnapshot {
    const settings = this.getMirrorSettings();
    const credStatus = this.db.getMercadoLivreCredentialsStatus();
    const effectiveAuth = this.getEffectiveLinkBuilderAuth();
    const hasCookie = Boolean(effectiveAuth.cookie);
    const botDesiredActive = this.isBotDesiredActive();
    const botRunning =
      botDesiredActive &&
      this.state === 'connected' &&
      settings.mirrorEnabled;

    return {
      state: this.state,
      mode: this.mode,
      botDesiredActive,
      botRunning,
      connectedSince: this.connectedSince,
      lastHeartbeatAt: this.lastHeartbeatAt,
      serverStartedAt: this.serverStartedAt,
      qrDataUrl: this.qrDataUrl,
      qrUpdatedAt: this.qrUpdatedAt,
      connectedPhone: this.connectedPhone,
      connectedName: this.connectedName,
      lastError: this.lastError,
      reconnectAttempt: this.reconnectAttempt,
      hasPersistedAuth: this.hasPersistedAuthFiles(),
      authRevisionHash: this.cachedAuthRevisionHash,
      selection: this.db.getGroupSelection(),
      groups: this.db.listGroups(),
      capturedEvents: this.db.listCapturedEvents(40),
      mirrorSettings: {
        ...settings,
        operationMode: settings.operationMode ?? 'mirror',
        hasWebhookToken: Boolean(this.config.ML_AFFILIATE_WEBHOOK_TOKEN),
        hasLinkBuilderCookie: hasCookie,
        affiliateCookieMask: hasCookie ? credStatus.cookieMask ?? '••••••' : null,
        affiliateCookieSource: hasCookie ? credStatus.source : 'none',
      },
      mirrorStats: this.db.getMirrorStats(),
      mirrorActivity: this.db.listMirrorActivity(50),
      customPosts: this.db.listCustomPosts(60),
      catalogInbox: this.db.listCatalogInboxItems(80),
      updatedAt: new Date().toISOString(),
    };
  }

  async activateBot(): Promise<WhatsAppSnapshot> {
    this.db.setBotDesiredActive(true);
    const settings = this.getMirrorSettings();
    if (!settings.mirrorEnabled) {
      this.updateMirrorSettings({ mirrorEnabled: true });
    }
    this.manualDisconnect = false;
    this.startWatchdog();

    if (
      this.mode !== 'sandbox' &&
      this.state !== 'connected' &&
      this.state !== 'connecting' &&
      this.state !== 'qr_ready'
    ) {
      await this.connect();
    } else if (this.state === 'connected') {
      this.lastHeartbeatAt = new Date().toISOString();
      if (this.getMirrorSettings().mirrorEnabled) {
        void this.retryRecentFailedPublications();
      }
    }

    this.pushLog(
      'info',
      'Bot ativado para execução contínua em segundo plano no servidor.',
    );
    return this.getSnapshot();
  }

  async pauseBot(): Promise<WhatsAppSnapshot> {
    this.db.setBotDesiredActive(false);
    const settings = this.getMirrorSettings();
    if (settings.mirrorEnabled) {
      this.updateMirrorSettings({ mirrorEnabled: false });
    }
    this.stopWatchdog();
    await this.disconnect();
    this.pushLog(
      'info',
      'Bot pausado pelo operador. Credenciais mantidas salvas para retomada rápida.',
    );
    return this.getSnapshot();
  }

  autoStartIfDesired(): void {
    if (this.isBotDesiredActive() && this.hasPersistedAuthFiles()) {
      this.pushLog(
        'info',
        'Sessão salva e modo ativo detectados; iniciando bot automaticamente em segundo plano.',
      );
      this.startWatchdog();
      void this.connect();
    }
  }

  async connect(): Promise<WhatsAppSnapshot> {
    if (this.isConnecting || this.state === 'connected' || this.state === 'qr_ready') {
      if (this.mode === 'baileys') {
        return this.getSnapshot();
      }
    }

    const attemptSeq = ++this.connectionAttemptSeq;
    this.isConnecting = true;
    this.connectingStartedAt = Date.now();
    this.clearReconnectTimer();

    try {
      await this.teardownSocket();
      if (this.connectionAttemptSeq !== attemptSeq || this.manualDisconnect) {
        return this.getSnapshot();
      }

      this.db.setBotDesiredActive(true);
      this.manualDisconnect = false;
      this.mode = 'baileys';
      this.state = 'connecting';
      this.lastError = null;
      this.qrDataUrl = null;
      this.qrUpdatedAt = null;
      this.startWatchdog();
      this.pushLog('info', 'Iniciando conexão persistente com WhatsApp Web via Baileys...');

      fs.mkdirSync(this.config.resolvedAuthDir, { recursive: true });

      const authFactory =
        this.deps.createAuthState ?? ((dir: string) => useMultiFileAuthState(dir));
      const { state: authState, saveCreds } = await authFactory(
        this.config.resolvedAuthDir,
      );
      if (this.connectionAttemptSeq !== attemptSeq || this.manualDisconnect) {
        return this.getSnapshot();
      }

      let version: [number, number, number] = FALLBACK_WA_VERSION;
      if (this.deps.fetchVersion) {
        const res = await withTimeout(
          this.deps.fetchVersion(),
          VERSION_FETCH_TIMEOUT_MS,
          'Timeout ao obter versão do WhatsApp Web.',
        );
        version = res.version;
      } else if (
        this.cachedWaVersion &&
        Date.now() - this.cachedWaVersion.fetchedAt < VERSION_CACHE_TTL_MS
      ) {
        version = this.cachedWaVersion.version;
      } else {
        try {
          const latest = await withTimeout(
            fetchLatestBaileysVersion(),
            VERSION_FETCH_TIMEOUT_MS,
            'Timeout ao consultar versão mais recente do WhatsApp Web.',
          );
          version = latest.version;
          this.cachedWaVersion = { version, fetchedAt: Date.now() };
        } catch (err) {
          this.pushLog(
            'warn',
            `Falha ao consultar versão mais recente do WhatsApp Web; usando fallback seguro. (${String(err)})`,
          );
        }
      }

      if (this.connectionAttemptSeq !== attemptSeq || this.manualDisconnect) {
        return this.getSnapshot();
      }

      if (!this.deps.createSocket) {
        installLibsignalConsoleFilter((summary) => {
          this.logBuffer.push(
            'debug',
            'baileys',
            `Sessão Signal em ressincronização automática (${summary})`,
          );
        });
      }

      const baileysLogger = this.createBaileysLogger();
      const cachedGroupMetadata = async (
        jid: string,
      ): Promise<RawBaileysGroupMetadata | undefined> => {
        const cached = this.rawGroupMetadataCache.get(jid.trim());
        if (cached) {
          return cached;
        }
        return undefined;
      };
      const getMessage = async (
        key: WAMessageKey,
      ): Promise<proto.IMessage | undefined> => {
        const id = key?.id?.trim();
        return id ? this.sentMessagesCache.get(id) : undefined;
      };

      const cachedAuthState: AuthenticationState = this.deps.createSocket
        ? authState
        : {
            creds: authState.creds,
            keys: makeCacheableSignalKeyStore(
              authState.keys,
              baileysLogger as unknown as WASocket['logger'],
            ),
          };

      const sock: SocketAdapter = this.deps.createSocket
        ? this.deps.createSocket({
            version,
            auth: cachedAuthState,
            logger: baileysLogger,
            connectTimeoutMs: this.config.WA_CONNECT_TIMEOUT_MS,
            keepAliveIntervalMs: DEFAULT_KEEPALIVE_INTERVAL_MS,
            cachedGroupMetadata,
            getMessage,
          })
        : (makeWASocket({
            version,
            auth: cachedAuthState,
            logger: baileysLogger as unknown as WASocket['logger'],
            browser: Browsers.ubuntu('Chrome'),
            connectTimeoutMs: this.config.WA_CONNECT_TIMEOUT_MS,
            keepAliveIntervalMs: DEFAULT_KEEPALIVE_INTERVAL_MS,
            defaultQueryTimeoutMs: DEFAULT_QUERY_TIMEOUT_MS,
            retryRequestDelayMs: 500,
            syncFullHistory: false,
            markOnlineOnConnect: false,
            generateHighQualityLinkPreview: false,
            enableAutoSessionRecreation: true,
            enableRecentMessageCache: true,
            shouldIgnoreJid: (jid: string) =>
              jid === 'status@broadcast' ||
              jid.endsWith('@broadcast') ||
              jid.endsWith('@newsletter'),
            cachedGroupMetadata: cachedGroupMetadata as unknown as (
              jid: string,
            ) => Promise<GroupMetadata | undefined>,
            getMessage,
          }) as unknown as SocketAdapter);

      this.socket = sock;
      this.lastSocketActivityAt = Date.now();
      this.bindSocketEvents(sock, saveCreds);
      return this.getSnapshot();
    } catch (err) {
      if (this.connectionAttemptSeq !== attemptSeq) {
        return this.getSnapshot();
      }
      this.connectingStartedAt = 0;
      this.state = 'error';
      this.lastError =
        err instanceof Error ? err.message : 'Erro desconhecido ao iniciar Baileys.';
      this.pushLog('error', `Erro ao iniciar conexão Baileys: ${this.lastError}`);
      if (this.isBotDesiredActive() && !this.manualDisconnect) {
        this.scheduleReconnect(3000);
      }
      return this.getSnapshot();
    } finally {
      if (this.connectionAttemptSeq === attemptSeq) {
        this.isConnecting = false;
      }
    }
  }

  private cacheSentMessage(sent: unknown): void {
    if (!sent || typeof sent !== 'object') return;
    const candidate = sent as {
      key?: { id?: string | null };
      message?: proto.IMessage | null;
    };
    const id = candidate.key?.id?.trim();
    if (!id || !candidate.message) return;
    this.sentMessagesCache.set(id, candidate.message);
    if (this.sentMessagesCache.size > 200) {
      const oldestKey = this.sentMessagesCache.keys().next().value;
      if (oldestKey) {
        this.sentMessagesCache.delete(oldestKey);
      }
    }
  }

  private createBaileysLogger(): Logger {
    const targetLevel = this.config.LOG_LEVEL === 'silent' ? 'silent' : 'warn';
    const base = this.logger.child({ module: 'baileys' }, { level: targetLevel });

    const compactFirstLine = (text: string): string | null => {
      const firstLine = text.split('\n')[0]?.trim() ?? '';
      return firstLine ? firstLine.slice(0, 200) : null;
    };

    const extractErrDetail = (val: unknown): string | null => {
      if (!val) return null;
      if (typeof val === 'string') return compactFirstLine(val);
      if (val instanceof Error) return compactFirstLine(val.message || val.name);
      if (typeof val === 'object') {
        const msg = (val as { message?: unknown }).message;
        if (typeof msg === 'string' && msg.trim()) return compactFirstLine(msg);
        const name = (val as { name?: unknown }).name;
        if (typeof name === 'string' && name.trim()) return compactFirstLine(name);
      }
      return null;
    };

    const parseBaileysErrorContext = (args: unknown[]) => {
      let textMsg = '';
      let streamCode: string | null = null;
      let reasonTag: string | null = null;
      let errDetail: string | null = null;
      let senderInfo: string | null = null;
      let messageTypeInfo: string | null = null;
      let hasStreamErrorNode = false;
      const sanitizedArgs: unknown[] = [];

      // Collect literal string message arguments first so long nested err.message values
      // never truncate Baileys' own message label (e.g. "failed to decrypt message").
      const stringParts: string[] = [];
      for (const arg of args) {
        if (typeof arg === 'string' && arg.trim()) {
          stringParts.push(arg.trim());
        }
      }

      for (const arg of args) {
        if (typeof arg === 'string') {
          sanitizedArgs.push(arg);
          continue;
        }
        if (arg && typeof arg === 'object') {
          const obj = arg as {
            msg?: unknown;
            err?: unknown;
            error?: unknown;
            message?: unknown;
            sender?: unknown;
            messageType?: unknown;
            msgId?: unknown;
            node?: unknown;
            isSessionRecordError?: unknown;
            reasonNode?: { tag?: unknown; attrs?: { code?: unknown } };
            fullErrorNode?: {
              tag?: unknown;
              attrs?: { code?: unknown };
              content?: Array<{ tag?: unknown; attrs?: { code?: unknown } }> | unknown;
            };
            [key: string]: unknown;
          };

          if (!errDetail) {
            errDetail = extractErrDetail(obj.err) ?? extractErrDetail(obj.error);
          }
          if (!senderInfo && typeof obj.sender === 'string' && obj.sender.trim()) {
            senderInfo = obj.sender.trim();
          }
          if (!messageTypeInfo && typeof obj.messageType === 'string' && obj.messageType.trim()) {
            messageTypeInfo = obj.messageType.trim();
          }

          if (obj.fullErrorNode?.tag === 'stream:error') {
            hasStreamErrorNode = true;
            if (obj.fullErrorNode.attrs?.code !== undefined) {
              streamCode = String(obj.fullErrorNode.attrs.code);
            }
            if (Array.isArray(obj.fullErrorNode.content) && obj.fullErrorNode.content.length > 0) {
              const firstChild = obj.fullErrorNode.content[0] as {
                tag?: unknown;
                attrs?: { code?: unknown };
              };
              if (typeof firstChild?.tag === 'string') {
                reasonTag = firstChild.tag;
              }
              if (!streamCode && firstChild?.attrs?.code !== undefined) {
                streamCode = String(firstChild.attrs.code);
              }
            }
          }

          if (!reasonTag && typeof obj.reasonNode?.tag === 'string') {
            reasonTag = obj.reasonNode.tag;
          }
          if (!streamCode && obj.reasonNode?.attrs?.code !== undefined) {
            streamCode = String(obj.reasonNode.attrs.code);
          }

          if (stringParts.length === 0 && !textMsg) {
            if (typeof obj.msg === 'string') textMsg = obj.msg;
            else if (errDetail) textMsg = errDetail;
            else if (typeof obj.message === 'string') textMsg = obj.message;
          }

          // Strip bulky XML trees, raw Error objects/stacks, errorType, and error-named booleans
          // so Pino never prints `fullErrorNode`, `node`, `error: {}`, `errorType: "Error"`, or stack dumps.
          if (
            'fullErrorNode' in obj ||
            'reasonNode' in obj ||
            'node' in obj ||
            'error' in obj ||
            'err' in obj ||
            'errorType' in obj ||
            'isSessionRecordError' in obj
          ) {
            const rest = { ...obj };
            delete rest.fullErrorNode;
            delete rest.reasonNode;
            delete rest.node;
            delete rest.errorType;
            delete rest.isSessionRecordError;
            if ('error' in rest) {
              delete rest.error;
              if (errDetail) rest.reason = errDetail;
            }
            if ('err' in rest) {
              delete rest.err;
              if (errDetail) rest.reason = errDetail;
            }
            if (streamCode) rest.streamCode = streamCode;
            if (reasonTag) rest.reasonTag = reasonTag;
            sanitizedArgs.push(rest);
          } else {
            sanitizedArgs.push(arg);
          }
        } else {
          sanitizedArgs.push(arg);
        }
      }

      const fullRawText = (stringParts.length > 0 ? stringParts.join(' ') : textMsg).trim();
      const trimmedText = fullRawText.slice(0, 240);
      const lowerText = fullRawText.toLowerCase();
      const isStreamErrorEvent =
        hasStreamErrorNode ||
        lowerText.includes('stream errored out') ||
        lowerText.includes('stream:error');
      const isSignalDecryptRetryEvent =
        lowerText.includes('transaction failed, rolling back') ||
        lowerText.includes('failed to decrypt message') ||
        lowerText.includes('failed to process sender key distribution message') ||
        lowerText.includes('failed to decrypt event response') ||
        lowerText.includes('failed to decrypt poll vote');
      const isScheduledPhoneRetryWarn =
        lowerText.includes('failed to send scheduled phone request') ||
        lowerText.includes('failed to check session recreation');
      const isTransientRetryOrHandlingEvent =
        lowerText.includes('error in handling message') ||
        lowerText.includes('failed to send retry') ||
        lowerText.includes('failed to ack message') ||
        lowerText.includes('failed to ack receipt') ||
        lowerText.includes('failed to ack notification') ||
        lowerText.includes('failed to request placeholder resend') ||
        lowerText.includes('blocked on missing key') ||
        lowerText.includes('failed to sync') ||
        lowerText.includes('failed to find key') ||
        (errDetail?.toLowerCase().includes('failed to find key') ?? false);
      const isRecoverableTransportError =
        isStreamErrorEvent ||
        isSignalDecryptRetryEvent ||
        isTransientRetryOrHandlingEvent ||
        lowerText.includes('connection errored') ||
        lowerText.includes('websocket error') ||
        lowerText.includes('error in sending message') ||
        lowerText.includes('timed out');

      return {
        textMsg: trimmedText,
        streamCode,
        reasonTag,
        errDetail,
        senderInfo,
        messageTypeInfo,
        isStreamErrorEvent,
        isSignalDecryptRetryEvent,
        isScheduledPhoneRetryWarn,
        isTransientRetryOrHandlingEvent,
        isRecoverableTransportError,
        sanitizedArgs,
      };
    };

    const emitToBuffer = (level: 'info' | 'warn' | 'error' | 'debug', summary: string) => {
      if (this.config.LOG_LEVEL === 'silent' || !summary) return;
      this.logBuffer.push(level, 'baileys', summary);
    };

    const wrap = (target: Logger): Logger =>
      new Proxy(target, {
        get(obj, prop, receiver) {
          if (prop === 'warn') {
            return (...args: unknown[]) => {
              const ctx = parseBaileysErrorContext(args);
              if (ctx.isScheduledPhoneRetryWarn || ctx.isTransientRetryOrHandlingEvent) {
                const debugMsg = ctx.errDetail
                  ? `Sincronização/reenvio Baileys adiado (${ctx.errDetail}).`
                  : 'Sincronização/reenvio Baileys adiado.';
                emitToBuffer('debug', debugMsg);
                if (typeof obj.debug === 'function') {
                  return obj.debug({ reason: ctx.errDetail ?? 'baileys-retry-warn' }, debugMsg);
                }
                return;
              }
              if (ctx.textMsg) {
                emitToBuffer('warn', ctx.textMsg);
              }
              return (obj.warn as (...a: unknown[]) => void).apply(
                obj,
                ctx.sanitizedArgs.length > 0 ? ctx.sanitizedArgs : args,
              );
            };
          }
          if (prop === 'error' || prop === 'fatal') {
            return (...args: unknown[]) => {
              const ctx = parseBaileysErrorContext(args);
              if (ctx.isStreamErrorEvent) {
                const detail = ctx.streamCode ?? ctx.reasonTag ?? 'reconexão automática';
                if (ctx.streamCode === '515' || ctx.reasonTag === 'restartRequired') {
                  emitToBuffer('info', `Stream WhatsApp reiniciando pós-pareamento (${detail}).`);
                  if (typeof obj.debug === 'function') {
                    return obj.debug(
                      { streamCode: ctx.streamCode ?? '515', reasonTag: ctx.reasonTag ?? 'restartRequired' },
                      `Stream WhatsApp reiniciando pós-pareamento (${detail})`,
                    );
                  }
                  return;
                }
                const warnMsg = `Stream WhatsApp encerrado (${detail}); recuperação automática acionada.`;
                emitToBuffer('warn', warnMsg);
                return obj.warn(
                  { streamCode: ctx.streamCode, reasonTag: ctx.reasonTag },
                  warnMsg,
                );
              }

              if (ctx.isSignalDecryptRetryEvent) {
                const lower = ctx.textMsg.toLowerCase();
                if (lower.includes('transaction failed, rolling back')) {
                  const debugMsg = ctx.errDetail
                    ? `Transação Signal revertida (${ctx.errDetail}); aguardando ressincronização de chave.`
                    : 'Transação Signal revertida; aguardando ressincronização automática de chave.';
                  if (typeof obj.debug === 'function') {
                    obj.debug({ reason: ctx.errDetail ?? 'signal-retry' }, debugMsg);
                  }
                  return;
                }
                const sourceLabel = ctx.senderInfo ?? ctx.messageTypeInfo ?? 'sessão Signal';
                const detailSuffix = ctx.errDetail ? ` · ${ctx.errDetail}` : '';
                const warnMsg = `Falha transitória ao descriptografar mensagem (${sourceLabel}${detailSuffix}); solicitando reenvio de chave.`;
                emitToBuffer('warn', warnMsg);
                return obj.warn(warnMsg);
              }

              if (ctx.isTransientRetryOrHandlingEvent) {
                const detailSuffix = ctx.errDetail ? ` (${ctx.errDetail})` : '';
                const summary = `Evento transitório no recebimento/reenvio WhatsApp${detailSuffix}; aguardando próxima sincronização.`;
                emitToBuffer('debug', summary);
                if (typeof obj.debug === 'function') {
                  return obj.debug({ reason: ctx.errDetail ?? 'transient-message-handling' }, summary);
                }
                return;
              }

              if (ctx.isRecoverableTransportError) {
                const warnSummary = ctx.textMsg || 'Erro transitório no transporte Baileys.';
                emitToBuffer('warn', warnSummary);
                return (obj.warn as (...a: unknown[]) => void).apply(
                  obj,
                  ctx.sanitizedArgs.length > 0 ? ctx.sanitizedArgs : [warnSummary],
                );
              }

              if (ctx.textMsg) {
                emitToBuffer('error', ctx.textMsg);
              }
              const fn = obj[prop] as (...a: unknown[]) => void;
              return fn.apply(obj, ctx.sanitizedArgs.length > 0 ? ctx.sanitizedArgs : args);
            };
          }
          if (prop === 'child') {
            return (
              bindings: Record<string, unknown>,
              opts?: Record<string, unknown>,
            ) => wrap(obj.child(bindings, opts));
          }
          const value = Reflect.get(obj, prop, receiver);
          return typeof value === 'function' ? value.bind(obj) : value;
        },
      });

    return wrap(base);
  }

  private bindSocketEvents(
    sock: SocketAdapter,
    saveCreds: () => Promise<void>,
  ): void {
    sock.ev.on('creds.update', () => {
      if (this.socket === sock) {
        this.lastSocketActivityAt = Date.now();
      }
      this.credsSaveChain = this.credsSaveChain
        .then(async () => {
          await saveCreds();
          this.refreshAuthRevisionHash();
        })
        .catch((err: unknown) => {
          this.pushLog('error', `Falha ao persistir credenciais da sessão: ${String(err)}`);
        });
    });

    sock.ev.on('connection.update', (update: Partial<BaileysConnectionState>) => {
      if (this.socket === sock) {
        this.lastSocketActivityAt = Date.now();
      }
      void this.handleConnectionUpdate(sock, update);
    });

    sock.ev.on(
      'messages.upsert',
      (payload: { type?: string; messages?: MinimalWAMessage[] }) => {
        if (this.socket === sock) {
          this.lastSocketActivityAt = Date.now();
        }
        const rawMessages = Array.isArray(payload.messages) ? payload.messages : [];
        if (rawMessages.length === 0) {
          return;
        }
        if (payload.type && payload.type !== 'notify' && payload.type !== 'append') {
          return;
        }

        if (payload.type === 'append') {
          const now = Date.now();
          const recentMessages = rawMessages.filter((msg) => {
            const tsMs = extractMessageTimestampMs(msg);
            return tsMs === null || now - tsMs <= OFFLINE_APPEND_MAX_AGE_MS;
          });
          if (recentMessages.length > 0) {
            this.handleIncomingMessages(recentMessages);
          }
          return;
        }

        this.handleIncomingMessages(rawMessages);
      },
    );

    sock.ev.on(
      'messages.update',
      (
        updates: Array<{
          key?: { id?: string | null; remoteJid?: string | null; fromMe?: boolean | null };
          update?: { status?: number | null; messageStubParameters?: string[] | null };
        }>,
      ) => {
        if (!Array.isArray(updates)) return;
        for (const entry of updates) {
          const status = entry?.update?.status;
          if (status === WAMessageStatus.ERROR) {
            const target = entry?.key?.remoteJid ?? 'grupo desconhecido';
            const msgId = entry?.key?.id ?? 'sem-id';
            const stubInfo = entry?.update?.messageStubParameters?.filter(Boolean).join(', ');
            this.pushLog(
              'warn',
              `WhatsApp recusou ou falhou ao entregar mensagem ${msgId} em ${target}${stubInfo ? ` (${stubInfo})` : ''}. Verifique se o bot é administrador/tem permissão para enviar links no grupo de destino.`,
            );
          }
        }
      },
    );

    sock.ev.on('groups.upsert', (groups: RawBaileysGroupMetadata[]) => {
      if (!Array.isArray(groups) || groups.length === 0) return;
      const botJid = sock.user?.id ?? null;
      const normalized: DiscoveredGroup[] = [];
      for (const raw of groups) {
        if (raw?.id && isGroupJid(raw.id)) {
          this.rawGroupMetadataCache.set(raw.id.trim(), raw);
        }
        const g = normalizeGroupMetadata(raw, botJid);
        if (g) normalized.push(g);
      }
      if (normalized.length > 0) {
        this.db.upsertGroups(normalized);
      }
    });

    sock.ev.on('groups.update', (updates: Partial<RawBaileysGroupMetadata>[]) => {
      if (!Array.isArray(updates) || updates.length === 0) return;
      const botJid = sock.user?.id ?? null;
      const normalized: DiscoveredGroup[] = [];
      for (const partial of updates) {
        const jid = partial?.id?.trim();
        if (!jid || !isGroupJid(jid)) continue;
        const existing = this.rawGroupMetadataCache.get(jid);
        if (existing) {
          const merged: RawBaileysGroupMetadata = { ...existing, ...partial, id: jid };
          this.rawGroupMetadataCache.set(jid, merged);
          const g = normalizeGroupMetadata(merged, botJid);
          if (g) normalized.push(g);
        }
      }
      if (normalized.length > 0) {
        this.db.upsertGroups(normalized);
      }
    });

    sock.ev.on(
      'group-participants.update',
      (event: { id?: string; participants?: unknown[]; action?: string }) => {
        const jid = event?.id?.trim();
        if (jid) {
          this.rawGroupMetadataCache.delete(jid);
        }
      },
    );
  }

  private async handleConnectionUpdate(
    sock: SocketAdapter,
    update: Partial<BaileysConnectionState>,
  ): Promise<void> {
    if (this.socket !== sock) {
      return;
    }

    if (update.qr) {
      try {
        const toDataUrl =
          this.deps.qrToDataUrl ??
          ((rawQr: string) =>
            QRCode.toDataURL(rawQr, {
              width: 320,
              margin: 2,
              color: { dark: '#0F172A', light: '#FFFFFF' },
            }));

        this.qrDataUrl = await toDataUrl(update.qr);
        this.qrUpdatedAt = new Date().toISOString();
        this.state = 'qr_ready';
        this.lastError = null;
        this.pushLog(
          'info',
          'QR Code gerado. Escaneie via WhatsApp > Aparelhos Conectados.',
        );

        if (this.config.WA_PRINT_QR_IN_TERMINAL) {
          qrcodeTerminal.generate(update.qr, { small: true });
        }
      } catch (err) {
        this.pushLog('error', `Erro ao renderizar QR Code: ${String(err)}`);
      }
    }

    if (update.connection === 'connecting') {
      if (this.state !== 'qr_ready') {
        this.state = 'connecting';
      }
    }

    if (update.connection === 'open') {
      const nowIso = new Date().toISOString();
      this.state = 'connected';
      this.connectingStartedAt = 0;
      this.qrDataUrl = null;
      this.qrUpdatedAt = null;
      this.lastError = null;
      this.connectedSince = this.connectedSince ?? nowIso;
      this.lastHeartbeatAt = nowIso;
      this.lastSocketActivityAt = Date.now();
      this.lastPresencePingAt = Date.now();
      this.lastProactiveRefreshAt = Date.now();
      this.connectedPhone = formatPhoneFromJid(sock.user?.id);
      this.connectedName = sock.user?.name ?? null;
      this.refreshAuthRevisionHash();
      this.resolveConnectionWaiters(true);

      this.clearStableTimer();
      const stableResetMs = this.deps.stableConnectionResetMs ?? DEFAULT_STABLE_RESET_MS;
      // Only reset reconnect/conflict counters once the session has stayed continuously healthy
      this.stableTimer = setTimeout(() => {
        this.reconnectAttempt = 0;
        this.conflictAttempt = 0;
      }, stableResetMs);
      this.stableTimer.unref?.();

      this.pushLog(
        'info',
        `Sessão WhatsApp conectada (${this.connectedPhone ?? 'conta autenticada'}). Sincronizando grupos...`,
      );
      try {
        await this.refreshGroups({ force: false, throwOnRateLimit: false });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushLog(
          'warn',
          `Não foi possível sincronizar grupos na abertura (${msg}); aguardando nova tentativa ou ação manual.`,
        );
      }

      if (this.isBotDesiredActive() && this.getMirrorSettings().mirrorEnabled) {
        void this.retryRecentFailedPublications();
      }
      return;
    }

    if (update.connection === 'close') {
      this.clearStableTimer();
      this.connectedSince = null;
      this.connectingStartedAt = 0;
      const errorObj = update.lastDisconnect?.error as
        | {
            output?: { statusCode?: number };
            data?: { tag?: string; attrs?: { code?: string | number } } | number;
            message?: string;
          }
        | undefined;
      const dataCodeRaw =
        errorObj?.data && typeof errorObj.data === 'object'
          ? Number(errorObj.data.attrs?.code)
          : undefined;
      const statusCode =
        errorObj?.output?.statusCode ??
        (Number.isFinite(dataCodeRaw) ? dataCodeRaw : undefined);
      const reasonMsg = errorObj?.message ?? 'Conexão encerrada';
      const reasonLower = reasonMsg.toLowerCase();
      const isConflict = statusCode === 440 || reasonLower.includes('conflict');

      if (
        statusCode === 400 ||
        statusCode === 405 ||
        reasonLower.includes('version') ||
        reasonLower.includes('outdated')
      ) {
        this.cachedWaVersion = null;
      }

      if (this.manualDisconnect) {
        this.state = 'disconnected';
        this.qrDataUrl = null;
        this.resolveConnectionWaiters(false);
        this.pushLog('info', 'Sessão desconectada manualmente pelo operador.');
        return;
      }

      if (statusCode === DisconnectReason.loggedOut) {
        this.stopWatchdog();
        this.state = 'logged_out';
        this.qrDataUrl = null;
        this.connectedPhone = null;
        this.connectedName = null;
        this.resolveConnectionWaiters(false);
        this.lastError = 'Sessão desconectada pelo dispositivo (loggedOut). Limpe a sessão para gerar um novo QR Code.';
        this.pushLog('warn', this.lastError);
        return;
      }

      if (statusCode === DisconnectReason.restartRequired) {
        this.state = 'connecting';
        this.lastError = null;
        this.pushLog(
          'info',
          'Pareamento confirmado; concluindo reinício automático da sessão WhatsApp Web...',
        );
        this.scheduleReconnect(300);
        return;
      }

      // Se falhar com 401/405/500 antes de concluir qualquer pareamento (registered !== true),
      // limpa apenas o handshake incompleto para gerar novo QR limpo sem afetar contas já logadas.
      if (
        (statusCode === 401 || statusCode === 405 || statusCode === 500) &&
        this.hasPersistedAuthFiles() &&
        !this.hasRegisteredCreds()
      ) {
        try {
          fs.rmSync(this.config.resolvedAuthDir, { recursive: true, force: true });
          this.cachedAuthRevisionHash = null;
          this.cachedWaVersion = null;
          this.pushLog(
            'warn',
            `Handshake inicial rejeitado (${statusCode}) antes do pareamento; credenciais temporárias renovadas para novo QR Code.`,
          );
        } catch {
          // Ignore pre-auth cleanup failure and continue reconnect flow
        }
      }

      const persistentDesired = this.isBotDesiredActive();

      if (isConflict) {
        this.conflictAttempt += 1;
        this.reconnectAttempt += 1;
        if (!persistentDesired && this.reconnectAttempt > 4) {
          this.state = 'error';
          this.lastError =
            'Conexão em conflito (código 440): outro ambiente ou aba do WhatsApp Web está usando esta mesma conta. Feche outras sessões e clique em "Conectar".';
          this.pushLog('error', this.lastError);
          return;
        }

        this.state = 'reconnecting';
        const baseUnitMs = this.deps.reconnectBaseDelayMs ?? 10000;
        const jitterMs = this.deps.reconnectBaseDelayMs !== undefined
          ? 0
          : Math.floor(Math.random() * 2000);
        const delayMs = Math.min(90000, baseUnitMs * Math.min(this.conflictAttempt, 6)) + jitterMs;
        this.lastError = `Conflito de sessão (código 440): outro ambiente (ex.: Link Compartilhado ou outra aba WhatsApp Web) conectou com o mesmo aparelho. Reconexão constante ativa em ${Math.round(delayMs / 1000)}s...`;
        this.pushLog('warn', this.lastError);
        this.scheduleReconnect(delayMs);
        return;
      }

      if (persistentDesired || this.reconnectAttempt < MAX_RECONNECT_ATTEMPTS) {
        this.reconnectAttempt += 1;
        this.state = 'reconnecting';
        const fastTiers = [500, 1500, 3000];
        const delayMs =
          this.deps.reconnectBaseDelayMs !== undefined
            ? Math.min(20000, this.deps.reconnectBaseDelayMs * Math.min(this.reconnectAttempt, 10))
            : persistentDesired
              ? this.reconnectAttempt <= fastTiers.length
                ? fastTiers[this.reconnectAttempt - 1]!
                : Math.min(20000, 2000 * this.reconnectAttempt)
              : Math.min(15000, 1500 * this.reconnectAttempt);
        this.lastError = `${reasonMsg} (código ${statusCode ?? 'desconhecido'}). Reconectando automaticamente em ${Math.max(1, Math.round(delayMs / 1000))}s...`;
        this.pushLog('warn', this.lastError);
        this.scheduleReconnect(delayMs);
      } else {
        this.state = 'error';
        this.lastError = `Limite de reconexões atingido (${MAX_RECONNECT_ATTEMPTS}). Motivo: ${reasonMsg}.`;
        this.pushLog('error', this.lastError);
      }
    }
  }

  private handleIncomingMessages(messages: MinimalWAMessage[]): void {
    const selection = this.db.getGroupSelection();
    const configuredSources = normalizeSourceGroupJids(selection);
    const groups = this.db.listGroups();
    const groupMap = new Map(groups.map((g) => [g.jid, g.subject]));

    for (const msg of messages) {
      const captured = extractCapturedMessage(msg, {
        sourceGroupJid: selection.sourceGroupJid,
        sourceGroupJids: configuredSources,
        groupNameResolver: (jid) => groupMap.get(jid) ?? null,
      });

      if (!captured) {
        continue;
      }

      if (configuredSources.length === 0 || captured.isFromSelectedSource) {
        this.db.recordCapturedEvent(captured);
        this.pushLog(
          'info',
          `Mensagem capturada em ${captured.groupName ?? captured.groupJid}${captured.isFromSelectedSource ? ' [ORIGEM]' : ''}.`,
        );
      }

      if ((configuredSources.length === 0 || !selection.targetGroupJid) && !this.warnedMissingSelection) {
        this.warnedMissingSelection = true;
        this.pushLog(
          'warn',
          'Mensagem recebida no WhatsApp, mas os grupos de Origem e Destino ainda não estão configurados. Selecione-os na seção Grupos e Roteamento para iniciar as postagens.',
        );
      }

      const fullText = extractMessageText(msg.message) ?? '';

      if (captured.isFromSelectedSource && fullText.trim().length > 0) {
        void this.forwardToMirrorPipeline(msg, captured, fullText);
      }
    }
  }

  private async forwardToMirrorPipeline(
    rawMsg: MinimalWAMessage,
    captured: CapturedGroupMessage,
    fullText: string,
  ): Promise<void> {
    // Nunca baixar nem reutilizar imagem do grupo de origem;
    // o pipeline extrai a imagem oficial diretamente do link do Mercado Livre.
    try {
      await this.pipeline.processMessage({
        messageId: captured.messageId,
        groupJid: captured.groupJid,
        senderJid: captured.senderJid,
        fromMe: Boolean(rawMsg.key?.fromMe),
        text: fullText,
        hasMedia: captured.hasMedia,
      });
    } catch (err) {
      this.pushLog('error', `Erro no pipeline de espelhamento: ${String(err)}`);
    }
  }

  async refreshGroups(options?: {
    force?: boolean;
    throwOnRateLimit?: boolean;
  }): Promise<DiscoveredGroup[]> {
    if (this.mode === 'sandbox') {
      const demoGroups = buildSandboxDemoGroups();
      this.db.upsertGroups(demoGroups);
      this.pushLog('info', `${demoGroups.length} grupos atualizados no modo de simulação.`);
      return this.db.listGroups();
    }

    if (!this.socket || this.state !== 'connected') {
      throw new Error('Conecte uma sessão WhatsApp antes de atualizar a lista de grupos.');
    }

    const cachedGroups = this.db.listGroups();
    const now = Date.now();

    if (!options?.force && cachedGroups.length > 0) {
      if (now < this.groupsRateLimitedUntil) {
        this.pushLog(
          'info',
          `Sincronização automática de grupos em pausa temporária (cooldown de rate-limit); mantendo ${cachedGroups.length} grupos em cache.`,
        );
        return cachedGroups;
      }
      if (
        this.lastGroupsSyncAt > 0 &&
        now - this.lastGroupsSyncAt < AUTO_GROUP_SYNC_COOLDOWN_MS
      ) {
        this.pushLog(
          'info',
          `Lista de ${cachedGroups.length} grupos sincronizada recentemente; utilizando cache local.`,
        );
        return cachedGroups;
      }
    }

    try {
      const participating = await this.socket.groupFetchAllParticipating();
      const botJid = this.socket.user?.id ?? null;
      const normalized: DiscoveredGroup[] = [];

      for (const raw of Object.values(participating)) {
        if (raw?.id && isGroupJid(raw.id)) {
          this.rawGroupMetadataCache.set(raw.id.trim(), raw);
        }
        const group = normalizeGroupMetadata(raw, botJid);
        if (group) {
          normalized.push(group);
        }
      }

      this.lastGroupsSyncAt = Date.now();
      this.groupsRateLimitedUntil = 0;
      this.db.upsertGroups(normalized);
      this.pushLog('info', `${normalized.length} grupos participantes identificados.`);
      return this.db.listGroups();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao buscar grupos.';
      if (isRateLimitError(err)) {
        this.groupsRateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        const fallbackGroups = this.db.listGroups();
        if (fallbackGroups.length > 0) {
          this.pushLog(
            'warn',
            `Limite temporário do WhatsApp ao listar grupos (rate-overlimit); mantendo ${fallbackGroups.length} grupos em cache pelos próximos 15 min.`,
          );
          if (!options?.throwOnRateLimit) {
            return fallbackGroups;
          }
          throw new Error(
            'Limite temporário do WhatsApp (rate-overlimit) ao atualizar grupos. Os grupos salvos em cache continuam ativos — tente novamente em alguns minutos.',
          );
        }
      }

      if (this.state !== 'connected') {
        this.lastError = msg;
      }
      this.pushLog('error', `Erro ao listar grupos: ${msg}`);
      throw err;
    }
  }

  updateGroupSelection(selection: GroupSelection): GroupSelection {
    const updated = this.db.setGroupSelection(selection);
    this.warnedMissingSelection = false;
    const sourcesLabel =
      updated.sourceGroupJids && updated.sourceGroupJids.length > 0
        ? updated.sourceGroupJids.join(', ')
        : 'não definido';
    this.pushLog(
      'info',
      `Seleção salva — Origens (${updated.sourceGroupJids?.length ?? 0}): ${sourcesLabel} | Destino: ${updated.targetGroupJid ?? 'não definido'}.`,
    );
    return updated;
  }

  async renewConnection(): Promise<WhatsAppSnapshot> {
    if (this.mode === 'sandbox') {
      return this.getSnapshot();
    }
    this.connectionAttemptSeq += 1;
    this.manualDisconnect = false;
    this.db.setBotDesiredActive(true);
    this.isConnecting = false;
    this.lastProactiveRefreshAt = Date.now();
    this.pushLog(
      'info',
      'Renovando conexão do socket WhatsApp proativamente mantendo credenciais salvas...',
    );
    await this.connect();
    return this.getSnapshot();
  }

  async disconnect(): Promise<WhatsAppSnapshot> {
    this.connectionAttemptSeq += 1;
    this.isConnecting = false;
    this.manualDisconnect = true;
    this.stopWatchdog();
    this.stopOwnPostsScheduler();
    this.clearReconnectTimer();
    this.resolveConnectionWaiters(false);
    await Promise.race([
      this.credsSaveChain,
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
    await this.teardownSocket();
    this.state = 'disconnected';
    this.mode = 'idle';
    this.connectedSince = null;
    this.qrDataUrl = null;
    this.qrUpdatedAt = null;
    this.lastError = null;
    this.reconnectAttempt = 0;
    this.pushLog('info', 'Conexão encerrada.');
    return this.getSnapshot();
  }

  async resetSession(): Promise<WhatsAppSnapshot> {
    this.connectionAttemptSeq += 1;
    this.isConnecting = false;
    this.manualDisconnect = true;
    this.stopWatchdog();
    this.clearReconnectTimer();
    this.db.setBotDesiredActive(false);

    if (this.socket && this.state === 'connected' && this.socket.logout) {
      try {
        await this.socket.logout('Reset solicitado pelo operador');
      } catch {
        // Ignore logout errors when resetting local session
      }
    }

    await this.teardownSocket();
    fs.rmSync(this.config.resolvedAuthDir, { recursive: true, force: true });
    this.cachedAuthRevisionHash = null;
    this.db.clearGroups();
    this.db.clearCapturedEvents();

    this.state = 'disconnected';
    this.mode = 'idle';
    this.connectedSince = null;
    this.qrDataUrl = null;
    this.qrUpdatedAt = null;
    this.connectedPhone = null;
    this.connectedName = null;
    this.lastError = null;
    this.reconnectAttempt = 0;
    this.pushLog('info', 'Credenciais locais removidas. Pronto para novo pareamento via QR Code.');
    return this.getSnapshot();
  }

  async startSandboxDemo(): Promise<WhatsAppSnapshot> {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    await this.teardownSocket();

    this.mode = 'sandbox';
    this.state = 'connected';
    this.qrDataUrl = null;
    this.qrUpdatedAt = null;
    this.connectedPhone = '+5511999990000';
    this.connectedName = 'Sessão Simulada (Sandbox)';
    this.lastError = null;
    this.reconnectAttempt = 0;

    const demoGroups = buildSandboxDemoGroups();
    this.db.upsertGroups(demoGroups);
    this.pushLog(
      'info',
      `Modo de simulação local ativado com ${demoGroups.length} grupos de teste.`,
    );
    return this.getSnapshot();
  }

  async simulateIncomingGroupMessage(input?: {
    groupJid?: string;
    senderJid?: string;
    text?: string;
    hasMedia?: boolean;
  }): Promise<{
    captured: CapturedGroupMessage;
    pipelineResult: MirrorPipelineResult | null;
  }> {
    const selection = this.db.getGroupSelection();
    const groups = this.db.listGroups();
    const targetGroup =
      input?.groupJid ??
      selection.sourceGroupJid ??
      groups[0]?.jid ??
      '5511990001001-1700000001@g.us';

    const messageText =
      input?.text ??
      'Fone Bluetooth TWS Cancelamento de Ruído — de R$ 299 por R$ 149 (50% OFF) https://www.mercadolivre.com.br/p/MLB123456789?matt_tool=999999&matt_word=terceiro';

    const fakeMessage: MinimalWAMessage = {
      key: {
        id: `sim-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        remoteJid: targetGroup,
        participant: input?.senderJid ?? '5511987654321@s.whatsapp.net',
        fromMe: false,
      },
      message: input?.hasMedia
        ? {
            imageMessage: {
              caption: messageText,
            },
          }
        : {
            conversation: messageText,
          },
    };

    const groupMap = new Map(groups.map((g) => [g.jid, g.subject]));
    const configuredSources = normalizeSourceGroupJids(selection);
    const captured = extractCapturedMessage(fakeMessage, {
      sourceGroupJid: selection.sourceGroupJid,
      sourceGroupJids: configuredSources,
      groupNameResolver: (jid) => groupMap.get(jid) ?? null,
    });

    if (!captured) {
      throw new Error('Não foi possível gerar evento de captura simulado.');
    }

    const saved = this.db.recordCapturedEvent(captured);
    this.pushLog(
      'info',
      `Evento simulado registrado em ${saved.groupName ?? saved.groupJid}.`,
    );

    let pipelineResult: MirrorPipelineResult | null = null;
    if (configuredSources.includes(saved.groupJid)) {
      pipelineResult = await this.pipeline.processMessage({
        messageId: saved.messageId,
        groupJid: saved.groupJid,
        senderJid: saved.senderJid,
        fromMe: false,
        text: messageText,
        hasMedia: saved.hasMedia,
      });
    }

    return { captured: saved, pipelineResult };
  }

  async previewOwnPost(rawUrl: string): Promise<OwnPostPreviewResult> {
    assertSafeExternalUrl(rawUrl.trim(), true);
    const conv = await this.testAffiliateConversion(rawUrl.trim());
    const effectiveAuth = this.getEffectiveLinkBuilderAuth();
    let imagePreviewDataUrl: string | null = null;

    try {
      const candidateUrls = [conv.convertedUrl, conv.originalUrl, conv.resolvedUrl].filter(
        Boolean,
      ) as string[];
      const media = await fetchOpenGraphMedia(candidateUrls, {
        fetchFn: this.deps.fetchFn,
        cookie: effectiveAuth.cookie,
      });
      if (media) {
        imagePreviewDataUrl = `data:${media.mimetype};base64,${media.buffer.toString('base64')}`;
      }
    } catch {
      // Optional visual preview fallback
    }

    const title = conv.product.title ?? 'Oferta especial do Mercado Livre';
    const priceLine =
      typeof conv.product.price === 'number' && conv.product.price > 0
        ? `Por *R$ ${conv.product.price.toFixed(2).replace('.', ',')}*\n`
        : '';
    const linkLine = conv.convertedUrl ?? conv.originalUrl;
    const suggestedText = `🔥 *${title}*\n\n${priceLine}🛒 Garanta no Mercado Livre:\n👉 ${linkLine}`;

    return {
      originalUrl: conv.originalUrl,
      resolvedUrl: conv.resolvedUrl,
      convertedUrl: conv.convertedUrl,
      verified: conv.verified,
      title: conv.product.title,
      price: conv.product.price,
      currencyId: conv.product.currencyId,
      imagePreviewDataUrl,
      suggestedText,
      error: conv.error,
    };
  }

  private computeNextRecurringRun(scheduleType: CustomPostScheduleType, intervalHours: number | null): string | null {
    if (scheduleType === 'recurring_hours') {
      const hours = Math.max(1, Math.min(720, intervalHours ?? 4));
      return new Date(Date.now() + hours * 3600 * 1000).toISOString();
    }
    if (scheduleType === 'daily') {
      return new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    }
    return null;
  }

  private async fetchCustomImageMedia(
    imageUrl: string | null | undefined,
    candidateProductUrls: string[],
  ) {
    const effectiveAuth = this.getEffectiveLinkBuilderAuth();
    if (imageUrl?.trim()) {
      try {
        const parsed = assertSafeExternalUrl(imageUrl.trim(), false);
        if (parsed.protocol === 'https:') {
          const fetchFn = this.deps.fetchFn ?? fetch;
          const res = await fetchFn(parsed.toString(), { method: 'GET' });
          if (res.ok) {
            const ct = res.headers.get('content-type') ?? 'image/jpeg';
            const rawBuf = Buffer.from(await res.arrayBuffer());
            const prepared = await prepareWhatsAppImageBuffer(rawBuf, ct);
            if (prepared) {
              return prepared;
            }
          }
        }
      } catch {
        // Fallback cleanly to official ML product image
      }
    }

    return fetchOpenGraphMedia(candidateProductUrls, {
      fetchFn: this.deps.fetchFn,
      cookie: effectiveAuth.cookie,
    });
  }

  async createOwnPost(input: {
    title?: string | null;
    rawText: string;
    productUrl: string;
    imageUrl?: string | null;
    scheduleType: CustomPostScheduleType;
    intervalHours?: number | null;
    scheduledAt?: string | null;
  }): Promise<CustomPostRecord> {
    const trimmedUrl = input.productUrl.trim();
    assertSafeExternalUrl(trimmedUrl, true);

    const conversion = await this.testAffiliateConversion(trimmedUrl);
    if (!conversion.verified || !conversion.convertedUrl) {
      throw new Error(
        conversion.error ??
          'Conversão de afiliado obrigatória não confirmada; configure seu SSID ou rastreio antes de criar ou enviar posts próprios.',
      );
    }

    const formatted = formatOfferMessage({
      originalText: input.rawText.replace(/\{\{\s*link\s*\}\}/gi, conversion.originalUrl),
      replacements: [
        {
          originalUrl: conversion.originalUrl,
          convertedUrl: conversion.convertedUrl,
        },
      ],
      hasMedia: true,
    });

    const finalText = formatted.text.includes(conversion.convertedUrl)
      ? formatted.text
      : `${formatted.text.trim()}\n\n👉 ${conversion.convertedUrl}`;

    let nextRunAt: string | null = null;
    const nowMs = Date.now();
    if (input.scheduleType === 'now') {
      nextRunAt = new Date(nowMs).toISOString();
    } else if (input.scheduleType === 'once') {
      const parsedDate = input.scheduledAt ? new Date(input.scheduledAt) : new Date(nowMs + 5 * 60 * 1000);
      nextRunAt = Number.isNaN(parsedDate.getTime())
        ? new Date(nowMs + 5 * 60 * 1000).toISOString()
        : parsedDate.toISOString();
    } else if (input.scheduleType === 'recurring_hours') {
      if (input.scheduledAt) {
        const startDate = new Date(input.scheduledAt);
        nextRunAt = Number.isNaN(startDate.getTime())
          ? this.computeNextRecurringRun('recurring_hours', input.intervalHours ?? 4)
          : startDate.toISOString();
      } else {
        nextRunAt = this.computeNextRecurringRun('recurring_hours', input.intervalHours ?? 4);
      }
    } else if (input.scheduleType === 'daily') {
      const startDate = input.scheduledAt ? new Date(input.scheduledAt) : new Date(nowMs + 24 * 3600 * 1000);
      nextRunAt = Number.isNaN(startDate.getTime())
        ? new Date(nowMs + 24 * 3600 * 1000).toISOString()
        : startDate.toISOString();
    }

    const title =
      input.title?.trim() ||
      conversion.product.title ||
      'Oferta própria Mercado Livre';

    const created = this.db.createCustomPost({
      title,
      rawText: finalText,
      productUrl: conversion.originalUrl,
      convertedUrl: conversion.convertedUrl,
      imageUrl: input.imageUrl?.trim() || null,
      scheduleType: input.scheduleType,
      intervalHours: input.scheduleType === 'recurring_hours' ? Math.max(1, Math.min(720, input.intervalHours ?? 4)) : null,
      scheduledAt: input.scheduledAt ?? null,
      nextRunAt,
      status: 'scheduled',
    });

    if (input.scheduleType === 'now') {
      return this.dispatchOwnPost(created.id);
    }

    this.pushLog(
      'info',
      `Post próprio "${created.title}" agendado (${created.scheduleType}) para ${nextRunAt}.`,
    );
    return created;
  }

  async dispatchOwnPost(postId: number): Promise<CustomPostRecord> {
    const post = this.db.getCustomPostById(postId);
    if (!post) {
      throw new Error('Postagem própria não encontrada.');
    }

    const selection = this.db.getGroupSelection();
    if (!selection.targetGroupJid) {
      const errMsg = 'Selecione o grupo de destino antes de publicar um post próprio.';
      this.db.updateCustomPost(post.id, {
        status: 'failed',
        lastError: errMsg,
      });
      throw new Error(errMsg);
    }

    // Re-verify / convert affiliate link before any dispatch (zero unverified link rule)
    const settings = this.getMirrorSettings();
    const linkBuilderAuth = this.getEffectiveLinkBuilderAuth();
    const affiliateConfig = {
      mode: settings.affiliateMode,
      affiliateTag: settings.affiliateTag,
      linkBuilderCookie: linkBuilderAuth.cookie ?? null,
      linkBuilderCsrfToken: linkBuilderAuth.csrfToken ?? null,
      mattTool: settings.mattTool,
      mattWord: settings.mattWord,
      webhookUrl: settings.webhookUrl,
      webhookToken: this.config.ML_AFFILIATE_WEBHOOK_TOKEN ?? null,
    };

    let activeConvertedUrl = post.convertedUrl;
    const verifiedExisting = activeConvertedUrl
      ? verifyAffiliateUrl(activeConvertedUrl, affiliateConfig).valid
      : false;
    if (!verifiedExisting) {
      const conv = await convertToAffiliateLink(post.productUrl, affiliateConfig, {
        fetchFn: this.deps.fetchFn,
      });
      if (!conv.verified || !conv.convertedUrl) {
        const blockErr = conv.error ?? 'Conversão obrigatória de link falhou ao publicar post próprio.';
        this.db.updateCustomPost(post.id, {
          status: 'failed',
          lastError: blockErr,
        });
        throw new Error(blockErr);
      }
      activeConvertedUrl = conv.convertedUrl;
    }

    const effectiveText = post.rawText.includes(activeConvertedUrl!)
      ? post.rawText
      : formatOfferMessage({
          originalText: post.rawText,
          replacements: [
            {
              originalUrl: post.productUrl,
              convertedUrl: activeConvertedUrl!,
            },
          ],
          hasMedia: true,
        }).text;

    const media = await this.fetchCustomImageMedia(post.imageUrl, [
      activeConvertedUrl!,
      post.productUrl,
    ]);

    let externalMessageId: string | null = null;

    if (this.mode === 'sandbox') {
      externalMessageId = `sandbox-own-${Date.now()}`;
    } else {
      if (this.state !== 'connected') {
        const ready = await this.waitForConnected(15000);
        if (!ready) {
          const offlineErr = 'WhatsApp desconectado no momento da postagem própria.';
          this.db.updateCustomPost(post.id, {
            status: 'failed',
            lastError: offlineErr,
          });
          throw new Error(offlineErr);
        }
      }

      if (!this.socket || !this.socket.sendMessage) {
        throw new Error('Socket WhatsApp indisponível para envio de post próprio.');
      }

      if (media) {
        const sent = await withTimeout(
          this.socket.sendMessage(selection.targetGroupJid, {
            image: media.buffer,
            caption: effectiveText,
            mimetype: media.mimetype,
            ...(media.jpegThumbnail ? { jpegThumbnail: media.jpegThumbnail } : {}),
            ...(media.width ? { width: media.width } : {}),
            ...(media.height ? { height: media.height } : {}),
          }),
          SEND_MESSAGE_TIMEOUT_MS,
          'Timeout ao enviar postagem própria com imagem.',
        );
        this.lastSocketActivityAt = Date.now();
        this.cacheSentMessage(sent);
        externalMessageId = sent?.key?.id ?? null;
      } else {
        const sent = await withTimeout(
          this.socket.sendMessage(selection.targetGroupJid, {
            text: effectiveText,
          }),
          SEND_MESSAGE_TIMEOUT_MS,
          'Timeout ao enviar postagem própria.',
        );
        this.lastSocketActivityAt = Date.now();
        this.cacheSentMessage(sent);
        externalMessageId = sent?.key?.id ?? null;
      }
    }

    const nowIso = new Date().toISOString();
    const isRecurring =
      post.scheduleType === 'recurring_hours' || post.scheduleType === 'daily';
    const nextRunAt = isRecurring
      ? this.computeNextRecurringRun(post.scheduleType, post.intervalHours)
      : null;

    const updated = this.db.updateCustomPost(post.id, {
      convertedUrl: activeConvertedUrl,
      status: isRecurring ? 'scheduled' : 'published',
      nextRunAt,
      lastError: null,
      externalMessageId,
      lastPublishedAt: nowIso,
    })!;

    this.pushLog(
      'info',
      `Post próprio "${updated.title}" publicado no grupo de destino (${externalMessageId ?? 'enviado'})${media ? ' com imagem ML' : ''}.`,
    );
    return updated;
  }

  async toggleOwnPostPause(postId: number, paused: boolean): Promise<CustomPostRecord> {
    const post = this.db.getCustomPostById(postId);
    if (!post) {
      throw new Error('Postagem própria não encontrada.');
    }
    const nextRunAt =
      !paused && !post.nextRunAt
        ? this.computeNextRecurringRun(post.scheduleType, post.intervalHours) ??
          new Date(Date.now() + 60 * 1000).toISOString()
        : post.nextRunAt;
    return this.db.updateCustomPost(post.id, {
      status: paused ? 'paused' : 'scheduled',
      nextRunAt,
    })!;
  }

  deleteOwnPost(postId: number): boolean {
    return this.db.deleteCustomPost(postId);
  }

  async pullCatalogProducts(input: {
    mode: 'search' | 'url' | 'bulk_links';
    query?: string;
    url?: string;
    bulkText?: string;
    discountOnly?: boolean;
    limit?: number;
    saveToInbox?: boolean;
  }): Promise<CatalogPullResult> {
    const auth = this.getEffectiveLinkBuilderAuth();
    let result: CatalogPullResult;

    if (input.mode === 'search') {
      result = await pullMercadoLivreProductsBySearch({
        query: input.query ?? '',
        discountOnly: input.discountOnly,
        limit: input.limit ?? 20,
        cookie: auth.cookie,
        fetchFn: this.deps.fetchFn,
      });
    } else if (input.mode === 'url') {
      if (!input.url?.trim()) {
        throw new Error('Informe a URL da página de ofertas ou categoria do Mercado Livre.');
      }
      result = await pullMercadoLivreProductsFromUrl({
        url: input.url.trim(),
        limit: input.limit ?? 20,
        cookie: auth.cookie,
        fetchFn: this.deps.fetchFn,
      });
    } else {
      if (!input.bulkText?.trim()) {
        throw new Error('Cole um ou mais links do Mercado Livre para puxar os produtos.');
      }
      result = await pullMercadoLivreProductsFromBulkText({
        text: input.bulkText,
        limit: input.limit ?? 30,
        cookie: auth.cookie,
        fetchFn: this.deps.fetchFn,
      });
    }

    if (input.saveToInbox !== false && result.products.length > 0) {
      this.db.upsertCatalogInboxItems(result.products);
      this.pushLog(
        'info',
        `${result.products.length} produto(s) do Mercado Livre capturados (${result.source}) e adicionados ao catálogo.`,
      );
    }

    return result;
  }

  importCatalogProducts(items: PulledMercadoLivreProduct[]): CatalogInboxItemRecord[] {
    const saved = this.db.upsertCatalogInboxItems(items);
    if (items.length > 0) {
      this.pushLog(
        'info',
        `${items.length} produto(s) recebidos da Extensão Chrome e salvos na fila de seleção.`,
      );
    }
    return saved;
  }

  deleteCatalogInboxItem(inboxId: number): boolean {
    return this.db.deleteCatalogInboxItem(inboxId);
  }

  clearCatalogInbox(): void {
    this.db.clearCatalogInbox();
  }

  async batchCreateOwnPosts(input: {
    items: Array<{
      inboxId?: number;
      title: string;
      productUrl: string;
      price?: number | null;
      originalPrice?: number | null;
      discountPercent?: number | null;
      imageUrl?: string | null;
      freeShipping?: boolean;
    }>;
    scheduleMode: 'now' | 'stagger';
    staggerMinutes?: number;
    firstRunAt?: string | null;
  }): Promise<{
    created: CustomPostRecord[];
    errors: Array<{ title: string; url: string; reason: string }>;
  }> {
    const selection = this.db.getGroupSelection();
    if (input.scheduleMode === 'now' && !selection.targetGroupJid) {
      throw new Error(
        'Selecione o Grupo de Destino na seção Grupos e Roteamento antes de publicar em lote.',
      );
    }

    const created: CustomPostRecord[] = [];
    const errors: Array<{ title: string; url: string; reason: string }> = [];
    const safeStaggerMin = Math.max(1, Math.min(1440, input.staggerMinutes ?? 30));

    let baseScheduleMs = Date.now() + 60 * 1000;
    if (input.firstRunAt) {
      const parsed = new Date(input.firstRunAt);
      if (!Number.isNaN(parsed.getTime())) {
        baseScheduleMs = parsed.getTime();
      }
    }

    const batch = input.items.slice(0, 30);
    for (let i = 0; i < batch.length; i += 1) {
      const item = batch[i]!;
      try {
        const lines: string[] = [`🔥 *${item.title.trim()}*`, ''];
        if (typeof item.price === 'number' && item.price > 0) {
          const priceStr = `R$ ${item.price.toFixed(2).replace('.', ',')}`;
          if (
            typeof item.originalPrice === 'number' &&
            item.originalPrice > item.price
          ) {
            const oldStr = `R$ ${item.originalPrice.toFixed(2).replace('.', ',')}`;
            const pctStr = item.discountPercent ? ` (${item.discountPercent}% OFF)` : '';
            lines.push(`💸 De ~${oldStr}~ por *${priceStr}*${pctStr}`);
          } else {
            lines.push(`💸 Por *${priceStr}*`);
          }
        }
        if (item.freeShipping) {
          lines.push('🚚 Frete grátis no Mercado Livre');
        }
        lines.push('🛒 Garanta aqui com desconto:');
        lines.push(`👉 ${item.productUrl.trim()}`);

        const scheduledAt =
          input.scheduleMode === 'stagger'
            ? new Date(baseScheduleMs + i * safeStaggerMin * 60 * 1000).toISOString()
            : null;

        const post = await this.createOwnPost({
          title: item.title.trim(),
          rawText: lines.join('\n'),
          productUrl: item.productUrl.trim(),
          imageUrl: item.imageUrl ?? null,
          scheduleType: input.scheduleMode === 'now' ? 'now' : 'once',
          scheduledAt,
        });

        created.push(post);
        if (typeof item.inboxId === 'number' && item.inboxId > 0) {
          this.db.deleteCatalogInboxItem(item.inboxId);
        }

        if (input.scheduleMode === 'now' && i < batch.length - 1) {
          await new Promise<void>((r) => setTimeout(r, 800));
        }
      } catch (err) {
        errors.push({
          title: item.title,
          url: item.productUrl,
          reason:
            err instanceof Error
              ? err.message
              : 'Falha ao converter ou agendar produto.',
        });
      }
    }

    return { created, errors };
  }

  private startOwnPostsScheduler(): void {
    if (this.ownPostsTimer) return;
    this.ownPostsTimer = setInterval(() => {
      void this.processDueOwnPosts();
    }, OWN_POST_SCHEDULER_INTERVAL_MS);
    this.ownPostsTimer.unref?.();
  }

  private stopOwnPostsScheduler(): void {
    if (this.ownPostsTimer) {
      clearInterval(this.ownPostsTimer);
      this.ownPostsTimer = null;
    }
  }

  async processDueOwnPosts(): Promise<void> {
    if (this.ownPostsInFlight) return;
    const settings = this.getMirrorSettings();
    const opMode = settings.operationMode ?? 'mirror';
    if (opMode === 'mirror') {
      return;
    }
    if (this.mode !== 'sandbox' && this.state !== 'connected') {
      return;
    }

    const duePosts = this.db.listDueCustomPosts(new Date().toISOString());
    if (duePosts.length === 0) return;

    this.ownPostsInFlight = true;
    try {
      for (const post of duePosts) {
        try {
          await this.dispatchOwnPost(post.id);
        } catch (err) {
          this.pushLog(
            'warn',
            `Falha no agendamento do post próprio "${post.title}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      this.ownPostsInFlight = false;
    }
  }

  async reprocessMissedMessages(options?: {
    forceAllAccepted?: boolean;
    messageIds?: string[];
    skipDuplicateCheck?: boolean;
  }): Promise<{ reprocessedCount: number; publishedCount: number }> {
    const requestedIds = Array.isArray(options?.messageIds)
      ? Array.from(new Set(options.messageIds.map((id) => id.trim()).filter(Boolean)))
      : [];

    const hasExplicitSelection = requestedIds.length > 0;
    const filtered = hasExplicitSelection
      ? this.db.listProcessedMessagesByMessageIds(requestedIds)
      : (() => {
          const unpublished = this.db.listUnpublishedProcessedMessages();
          return options?.forceAllAccepted || unpublished.length === 0
            ? this.db.listAcceptedProcessedMessages()
            : unpublished;
        })();

    const skipDuplicateCheck =
      options?.skipDuplicateCheck ?? hasExplicitSelection;

    let reprocessedCount = 0;
    let publishedCount = 0;

    for (const item of filtered) {
      reprocessedCount += 1;
      try {
        this.db.deleteProcessedMessageByMessageId(item.messageId);

        const res = await this.pipeline.processMessage({
          messageId: item.messageId,
          groupJid: item.sourceGroupJid,
          senderJid: item.senderJid,
          fromMe: false,
          text: item.rawText,
          hasMedia: item.hasMedia,
          skipDuplicateCheck,
        });
        if (res.publicationStatus === 'published') {
          publishedCount += 1;
        }
      } catch (err) {
        this.pushLog('warn', `Erro ao reprocessar mensagem ${item.messageId}: ${String(err)}`);
      }
    }

    this.pushLog(
      'info',
      `Reprocessamento concluído: ${reprocessedCount} mensagens reprocessadas, ${publishedCount} publicadas.`,
    );
    return { reprocessedCount, publishedCount };
  }

  private waitForConnected(timeoutMs: number): Promise<boolean> {
    if (this.mode === 'sandbox' || this.state === 'connected') {
      return Promise.resolve(true);
    }
    if (
      !this.isBotDesiredActive() ||
      this.manualDisconnect ||
      this.state === 'logged_out'
    ) {
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const onState = (ready: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connectionWaiters.delete(onState);
        resolve(ready);
      };
      const timer = setTimeout(() => {
        onState(this.state === 'connected' || this.mode === 'sandbox');
      }, Math.max(100, timeoutMs));
      timer.unref?.();
      this.connectionWaiters.add(onState);
    });
  }

  private resolveConnectionWaiters(ready: boolean): void {
    for (const waiter of Array.from(this.connectionWaiters)) {
      waiter(ready);
    }
    this.connectionWaiters.clear();
  }

  private async retryRecentFailedPublications(): Promise<void> {
    if (this.retryFailedInFlight || this.state !== 'connected') {
      return;
    }
    const failedItems = this.db.listRecentFailedAcceptedMessages(6, 15);
    if (failedItems.length === 0) {
      return;
    }
    this.retryFailedInFlight = true;
    try {
      this.pushLog(
        'info',
        `Retomando ${failedItems.length} oferta(s) pendente(s) após reconexão do WhatsApp...`,
      );
      for (const item of failedItems) {
        if (this.state !== 'connected' || this.manualDisconnect) {
          break;
        }
        try {
          this.db.deleteProcessedMessageByMessageId(item.messageId);
          await this.pipeline.processMessage({
            messageId: item.messageId,
            groupJid: item.sourceGroupJid,
            senderJid: item.senderJid,
            fromMe: false,
            text: item.rawText,
            hasMedia: item.hasMedia,
          });
        } catch (err) {
          this.pushLog(
            'warn',
            `Falha ao reenviar oferta pendente ${item.messageId}: ${String(err)}`,
          );
        }
      }
    } finally {
      this.retryFailedInFlight = false;
    }
  }

  private startWatchdog(): void {
    if (this.watchdogTimer) return;
    const intervalMs = Math.max(50, this.deps.watchdogIntervalMs ?? DEFAULT_WATCHDOG_INTERVAL_MS);
    this.watchdogTimer = setInterval(() => {
      this.runWatchdogCheck();
    }, intervalMs);
    this.watchdogTimer.unref?.();
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private async verifySocketHeartbeat(sock: SocketAdapter): Promise<void> {
    if (
      this.presencePingInFlight ||
      typeof sock.sendPresenceUpdate !== 'function'
    ) {
      return;
    }
    this.presencePingInFlight = true;
    this.lastPresencePingAt = Date.now();
    try {
      await withTimeout(
        sock.sendPresenceUpdate('available'),
        ACTIVE_PING_TIMEOUT_MS,
        'Timeout no ping ativo do socket WhatsApp.',
      );
      if (this.socket === sock && this.state === 'connected') {
        const now = Date.now();
        this.lastSocketActivityAt = now;
        this.lastHeartbeatAt = new Date(now).toISOString();
      }
    } catch (err) {
      if (
        this.socket === sock &&
        this.state === 'connected' &&
        this.isBotDesiredActive() &&
        !this.manualDisconnect
      ) {
        this.pushLog(
          'warn',
          `Watchdog detectou socket WhatsApp silenciosamente inativo (${String(err)}); reiniciando conexão...`,
        );
        this.state = 'reconnecting';
        this.connectedSince = null;
        this.isConnecting = false;
        void this.connect();
      }
    } finally {
      this.presencePingInFlight = false;
    }
  }

  private runWatchdogCheck(): void {
    if (
      !this.isBotDesiredActive() ||
      this.manualDisconnect ||
      this.mode === 'sandbox' ||
      this.state === 'logged_out'
    ) {
      return;
    }

    if (
      this.isConnecting &&
      this.connectingStartedAt > 0 &&
      Date.now() - this.connectingStartedAt > STALE_CONNECTING_LOCK_MS
    ) {
      this.pushLog(
        'warn',
        'Watchdog detectou travamento na inicialização da conexão; destravando e reiniciando...',
      );
      this.isConnecting = false;
      this.connectingStartedAt = 0;
      this.state = 'reconnecting';
      void this.connect();
      return;
    }

    if (this.state === 'connected') {
      if (!this.socket || isSocketClosed(this.socket)) {
        this.pushLog(
          'warn',
          'Watchdog detectou WebSocket fechado em segundo plano; reiniciando conexão...',
        );
        this.state = 'reconnecting';
        this.connectedSince = null;
        this.isConnecting = false;
        void this.connect();
        return;
      }
      this.lastHeartbeatAt = new Date().toISOString();
      const now = Date.now();
      if (
        now - this.lastSocketActivityAt > ACTIVE_PING_IDLE_MS &&
        now - this.lastPresencePingAt > ACTIVE_PING_IDLE_MS &&
        typeof this.socket.sendPresenceUpdate === 'function'
      ) {
        void this.verifySocketHeartbeat(this.socket);
      }
      // Proactive renewal every 45 min when connected to refresh keepalive & flush creds cleanly
      if (
        this.lastProactiveRefreshAt > 0 &&
        now - this.lastProactiveRefreshAt > PROACTIVE_SESSION_REFRESH_MS &&
        !this.presencePingInFlight
      ) {
        this.lastProactiveRefreshAt = now;
        this.pushLog(
          'info',
          'Renovação preventiva da conexão WhatsApp executada para evitar queda silenciosa.',
        );
        if (typeof this.socket.sendPresenceUpdate === 'function') {
          void this.verifySocketHeartbeat(this.socket);
        }
      }
      return;
    }

    if (
      this.state === 'connecting' &&
      !this.isConnecting &&
      this.connectingStartedAt > 0 &&
      Date.now() - this.connectingStartedAt > this.config.WA_CONNECT_TIMEOUT_MS + 15000
    ) {
      this.pushLog(
        'warn',
        'Watchdog detectou handshake travado ao conectar; reiniciando socket Baileys...',
      );
      this.state = 'reconnecting';
      void this.connect();
      return;
    }

    if (this.state === 'reconnecting' && !this.reconnectTimer && !this.isConnecting) {
      this.pushLog(
        'info',
        'Watchdog retomou tentativa pendente de reconexão em segundo plano...',
      );
      void this.connect();
      return;
    }

    if (
      !this.isConnecting &&
      (this.state === 'disconnected' || this.state === 'error')
    ) {
      this.pushLog(
        'info',
        'Watchdog manteve modo ativo: retomando conexão com WhatsApp Web automaticamente...',
      );
      void this.connect();
    }
  }

  private scheduleReconnect(delayMs: number): void {
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, Math.max(50, delayMs));
    this.reconnectTimer.unref?.();
  }

  private clearStableTimer(): void {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async teardownSocket(): Promise<void> {
    this.clearStableTimer();
    if (!this.socket) return;
    const oldSocket = this.socket as SocketAdapter & {
      ws?: SocketWsLike;
    };
    this.socket = null;
    try {
      oldSocket.ev?.removeAllListeners?.('connection.update');
      oldSocket.ev?.removeAllListeners?.('messages.upsert');
      oldSocket.ev?.removeAllListeners?.('messages.update');
      oldSocket.ev?.removeAllListeners?.('creds.update');
      oldSocket.ev?.removeAllListeners?.('groups.upsert');
      oldSocket.ev?.removeAllListeners?.('groups.update');
      oldSocket.ev?.removeAllListeners?.('group-participants.update');
    } catch {
      // Ignore event listener cleanup errors
    }
    try {
      await Promise.race([
        Promise.resolve(oldSocket.end(undefined)),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    } catch {
      // Ignore cleanup errors
    }
    try {
      if (oldSocket.ws) {
        oldSocket.ws.removeAllListeners?.();
        await Promise.race([
          Promise.resolve(oldSocket.ws.close?.()),
          new Promise<void>((resolve) => setTimeout(resolve, 500)),
        ]);
        if (!isSocketClosed(oldSocket)) {
          oldSocket.ws.socket?.terminate?.();
        }
      }
    } catch {
      // Ignore websocket cleanup errors
    }
  }
}
