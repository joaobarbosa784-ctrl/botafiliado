import type { Logger } from 'pino';
import {
  buildDedupKey,
  convertToAffiliateLink,
  fetchOpenGraphImage,
  fetchOpenGraphMedia,
  type AffiliateConversionConfig,
  type FetchLike,
} from '../affiliate/index.ts';
import type {
  BotDatabase,
  MirrorRuntimeSettings,
  PublicationStatus,
} from '../database/index.ts';
import { evaluateOfferMessage } from '../filters/index.ts';
import { formatOfferMessage, type LinkReplacementPair } from '../formatter/index.ts';
import type { LogBuffer } from '../logger/index.ts';
import type { OfferPublisherQueue } from '../publisher/index.ts';

export interface IncomingMirrorMessage {
  messageId: string;
  groupJid: string;
  senderJid: string | null;
  fromMe: boolean;
  text: string;
  hasMedia: boolean;
  imageBuffer?: Buffer;
  imageMimetype?: string;
  skipDuplicateCheck?: boolean;
}

export interface MirrorPipelineResult {
  processedMessageId: number | null;
  accepted: boolean;
  filterStatus: string;
  filterReason: string;
  convertedCount: number;
  publicationStatus: PublicationStatus | null;
  publicationError: string | null;
}

export class MirrorPipeline {
  private readonly db: BotDatabase;
  private readonly logger: Logger;
  private readonly logBuffer: LogBuffer;
  private readonly publisher: OfferPublisherQueue;
  private readonly getSettings: () => MirrorRuntimeSettings;
  private readonly getWebhookToken?: () => string | undefined;
  private readonly getLinkBuilderAuth?: () => { cookie?: string; csrfToken?: string };
  private readonly fetchFn?: FetchLike;

  constructor(options: {
    db: BotDatabase;
    logger: Logger;
    logBuffer: LogBuffer;
    publisher: OfferPublisherQueue;
    getSettings: () => MirrorRuntimeSettings;
    getWebhookToken?: () => string | undefined;
    getLinkBuilderAuth?: () => { cookie?: string; csrfToken?: string };
    fetchFn?: FetchLike;
  }) {
    this.db = options.db;
    this.logger = options.logger;
    this.logBuffer = options.logBuffer;
    this.publisher = options.publisher;
    this.getSettings = options.getSettings;
    this.getWebhookToken = options.getWebhookToken;
    this.getLinkBuilderAuth = options.getLinkBuilderAuth;
    this.fetchFn = options.fetchFn;
  }

  private pushLog(level: 'info' | 'warn' | 'error', message: string): void {
    this.logBuffer.push(level, 'mirror', message);
    this.logger[level]({ module: 'mirror' }, message);
  }

