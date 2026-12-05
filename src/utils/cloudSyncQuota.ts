export const AUTH_BACKUP_COOLDOWN_MS = 30 * 60 * 1000;
export const QUOTA_BACKOFF_COOLDOWN_MS = 60 * 60 * 1000;

export interface ComparableCloudConfig {
  ownerUid: string;
  mirrorEnabled: boolean;
  operationMode: string;
  affiliateMode: string;
  affiliateTag: string;
  mattTool: string;
  mattWord: string;
  webhookUrl: string;
  minIntervalMs: number;
  duplicateWindowHours: number;
  sourceGroupJid: string;
  sourceGroupJids: string[];
  targetGroupJid: string;
  botDesiredActive: boolean;
}

export interface PersistedAuthBackupMeta {
  hash: string;
  atMs: number;
}

export function isFirestoreQuotaExhaustedError(error: unknown): boolean {
  const raw =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : JSON.stringify(error ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('resource-exhausted') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('quota exceeded') ||
    lower.includes('free daily write units') ||
    lower.includes('free daily read units') ||
    lower.includes('cota diária gratuita') ||
    lower.includes('cota diária')
  );
}

/**
 * Computes the next midnight in America/Los_Angeles (Pacific Time), when Firebase
 * Spark daily free-tier Firestore quotas reset.
 */
export function getNextQuotaBackoffUntilMs(nowMs = Date.now()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date(nowMs));

    const getNum = (type: string): number =>
      Number(parts.find((p) => p.type === type)?.value ?? '0');

    const ptHour = getNum('hour') % 24;
    const ptMinute = getNum('minute');
    const ptSecond = getNum('second');

    const elapsedTodayMs = ((ptHour * 60 + ptMinute) * 60 + ptSecond) * 1000;
    const remainingUntilMidnightMs = 24 * 60 * 60 * 1000 - elapsedTodayMs;
    const safeRemaining = Math.max(QUOTA_BACKOFF_COOLDOWN_MS, remainingUntilMidnightMs + 5 * 60 * 1000);
    return nowMs + safeRemaining;
  } catch {
    return nowMs + QUOTA_BACKOFF_COOLDOWN_MS;
  }
}

export function getFirestoreQuotaMessage(): string {
  return 'Cota diária gratuita de gravação do Firebase Firestore atingida (reinicia à meia-noite no horário do Pacífico). Sincronização automática na nuvem pausada — seus dados locais e o bot no servidor continuam operando normalmente.';
}

export function shouldSyncOfferToCloud(item: {
  publicationStatus?: string | null;
}): boolean {
  return item.publicationStatus === 'published';
}

export function areCloudConfigsEqual(
  a: ComparableCloudConfig | null | undefined,
  b: ComparableCloudConfig | null | undefined,
): boolean {
  if (!a || !b) return false;
  const aJids = Array.isArray(a.sourceGroupJids) ? a.sourceGroupJids : [];
  const bJids = Array.isArray(b.sourceGroupJids) ? b.sourceGroupJids : [];
  if (aJids.length !== bJids.length) return false;
  for (let i = 0; i < aJids.length; i += 1) {
    if (aJids[i] !== bJids[i]) return false;
  }

  return (
    a.ownerUid === b.ownerUid &&
    a.mirrorEnabled === b.mirrorEnabled &&
    a.operationMode === b.operationMode &&
    a.affiliateMode === b.affiliateMode &&
    a.affiliateTag === b.affiliateTag &&
    a.mattTool === b.mattTool &&
    a.mattWord === b.mattWord &&
    a.webhookUrl === b.webhookUrl &&
    a.minIntervalMs === b.minIntervalMs &&
    a.duplicateWindowHours === b.duplicateWindowHours &&
    a.sourceGroupJid === b.sourceGroupJid &&
    a.targetGroupJid === b.targetGroupJid &&
    a.botDesiredActive === b.botDesiredActive
  );
}

export function shouldAllowAutomaticAuthBackup(params: {
  nowMs: number;
  lastBackupAtMs: number;
  lastBackedUpHash: string | null;
  currentHash: string | null;
  cooldownMs?: number;
  hasExistingCloudBackup: boolean;
}): boolean {
  const {
    nowMs,
    lastBackupAtMs,
    lastBackedUpHash,
    currentHash,
    cooldownMs = AUTH_BACKUP_COOLDOWN_MS,
    hasExistingCloudBackup,
  } = params;

  if (!currentHash) return false;
  if (lastBackedUpHash === currentHash) return false;
  if (!hasExistingCloudBackup) return true;
  if (lastBackupAtMs <= 0) return true;
  return nowMs - lastBackupAtMs >= cooldownMs;
}

export function readPersistedAuthBackupMeta(
  uid: string,
): PersistedAuthBackupMeta | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = window.localStorage.getItem(`wa_cloud_auth_backup_${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAuthBackupMeta>;
    if (
      typeof parsed.hash === 'string' &&
      parsed.hash.length > 0 &&
      typeof parsed.atMs === 'number' &&
      Number.isFinite(parsed.atMs)
    ) {
      return { hash: parsed.hash, atMs: parsed.atMs };
    }
    return null;
  } catch {
    return null;
  }
}

export function writePersistedAuthBackupMeta(
  uid: string,
  meta: PersistedAuthBackupMeta,
): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.setItem(
      `wa_cloud_auth_backup_${uid}`,
      JSON.stringify(meta),
    );
  } catch {
    // Ignore storage errors
  }
}

export function readPersistedQuotaPauseUntil(uid: string): number {
  if (typeof window === 'undefined' || !uid) return 0;
  try {
    const raw = window.localStorage.getItem(`wa_cloud_quota_pause_${uid}`);
    const parsed = Number(raw ?? 0);
    return Number.isFinite(parsed) && parsed > Date.now() ? parsed : 0;
  } catch {
    return 0;
  }
}

export function writePersistedQuotaPauseUntil(
  uid: string,
  untilMs: number,
): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.setItem(
      `wa_cloud_quota_pause_${uid}`,
      String(Math.round(untilMs)),
    );
  } catch {
    // Ignore storage errors
  }
}

export function clearPersistedQuotaPause(uid: string): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.removeItem(`wa_cloud_quota_pause_${uid}`);
  } catch {
    // Ignore storage errors
  }
}
