import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areCloudConfigsEqual,
  AUTH_BACKUP_COOLDOWN_MS,
  getFirestoreQuotaMessage,
  getNextQuotaBackoffUntilMs,
  isFirestoreQuotaExhaustedError,
  shouldAllowAutomaticAuthBackup,
  shouldSyncOfferToCloud,
} from './cloudSyncQuota.ts';

test('isFirestoreQuotaExhaustedError identifies resource-exhausted and daily write limit errors', () => {
  assert.equal(
    isFirestoreQuotaExhaustedError(
      new Error(
        'FirebaseError: [code=resource-exhausted]: Quota limit exceeded. Cause - Quota exceeded for quota metric Free daily write units per project',
      ),
    ),
    true,
  );
  assert.equal(
    isFirestoreQuotaExhaustedError(new Error(getFirestoreQuotaMessage())),
    true,
  );
  assert.equal(
    isFirestoreQuotaExhaustedError(new Error('Missing or insufficient permissions')),
    false,
  );
});

test('shouldAllowAutomaticAuthBackup enforces 30-minute cooldown when a cloud backup already exists', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(
    shouldAllowAutomaticAuthBackup({
      nowMs: t0 + AUTH_BACKUP_COOLDOWN_MS * 2,
      lastBackupAtMs: t0,
      lastBackedUpHash: 'hash_a',
      currentHash: 'hash_a',
      hasExistingCloudBackup: true,
    }),
    false,
  );

  assert.equal(
    shouldAllowAutomaticAuthBackup({
      nowMs: t0 + 60_000,
      lastBackupAtMs: t0,
      lastBackedUpHash: 'hash_a',
      currentHash: 'hash_b',
      hasExistingCloudBackup: true,
    }),
    false,
  );

  assert.equal(
    shouldAllowAutomaticAuthBackup({
      nowMs: t0 + 5_000,
      lastBackupAtMs: t0,
      lastBackedUpHash: 'hash_a',
      currentHash: 'hash_b',
      hasExistingCloudBackup: false,
    }),
    true,
  );

  assert.equal(
    shouldAllowAutomaticAuthBackup({
      nowMs: t0 + AUTH_BACKUP_COOLDOWN_MS + 1,
      lastBackupAtMs: t0,
      lastBackedUpHash: 'hash_a',
      currentHash: 'hash_b',
      hasExistingCloudBackup: true,
    }),
    true,
  );
});

test('areCloudConfigsEqual prevents redundant config writes when values match', () => {
  const base = {
    ownerUid: 'u1',
    mirrorEnabled: true,
    operationMode: 'mirror',
    affiliateMode: 'linkbuilder',
    affiliateTag: 'tag-1',
    mattTool: 'tool',
    mattWord: 'word',
    webhookUrl: '',
    minIntervalMs: 2000,
    duplicateWindowHours: 24,
    sourceGroupJid: '111@g.us',
    sourceGroupJids: ['111@g.us', '222@g.us'],
    targetGroupJid: '999@g.us',
    botDesiredActive: true,
  };
  assert.equal(areCloudConfigsEqual(base, { ...base, sourceGroupJids: ['111@g.us', '222@g.us'] }), true);
  assert.equal(areCloudConfigsEqual(base, { ...base, affiliateTag: 'tag-2' }), false);
});

test('shouldSyncOfferToCloud and getNextQuotaBackoffUntilMs filter ignored chatter and wait past PT midnight', () => {
  assert.equal(shouldSyncOfferToCloud({ publicationStatus: 'published' }), true);
  assert.equal(shouldSyncOfferToCloud({ publicationStatus: 'pending' }), false);
  assert.equal(shouldSyncOfferToCloud({ publicationStatus: 'failed' }), false);

  const now = Date.UTC(2026, 11, 5, 15, 0, 0); // 07:00 PT
  const until = getNextQuotaBackoffUntilMs(now);
  assert.ok(until - now >= 16 * 60 * 60 * 1000);
});
