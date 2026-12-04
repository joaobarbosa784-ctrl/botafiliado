import type { Logger } from 'pino';
import type { BotDatabase, PublicationStatus } from '../database/index.ts';
import type { FormattedOfferMessage } from '../formatter/index.ts';
import type { LogBuffer } from '../logger/index.ts';
import { isGroupJid } from '../whatsapp/group-utils.ts';

export interface PublishJobInput {
  processedMessageId: number;
  sourceGroupJid: string;
  targetGroupJid: string;
  dedupKey: string;
  formatted: FormattedOfferMessage;
  affiliateVerified: boolean;
  skipDuplicateCheck?: boolean;
}

export interface PublishJobResult {
  publicationId: number;
  status: PublicationStatus;
  attempts: number;
  externalMessageId: string | null;
  errorMessage: string | null;
}

export type MessageSenderFn = (
  targetGroupJid: string,
  payload: FormattedOfferMessage,
) => Promise<{ externalMessageId: string | null }>;

export interface PublisherOptions {
  db: BotDatabase;
  logger: Logger;
  logBuffer: LogBuffer;
  minIntervalMs: number;
  duplicateWindowHours: number;
  maxRetries: number;
  sender: MessageSenderFn;
  waitForReady?: (timeoutMs: number) => Promise<boolean>;
}

export class OfferPublisherQueue {
  private readonly db: BotDatabase;
  private readonly logger: Logger;
  private readonly logBuffer: LogBuffer;
  private readonly sender: MessageSenderFn;
  private readonly waitForReady?: (timeoutMs: number) => Promise<boolean>;
  private minIntervalMs: number;
  private duplicateWindowHours: number;
  private maxRetries: number;

  private chain: Promise<void> = Promise.resolve();
  private lastSentAtMs = 0;

  constructor(options: PublisherOptions) {
    this.db = options.db;
    this.logger = options.logger;
    this.logBuffer = options.logBuffer;
    this.minIntervalMs = options.minIntervalMs;
    this.duplicateWindowHours = options.duplicateWindowHours;
    this.maxRetries = options.maxRetries;
    this.sender = options.sender;
    this.waitForReady = options.waitForReady;
  }

  updateTiming(options: { minIntervalMs?: number; duplicateWindowHours?: number }): void {
    if (typeof options.minIntervalMs === 'number') {
      this.minIntervalMs = Math.max(500, options.minIntervalMs);
    }
    if (typeof options.duplicateWindowHours === 'number') {
      this.duplicateWindowHours = Math.max(1, options.duplicateWindowHours);
    }
  }

  private pushLog(level: 'info' | 'warn' | 'error', message: string): void {
    this.logBuffer.push(level, 'publisher', message);
    this.logger[level]({ module: 'publisher' }, message);
  }

