import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installLibsignalConsoleFilter,
  isLibsignalNoiseLog,
} from './signal-console-filter.ts';

test('isLibsignalNoiseLog detects known Signal Bad MAC and session decrypt retries only', () => {
  assert.equal(
    isLibsignalNoiseLog(['Failed to decrypt message with any known session...']),
    true,
  );
  assert.equal(
    isLibsignalNoiseLog(['Session error:Error: Bad MAC', 'Error: Bad MAC\n at verifyMAC']),
    true,
  );
  assert.equal(
    isLibsignalNoiseLog(['Closing stale open session for new outgoing prekey bundle']),
    true,
  );
  assert.equal(
    isLibsignalNoiseLog(['Database failure: disk full']),
    false,
  );
});

test('installLibsignalConsoleFilter intercepts libsignal stderr noise while preserving real errors', () => {
  const realErrors: unknown[][] = [];
  const filtered: string[] = [];

  const prevError = console.error;
  console.error = (...args: unknown[]) => {
    realErrors.push(args);
  };

  const uninstall = installLibsignalConsoleFilter((summary) => {
    filtered.push(summary);
  });

  try {
    console.error('Failed to decrypt message with any known session...');
    console.error('Session error:Error: Bad MAC Error: Bad MAC');
    console.error('Genuine application error', { code: 500 });

    assert.equal(filtered.length, 2);
    assert.equal(realErrors.length, 1);
    assert.equal(realErrors[0]?.[0], 'Genuine application error');
  } finally {
    uninstall();
    console.error = prevError;
  }
});
