import test from 'node:test';
import assert from 'node:assert/strict';
import { BotDatabase } from './index.ts';
import { buildSandboxDemoGroups } from '../whatsapp/group-utils.ts';

test('BotDatabase persiste grupos descobertos, seleção de origem/destino e eventos capturados', () => {
  const db = new BotDatabase(':memory:');

  try {
    const demoGroups = buildSandboxDemoGroups();
    db.upsertGroups(demoGroups);

    const listed = db.listGroups();
    assert.equal(listed.length, demoGroups.length);
    assert.equal(listed[0]?.subject, 'Achados & Ofertas Tech BR');

    const selection = db.setGroupSelection({
      sourceGroupJid: demoGroups[0]!.jid,
      targetGroupJid: demoGroups[1]!.jid,
    });

    assert.equal(selection.sourceGroupJid, demoGroups[0]!.jid);
    assert.equal(selection.targetGroupJid, demoGroups[1]!.jid);

    assert.throws(() => {
      db.setGroupSelection({
        sourceGroupJid: demoGroups[0]!.jid,
        targetGroupJid: demoGroups[0]!.jid,
      });
    });

    const recorded = db.recordCapturedEvent({
      messageId: 'evt-1',
      groupJid: demoGroups[0]!.jid,
      groupName: demoGroups[0]!.subject,
      senderJid: '5511999998888@s.whatsapp.net',
      textPreview: 'Oferta monitorada na Fase 1',
      hasMedia: false,
      isFromSelectedSource: true,
      capturedAt: new Date().toISOString(),
    });

    assert.ok(recorded.id);
    const events = db.listCapturedEvents(10);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.messageId, 'evt-1');
    assert.equal(events[0]?.isFromSelectedSource, true);
  } finally {
    db.close();
  }
});

