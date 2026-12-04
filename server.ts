import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  assertSafeExternalUrl,
  extractMercadoLivreItemId,
  extractTrackingCredentialsFromSampleUrl,
} from './src/bot/affiliate/index.ts';
import type { PulledMercadoLivreProduct } from './src/bot/affiliate/catalog-puller.ts';
import { loadConfig } from './src/bot/config/env.ts';
import { BotDatabase } from './src/bot/database/index.ts';
import { buildChromeExtensionZipBuffer } from './src/bot/extension/chrome-extension.ts';
import { createAppLogger, createLogBuffer } from './src/bot/logger/index.ts';
import { WhatsAppConnectionService } from './src/bot/whatsapp/client.ts';
import { normalizeSourceGroupJids } from './src/bot/whatsapp/group-utils.ts';

const selectionPayloadSchema = z.object({
  sourceGroupJid: z.string().trim().min(1).nullable().optional(),
  sourceGroupJids: z.array(z.string().trim().min(1)).max(20).optional(),
  targetGroupJid: z.string().trim().min(1).nullable(),
});

const mirrorSettingsPayloadSchema = z.object({
  mirrorEnabled: z.boolean().optional(),
  operationMode: z.enum(['mirror', 'own_posts', 'both']).optional(),
  affiliateMode: z.enum(['disabled', 'linkbuilder', 'tracking_params', 'webhook']).optional(),
  affiliateTag: z.string().trim().max(120).nullable().optional(),
  mattTool: z.string().trim().max(120).nullable().optional(),
  mattWord: z.string().trim().max(120).nullable().optional(),
  webhookUrl: z.string().trim().max(500).nullable().optional(),
  minIntervalMs: z.coerce.number().int().min(500).max(300000).optional(),
  duplicateWindowHours: z.coerce.number().int().min(1).max(720).optional(),
});

const testAffiliatePayloadSchema = z.object({
  url: z.string().trim().url('Informe uma URL válida para teste.'),
});

const affiliateCredentialsPayloadSchema = z.object({
  cookieOrSsid: z.string().trim().max(4000).nullable().optional(),
  affiliateTag: z.string().trim().max(120).nullable().optional(),
  clearCookie: z.boolean().optional(),
  validateSession: z.boolean().optional(),
});

const demoMessagePayloadSchema = z
  .object({
    groupJid: z.string().trim().min(1).optional(),
    text: z.string().trim().min(1).max(600).optional(),
    hasMedia: z.boolean().optional(),
  })
  .optional();

