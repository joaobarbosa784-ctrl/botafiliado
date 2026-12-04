import assert from 'node:assert/strict';
import test from 'node:test';
import type { WhatsAppSnapshot } from '../types.ts';
import { computeBotSetupGuide } from './botSetupSteps.ts';

function makeBaseSnapshot(): WhatsAppSnapshot {
  return {
    state: 'disconnected',
    mode: 'idle',
    botDesiredActive: false,
    botRunning: false,
    connectedSince: null,
    lastHeartbeatAt: null,
    serverStartedAt: '2026-12-04T00:00:00.000Z',
    qrDataUrl: null,
    qrUpdatedAt: null,
    connectedPhone: null,
    connectedName: null,
    lastError: null,
    reconnectAttempt: 0,
    hasPersistedAuth: false,
    authRevisionHash: null,
    selection: {
      sourceGroupJid: null,
      sourceGroupJids: [],
      targetGroupJid: null,
    },
    groups: [],
    capturedEvents: [],
    mirrorSettings: {
      mirrorEnabled: false,
      operationMode: 'mirror',
      affiliateMode: 'disabled',
      affiliateTag: null,
      mattTool: null,
      mattWord: null,
      webhookUrl: null,
      minIntervalMs: 2000,
      duplicateWindowHours: 24,
      hasWebhookToken: false,
      hasLinkBuilderCookie: false,
      affiliateCookieMask: null,
      affiliateCookieSource: 'none',
    },
    mirrorStats: {
      totalProcessed: 0,
      acceptedOffers: 0,
      rejectedMessages: 0,
      verifiedConversions: 0,
      publishedCount: 0,
      duplicatesSkipped: 0,
      blockedOrFailed: 0,
    },
    mirrorActivity: [],
    customPosts: [],
    catalogInbox: [],
    updatedAt: '2026-12-04T00:00:00.000Z',
  };
}

test('fresh state marks required steps at 0% and points to WhatsApp pairing as first required step', () => {
  const guide = computeBotSetupGuide(makeBaseSnapshot(), {
    cloudUserEmail: null,
    hasWhatsAppBackup: false,
  });

  assert.equal(guide.completedRequiredCount, 0);
  assert.equal(guide.totalRequiredCount, 4);
  assert.equal(guide.progressPercent, 0);
  assert.equal(guide.readyToRun, false);
  assert.equal(guide.nextStep?.id, 'whatsapp');
  assert.equal(guide.steps.find((s) => s.id === 'cloud')?.status, 'optional');
  assert.equal(guide.steps.find((s) => s.id === 'whatsapp')?.status, 'current');
});

test('own_posts mode considers routing complete with only a target group selected', () => {
  const snap = makeBaseSnapshot();
  snap.state = 'connected';
  snap.mode = 'baileys';
  snap.botDesiredActive = true;
  snap.botRunning = true;
  snap.mirrorSettings.operationMode = 'own_posts';
  snap.mirrorSettings.affiliateMode = 'tracking_params';
  snap.mirrorSettings.mattTool = '12345';
  snap.mirrorSettings.mattWord = 'minha_tag';
  snap.selection.targetGroupJid = '12036300001@g.us';

  const guide = computeBotSetupGuide(snap, {
    cloudUserEmail: 'operador@gmail.com',
    hasWhatsAppBackup: true,
  });

  assert.equal(guide.completedRequiredCount, 4);
  assert.equal(guide.progressPercent, 100);
  assert.equal(guide.readyToRun, true);
  assert.equal(guide.nextStep, null);
  assert.ok(guide.steps.every((s) => s.status === 'done'));
});

test('mirror mode requires both source and target groups before marking step 04 done', () => {
  const snap = makeBaseSnapshot();
  snap.state = 'connected';
  snap.mirrorSettings.operationMode = 'mirror';
  snap.mirrorSettings.affiliateMode = 'linkbuilder';
  snap.mirrorSettings.affiliateTag = 'etiqueta';
  snap.mirrorSettings.hasLinkBuilderCookie = true;
  snap.selection.targetGroupJid = 'dest@g.us';
  snap.selection.sourceGroupJids = [];

  const incomplete = computeBotSetupGuide(snap, {
    cloudUserEmail: null,
    hasWhatsAppBackup: false,
  });
  assert.equal(incomplete.readyToRun, false);
  assert.equal(incomplete.nextStep?.id, 'groups');

  snap.selection.sourceGroupJids = ['orig1@g.us', 'orig2@g.us'];
  snap.selection.sourceGroupJid = 'orig1@g.us';

  const ready = computeBotSetupGuide(snap, {
    cloudUserEmail: null,
    hasWhatsAppBackup: false,
  });
  assert.equal(ready.readyToRun, true);
  assert.equal(ready.nextStep?.id, 'activate');
  assert.equal(ready.completedRequiredCount, 3);
  assert.equal(ready.progressPercent, 75);
});