  async processMessage(input: IncomingMirrorMessage): Promise<MirrorPipelineResult> {
    const selection = this.db.getGroupSelection();
    const settings = this.getSettings();

    if ((settings.operationMode ?? 'mirror') === 'own_posts') {
      return {
        processedMessageId: null,
        accepted: false,
        filterStatus: 'mirror_paused',
        filterReason: 'Bot configurado no modo Somente Meus Posts (espelhamento de terceiros desativado).',
        convertedCount: 0,
        publicationStatus: null,
        publicationError: null,
      };
    }

    const configuredSources =
      selection.sourceGroupJids && selection.sourceGroupJids.length > 0
        ? selection.sourceGroupJids
        : selection.sourceGroupJid
          ? [selection.sourceGroupJid]
          : [];

    if (!settings.mirrorEnabled) {
      if (configuredSources.includes(input.groupJid.trim())) {
        this.pushLog(
          'warn',
          'Oferta recebida em um grupo de origem, mas o espelhamento automático está pausado (mirrorEnabled = false).',
        );
      }
      return {
        processedMessageId: null,
        accepted: false,
        filterStatus: 'mirror_paused',
        filterReason: 'Espelhamento automático pausado nas configurações.',
        convertedCount: 0,
        publicationStatus: null,
        publicationError: null,
      };
    }

    if (this.db.hasProcessedMessage(input.messageId)) {
      return {
        processedMessageId: null,
        accepted: false,
        filterStatus: 'duplicate_message_id',
        filterReason: 'Mensagem já processada anteriormente.',
        convertedCount: 0,
        publicationStatus: null,
        publicationError: null,
      };
    }

    const filterResult = evaluateOfferMessage({
      messageId: input.messageId,
      groupJid: input.groupJid,
      sourceGroupJid: selection.sourceGroupJid,
      sourceGroupJids: configuredSources,
      fromMe: input.fromMe,
      text: input.text,
      hasMedia: input.hasMedia,
    });

    // Do not clutter processed_messages with self-messages or unrelated groups
    if (
      filterResult.status === 'rejected_self' ||
      filterResult.status === 'rejected_non_source'
    ) {
      return {
        processedMessageId: null,
        accepted: false,
        filterStatus: filterResult.status,
        filterReason: filterResult.reason,
        convertedCount: 0,
        publicationStatus: null,
        publicationError: null,
      };
    }

    const now = new Date().toISOString();
    const processed = this.db.recordProcessedMessage({
      messageId: input.messageId,
      sourceGroupJid: input.groupJid,
      senderJid: input.senderJid,
      rawText: input.text,
      hasMedia: input.hasMedia,
      filterStatus: filterResult.status,
      filterReason: filterResult.reason,
      detectedUrls: filterResult.mercadoLivreUrls,
      productItemId: null,
      productTitle: null,
      createdAt: now,
    });

    if (!filterResult.accepted) {
      this.pushLog('info', `Filtro descartou mensagem (${filterResult.status}): ${filterResult.reason}`);
      return {
        processedMessageId: processed.id!,
        accepted: false,
        filterStatus: filterResult.status,
        filterReason: filterResult.reason,
        convertedCount: 0,
        publicationStatus: null,
        publicationError: null,
      };
    }

    const linkBuilderAuth = this.getLinkBuilderAuth?.();
    const affiliateConfig: AffiliateConversionConfig = {
      mode: settings.affiliateMode,
      affiliateTag: settings.affiliateTag,
      linkBuilderCookie: linkBuilderAuth?.cookie ?? null,
      linkBuilderCsrfToken: linkBuilderAuth?.csrfToken ?? null,
      mattTool: settings.mattTool,
      mattWord: settings.mattWord,
      webhookUrl: settings.webhookUrl,
      webhookToken: this.getWebhookToken?.() ?? null,
    };

    const replacements: LinkReplacementPair[] = [];
    let primaryItemId: string | null = null;
    let primaryProductTitle: string | null = null;
    let primaryResolvedUrl: string | null = null;
    const primaryOriginalUrl = filterResult.mercadoLivreUrls[0]!;
    let conversionFailureReason: string | null = null;

    for (const mlUrl of filterResult.mercadoLivreUrls) {
      const conv = await convertToAffiliateLink(mlUrl, affiliateConfig, {
        fetchFn: this.fetchFn,
      });

      this.db.recordLinkConversion({
        processedMessageId: processed.id!,
        originalUrl: conv.originalUrl,
        resolvedUrl: conv.resolvedUrl,
        convertedUrl: conv.convertedUrl,
        providerMode: conv.providerMode,
        productItemId: conv.product.itemId,
        productTitle: conv.product.title,
        verified: conv.verified,
        errorMessage: conv.error ?? null,
        createdAt: new Date().toISOString(),
      });

      if (!primaryItemId && conv.product.itemId) {
        primaryItemId = conv.product.itemId;
      }
      if (!primaryProductTitle && conv.product.title) {
        primaryProductTitle = conv.product.title;
      }
      if (!primaryResolvedUrl && conv.resolvedUrl) {
        primaryResolvedUrl = conv.resolvedUrl;
      }

      if (conv.verified && conv.convertedUrl) {
        replacements.push({
          originalUrl: conv.originalUrl,
          convertedUrl: conv.convertedUrl,
        });
      } else {
        conversionFailureReason =
          conv.error ?? 'Conversão de afiliado obrigatória não confirmada.';
      }
    }

    if (primaryItemId || primaryProductTitle) {
      this.db.updateProcessedMessageProduct(
        processed.id!,
        primaryItemId,
        primaryProductTitle,
      );
    }

    if (!selection.targetGroupJid) {
      const reason = 'Grupo de destino não configurado; oferta retida sem publicação.';
      this.db.createPublication({
        processedMessageId: processed.id!,
        targetGroupJid: 'unconfigured@g.us',
        dedupKey: buildDedupKey(primaryItemId, primaryResolvedUrl, primaryOriginalUrl),
        formattedText: input.text,
        hasMedia: input.hasMedia,
        status: 'blocked_unverified',
        attempts: 0,
        externalMessageId: null,
        errorMessage: reason,
        publishedAt: null,
        createdAt: new Date().toISOString(),
      });
      this.pushLog('warn', reason);
      return {
        processedMessageId: processed.id!,
        accepted: true,
        filterStatus: filterResult.status,
        filterReason: filterResult.reason,
        convertedCount: replacements.length,
        publicationStatus: 'blocked_unverified',
        publicationError: reason,
      };
    }

    // Mandatory rule: never publish if ANY Mercado Livre link failed affiliate conversion
    if (
      conversionFailureReason ||
      replacements.length !== filterResult.mercadoLivreUrls.length
    ) {
      const blockReason =
        conversionFailureReason ??
        'Conversão de afiliado obrigatória não confirmada; oferta não enviada.';
      this.db.createPublication({
        processedMessageId: processed.id!,
        targetGroupJid: selection.targetGroupJid,
        dedupKey: buildDedupKey(primaryItemId, primaryResolvedUrl, primaryOriginalUrl),
        formattedText: input.text,
        hasMedia: input.hasMedia,
        status: 'blocked_unverified',
        attempts: 0,
        externalMessageId: null,
        errorMessage: blockReason,
        publishedAt: null,
        createdAt: new Date().toISOString(),
      });
      this.pushLog('warn', `Oferta retida sem conversão de link: ${blockReason}`);
      return {
        processedMessageId: processed.id!,
        accepted: true,
        filterStatus: filterResult.status,
        filterReason: filterResult.reason,
        convertedCount: replacements.length,
        publicationStatus: 'blocked_unverified',
        publicationError: blockReason,
      };
    }

    let effectiveImageBuffer: Buffer | undefined;
    let effectiveImageMimetype: string | undefined;
    let effectiveJpegThumbnail: Buffer | undefined;
    let effectiveImageWidth: number | undefined;
    let effectiveImageHeight: number | undefined;

    try {
      const candidateUrls = [
        replacements[0]?.convertedUrl,
        primaryOriginalUrl,
        primaryResolvedUrl,
      ].filter(Boolean) as string[];
      const mediaResult = await fetchOpenGraphMedia(candidateUrls, {
        fetchFn: this.fetchFn,
        cookie: affiliateConfig.linkBuilderCookie,
      });
      if (mediaResult) {
        effectiveImageBuffer = mediaResult.buffer;
        effectiveImageMimetype = mediaResult.mimetype;
        effectiveJpegThumbnail = mediaResult.jpegThumbnail;
        effectiveImageWidth = mediaResult.width;
        effectiveImageHeight = mediaResult.height;
        this.pushLog(
          'info',
          `Imagem oficial extraída do link do Mercado Livre (${mediaResult.buffer.byteLength} bytes).`,
        );
      } else {
        this.pushLog(
          'warn',
          'Link do Mercado Livre não expôs imagem do produto; publicando texto + link sem reutilizar mídia do grupo de origem.',
        );
      }
    } catch {
      // Ignore image fetch failure and publish formatted offer text with affiliate link
    }

    const formatted = formatOfferMessage({
      originalText: input.text,
      replacements,
      imageBuffer: effectiveImageBuffer,
      imageMimetype: effectiveImageMimetype,
      jpegThumbnail: effectiveJpegThumbnail,
      imageWidth: effectiveImageWidth,
      imageHeight: effectiveImageHeight,
      hasMedia: Boolean(effectiveImageBuffer),
    });

    const dedupKey = buildDedupKey(
      primaryItemId,
      primaryResolvedUrl,
      primaryOriginalUrl,
    );

    const publishResult = await this.publisher.enqueue({
      processedMessageId: processed.id!,
      sourceGroupJid: input.groupJid,
      targetGroupJid: selection.targetGroupJid,
      dedupKey,
      formatted,
      affiliateVerified: true,
      skipDuplicateCheck: Boolean(input.skipDuplicateCheck),
    });

    return {
      processedMessageId: processed.id!,
      accepted: true,
      filterStatus: filterResult.status,
      filterReason: filterResult.reason,
      convertedCount: replacements.length,
      publicationStatus: publishResult.status,
      publicationError: publishResult.errorMessage,
    };
  }
}
