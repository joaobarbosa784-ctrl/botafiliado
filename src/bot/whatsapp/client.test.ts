import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DisconnectReason, type AuthenticationState } from '@whiskeysockets/baileys';
import { parseEnv } from '../config/env.ts';
import { BotDatabase } from '../database/index.ts';
import { createAppLogger, createLogBuffer } from '../logger/index.ts';
import {
  WhatsAppConnectionService,
  type SocketAdapter,
  type SocketWsLike,
} from './client.ts';

class MockBaileysSocket implements SocketAdapter {
  ev = new EventEmitter();
  user?: { id?: string; name?: string };
  ws?: SocketWsLike;
  ended = false;
  loggedOut = false;

  async groupFetchAllParticipating() {
    return {
      '120363000010@g.us': {
        id: '120363000010@g.us',
        subject: 'Ofertas Origem Real',
        announce: false,
        restrict: false,
        participants: [
          { id: '5511999990001@s.whatsapp.net', admin: null },
          { id: '5511988880002@s.whatsapp.net', admin: 'admin' },
        ],
      },
      '120363000020@g.us': {
        id: '120363000020@g.us',
        subject: 'Grupo Destino VIP',
        announce: true,
        restrict: true,
        participants: [{ id: '5511999990001@s.whatsapp.net', admin: 'superadmin' }],
      },
    };
  }

  async end() {
    this.ended = true;
  }

  async logout() {
    this.loggedOut = true;
  }
}

