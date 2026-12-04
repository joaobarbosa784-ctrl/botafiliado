import type {
  AffiliateProviderMode,
  BotOperationMode,
  CatalogInboxItemRecord,
  CustomPostRecord,
  MirrorActivityItem,
  MirrorRuntimeSettings,
  MirrorStats,
} from '../database/index.ts';

export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'connected'
  | 'reconnecting'
  | 'logged_out'
  | 'error';

export type SessionMode = 'idle' | 'baileys' | 'sandbox';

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

export interface PublicMirrorSettings extends MirrorRuntimeSettings {
  operationMode: BotOperationMode;
  affiliateMode: AffiliateProviderMode;
  hasWebhookToken: boolean;
  hasLinkBuilderCookie: boolean;
  affiliateCookieMask: string | null;
  affiliateCookieSource: 'database' | 'env' | 'none';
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
  mirrorSettings: PublicMirrorSettings;
  mirrorStats: MirrorStats;
  mirrorActivity: MirrorActivityItem[];
  customPosts: CustomPostRecord[];
  catalogInbox: CatalogInboxItemRecord[];
  updatedAt: string;
}

export interface RawBaileysGroupMetadata {
  id: string;
  subject?: string | null;
  size?: number;
  participants?: Array<{ id: string; admin?: string | null }>;
  announce?: boolean;
  restrict?: boolean;
  owner?: string | null;
  desc?: string | null;
  addressingMode?: 'lid' | 'pn' | string;
  ephemeralDuration?: number;
}

export interface MinimalMediaFields {
  caption?: string | null;
  mimetype?: string | null;
  url?: string | null;
  directPath?: string | null;
  mediaKey?: Uint8Array | Buffer | null;
  jpegThumbnail?: Uint8Array | Buffer | string | null;
  viewOnce?: boolean | null;
  width?: number | null;
  height?: number | null;
}

export interface MinimalTemplateVariant {
  contentText?: string | null;
  hydratedContentText?: string | null;
  footerText?: string | null;
  hydratedFooterText?: string | null;
  imageMessage?: MinimalMediaFields | null;
  documentMessage?: (MinimalMediaFields & { title?: string | null; fileName?: string | null }) | null;
  videoMessage?: MinimalMediaFields | null;
}

export interface MinimalInteractiveMessage {
  header?: {
    title?: string | null;
    subtitle?: string | null;
    hasMediaAttachment?: boolean | null;
    imageMessage?: MinimalMediaFields | null;
    documentMessage?: (MinimalMediaFields & { title?: string | null; fileName?: string | null }) | null;
    videoMessage?: MinimalMediaFields | null;
  } | null;
  body?: { text?: string | null } | null;
  footer?: { text?: string | null } | null;
  nativeFlowMessage?: {
    buttons?: Array<{
      name?: string | null;
      buttonParamsJson?: string | null;
    }> | null;
  } | null;
}

export interface MinimalListMessage {
  title?: string | null;
  description?: string | null;
  footerText?: string | null;
  buttonText?: string | null;
}

export interface MinimalWAMessageContent {
  conversation?: string | null;
  extendedTextMessage?: {
    text?: string | null;
    matchedText?: string | null;
    canonicalUrl?: string | null;
    jpegThumbnail?: Uint8Array | Buffer | string | null;
    thumbnailDirectPath?: string | null;
    mediaKey?: Uint8Array | Buffer | null;
  } | null;
  imageMessage?: MinimalMediaFields | null;
  videoMessage?: MinimalMediaFields | null;
  documentMessage?: (MinimalMediaFields & { title?: string | null; fileName?: string | null }) | null;
  buttonsMessage?: MinimalTemplateVariant | null;
  templateMessage?: {
    hydratedFourRowTemplate?: MinimalTemplateVariant | null;
    hydratedTemplate?: MinimalTemplateVariant | null;
    fourRowTemplate?: MinimalTemplateVariant | null;
  } | null;
  interactiveMessage?: MinimalInteractiveMessage | null;
  listMessage?: MinimalListMessage | null;
  deviceSentMessage?: {
    destinationJid?: string | null;
    message?: MinimalWAMessageContent | null;
  } | null;
  ephemeralMessage?: { message?: MinimalWAMessageContent | null } | null;
  viewOnceMessage?: { message?: MinimalWAMessageContent | null } | null;
  viewOnceMessageV2?: { message?: MinimalWAMessageContent | null } | null;
  viewOnceMessageV2Extension?: { message?: MinimalWAMessageContent | null } | null;
  documentWithCaptionMessage?: { message?: MinimalWAMessageContent | null } | null;
  editedMessage?: { message?: MinimalWAMessageContent | null } | null;
  associatedChildMessage?: { message?: MinimalWAMessageContent | null } | null;
  groupStatusMessage?: { message?: MinimalWAMessageContent | null } | null;
  groupStatusMessageV2?: { message?: MinimalWAMessageContent | null } | null;
  protocolMessage?: {
    type?: number | null;
    editedMessage?: MinimalWAMessageContent | null;
  } | null;
}

export interface MinimalWAMessage {
  key?: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
    fromMe?: boolean | null;
  };
  message?: MinimalWAMessageContent | null;
  messageTimestamp?: number | LongLike | null;
}

export interface LongLike {
  toNumber?: () => number;
}
