import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseEnv, resolveConfinedPath } from './env.ts';

test('parseEnv aplica padrões seguros quando variáveis opcionais estão ausentes', () => {
  const workspace = '/tmp/wa-mirror-test';
  const cfg = parseEnv({}, workspace);

  assert.equal(cfg.PORT, 3000);
  assert.equal(cfg.LOG_LEVEL, 'info');
  assert.equal(cfg.WA_PRINT_QR_IN_TERMINAL, true);
  assert.equal(cfg.resolvedAuthDir, path.resolve(workspace, 'data/whatsapp-auth'));
  assert.equal(cfg.resolvedDatabasePath, path.resolve(workspace, 'data/affiliate-mirror.db'));
  assert.equal(cfg.WA_SOURCE_GROUP_JID, undefined);
  assert.equal(cfg.WA_TARGET_GROUP_JID, undefined);
});

test('parseEnv valida JIDs de grupo e rejeita origem igual ao destino', () => {
  assert.throws(() => {
    parseEnv({
      WA_SOURCE_GROUP_JID: '551199999999@s.whatsapp.net',
    });
  });

  assert.throws(() => {
    parseEnv({
      WA_SOURCE_GROUP_JID: '120363000001@g.us',
      WA_TARGET_GROUP_JID: '120363000001@g.us',
    });
  });

  const valid = parseEnv({
    WA_SOURCE_GROUP_JID: '120363000001@g.us',
    WA_TARGET_GROUP_JID: '120363000002@g.us',
    WA_PRINT_QR_IN_TERMINAL: 'false',
  });
  assert.equal(valid.WA_SOURCE_GROUP_JID, '120363000001@g.us');
  assert.equal(valid.WA_TARGET_GROUP_JID, '120363000002@g.us');
  assert.equal(valid.WA_PRINT_QR_IN_TERMINAL, false);
});

test('resolveConfinedPath bloqueia path traversal fora do diretório base', () => {
  assert.throws(() => {
    resolveConfinedPath('/app/applet', '../../etc/passwd');
  });

  const inside = resolveConfinedPath('/app/applet', './data/session');
  assert.equal(inside, path.resolve('/app/applet', 'data/session'));
});

test('parseEnv suporta DATA_DIR para volume persistente em servidor 24h', () => {
  const cfg = parseEnv({ DATA_DIR: '/var/lib/wa-mirror' }, '/app/applet');
  assert.equal(cfg.resolvedAuthDir, path.resolve('/var/lib/wa-mirror', 'whatsapp-auth'));
  assert.equal(cfg.resolvedDatabasePath, path.resolve('/var/lib/wa-mirror', 'affiliate-mirror.db'));
  assert.equal(cfg.PUBLISHER_MAX_RETRIES, 3);
});
