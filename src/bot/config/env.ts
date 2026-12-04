import path from 'node:path';
import { z } from 'zod';

const GROUP_JID_REGEX = /^[0-9]+(-[0-9]+)?@g\.us$/;

const optionalGroupJidSchema = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : undefined))
  .refine((val) => val === undefined || GROUP_JID_REGEX.test(val), {
    message: 'JID de grupo inválido; formato esperado: <id>@g.us',
  });

const optionalTrimmedString = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : undefined));

const optionalHttpsUrlSchema = z
  .string()
  .trim()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : undefined))
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL do webhook deve usar protocolo HTTPS válido.' },
  );

const booleanFromStringSchema = (defaultValue: boolean) =>
  z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((val) => {
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') {
        const normalized = val.trim().toLowerCase();
        if (normalized === 'false' || normalized === '0' || normalized === 'no') {
          return false;
        }
        if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
          return true;
        }
      }
      return defaultValue;
    });

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  WA_AUTH_DIR: optionalTrimmedString,
  DATABASE_PATH: optionalTrimmedString,
  DATA_DIR: optionalTrimmedString,
  WA_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).default(60000),
  WA_PRINT_QR_IN_TERMINAL: booleanFromStringSchema(true),
  WA_AUTO_CONNECT: booleanFromStringSchema(true),
  WA_SOURCE_GROUP_JID: optionalGroupJidSchema,
  WA_TARGET_GROUP_JID: optionalGroupJidSchema,
  MIRROR_AUTO_START: booleanFromStringSchema(true),
  ML_AFFILIATE_MODE: z
    .enum(['disabled', 'linkbuilder', 'tracking_params', 'webhook'])
    .default('disabled'),
  ML_AFFILIATE_TAG: optionalTrimmedString,
  ML_AFFILIATE_COOKIE: optionalTrimmedString,
  ML_AFFILIATE_CSRF_TOKEN: optionalTrimmedString,
  CREDENTIAL_ENCRYPTION_KEY: optionalTrimmedString,
  ML_AFFILIATE_MATT_TOOL: optionalTrimmedString,
  ML_AFFILIATE_MATT_WORD: optionalTrimmedString,
  ML_AFFILIATE_WEBHOOK_URL: optionalHttpsUrlSchema,
  ML_AFFILIATE_WEBHOOK_TOKEN: optionalTrimmedString,
  PUBLISHER_MIN_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(300000)
    .default(2000),
  PUBLISHER_DUPLICATE_WINDOW_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(720)
    .default(24),
  PUBLISHER_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(3),
});

export type AppConfig = Omit<
  z.infer<typeof envSchema>,
  'WA_AUTH_DIR' | 'DATABASE_PATH'
> & {
  WA_AUTH_DIR: string;
  DATABASE_PATH: string;
  resolvedAuthDir: string;
  resolvedDatabasePath: string;
};

export function resolveConfinedPath(baseDir: string, targetPath: string): string {
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, targetPath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(
      `Caminho configurado fora do diretório do projeto não é permitido: ${targetPath}`,
    );
  }
  return resolved;
}

export function parseEnv(
  rawEnv: Record<string, string | undefined>,
  workspaceRoot = process.cwd(),
): AppConfig {
  const parsed = envSchema.parse(rawEnv);

  if (
    parsed.WA_SOURCE_GROUP_JID &&
    parsed.WA_TARGET_GROUP_JID &&
    parsed.WA_SOURCE_GROUP_JID === parsed.WA_TARGET_GROUP_JID
  ) {
    throw new Error(
      'WA_SOURCE_GROUP_JID e WA_TARGET_GROUP_JID não podem apontar para o mesmo grupo.',
    );
  }

  let effectiveAffiliateMode = parsed.ML_AFFILIATE_MODE;
  if (effectiveAffiliateMode === 'disabled' && parsed.ML_AFFILIATE_COOKIE) {
    effectiveAffiliateMode = 'linkbuilder';
  } else if (
    effectiveAffiliateMode === 'disabled' &&
    parsed.ML_AFFILIATE_MATT_TOOL &&
    parsed.ML_AFFILIATE_MATT_WORD
  ) {
    effectiveAffiliateMode = 'tracking_params';
  } else if (effectiveAffiliateMode === 'disabled' && parsed.ML_AFFILIATE_WEBHOOK_URL) {
    effectiveAffiliateMode = 'webhook';
  }

  const dataBaseRoot = parsed.DATA_DIR
    ? path.resolve(workspaceRoot, parsed.DATA_DIR)
    : null;
  const authDirInput =
    parsed.WA_AUTH_DIR ??
    (dataBaseRoot ? './whatsapp-auth' : './data/whatsapp-auth');
  const databasePathInput =
    parsed.DATABASE_PATH ??
    (dataBaseRoot ? './affiliate-mirror.db' : './data/affiliate-mirror.db');

  const resolvedAuthDir = dataBaseRoot
    ? resolveConfinedPath(dataBaseRoot, authDirInput)
    : resolveConfinedPath(workspaceRoot, authDirInput);
  const resolvedDatabasePath = dataBaseRoot
    ? resolveConfinedPath(dataBaseRoot, databasePathInput)
    : resolveConfinedPath(workspaceRoot, databasePathInput);

  return {
    ...parsed,
    WA_AUTH_DIR: authDirInput,
    DATABASE_PATH: databasePathInput,
    ML_AFFILIATE_MODE: effectiveAffiliateMode,
    resolvedAuthDir,
    resolvedDatabasePath,
  };
}

export function loadConfig(workspaceRoot = process.cwd()): AppConfig {
  return parseEnv(process.env, workspaceRoot);
}