  enqueue(job: PublishJobInput): Promise<PublishJobResult> {
    const task = this.chain.then(() => this.processJob(job));
    this.chain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async processJob(job: PublishJobInput): Promise<PublishJobResult> {
    const now = new Date().toISOString();

    if (!job.affiliateVerified) {
      const created = this.db.createPublication({
        processedMessageId: job.processedMessageId,
        targetGroupJid: job.targetGroupJid,
        dedupKey: job.dedupKey,
        formattedText: job.formatted.text,
        hasMedia: job.formatted.hasMedia,
        status: 'blocked_unverified',
        attempts: 0,
        externalMessageId: null,
        errorMessage: 'Publicação bloqueada: conversão de link de afiliado obrigatória.',
        publishedAt: null,
        createdAt: now,
      });
      this.pushLog('warn', 'Publicação bloqueada: oferta sem conversão de link verificada.');
      return {
        publicationId: created.id!,
        status: 'blocked_unverified',
        attempts: 0,
        externalMessageId: null,
        errorMessage: created.errorMessage,
      };
    }

    if (
      !isGroupJid(job.targetGroupJid) ||
      job.targetGroupJid === job.sourceGroupJid
    ) {
      const created = this.db.createPublication({
        processedMessageId: job.processedMessageId,
        targetGroupJid: job.targetGroupJid,
        dedupKey: job.dedupKey,
        formattedText: job.formatted.text,
        hasMedia: job.formatted.hasMedia,
        status: 'blocked_unverified',
        attempts: 0,
        externalMessageId: null,
        errorMessage: 'Grupo de destino inválido ou idêntico ao grupo de origem.',
        publishedAt: null,
        createdAt: now,
      });
      return {
        publicationId: created.id!,
        status: 'blocked_unverified',
        attempts: 0,
        externalMessageId: null,
        errorMessage: created.errorMessage,
      };
    }

    if (
      !job.skipDuplicateCheck &&
      this.db.hasRecentPublishedDedupKey(
        job.dedupKey,
        job.targetGroupJid,
        this.duplicateWindowHours,
      )
    ) {
      const created = this.db.createPublication({
        processedMessageId: job.processedMessageId,
        targetGroupJid: job.targetGroupJid,
        dedupKey: job.dedupKey,
        formattedText: job.formatted.text,
        hasMedia: job.formatted.hasMedia,
        status: 'skipped_duplicate',
        attempts: 0,
        externalMessageId: null,
        errorMessage: `Produto duplicado dentro da janela de ${this.duplicateWindowHours}h (${job.dedupKey}).`,
        publishedAt: null,
        createdAt: now,
      });
      this.pushLog(
        'info',
        `Oferta ignorada por duplicidade (${job.dedupKey}) na janela de ${this.duplicateWindowHours}h.`,
      );
      return {
        publicationId: created.id!,
        status: 'skipped_duplicate',
        attempts: 0,
        externalMessageId: null,
        errorMessage: created.errorMessage,
      };
    }

    const created = this.db.createPublication({
      processedMessageId: job.processedMessageId,
      targetGroupJid: job.targetGroupJid,
      dedupKey: job.dedupKey,
      formattedText: job.formatted.text,
      hasMedia: job.formatted.hasMedia,
      status: 'queued',
      attempts: 0,
      externalMessageId: null,
      errorMessage: null,
      publishedAt: null,
      createdAt: now,
    });

    // Enforce responsible minimum interval between posts
    const elapsed = Date.now() - this.lastSentAtMs;
    if (this.lastSentAtMs > 0 && elapsed < this.minIntervalMs) {
      await new Promise((resolve) =>
        setTimeout(resolve, this.minIntervalMs - elapsed),
      );
    }

    let attempts = 0;
    let lastError: string | null = null;
    const totalTries = 1 + this.maxRetries;

    for (let i = 0; i < totalTries; i += 1) {
      attempts += 1;
      try {
        if (this.waitForReady) {
          await this.waitForReady(i === 0 ? 10000 : 12000);
        }
        const sent = await this.sender(job.targetGroupJid, job.formatted);
        this.lastSentAtMs = Date.now();
        const publishedAt = new Date().toISOString();
        this.db.updatePublicationStatus(created.id!, {
          status: 'published',
          attempts,
          externalMessageId: sent.externalMessageId,
          errorMessage: null,
          publishedAt,
        });
        this.pushLog(
          'info',
          `Oferta publicada no destino (${job.dedupKey}) após ${attempts} tentativa(s).`,
        );
        return {
          publicationId: created.id!,
          status: 'published',
          attempts,
          externalMessageId: sent.externalMessageId,
          errorMessage: null,
        };
      } catch (err) {
        lastError =
          err instanceof Error ? err.message : 'Erro desconhecido ao enviar mensagem.';
        this.pushLog(
          'warn',
          `Tentativa ${attempts}/${totalTries} falhou ao publicar no destino: ${lastError}`,
        );
        if (i < totalTries - 1) {
          await new Promise((resolve) => setTimeout(resolve, 2000 * (i + 1)));
        }
      }
    }

    this.db.updatePublicationStatus(created.id!, {
      status: 'failed',
      attempts,
      externalMessageId: null,
      errorMessage: lastError,
      publishedAt: null,
    });

    return {
      publicationId: created.id!,
      status: 'failed',
      attempts,
      externalMessageId: null,
      errorMessage: lastError,
    };
  }
}