test('BotDatabase executa migrações idempotentes e armazena ML_AFFILIATE_COOKIE criptografado', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-mirror-db-mig-'));
  const dbPath = path.join(tempDir, 'mirror.db');

  try {
    const db1 = new BotDatabase(dbPath);
    const migrations = db1.listAppliedMigrations();
    assert.equal(migrations.length, 4);
    assert.equal(migrations[0]?.name, 'baseline_core_tables');
    assert.equal(migrations[1]?.name, 'affiliate_credentials_table');
    assert.equal(migrations[2]?.name, 'custom_posts_table');
    assert.equal(migrations[3]?.name, 'catalog_inbox_table');

    const seeded = db1.seedMercadoLivreCredentialsFromEnv({
      rawCookie: 'fake-ssid-token-for-unit-test-12345',
      affiliateTag: 'canalteste',
    });
    assert.equal(seeded, true);

    const status1 = db1.getMercadoLivreCredentialsStatus();
    assert.equal(status1.hasCookie, true);
    assert.equal(status1.source, 'env');
    assert.equal(status1.affiliateTag, 'canalteste');
    assert.ok(status1.cookieMask?.includes('•••••'));
    assert.equal(status1.cookieMask?.includes('fake-ssid-token-for-unit-test-12345'), false);
    assert.equal(
      db1.getDecryptedMercadoLivreCookie(),
      'ssid=fake-ssid-token-for-unit-test-12345',
    );
    db1.close();

    // Reopen file-backed DB to confirm key persistence & migration idempotency
    const db2 = new BotDatabase(dbPath);
    assert.equal(db2.listAppliedMigrations().length, 4);
    assert.equal(
      db2.getDecryptedMercadoLivreCookie(),
      'ssid=fake-ssid-token-for-unit-test-12345',
    );

    // Clear removes cookie and prevents silent env re-seeding
    db2.clearMercadoLivreCookie();
    assert.equal(db2.getMercadoLivreCredentialsStatus().hasCookie, false);
    assert.equal(db2.getDecryptedMercadoLivreCookie(), null);
    assert.equal(
      db2.seedMercadoLivreCredentialsFromEnv({ rawCookie: 'should-not-override-clear' }),
      false,
    );
    db2.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('BotDatabase persiste bot_desired_active e lista ofertas aceitas para reprocessamento', () => {
  const db = new BotDatabase(':memory:');

  try {
    assert.equal(db.getBotDesiredActive(false), false);
    assert.equal(db.getBotDesiredActive(true), true);

    db.setBotDesiredActive(true);
    assert.equal(db.getBotDesiredActive(false), true);

    db.setBotDesiredActive(false);
    assert.equal(db.getBotDesiredActive(true), false);

    db.recordProcessedMessage({
      messageId: 'msg-accepted-1',
      sourceGroupJid: '120363402974199496@g.us',
      senderJid: 'user-1@s.whatsapp.net',
      rawText: 'Oferta 1 aceita https://meli.la/test1',
      hasMedia: true,
      filterStatus: 'accepted',
      filterReason: 'Oferta válida',
      detectedUrls: ['https://meli.la/test1'],
      productItemId: 'MLB100',
      productTitle: 'Produto 1',
      createdAt: new Date().toISOString(),
    });

    db.recordProcessedMessage({
      messageId: 'msg-rejected-2',
      sourceGroupJid: '120363402974199496@g.us',
      senderJid: 'user-1@s.whatsapp.net',
      rawText: 'Oferta Shopee https://shopee.com/test2',
      hasMedia: false,
      filterStatus: 'rejected_other_store',
      filterReason: 'Outra loja',
      detectedUrls: [],
      productItemId: null,
      productTitle: null,
      createdAt: new Date().toISOString(),
    });

    const selected = db.listProcessedMessagesByMessageIds([
      'msg-accepted-1',
      'msg-rejected-2',
      'non-existent',
    ]);
    assert.deepEqual(
      selected.map((item) => item.messageId),
      ['msg-accepted-1', 'msg-rejected-2'],
    );

    const accepted = db.listAcceptedProcessedMessages();
    assert.equal(accepted.length, 1);
    assert.equal(accepted[0]?.messageId, 'msg-accepted-1');

    db.deleteProcessedMessageByMessageId('msg-accepted-1');
    assert.equal(db.listAcceptedProcessedMessages().length, 0);
  } finally {
    db.close();
  }
});

test('BotDatabase persiste múltiplos grupos de origem, operationMode e postagens próprias agendadas', () => {
  const db = new BotDatabase(':memory:');
  try {
    const src1 = '120363000001@g.us';
    const src2 = '120363000002@g.us';
    const target = '120363000003@g.us';

    const sel = db.setGroupSelection({
      sourceGroupJid: src1,
      sourceGroupJids: [src1, src2],
      targetGroupJid: target,
    });
    assert.equal(sel.sourceGroupJid, src1);
    assert.deepEqual(sel.sourceGroupJids, [src1, src2]);
    assert.equal(sel.targetGroupJid, target);

    const updatedSettings = db.updateMirrorSettings(
      { operationMode: 'both' },
      {
        mirrorEnabled: true,
        operationMode: 'mirror',
        affiliateMode: 'disabled',
        affiliateTag: null,
        mattTool: null,
        mattWord: null,
        webhookUrl: null,
        minIntervalMs: 2000,
        duplicateWindowHours: 24,
      },
    );
    assert.equal(updatedSettings.operationMode, 'both');

    const duePast = new Date(Date.now() - 60000).toISOString();
    const post = db.createCustomPost({
      title: 'Post Próprio Teste',
      rawText: 'Oferta Imperdível https://mercadolivre.com/sec/own1',
      productUrl: 'https://www.mercadolivre.com.br/p/MLB123456',
      convertedUrl: 'https://mercadolivre.com/sec/own1',
      scheduleType: 'recurring_hours',
      intervalHours: 4,
      nextRunAt: duePast,
      status: 'scheduled',
    });

    assert.equal(db.listCustomPosts().length, 1);
    assert.equal(db.listDueCustomPosts().length, 1);
    assert.equal(db.listDueCustomPosts()[0]?.id, post.id);

    const upserted = db.upsertCustomPostFromCloud({
      clientId: post.clientId,
      title: 'Post Atualizado Nuvem',
      rawText: post.rawText,
      productUrl: post.productUrl,
      scheduleType: 'recurring_hours',
      intervalHours: 6,
      nextRunAt: duePast,
      status: 'paused',
    });
    assert.equal(upserted.id, post.id);
    assert.equal(upserted.title, 'Post Atualizado Nuvem');
    assert.equal(upserted.status, 'paused');
    assert.equal(db.listDueCustomPosts().length, 0);

    assert.equal(db.deleteCustomPost(post.id), true);
    assert.equal(db.listCustomPosts().length, 0);
  } finally {
    db.close();
  }
});


