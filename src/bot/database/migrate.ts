import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../config/env.ts';
import { BotDatabase } from './index.ts';

export function runMigrationCli(): {
  databasePath: string;
  appliedMigrations: Array<{ version: number; name: string; appliedAt: string }>;
  cookieSeeded: boolean;
  cookieMask: string | null;
} {
  const config = loadConfig();
  const db = new BotDatabase(config.resolvedDatabasePath);

  try {
    const appliedMigrations = db.listAppliedMigrations();
    const rawCookie = config.ML_AFFILIATE_COOKIE?.trim() ?? '';
    let cookieSeeded = false;

    if (rawCookie) {
      db.saveMercadoLivreCredentials({
        cookieOrSsid: rawCookie,
        affiliateTag: config.ML_AFFILIATE_TAG ?? config.ML_AFFILIATE_MATT_WORD ?? undefined,
        csrfToken: config.ML_AFFILIATE_CSRF_TOKEN ?? undefined,
        source: 'env',
      });
      cookieSeeded = true;
    }

    const credStatus = db.getMercadoLivreCredentialsStatus();
    return {
      databasePath: config.DATABASE_PATH,
      appliedMigrations,
      cookieSeeded,
      cookieMask: credStatus.cookieMask,
    };
  } finally {
    db.close();
  }
}

const isMainEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainEntry) {
  const summary = runMigrationCli();
  console.log('======================================================');
  console.log(' Migração SQLite — WhatsApp Affiliate Mirror');
  console.log('======================================================');
  console.log(`Banco de dados      : ${summary.databasePath}`);
  console.log(
    `Migrações aplicadas : ${summary.appliedMigrations
      .map((m) => `v${m.version}:${m.name}`)
      .join(', ')}`,
  );
  console.log(
    `ML_AFFILIATE_COOKIE : ${
      summary.cookieMask
        ? `armazenado com criptografia (${summary.cookieMask})`
        : 'não informado no ambiente (.env)'
    }`,
  );
}