async function startServer(): Promise<void> {
  const config = loadConfig();
  const logger = createAppLogger(config.LOG_LEVEL, config.NODE_ENV !== 'production');
  const logBuffer = createLogBuffer(120);
  const db = new BotDatabase(config.resolvedDatabasePath);
  const whatsapp = new WhatsAppConnectionService({
    config,
    db,
    logger,
    logBuffer,
  });

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const buildPayload = () => ({
    snapshot: whatsapp.getSnapshot(),
    logs: logBuffer.list(40),
    environment: {
      nodeVersion: process.version,
      authDirLabel: config.WA_AUTH_DIR,
      databaseLabel: config.DATABASE_PATH,
      phase: 'Sistema Completo · Espelhamento Automático Mercado Livre',
    },
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, phase: 'complete' });
  });

  app.get('/api/whatsapp/snapshot', (_req, res) => {
    res.json(buildPayload());
  });

  app.post('/api/whatsapp/bot/toggle', async (req, res) => {
    const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Informe enabled (true/false) para ativar ou pausar o bot.',
        ...buildPayload(),
      });
      return;
    }

    try {
      if (parsed.data.enabled) {
        await whatsapp.activateBot();
      } else {
        await whatsapp.pauseBot();
      }
      res.json(buildPayload());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Falha ao alternar estado do bot.',
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/connect', async (_req, res) => {
    try {
      await whatsapp.connect();
      res.json(buildPayload());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Falha ao iniciar conexão.',
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/disconnect', async (_req, res) => {
    await whatsapp.pauseBot();
    res.json(buildPayload());
  });

  app.post('/api/whatsapp/reset-session', async (_req, res) => {
    await whatsapp.resetSession();
    res.json(buildPayload());
  });

  app.post('/api/whatsapp/groups/refresh', async (_req, res) => {
    try {
      await whatsapp.refreshGroups({ force: true, throwOnRateLimit: true });
      res.json(buildPayload());
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao atualizar grupos.';
      const statusCode = msg.toLowerCase().includes('rate-overlimit') ? 429 : 400;
      res.status(statusCode).json({
        error: msg,
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/renew', async (_req, res) => {
    try {
      await whatsapp.renewConnection();
      res.json(buildPayload());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Falha ao renovar conexão do WhatsApp.',
        ...buildPayload(),
      });
    }
  });

  app.get('/api/whatsapp/auth/backup', (_req, res) => {
    try {
      const bundle = whatsapp.exportAuthBundle();
      res.json({ bundle });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Falha ao exportar sessão WhatsApp.',
      });
    }
  });

  app.put('/api/whatsapp/groups/selection', (req, res) => {
    const parsed = selectionPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Formato inválido para seleção de grupos.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const normalizedSources = normalizeSourceGroupJids(parsed.data);
      whatsapp.updateGroupSelection({
        sourceGroupJid: normalizedSources[0] ?? null,
        sourceGroupJids: normalizedSources,
        targetGroupJid: parsed.data.targetGroupJid,
      });
      res.json(buildPayload());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Seleção inválida.',
        ...buildPayload(),
      });
    }
  });

  app.put('/api/whatsapp/mirror/settings', (req, res) => {
    const parsed = mirrorSettingsPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Configurações de espelhamento inválidas.',
        details: parsed.error.flatten(),
      });
      return;
    }

    const data = parsed.data;
    if (data.webhookUrl) {
      try {
        const safeUrl = assertSafeExternalUrl(data.webhookUrl, false);
        if (safeUrl.protocol !== 'https:') {
          throw new Error('O webhook de afiliados deve usar protocolo HTTPS.');
        }
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'URL do webhook inválida.',
        });
        return;
      }
    }

    if (data.affiliateMode === 'linkbuilder') {
      const current = whatsapp.getMirrorSettings();
      const effectiveTag =
        data.affiliateTag ??
        current.affiliateTag ??
        data.mattWord ??
        current.mattWord;
      if (!effectiveTag?.trim()) {
        res.status(400).json({
          error:
            'Informe sua Etiqueta (tag) do Mercado Livre Afiliados para usar o Conversor Link Builder.',
        });
        return;
      }
    }

    if (
      data.affiliateMode === 'tracking_params' &&
      (!data.mattTool?.trim() || !data.mattWord?.trim())
    ) {
      const current = whatsapp.getMirrorSettings();
      if (!(data.mattTool ?? current.mattTool) || !(data.mattWord ?? current.mattWord)) {
        res.status(400).json({
          error:
            'Importe um link seu do Mercado Livre ou informe matt_tool e matt_word da sua conta.',
        });
        return;
      }
    }

    whatsapp.updateMirrorSettings(data);
    res.json(buildPayload());
  });

  app.post('/api/whatsapp/affiliate/credentials', async (req, res) => {
    const parsed = affiliateCredentialsPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Payload inválido para credenciais do Mercado Livre.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const { validation } = await whatsapp.saveAffiliateCredentials(parsed.data);
      res.json({
        ...buildPayload(),
        validation,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao validar ou armazenar credenciais do Mercado Livre.',
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/cloud/hydrate', async (req, res) => {
    const cloudHydrateSchema = z.object({
      mirrorEnabled: z.boolean().optional(),
      operationMode: z.enum(['mirror', 'own_posts', 'both']).optional(),
      affiliateMode: z
        .enum(['disabled', 'linkbuilder', 'tracking_params', 'webhook'])
        .optional(),
      affiliateTag: z.string().trim().max(120).nullable().optional(),
      mattTool: z.string().trim().max(120).nullable().optional(),
      mattWord: z.string().trim().max(120).nullable().optional(),
      webhookUrl: z.string().trim().max(500).nullable().optional(),
      minIntervalMs: z.coerce.number().int().min(500).max(300000).optional(),
      duplicateWindowHours: z.coerce.number().int().min(1).max(720).optional(),
      sourceGroupJid: z.string().trim().max(160).nullable().optional(),
      sourceGroupJids: z.array(z.string().trim().max(160)).max(20).optional(),
      targetGroupJid: z.string().trim().max(160).nullable().optional(),
      botDesiredActive: z.boolean().optional(),
      cookieOrSsid: z.string().trim().max(4000).nullable().optional(),
      whatsappAuthBackupJson: z.string().max(450000).nullable().optional(),
      customPosts: z
        .array(
          z.object({
            clientId: z.string().trim().min(1).max(128),
            title: z.string().trim().max(200),
            rawText: z.string().min(1).max(4000),
            productUrl: z.string().trim().min(1).max(1000),
            convertedUrl: z.string().trim().max(1000).nullable().optional(),
            imageUrl: z.string().trim().max(1000).nullable().optional(),
            scheduleType: z.enum(['now', 'once', 'recurring_hours', 'daily']),
            intervalHours: z.coerce.number().int().min(0).max(720).nullable().optional(),
            scheduledAt: z.string().trim().max(64).nullable().optional(),
            nextRunAt: z.string().trim().max(64).nullable().optional(),
            status: z.enum(['scheduled', 'published', 'paused', 'failed']),
            lastError: z.string().trim().max(500).nullable().optional(),
            externalMessageId: z.string().trim().max(128).nullable().optional(),
            lastPublishedAt: z.string().trim().max(64).nullable().optional(),
          }),
        )
        .max(100)
        .optional(),
    });

    const parsed = cloudHydrateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Payload inválido para hidratação da nuvem.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      await whatsapp.hydrateFromCloud(parsed.data);
      res.json(buildPayload());
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Não foi possível aplicar os dados da nuvem ao servidor.',
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/affiliate/extract-credentials', async (req, res) => {
    const parsed = testAffiliatePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Cole uma URL válida do Mercado Livre para extrair suas credenciais.',
      });
      return;
    }

    try {
      assertSafeExternalUrl(parsed.data.url, true);
      const auth = whatsapp.getEffectiveLinkBuilderAuth();
      const extracted = await extractTrackingCredentialsFromSampleUrl(parsed.data.url, {
        cookie: auth.cookie ?? null,
      });
      res.json({ result: extracted });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'URL fora dos domínios oficiais do Mercado Livre.',
      });
    }
  });

  app.post('/api/whatsapp/affiliate/test', async (req, res) => {
    const parsed = testAffiliatePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'URL inválida para teste de conversão.',
      });
      return;
    }

    const result = await whatsapp.testAffiliateConversion(parsed.data.url);
    res.json({ result });
  });

  app.post('/api/whatsapp/mirror/clear-history', (_req, res) => {
    db.clearPipelineHistory();
    db.clearCapturedEvents();
    res.json(buildPayload());
  });

  app.post('/api/whatsapp/own-posts/preview', async (req, res) => {
    const parsed = testAffiliatePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Informe uma URL válida do Mercado Livre para gerar a prévia.',
      });
      return;
    }

    try {
      assertSafeExternalUrl(parsed.data.url, true);
      const preview = await whatsapp.previewOwnPost(parsed.data.url);
      res.json({ preview });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Não foi possível extrair os dados do produto no Mercado Livre.',
      });
    }
  });

  app.post('/api/whatsapp/own-posts', async (req, res) => {
    const createSchema = z.object({
      title: z.string().trim().max(200).nullable().optional(),
      rawText: z.string().trim().min(1, 'Escreva o texto do post.').max(4000),
      productUrl: z
        .string()
        .trim()
        .url('Informe uma URL válida do Mercado Livre.')
        .max(1000),
      imageUrl: z.string().trim().max(1000).nullable().optional(),
      scheduleType: z.enum(['now', 'once', 'recurring_hours', 'daily']),
      intervalHours: z.coerce.number().int().min(1).max(720).nullable().optional(),
      scheduledAt: z.string().trim().max(64).nullable().optional(),
    });

    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Dados inválidos para criação da postagem própria.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      assertSafeExternalUrl(parsed.data.productUrl, true);
      if (parsed.data.imageUrl?.trim()) {
        const safeImg = assertSafeExternalUrl(parsed.data.imageUrl.trim(), false);
        if (safeImg.protocol !== 'https:') {
          throw new Error('A imagem personalizada deve usar protocolo HTTPS.');
        }
      }
      const post = await whatsapp.createOwnPost(parsed.data);
      res.json({
        ...buildPayload(),
        post,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Não foi possível criar ou publicar a postagem própria.',
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/own-posts/:id/publish', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID de postagem inválido.' });
      return;
    }
    try {
      const post = await whatsapp.dispatchOwnPost(id);
      res.json({
        ...buildPayload(),
        post,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Falha ao publicar postagem própria.',
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/own-posts/:id/toggle', async (req, res) => {
    const id = Number(req.params.id);
    const parsed = z.object({ paused: z.boolean() }).safeParse(req.body);
    if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
      res.status(400).json({ error: 'Parâmetros inválidos para pausar/retomar.' });
      return;
    }
    try {
      const post = await whatsapp.toggleOwnPostPause(id, parsed.data.paused);
      res.json({
        ...buildPayload(),
        post,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Falha ao atualizar agendamento.',
        ...buildPayload(),
      });
    }
  });

  app.delete('/api/whatsapp/own-posts/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID de postagem inválido.' });
      return;
    }
    const removed = whatsapp.deleteOwnPost(id);
    res.json({
      ...buildPayload(),
      removed,
    });
  });

  app.get('/api/whatsapp/extension/download', (req, res) => {
    const forwardedProto = req.headers['x-forwarded-proto'];
    const proto =
      typeof forwardedProto === 'string' && forwardedProto.trim()
        ? forwardedProto.split(',')[0]!.trim()
        : req.protocol || 'http';
    const host = req.get('host') ?? `localhost:${config.PORT}`;
    const origin = `${proto}://${host}`;
    const zipBuffer = buildChromeExtensionZipBuffer(origin);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="extensao-ml-whatsapp-mirror.zip"',
    );
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).end(zipBuffer);
  });

  app.options('/api/whatsapp/catalog/import', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.status(204).end();
  });

  app.post('/api/whatsapp/catalog/import', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    const importItemSchema = z.object({
      id: z.string().trim().max(120).optional(),
      itemId: z.string().trim().max(40).nullable().optional(),
      title: z.string().trim().min(1).max(200),
      price: z.coerce.number().finite().nonnegative().nullable().optional(),
      originalPrice: z.coerce.number().finite().nonnegative().nullable().optional(),
      discountPercent: z.coerce.number().int().min(1).max(99).nullable().optional(),
      currencyId: z.string().trim().max(10).optional(),
      imageUrl: z.string().trim().max(1000).nullable().optional(),
      permalink: z.string().trim().url().max(1000),
      freeShipping: z.boolean().optional(),
    });

    const parsed = z
      .object({
        products: z.array(importItemSchema).min(1).max(50),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        error: 'Lista de produtos inválida para importação.',
        details: parsed.error.flatten(),
      });
      return;
    }

    const validItems: PulledMercadoLivreProduct[] = [];
    for (const raw of parsed.data.products) {
      try {
        const safePermalink = assertSafeExternalUrl(raw.permalink, true);
        if (safePermalink.protocol === 'http:') safePermalink.protocol = 'https:';
        let safeImg: string | null = null;
        if (raw.imageUrl?.trim()) {
          const parsedImg = assertSafeExternalUrl(raw.imageUrl.trim(), false);
          if (parsedImg.protocol === 'https:') {
            safeImg = parsedImg.toString();
          }
        }
        const itemId =
          raw.itemId?.trim().toUpperCase() ||
          extractMercadoLivreItemId(safePermalink.toString());
        const key =
          raw.id?.trim() ||
          itemId ||
          `${safePermalink.origin}${safePermalink.pathname}`.toLowerCase();

        validItems.push({
          id: key,
          itemId,
          title: raw.title,
          price: raw.price ?? null,
          originalPrice: raw.originalPrice ?? null,
          discountPercent: raw.discountPercent ?? null,
          currencyId: raw.currencyId?.trim() || 'BRL',
          imageUrl: safeImg,
          permalink: safePermalink.toString(),
          freeShipping: Boolean(raw.freeShipping),
          source: 'chrome_extension',
        });
      } catch {
        // Ignore items pointing outside official Mercado Livre domains
      }
    }

    if (validItems.length === 0) {
      res.status(400).json({
        error:
          'Nenhum produto válido com domínio oficial do Mercado Livre foi encontrado no envio.',
      });
      return;
    }

    const inbox = whatsapp.importCatalogProducts(validItems);
    res.json({
      ok: true,
      importedCount: validItems.length,
      totalInboxCount: inbox.length,
      ...buildPayload(),
    });
  });

  app.post('/api/whatsapp/catalog/pull', async (req, res) => {
    const pullSchema = z.object({
      mode: z.enum(['search', 'url', 'bulk_links']),
      query: z.string().trim().max(160).optional(),
      url: z.string().trim().max(1000).optional(),
      bulkText: z.string().max(15000).optional(),
      discountOnly: z.boolean().optional(),
      limit: z.coerce.number().int().min(1).max(30).optional(),
    });

    const parsed = pullSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Parâmetros inválidos para buscar produtos do Mercado Livre.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const pullResult = await whatsapp.pullCatalogProducts(parsed.data);
      res.json({
        ...buildPayload(),
        pullResult,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao capturar produtos do Mercado Livre.',
        ...buildPayload(),
      });
    }
  });

  app.delete('/api/whatsapp/catalog/inbox', (_req, res) => {
    whatsapp.clearCatalogInbox();
    res.json(buildPayload());
  });

  app.delete('/api/whatsapp/catalog/inbox/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID inválido para remoção do catálogo.' });
      return;
    }
    whatsapp.deleteCatalogInboxItem(id);
    res.json(buildPayload());
  });

  app.post('/api/whatsapp/own-posts/batch', async (req, res) => {
    const batchSchema = z.object({
      items: z
        .array(
          z.object({
            inboxId: z.coerce.number().int().positive().optional(),
            title: z.string().trim().min(1).max(200),
            productUrl: z.string().trim().url().max(1000),
            price: z.coerce.number().finite().nonnegative().nullable().optional(),
            originalPrice: z.coerce.number().finite().nonnegative().nullable().optional(),
            discountPercent: z.coerce.number().int().min(1).max(99).nullable().optional(),
            imageUrl: z.string().trim().max(1000).nullable().optional(),
            freeShipping: z.boolean().optional(),
          }),
        )
        .min(1)
        .max(30),
      scheduleMode: z.enum(['now', 'stagger']),
      staggerMinutes: z.coerce.number().int().min(1).max(1440).optional(),
      firstRunAt: z.string().trim().max(64).nullable().optional(),
    });

    const parsed = batchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Selecione pelo menos 1 produto válido para enviar em lote.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      for (const item of parsed.data.items) {
        assertSafeExternalUrl(item.productUrl, true);
        if (item.imageUrl?.trim()) {
          const safeImg = assertSafeExternalUrl(item.imageUrl.trim(), false);
          if (safeImg.protocol !== 'https:') {
            throw new Error('Imagens importadas devem usar protocolo HTTPS.');
          }
        }
      }

      const batchResult = await whatsapp.batchCreateOwnPosts(parsed.data);
      if (batchResult.created.length === 0 && batchResult.errors.length > 0) {
        res.status(400).json({
          error: batchResult.errors[0]!.reason,
          batchResult,
          ...buildPayload(),
        });
        return;
      }

      res.json({
        ...buildPayload(),
        batchResult,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao converter e agendar produtos em lote.',
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/mirror/reprocess', async (req, res) => {
    const parsed = z
      .object({
        forceAllAccepted: z.boolean().optional(),
        messageIds: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
        skipDuplicateCheck: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({
        error: 'Parâmetros inválidos para reprocessamento.',
        ...buildPayload(),
      });
      return;
    }

    try {
      const messageIds =
        parsed.data.messageIds && parsed.data.messageIds.length > 0
          ? parsed.data.messageIds
          : undefined;
      const forceAll = messageIds ? false : parsed.data.forceAllAccepted !== false;
      const summary = await whatsapp.reprocessMissedMessages({
        forceAllAccepted: forceAll,
        messageIds,
        skipDuplicateCheck: parsed.data.skipDuplicateCheck,
      });
      res.json({
        ...buildPayload(),
        summary,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Falha ao reprocessar mensagens.',
        ...buildPayload(),
      });
    }
  });

  app.post('/api/whatsapp/demo/start', async (_req, res) => {
    await whatsapp.startSandboxDemo();
    res.json(buildPayload());
  });

  app.post('/api/whatsapp/demo/message', async (req, res) => {
    const parsed = demoMessagePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Payload inválido para mensagem simulada.' });
      return;
    }

    try {
      const simulation = await whatsapp.simulateIncomingGroupMessage(parsed.data);
      res.json({
        ...buildPayload(),
        simulation,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Falha ao simular evento.',
      });
    }
  });

  if (config.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const server = app.listen(config.PORT, '0.0.0.0', () => {
    logger.info(
      { port: config.PORT, env: config.NODE_ENV },
      `WhatsApp Affiliate Mirror servidor ativo em http://localhost:${config.PORT}`,
    );

    whatsapp.autoStartIfDesired();
  });

  const gracefulShutdown = async () => {
    await whatsapp.disconnect();
    db.close();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', () => void gracefulShutdown());
  process.on('SIGTERM', () => void gracefulShutdown());
}

startServer().catch((err) => {
  console.error('Falha ao inicializar servidor:', err);
  process.exit(1);
});