test('WhatsAppConnectionService gerencia QR Code, abertura, descoberta de grupos e captura de mensagens', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-mirror-unit-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './test.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);
  const mockSocket = new MockBaileysSocket();

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: () => mockSocket,
        qrToDataUrl: async (raw) => `data:image/png;base64,MOCK_${raw}`,
      },
    });

    await service.connect();
    mockSocket.ev.emit('connection.update', { qr: 'SAMPLE_QR_PAYLOAD' });

    // Await microtask queue for async QR encoding
    await new Promise((r) => setTimeout(r, 20));
    let snap = service.getSnapshot();
    assert.equal(snap.state, 'qr_ready', snap.lastError ?? '');
    assert.equal(snap.qrDataUrl, 'data:image/png;base64,MOCK_SAMPLE_QR_PAYLOAD');

    // Simulate WhatsApp connection open
    mockSocket.user = { id: '5511999990001:4@s.whatsapp.net', name: 'Bot Operador' };
    mockSocket.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 30));

    snap = service.getSnapshot();
    assert.equal(snap.state, 'connected');
    assert.equal(snap.connectedPhone, '+5511999990001');
    assert.equal(snap.groups.length, 2);

    // Select source and target groups
    service.updateGroupSelection({
      sourceGroupJid: '120363000010@g.us',
      targetGroupJid: '120363000020@g.us',
    });

    // Emit incoming messages: one from bot (ignored), one from target (ignored), one from source (captured)
    mockSocket.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { id: 'bot-msg', remoteJid: '120363000010@g.us', fromMe: true },
          message: { conversation: 'Ignorar mensagem do próprio bot' },
        },
        {
          key: { id: 'other-grp', remoteJid: '120363000020@g.us', fromMe: false },
          message: { conversation: 'Mensagem fora do grupo origem' },
        },
        {
          key: {
            id: 'src-offer-1',
            remoteJid: '120363000010@g.us',
            participant: '5511912345678@s.whatsapp.net',
            fromMe: false,
          },
          message: { conversation: 'SSD 1TB em oferta hoje' },
        },
      ],
    });

    snap = service.getSnapshot();
    assert.equal(snap.capturedEvents.length, 1);
    assert.equal(snap.capturedEvents[0]?.messageId, 'src-offer-1');
    assert.equal(snap.capturedEvents[0]?.groupName, 'Ofertas Origem Real');

    // Simulate loggedOut disconnect reason
    mockSocket.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: {
        error: { output: { statusCode: DisconnectReason.loggedOut }, message: 'Logged Out' },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    snap = service.getSnapshot();
    assert.equal(snap.state, 'logged_out');

    await service.disconnect();
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService valida e salva SSID criptografado sem expor segredo em getSnapshot', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-mirror-cred-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './cred-test.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        fetchFn: async (input) => {
          const url = String(input);
          if (url === 'https://www.mercadolivre.com.br/afiliados/linkbuilder') {
            return new Response(
              '<html><head><meta name="csrf-token" content="tok-csrf"></head><script>{"tags":[{"tag":"achadosteste","in_use":true}]}</script></html>',
              { status: 200, headers: { 'content-type': 'text/html' } },
            );
          }
          return new Response('', { status: 404 });
        },
      },
    });

    const { validation } = await service.saveAffiliateCredentials({
      cookieOrSsid: 'ghy-secret-unit-test-token-99999',
    });

    assert.equal(validation?.valid, true);
    assert.equal(validation?.activeTag, 'achadosteste');

    const snap = service.getSnapshot();
    assert.equal(snap.mirrorSettings.affiliateMode, 'linkbuilder');
    assert.equal(snap.mirrorSettings.affiliateTag, 'achadosteste');
    assert.equal(snap.mirrorSettings.hasLinkBuilderCookie, true);
    assert.equal(snap.mirrorSettings.affiliateCookieSource, 'database');
    assert.ok(snap.mirrorSettings.affiliateCookieMask?.includes('•••••'));
    assert.equal(
      JSON.stringify(snap).includes('ghy-secret-unit-test-token-99999'),
      false,
    );
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService trata rate-overlimit na abertura usando grupos em cache sem derrubar sessão', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-mirror-rl-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './rl-test.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  // Seed cached group beforehand
  db.upsertGroups([
    {
      jid: '120363000010@g.us',
      subject: 'Grupo Cacheado',
      participantCount: 15,
      isAnnounce: false,
      isLocked: false,
      ownerJid: null,
      description: null,
      canBotPostHeuristic: true,
      updatedAt: new Date().toISOString(),
    },
  ]);

  let fetchCalls = 0;
  const rateLimitedSocket: SocketAdapter = {
    ev: new EventEmitter(),
    user: { id: '5511999990001:1@s.whatsapp.net', name: 'Bot' },
    async groupFetchAllParticipating() {
      fetchCalls += 1;
      const err = new Error('rate-overlimit') as Error & { data?: number };
      err.data = 429;
      throw err;
    },
    async end() {},
  };

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: () => rateLimitedSocket,
      },
    });

    await service.connect();
    (rateLimitedSocket.ev as EventEmitter).emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 25));

    const snap = service.getSnapshot();
    assert.equal(snap.state, 'connected');
    assert.equal(snap.lastError, null);
    assert.equal(snap.groups.length, 1);
    assert.equal(snap.groups[0]?.subject, 'Grupo Cacheado');
    assert.equal(fetchCalls, 1);

    // Second automatic open event skips groupFetchAllParticipating due to rate-limit cooldown
    (rateLimitedSocket.ev as EventEmitter).emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(fetchCalls, 1);

    // Explicit manual refresh still surfaces controlled rate-overlimit error while preserving connected state
    await assert.rejects(
      () => service.refreshGroups({ force: true, throwOnRateLimit: true }),
      /rate-overlimit/i,
    );
    assert.equal(service.getSnapshot().state, 'connected');

    await service.disconnect();
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService mantém sessão salva ao pausar e reconecta via autoStart e watchdog quando ativo', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-mirror-persist-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './persist-test.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  fs.mkdirSync(config.resolvedAuthDir, { recursive: true });
  fs.writeFileSync(path.join(config.resolvedAuthDir, 'creds.json'), '{"me":{"id":"5511999990001"}}');

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  let socketCount = 0;
  const sockets: MockBaileysSocket[] = [];
  const createMockSocket = () => {
    socketCount += 1;
    const sock = new MockBaileysSocket();
    sock.user = { id: '5511999990001:1@s.whatsapp.net', name: 'Bot 24h' };
    sockets.push(sock);
    return sock;
  };

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: createMockSocket,
        watchdogIntervalMs: 60,
      },
    });

    // Activate bot -> enables mirror, persists desired active, connects socket
    await service.activateBot();
    assert.equal(socketCount, 1);
    sockets[0]!.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 25));

    let snap = service.getSnapshot();
    assert.equal(snap.botDesiredActive, true);
    assert.equal(snap.botRunning, true);
    assert.ok(snap.connectedSince);
    assert.equal(snap.mirrorSettings.mirrorEnabled, true);

    // Pause bot -> disconnects socket cleanly, disables mirror, keeps auth creds on disk!
    await service.pauseBot();
    snap = service.getSnapshot();
    assert.equal(snap.botDesiredActive, false);
    assert.equal(snap.botRunning, false);
    assert.equal(snap.state, 'disconnected');
    assert.equal(snap.hasPersistedAuth, true);
    assert.equal(snap.mirrorSettings.mirrorEnabled, false);
    assert.equal(fs.existsSync(path.join(config.resolvedAuthDir, 'creds.json')), true);

    // Simulate server restart while paused: autoStartIfDesired should NOT auto-connect
    const serviceAfterRestartPaused = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: createMockSocket,
        watchdogIntervalMs: 60,
      },
    });
    serviceAfterRestartPaused.autoStartIfDesired();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(socketCount, 1);
    assert.equal(serviceAfterRestartPaused.getSnapshot().botDesiredActive, false);

    // Reactivate bot -> connects again and keeps watchdog recovering if dropped
    await serviceAfterRestartPaused.activateBot();
    assert.equal(socketCount, 2);
    sockets[1]!.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(serviceAfterRestartPaused.getSnapshot().botRunning, true);

    // Simulate WebSocket dying silently -> watchdog revives connection
    (sockets[1] as unknown as { ws: { readyState: number } }).ws = { readyState: 3 };
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(socketCount >= 3);

    await serviceAfterRestartPaused.disconnect();
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService trata código 515 (restartRequired) pós-pareamento sem registrar erro', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-mirror-515-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './515-test.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);
  const mockSocket = new MockBaileysSocket();

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: () => mockSocket,
      },
    });

    await service.connect();
    mockSocket.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: {
        error: {
          output: { statusCode: DisconnectReason.restartRequired },
          message: 'Stream Errored (restart required)',
        },
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    const snap = service.getSnapshot();
    assert.equal(snap.state, 'connecting');
    assert.equal(snap.lastError, null);
    assert.equal(snap.reconnectAttempt, 0);

    await service.disconnect();
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService hydrateFromCloud restaura IDs de afiliado, grupos e cookie criptografado da nuvem', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-cloud-hydrate-'));
  const config = parseEnv(
    {
      NODE_ENV: 'test',
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './bot.db',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
    });

    const snap = await service.hydrateFromCloud({
      mirrorEnabled: true,
      affiliateMode: 'linkbuilder',
      affiliateTag: 'joneachados',
      mattTool: '998877',
      mattWord: 'joneachados',
      minIntervalMs: 1500,
      duplicateWindowHours: 12,
      sourceGroupJid: '120363402974199496@g.us',
      targetGroupJid: '120363413559214896@g.us',
      botDesiredActive: true,
      cookieOrSsid: 'ssid=cloud-secret-xyz',
    });

    assert.equal(snap.mirrorSettings.affiliateMode, 'linkbuilder');
    assert.equal(snap.mirrorSettings.affiliateTag, 'joneachados');
    assert.equal(snap.mirrorSettings.mattTool, '998877');
    assert.equal(snap.mirrorSettings.hasLinkBuilderCookie, true);
    assert.equal(snap.selection.sourceGroupJid, '120363402974199496@g.us');
    assert.equal(snap.selection.targetGroupJid, '120363413559214896@g.us');
    assert.equal(snap.botDesiredActive, true);
    assert.equal(service.getEffectiveLinkBuilderAuth().cookie, 'ssid=cloud-secret-xyz');
    await service.disconnect();
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService watchdog detecta WebSocketClient Baileys fechado via isClosed/isOpen mesmo sem readyState', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-ws-getters-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './ws-getters.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  const sockets: MockBaileysSocket[] = [];
  let keepAliveSeen: number | undefined;
  let service: WhatsAppConnectionService | null = null;

  try {
    service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: (opts) => {
          keepAliveSeen = opts.keepAliveIntervalMs;
          const sock = new MockBaileysSocket();
          sock.user = { id: '5511999990001:1@s.whatsapp.net', name: 'Bot Constante' };
          sockets.push(sock);
          return sock;
        },
        watchdogIntervalMs: 50,
      },
    });

    await service.activateBot();
    assert.equal(keepAliveSeen, 18000);
    assert.equal(sockets.length, 1);

    // Simulate open with Baileys WebSocketClient interface (no .readyState directly on ws)
    sockets[0]!.ws = {
      isOpen: true,
      isClosed: false,
      isClosing: false,
      isConnecting: false,
      socket: { readyState: 1 },
    };
    sockets[0]!.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(service.getSnapshot().state, 'connected');

    // Simulate silent WebSocket drop (WebSocketClient getters flip without emitting 'close')
    sockets[0]!.ws = {
      isOpen: false,
      isClosed: true,
      isClosing: false,
      isConnecting: false,
      socket: { readyState: 3 },
    };

    await new Promise((r) => setTimeout(r, 120));
    assert.ok(sockets.length >= 2, 'Watchdog should reconnect when Baileys ws.isClosed becomes true');

    await service.pauseBot();
    assert.equal(service.getSnapshot().state, 'disconnected');
    assert.equal(service.getSnapshot().botDesiredActive, false);
  } finally {
    if (service) {
      await service.disconnect();
    }
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService mantém reconexão constante e escalona backoff em conflitos 440 sem reset prematuro', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-440-backoff-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './440-backoff.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  const sockets: MockBaileysSocket[] = [];

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: () => {
          const sock = new MockBaileysSocket();
          sock.user = { id: '5511999990001:1@s.whatsapp.net', name: 'Bot Constante' };
          sockets.push(sock);
          return sock;
        },
        watchdogIntervalMs: 5000,
        reconnectBaseDelayMs: 60,
        stableConnectionResetMs: 500,
      },
    });

    await service.activateBot();
    assert.equal(sockets.length, 1);

    // 1st open -> short session (< stableConnectionResetMs) -> 440 conflict
    sockets[0]!.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 20));
    sockets[0]!.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: {
        error: { output: { statusCode: 440 }, message: 'Stream Errored (conflict)' },
      },
    });

    let snap = service.getSnapshot();
    assert.equal(snap.state, 'reconnecting');
    assert.equal(snap.reconnectAttempt, 1);
    assert.ok(snap.lastError?.includes('440'));

    // Wait for first reconnect (60ms)
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(sockets.length, 2);

    // 2nd open -> another quick 440 conflict (< 500ms) -> attempt increments to 2 (not reset!)
    sockets[1]!.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 20));
    sockets[1]!.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: {
        error: { output: { statusCode: 440 }, message: 'Stream Errored (conflict)' },
      },
    });

    snap = service.getSnapshot();
    assert.equal(snap.state, 'reconnecting');
    assert.equal(snap.reconnectAttempt, 2);
    assert.equal(snap.botDesiredActive, true);

    await service.pauseBot();
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService retoma publicação de ofertas que falharam na desconexão ao reabrir socket e usa apenas imagem do link ML', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-auto-retry-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './retry-test.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      PUBLISHER_MAX_RETRIES: '0',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  const mlOfficialJpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(650, 0xbb),
    Buffer.from([0xff, 0xd9]),
  ]);

  const sentPayloads: Array<{ jid: string; image?: Buffer; caption?: string; text?: string }> = [];
  const sockets: MockBaileysSocket[] = [];

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: () => {
          const sock = new MockBaileysSocket();
          sock.user = { id: '5511999990001:1@s.whatsapp.net', name: 'Bot AutoRetry' };
          (sock as SocketAdapter).sendMessage = async (jid, content) => {
            sentPayloads.push({
              jid,
              image: content.image,
              caption: content.caption,
              text: content.text,
            });
            return { key: { id: `sent-${sentPayloads.length}` } };
          };
          sockets.push(sock);
          return sock;
        },
        fetchFn: async (input) => {
          const url = String(input);
          if (url.includes('mercadolivre.com.br/p/MLB55544433')) {
            return new Response(
              '<html><head><meta property="og:image" content="https://http2.mlstatic.com/D_NQ_NP_555444-O.jpg"></head></html>',
              { status: 200, headers: { 'content-type': 'text/html' } },
            );
          }
          if (url.includes('http2.mlstatic.com/D_NQ_NP_555444-O.jpg')) {
            return new Response(mlOfficialJpeg, {
              status: 200,
              headers: { 'content-type': 'image/jpeg' },
            });
          }
          return new Response('', { status: 404 });
        },
        watchdogIntervalMs: 5000,
      },
    });

    await service.activateBot();
    service.updateGroupSelection({
      sourceGroupJid: '120363000010@g.us',
      targetGroupJid: '120363000020@g.us',
    });
    service.updateMirrorSettings({
      mirrorEnabled: true,
      affiliateMode: 'tracking_params',
      mattTool: '112233',
      mattWord: 'meucanal',
    });

    // Record a failed accepted offer while disconnected (before open)
    const pm = db.recordProcessedMessage({
      messageId: 'failed-during-drop',
      sourceGroupJid: '120363000010@g.us',
      senderJid: '5511911112222@s.whatsapp.net',
      rawText: 'Oferta pendente durante queda R$ 199 https://www.mercadolivre.com.br/p/MLB55544433',
      hasMedia: true,
      filterStatus: 'accepted',
      filterReason: 'ok',
      detectedUrls: ['https://www.mercadolivre.com.br/p/MLB55544433'],
      productItemId: 'MLB55544433',
      productTitle: 'Produto Pendente',
      createdAt: new Date().toISOString(),
    });
    db.createPublication({
      processedMessageId: pm.id!,
      targetGroupJid: '120363000020@g.us',
      dedupKey: 'ml:MLB55544433',
      formattedText: 'Oferta pendente',
      hasMedia: false,
      status: 'failed',
      attempts: 1,
      externalMessageId: null,
      errorMessage: 'Sessão desconectada',
      publishedAt: null,
      createdAt: new Date().toISOString(),
    });

    // Opening connection must automatically retry and publish that failed offer with ML image!
    sockets[0]!.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0]?.jid, '120363000020@g.us');
    assert.deepEqual(sentPayloads[0]?.image, mlOfficialJpeg);
    assert.ok(sentPayloads[0]?.caption?.includes('matt_tool=112233'));

    // Live message with competitor imageMessage (NO cdn key) must NOT use source image, only ML link image
    sockets[0]!.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'live-source-img',
            remoteJid: '120363000010@g.us',
            participant: '5511911112222@s.whatsapp.net',
            fromMe: false,
          },
          message: {
            imageMessage: {
              caption:
                'Outro produto R$ 99 https://www.mercadolivre.com.br/p/MLB55544433?matt_tool=999',
              jpegThumbnail: Buffer.from('thumb-concorrente'),
            },
          },
        },
      ],
    });

    await new Promise((r) => setTimeout(r, 80));
    // Deduped by MLB55544433 since we just published it, so check stats
    const snap = service.getSnapshot();
    assert.equal(snap.mirrorStats.publishedCount, 1);
    assert.equal(snap.mirrorStats.duplicatesSkipped, 1);

    await service.pauseBot();
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService processa mensagens append recentes recebidas offline, cacheia grupos/mensagens enviadas e retoma queued', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-append-cache-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './append-cache.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      PUBLISHER_MIN_INTERVAL_MS: '500',
      PUBLISHER_MAX_RETRIES: '0',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  const sockets: MockBaileysSocket[] = [];
  let cachedGroupMetaFn: ((jid: string) => Promise<unknown>) | undefined;
  let getMessageFn: ((key: { id?: string | null }) => Promise<unknown>) | undefined;

  try {
    const service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: (opts) => {
          cachedGroupMetaFn = opts.cachedGroupMetadata;
          getMessageFn = opts.getMessage as typeof getMessageFn;
          const sock = new MockBaileysSocket();
          sock.user = { id: '5511999990001:1@s.whatsapp.net', name: 'Bot Append' };
          (sock as SocketAdapter).sendMessage = async () => ({
            key: { id: 'sent-cached-1' },
            message: { conversation: 'Mensagem publicada e cacheada' },
          });
          sockets.push(sock);
          return sock;
        },
        fetchFn: async () => new Response('', { status: 404 }),
        watchdogIntervalMs: 5000,
      },
    });

    await service.activateBot();
    service.updateGroupSelection({
      sourceGroupJid: '120363000010@g.us',
      targetGroupJid: '120363000020@g.us',
    });
    service.updateMirrorSettings({
      mirrorEnabled: true,
      affiliateMode: 'tracking_params',
      mattTool: '554433',
      mattWord: 'canalappend',
    });

    // Seed a publication left in 'queued' before restart
    const queuedPm = db.recordProcessedMessage({
      messageId: 'queued-before-drop',
      sourceGroupJid: '120363000010@g.us',
      senderJid: '5511911112222@s.whatsapp.net',
      rawText: 'SSD NVMe R$ 250 https://www.mercadolivre.com.br/p/MLB888999',
      hasMedia: false,
      filterStatus: 'accepted',
      filterReason: 'ok',
      detectedUrls: ['https://www.mercadolivre.com.br/p/MLB888999'],
      productItemId: 'MLB888999',
      productTitle: 'SSD NVMe',
      createdAt: new Date().toISOString(),
    });
    db.createPublication({
      processedMessageId: queuedPm.id!,
      targetGroupJid: '120363000020@g.us',
      dedupKey: 'ml:MLB888999',
      formattedText: 'SSD NVMe',
      hasMedia: false,
      status: 'queued',
      attempts: 0,
      externalMessageId: null,
      errorMessage: null,
      publishedAt: null,
      createdAt: new Date().toISOString(),
    });

    sockets[0]!.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 120));

    // cachedGroupMetadata should be populated from groupFetchAllParticipating
    assert.ok(cachedGroupMetaFn);
    const cachedTarget = (await cachedGroupMetaFn('120363000020@g.us')) as { subject?: string } | undefined;
    assert.equal(cachedTarget?.subject, 'Grupo Destino VIP');

    // getMessage should return the published message stored during sendMessage
    assert.ok(getMessageFn);
    const cachedSentMsg = (await getMessageFn({ id: 'sent-cached-1' })) as { conversation?: string } | undefined;
    assert.equal(cachedSentMsg?.conversation, 'Mensagem publicada e cacheada');

    // Simulate offline append upsert: 1 old history message (ignored), 1 recent message (processed!)
    const nowSec = Math.floor(Date.now() / 1000);
    sockets[0]!.ev.emit('messages.upsert', {
      type: 'append',
      messages: [
        {
          key: { id: 'old-history-msg', remoteJid: '120363000010@g.us', fromMe: false },
          messageTimestamp: nowSec - 3600,
          message: { conversation: 'Histórico antigo R$ 100 https://www.mercadolivre.com.br/p/MLB111000' },
        },
        {
          key: { id: 'recent-offline-msg', remoteJid: '120363000010@g.us', fromMe: false },
          messageTimestamp: nowSec - 30,
          message: { conversation: 'Recente offline R$ 150 https://www.mercadolivre.com.br/p/MLB222000' },
        },
      ],
    });

    await new Promise((r) => setTimeout(r, 650));
    const snap = service.getSnapshot();
    assert.equal(snap.capturedEvents.some((e) => e.messageId === 'old-history-msg'), false);
    assert.equal(snap.capturedEvents.some((e) => e.messageId === 'recent-offline-msg'), true);
    assert.equal(snap.mirrorStats.publishedCount, 2);

    // group-participants.update invalidates rawGroupMetadataCache for that group
    sockets[0]!.ev.emit('group-participants.update', { id: '120363000020@g.us', action: 'add' });
    assert.equal(await cachedGroupMetaFn('120363000020@g.us'), undefined);

    // Transient disconnect should schedule fast first-tier reconnect (~500ms) when persistentDesired is true
    sockets[0]!.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 408 }, message: 'Timed Out' } },
    });
    assert.equal(service.getSnapshot().state, 'reconnecting');
    await new Promise((r) => setTimeout(r, 700));
    assert.ok(sockets.length >= 2, 'Should have reconnected quickly on transient disconnect');

    await service.pauseBot();
  } finally {
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('WhatsAppConnectionService exporta/restaura backup criptografável de sessão e publica posts próprios com conversão obrigatória', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-vault-ownposts-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './vault-own.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );

  const db = new BotDatabase(config.resolvedDatabasePath);
  const logger = createAppLogger('silent', false);
  const logBuffer = createLogBuffer(50);

  const mlJpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(650, 0xcc),
    Buffer.from([0xff, 0xd9]),
  ]);

  const sentPayloads: Array<{ jid: string; caption?: string; image?: Buffer }> = [];
  let service: WhatsAppConnectionService | null = null;

  try {
    service = new WhatsAppConnectionService({
      config,
      db,
      logger,
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: () => {
          const sock = new MockBaileysSocket();
          sock.user = { id: '5511999990001:1@s.whatsapp.net', name: 'Bot OwnPosts' };
          (sock as SocketAdapter).sendMessage = async (jid, content) => {
            sentPayloads.push({ jid, caption: content.caption, image: content.image });
            return { key: { id: `own-sent-${sentPayloads.length}` } };
          };
          return sock;
        },
        fetchFn: async (input) => {
          const url = String(input);
          if (url.includes('api.mercadolibre.com/items/MLB123456')) {
            return new Response(
              JSON.stringify({ id: 'MLB123456', title: 'Mouse Gamer Sem Fio', price: 149, currency_id: 'BRL' }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (url.includes('mercadolivre.com.br/p/MLB123456')) {
            return new Response(
              '<html><head><meta property="og:image" content="https://http2.mlstatic.com/D_NQ_NP_mouse-O.jpg"></head></html>',
              { status: 200, headers: { 'content-type': 'text/html' } },
            );
          }
          if (url.includes('http2.mlstatic.com/D_NQ_NP_mouse-O.jpg')) {
            return new Response(mlJpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
          }
          return new Response('', { status: 404 });
        },
        watchdogIntervalMs: 5000,
      },
    });

    // Write fake creds + session key files and test exportAuthBundle + restore
    fs.mkdirSync(config.resolvedAuthDir, { recursive: true });
    fs.writeFileSync(path.join(config.resolvedAuthDir, 'creds.json'), JSON.stringify({ me: { id: '5511999990001' } }));
    fs.writeFileSync(path.join(config.resolvedAuthDir, 'app-state-sync-key-1.json'), '{"k":"v"}');

    const exported = service.exportAuthBundle();
    assert.ok(exported);
    assert.equal(exported.fileCount, 2);
    assert.ok(exported.hash.length > 0);

    // Clear auth dir and restore via hydrateFromCloud
    fs.rmSync(config.resolvedAuthDir, { recursive: true, force: true });
    assert.equal(service.hasPersistedSession(), false);

    const hydratedSnap = await service.hydrateFromCloud({
      operationMode: 'own_posts',
      affiliateMode: 'tracking_params',
      mattTool: '321321',
      mattWord: 'ownblog',
      sourceGroupJids: ['120363000010@g.us', '120363000011@g.us'],
      targetGroupJid: '120363000020@g.us',
      whatsappAuthBackupJson: exported.bundleJson,
    });

    assert.equal(hydratedSnap.hasPersistedAuth, true);
    assert.equal(hydratedSnap.mirrorSettings.operationMode, 'own_posts');
    assert.deepEqual(hydratedSnap.selection.sourceGroupJids, ['120363000010@g.us', '120363000011@g.us']);

    // Preview + Create + Schedule own post in sandbox mode
    await service.startSandboxDemo();
    service.updateGroupSelection({
      sourceGroupJid: '5511990001001-1700000001@g.us',
      sourceGroupJids: ['5511990001001-1700000001@g.us', '5511990003003-1700000003@g.us'],
      targetGroupJid: '5511990002002-1700000002@g.us',
    });

    const preview = await service.previewOwnPost('https://www.mercadolivre.com.br/p/MLB123456');
    assert.equal(preview.verified, true);
    assert.ok(preview.convertedUrl?.includes('matt_tool=321321'));
    assert.ok(preview.imagePreviewDataUrl?.startsWith('data:image/jpeg;base64,'));

    const createdNow = await service.createOwnPost({
      title: 'Mouse Teste',
      rawText: 'Oferta incrível https://www.mercadolivre.com.br/p/MLB123456',
      productUrl: 'https://www.mercadolivre.com.br/p/MLB123456',
      scheduleType: 'now',
    });
    assert.equal(createdNow.status, 'published');
    assert.ok(createdNow.convertedUrl?.includes('matt_tool=321321'));

    // Create a due recurring post and verify processDueOwnPosts dispatches & reschedules it
    const duePost = await service.createOwnPost({
      title: 'Mouse Recorrente',
      rawText: 'Oferta recorrente https://www.mercadolivre.com.br/p/MLB123456',
      productUrl: 'https://www.mercadolivre.com.br/p/MLB123456',
      scheduleType: 'recurring_hours',
      intervalHours: 2,
      scheduledAt: new Date(Date.now() - 10000).toISOString(),
    });
    assert.equal(duePost.status, 'scheduled');

    await service.processDueOwnPosts();
    const afterDue = db.getCustomPostById(duePost.id);
    assert.ok(afterDue?.lastPublishedAt);
    assert.equal(afterDue?.status, 'scheduled');

    // Catalog Inbox import + Staggered Batch creation
    const inbox = service.importCatalogProducts([
      {
        id: 'MLB123456',
        itemId: 'MLB123456',
        title: 'Mouse Gamer Sem Fio',
        price: 149,
        originalPrice: 249,
        discountPercent: 40,
        currencyId: 'BRL',
        imageUrl: 'https://http2.mlstatic.com/D_NQ_NP_mouse-O.jpg',
        permalink: 'https://www.mercadolivre.com.br/p/MLB123456',
        freeShipping: true,
        source: 'chrome_extension',
      },
      {
        id: 'MLB777888',
        itemId: 'MLB777888',
        title: 'Teclado Mecânico Compacto',
        price: 229.9,
        originalPrice: null,
        discountPercent: null,
        currencyId: 'BRL',
        imageUrl: null,
        permalink: 'https://www.mercadolivre.com.br/p/MLB777888',
        freeShipping: false,
        source: 'chrome_extension',
      },
    ]);
    assert.equal(inbox.length, 2);

    const batchRes = await service.batchCreateOwnPosts({
      items: inbox.map((item) => ({
        inboxId: item.inboxId,
        title: item.title,
        productUrl: item.permalink,
        price: item.price,
        originalPrice: item.originalPrice,
        discountPercent: item.discountPercent,
        imageUrl: item.imageUrl,
        freeShipping: item.freeShipping,
      })),
      scheduleMode: 'stagger',
      staggerMinutes: 30,
    });

    assert.equal(batchRes.errors.length, 0);
    assert.equal(batchRes.created.length, 2);
    assert.ok(batchRes.created[0]!.convertedUrl?.includes('matt_tool=321321'));
    assert.ok(batchRes.created[1]!.convertedUrl?.includes('matt_tool=321321'));
    const gapMs =
      new Date(batchRes.created[1]!.nextRunAt!).getTime() -
      new Date(batchRes.created[0]!.nextRunAt!).getTime();
    assert.equal(gapMs, 30 * 60 * 1000);
    assert.equal(service.getSnapshot().catalogInbox.length, 0);
  } finally {
    if (service) {
      await service.disconnect();
    }
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('createBaileysLogger intercepta stream:error (440/515) sem emitir logs ERROR com fullErrorNode', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-stream-logger-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './test.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'info',
    },
    tempRoot,
  );
  const db = new BotDatabase(config.resolvedDatabasePath);
  const logBuffer = createLogBuffer(50);

  const errorCalls: unknown[][] = [];
  const warnCalls: unknown[][] = [];
  const debugCalls: unknown[][] = [];
  const makeFakeLogger = (): any => ({
    level: 'info',
    info: () => undefined,
    warn: (...args: unknown[]) => warnCalls.push(args),
    error: (...args: unknown[]) => errorCalls.push(args),
    fatal: (...args: unknown[]) => errorCalls.push(args),
    debug: (...args: unknown[]) => debugCalls.push(args),
    trace: () => undefined,
    child: () => makeFakeLogger(),
  });

  let capturedBaileysLogger: any = null;
  let service: WhatsAppConnectionService | null = null;
  const mockSocket = new MockBaileysSocket();

  try {
    service = new WhatsAppConnectionService({
      config,
      db,
      logger: makeFakeLogger(),
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: ({ logger }) => {
          capturedBaileysLogger = logger;
          return mockSocket;
        },
      },
    });

    await service.connect();
    assert.ok(capturedBaileysLogger);

    // 1. Baileys 440 conflict stream:error -> downgraded to warn without fullErrorNode dump
    capturedBaileysLogger.error(
      {
        reasonNode: { tag: 'conflict', attrs: { type: 'replaced' } },
        fullErrorNode: {
          tag: 'stream:error',
          attrs: { code: '440' },
          content: [{ tag: 'conflict', attrs: { type: 'replaced' } }],
        },
      },
      'stream errored out',
    );
    assert.equal(errorCalls.length, 0);
    assert.equal(warnCalls.length, 1);
    assert.equal((warnCalls[0]![0] as Record<string, unknown>).fullErrorNode, undefined);
    assert.equal((warnCalls[0]![0] as Record<string, unknown>).streamCode, '440');

    // 2. Baileys 515 restartRequired -> routed to debug (not error or warn)
    capturedBaileysLogger.error(
      {
        reasonNode: { tag: 'xml-not-well-formed' },
        fullErrorNode: {
          tag: 'stream:error',
          attrs: { code: '515' },
          content: [{ tag: 'restartRequired' }],
        },
      },
      'stream errored out',
    );
    assert.equal(errorCalls.length, 0);
    assert.equal(warnCalls.length, 1);
    assert.equal(debugCalls.length, 1);

    // 3. Transient transport error -> routed to warn
    capturedBaileysLogger.error(
      { err: new Error('WebSocket Error (ECONNRESET)') },
      'connection errored',
    );
    assert.equal(errorCalls.length, 0);
    assert.equal(warnCalls.length, 2);

    // 4. Signal transaction rollback + failed to decrypt message -> no ERROR, no empty error: {}
    capturedBaileysLogger.error(
      { error: new Error('No matching sessions for recipient') },
      'transaction failed, rolling back',
    );
    assert.equal(errorCalls.length, 0);
    assert.equal(debugCalls.length, 2);

    capturedBaileysLogger.error(
      {
        err: new Error('No SenderKeyRecord found for decryption ' + 'x'.repeat(280)),
        messageType: 'skmsg',
        sender: '120363000010@g.us',
        isSessionRecordError: false,
      },
      'failed to decrypt message',
    );
    assert.equal(errorCalls.length, 0);
    assert.equal(warnCalls.length, 3);
    assert.equal(typeof warnCalls[2]![0], 'string');
    assert.ok((warnCalls[2]![0] as string).includes('120363000010@g.us'));
    assert.ok(!(warnCalls[2]![0] as string).includes('isSessionRecordError'));

    // 5. Failed to send retry & error in handling message -> routed cleanly to debug without ERROR or WARN stdout noise
    capturedBaileysLogger.error(
      { err: new Error('Connection Closed') },
      'Failed to send retry',
    );
    capturedBaileysLogger.error(
      {
        error: new Error('No matching sessions found for message'),
        node: '<message from="120363000010@g.us"/>',
      },
      'error in handling message',
    );
    assert.equal(errorCalls.length, 0);
    assert.equal(warnCalls.length, 3);
    assert.equal(debugCalls.length, 4);

    // 6. failed to send scheduled phone request & App State missing key -> routed cleanly to debug without errorType/stack noise
    capturedBaileysLogger.warn(
      { error: new Error('Connection Closed'), msgId: 'MSG-RETRY-1' },
      'failed to send scheduled phone request',
    );
    capturedBaileysLogger.warn(
      {
        name: 'regular_high',
        attempt: 5,
        errorType: 'Error',
        error: 'Error: failed to find key "AAAAAHv+" to decode mutation\n    at getKey (/app/applet/node_modules/@whiskeysockets/baileys/src/Utils/chat-utils.ts:309:10)',
      },
      'regular_high blocked on missing key from v42, parking after 5 attempts',
    );
    assert.equal(errorCalls.length, 0);
    assert.equal(warnCalls.length, 3);
    assert.equal(debugCalls.length, 6);

    const buffered = logBuffer.list(20);
    assert.ok(buffered.some((entry) => entry.message.includes('Stream WhatsApp encerrado (440)')));
    assert.ok(buffered.some((entry) => entry.message.includes('Stream WhatsApp reiniciando pós-pareamento (515)')));
    assert.ok(buffered.some((entry) => entry.message.includes('Falha transitória ao descriptografar mensagem')));
    assert.ok(buffered.some((entry) => entry.message.includes('Evento transitório no recebimento/reenvio WhatsApp')));
    assert.ok(buffered.some((entry) => entry.message.includes('Sincronização/reenvio Baileys adiado')));
  } finally {
    if (service) {
      await service.disconnect();
    }
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('connectionAttemptSeq cancela tentativas sobrepostas e limpa apenas pre-auth não registrado em erro 405', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-seq-guard-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './test.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );
  const db = new BotDatabase(config.resolvedDatabasePath);
  const logBuffer = createLogBuffer(50);

  const firstFetchHolder: {
    resolve: ((val: { version: [number, number, number] }) => void) | null;
  } = { resolve: null };
  let fetchCalls = 0;
  let createdSockets = 0;
  const mockSocket = new MockBaileysSocket();

  let service: WhatsAppConnectionService | null = null;
  try {
    service = new WhatsAppConnectionService({
      config,
      db,
      logger: createAppLogger('silent', false),
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: () => {
          fetchCalls += 1;
          if (fetchCalls === 1) {
            return new Promise((resolve) => {
              firstFetchHolder.resolve = resolve;
            });
          }
          return Promise.resolve({ version: [2, 3000, 2] });
        },
        createSocket: () => {
          createdSockets += 1;
          return mockSocket;
        },
      },
    });

    // Start first connect (blocks on fetchVersion)
    const firstConnectPromise = service.connect();
    await new Promise((r) => setTimeout(r, 15));

    // Renew preemptively supersedes the blocked attempt
    await service.renewConnection();
    firstFetchHolder.resolve?.({ version: [2, 3000, 1] });
    await firstConnectPromise;

    // Only the latest attempt should have created a socket!
    assert.equal(createdSockets, 1);

    // Pre-pairing (registered: false) receives 405 -> incomplete auth dir is cleaned safely
    fs.mkdirSync(config.resolvedAuthDir, { recursive: true });
    const credsPath = path.join(config.resolvedAuthDir, 'creds.json');
    fs.writeFileSync(credsPath, JSON.stringify({ registered: false }));
    mockSocket.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: {
        error: { output: { statusCode: 405 }, message: 'Connection Failure' },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fs.existsSync(credsPath), false);

    // Registered session (registered: true) receives 500 -> creds.json MUST be preserved!
    fs.mkdirSync(config.resolvedAuthDir, { recursive: true });
    fs.writeFileSync(credsPath, JSON.stringify({ registered: true, me: { id: '5511999990001' } }));
    mockSocket.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: {
        error: { output: { statusCode: 500 }, message: 'Stream Errored (unknown)' },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fs.existsSync(credsPath), true);
  } finally {
    if (service) {
      await service.disconnect();
    }
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('reprocessMissedMessages reprocessa apenas ofertas selecionadas sem reenviar todas', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-selective-reprocess-'));
  const config = parseEnv(
    {
      WA_AUTH_DIR: './auth',
      DATABASE_PATH: './selective.db',
      WA_PRINT_QR_IN_TERMINAL: 'false',
      LOG_LEVEL: 'silent',
    },
    tempRoot,
  );
  const db = new BotDatabase(config.resolvedDatabasePath);
  const logBuffer = createLogBuffer(50);

  const sentCaptions: string[] = [];
  const sockets: MockBaileysSocket[] = [];
  let service: WhatsAppConnectionService | null = null;
  try {
    service = new WhatsAppConnectionService({
      config,
      db,
      logger: createAppLogger('silent', false),
      logBuffer,
      deps: {
        createAuthState: async () => ({
          state: { creds: {}, keys: {} } as unknown as AuthenticationState,
          saveCreds: async () => undefined,
        }),
        fetchVersion: async () => ({ version: [2, 3000, 1] }),
        createSocket: () => {
          const sock = new MockBaileysSocket();
          sock.user = { id: '5511999990001:1@s.whatsapp.net', name: 'Bot Selective' };
          (sock as SocketAdapter).sendMessage = async (_jid, content) => {
            sentCaptions.push(content.caption ?? content.text ?? '');
            return { key: { id: `selective-sent-${sentCaptions.length}` } };
          };
          sockets.push(sock);
          return sock;
        },
        fetchFn: async () => new Response('', { status: 404 }),
        watchdogIntervalMs: 5000,
      },
    });

    await service.activateBot();
    service.updateGroupSelection({
      sourceGroupJid: '120363000010@g.us',
      targetGroupJid: '120363000020@g.us',
    });
    service.updateMirrorSettings({
      mirrorEnabled: true,
      operationMode: 'mirror',
      affiliateMode: 'tracking_params',
      mattTool: '112233',
      mattWord: 'canalselect',
      minIntervalMs: 500,
    });

    sockets[0]!.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 80));

    const now = new Date().toISOString();
    const pm1 = db.recordProcessedMessage({
      messageId: 'sel-offer-1',
      sourceGroupJid: '120363000010@g.us',
      senderJid: 'user-a@s.whatsapp.net',
      rawText: 'Oferta Alpha R$ 120 https://www.mercadolivre.com.br/p/MLB101010',
      hasMedia: false,
      filterStatus: 'accepted',
      filterReason: 'ok',
      detectedUrls: ['https://www.mercadolivre.com.br/p/MLB101010'],
      productItemId: 'MLB101010',
      productTitle: 'Oferta Alpha',
      createdAt: now,
    });
    db.createPublication({
      processedMessageId: pm1.id!,
      targetGroupJid: '120363000020@g.us',
      dedupKey: 'ml:MLB101010',
      formattedText: 'Oferta Alpha',
      hasMedia: false,
      status: 'published',
      attempts: 1,
      externalMessageId: 'old-1',
      errorMessage: null,
      publishedAt: now,
      createdAt: now,
    });

    const pm2 = db.recordProcessedMessage({
      messageId: 'sel-offer-2',
      sourceGroupJid: '120363000010@g.us',
      senderJid: 'user-b@s.whatsapp.net',
      rawText: 'Oferta Beta R$ 240 https://www.mercadolivre.com.br/p/MLB202020',
      hasMedia: false,
      filterStatus: 'accepted',
      filterReason: 'ok',
      detectedUrls: ['https://www.mercadolivre.com.br/p/MLB202020'],
      productItemId: 'MLB202020',
      productTitle: 'Oferta Beta',
      createdAt: now,
    });
    db.createPublication({
      processedMessageId: pm2.id!,
      targetGroupJid: '120363000020@g.us',
      dedupKey: 'ml:MLB202020',
      formattedText: 'Oferta Beta',
      hasMedia: false,
      status: 'published',
      attempts: 1,
      externalMessageId: 'old-2',
      errorMessage: null,
      publishedAt: now,
      createdAt: now,
    });

    // Reprocess ONLY sel-offer-1
    const summary = await service.reprocessMissedMessages({
      messageIds: ['sel-offer-1'],
    });

    assert.equal(summary.reprocessedCount, 1);
    assert.equal(summary.publishedCount, 1);
    assert.equal(sentCaptions.length, 1);
    assert.ok(sentCaptions[0]?.includes('Oferta Alpha'));
    assert.equal(sentCaptions.some((c) => c.includes('Oferta Beta')), false);
  } finally {
    if (service) {
      await service.disconnect();
    }
    db.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});



