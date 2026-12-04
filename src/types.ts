export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'connected'
  | 'reconnecting'
  | 'logged_out'
  | 'error';

export type SessionMode = 'idle' | 'baileys' | 'sandbox';
export type AffiliateProviderMode =
  | 'disabled'
  | 'linkbuilder'
  | 'tracking_params'
  | 'webhook';
export type BotOperationMode = 'mirror' | 'own_posts' | 'both';
export type CustomPostScheduleType = 'now' | 'once' | 'recurring_hours' | 'daily';
export type CustomPostStatus = 'scheduled' | 'published' | 'paused' | 'failed';

export interface DiscoveredGroup {
  jid: string;
  subject: string;
  participantCount: number;
  isAnnounce: boolean;
  isLocked: boolean;
  ownerJid: string | null;
  description: string | null;
  canBotPostHeuristic: boolean;
  updatedAt: string;
}

export interface GroupSelection {
  sourceGroupJid: string | null;
  sourceGroupJids?: string[];
  targetGroupJid: string | null;
}

export interface CapturedGroupMessage {
  id?: number;
  messageId: string;
  groupJid: string;
  groupName: string | null;
  senderJid: string | null;
  textPreview: string | null;
  hasMedia: boolean;
  isFromSelectedSource: boolean;
  capturedAt: string;
}

export interface MirrorSettings {
  mirrorEnabled: boolean;
  operationMode: BotOperationMode;
  affiliateMode: AffiliateProviderMode;
  affiliateTag: string | null;
  mattTool: string | null;
  mattWord: string | null;
  webhookUrl: string | null;
  minIntervalMs: number;
  duplicateWindowHours: number;
  hasWebhookToken: boolean;
  hasLinkBuilderCookie: boolean;
  affiliateCookieMask: string | null;
  affiliateCookieSource: 'database' | 'env' | 'none';
}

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

export type PulledProductSource =
  | 'ml_api'
  | 'ml_html'
  | 'bulk_links'
  | 'chrome_extension';

export interface CatalogInboxItemRecord {
  inboxId: number;
  id: string;
  itemId: string | null;
  title: string;
  price: number | null;
  originalPrice: number | null;
  discountPercent: number | null;
  currencyId: string;
  imageUrl: string | null;
  permalink: string;
  freeShipping: boolean;
  source: PulledProductSource;
  createdAt: string;
}

export interface CatalogPullResult {
  products: Omit<CatalogInboxItemRecord, 'inboxId' | 'createdAt'>[];
  source: 'ml_api' | 'ml_html' | 'bulk_links';
  blockedByAntiBot?: boolean;
  warning?: string;
}

export interface BatchCreateOwnPostsResult {
  created: CustomPostRecord[];
  errors: Array<{ title: string; url: string; reason: string }>;
}

export interface MercadoLivreValidationResult {
  valid: boolean;
  discoveredTags: string[];
  activeTag: string | null;
  csrfTokenDetected: boolean;
  error?: string;
}

export interface ExtractedCredentialsResult {
  sampleUrl: string;
  resolvedUrl: string;
  mattTool: string | null;
  mattWord: string | null;
  found: boolean;
  hint?: string;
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

export interface AffiliateTestResult {
  originalUrl: string;
  resolvedUrl: string | null;
  convertedUrl: string | null;
  verified: boolean;
  providerMode: AffiliateProviderMode;
  product: {
    itemId: string | null;
    title: string | null;
    price: number | null;
    currencyId: string | null;
    permalink: string | null;
  };
  error?: string;
}

export interface WhatsAppSnapshot {
  state: ConnectionState;
  mode: SessionMode;
  botDesiredActive: boolean;
  botRunning: boolean;
  connectedSince: string | null;
  lastHeartbeatAt: string | null;
  serverStartedAt: string;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  connectedPhone: string | null;
  connectedName: string | null;
  lastError: string | null;
  reconnectAttempt: number;
  hasPersistedAuth: boolean;
  authRevisionHash: string | null;
  selection: GroupSelection;
  groups: DiscoveredGroup[];
  capturedEvents: CapturedGroupMessage[];
  mirrorSettings: MirrorSettings;
  mirrorStats: MirrorStats;
  mirrorActivity: MirrorActivityItem[];
  customPosts: CustomPostRecord[];
  catalogInbox: CatalogInboxItemRecord[];
  updatedAt: string;
}

export interface LogEntry {
  id: number;
  level: 'info' | 'warn' | 'error' | 'debug';
  module: string;
  message: string;
  timestamp: string;
}

export interface ApiPayload {
  snapshot: WhatsAppSnapshot;
  logs: LogEntry[];
  environment: {
    nodeVersion: string;
    authDirLabel: string;
    databaseLabel: string;
    phase: string;
  };
  error?: string;
}

export type ActiveTab =
  | 'overview'
  | 'whatsapp'
  | 'groups'
  | 'affiliate'
  | 'posts'
  | 'extension'
  | 'pipeline'
  | 'cloud';
