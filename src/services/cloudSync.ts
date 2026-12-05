import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  OperationType,
  raceWithFirestoreQuota,
} from '../firebase.ts';
import type {
  AffiliateProviderMode,
  BotOperationMode,
  CustomPostRecord,
  CustomPostScheduleType,
  CustomPostStatus,
  MirrorActivityItem,
  WhatsAppSnapshot,
} from '../types.ts';
import {
  decryptCookieFromCloud,
  encryptCookieForCloud,
  maskCookiePreview,
} from './cloudVault.ts';

export interface CloudConfigData {
  ownerUid: string;
  mirrorEnabled: boolean;
  operationMode: BotOperationMode;
  affiliateMode: AffiliateProviderMode;
  affiliateTag: string;
  mattTool: string;
  mattWord: string;
  webhookUrl: string;
  minIntervalMs: number;
  duplicateWindowHours: number;
  sourceGroupJid: string;
  sourceGroupName: string;
  sourceGroupJids: string[];
  sourceGroupNames: string[];
  targetGroupJid: string;
  targetGroupName: string;
  botDesiredActive: boolean;
}

export interface CloudSecretStatus {
  hasEncryptedCookie: boolean;
  cookieMask: string;
  decryptedCookie: string | null;
}

export interface CloudWhatsAppSessionStatus {
  hasWhatsAppBackup: boolean;
  bundleHash: string;
  fileCount: number;
  phoneLabel: string;
  decryptedBundle: string | null;
}

export interface CloudOfferSummary {
  id: string;
  messageId: string;
  productItemId: string;
  productTitle: string;
  originalUrl: string;
  convertedUrl: string;
  filterStatus: string;
  publicationStatus: string;
  conversionVerified: boolean;
}

export interface CloudCustomPostData {
  clientId: string;
  title: string;
  rawText: string;
  productUrl: string;
  convertedUrl: string | null;
  imageUrl: string | null;
  scheduleType: CustomPostScheduleType;
  intervalHours: number | null;
  scheduledAt: string | null;
  nextRunAt: string | null;
  status: CustomPostStatus;
  lastError: string | null;
  externalMessageId: string | null;
  lastPublishedAt: string | null;
}

function clampStr(val: string | null | undefined, max: number): string {
  if (!val) return '';
  const trimmed = val.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function clampInt(
  val: number | null | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function normalizeOperationMode(raw: unknown): BotOperationMode {
  if (raw === 'own_posts' || raw === 'both' || raw === 'mirror') {
    return raw;
  }
  return 'mirror';
}

export function sanitizeFirestoreId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `id_${Date.now()}`;
}

function getConfigDocRef(uid: string) {
  return doc(db, 'users', uid, 'configs', 'default');
}

function getSecretDocRef(uid: string) {
  return doc(db, 'users', uid, 'private', 'affiliate_session');
}

function getWhatsAppSecretDocRef(uid: string) {
  return doc(db, 'users', uid, 'private', 'whatsapp_session');
}

function sanitizeSourceGroups(
  jids: string[] | undefined,
  singleJid: string | null | undefined,
  groups: WhatsAppSnapshot['groups'],
): { sourceGroupJids: string[]; sourceGroupNames: string[] } {
  const seen = new Set<string>();
  const cleanJids: string[] = [];
  const rawList =
    Array.isArray(jids) && jids.length > 0
      ? jids
      : singleJid
        ? [singleJid]
        : [];

  for (const raw of rawList) {
    const clean = clampStr(raw, 160);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      cleanJids.push(clean);
      if (cleanJids.length >= 20) break;
    }
  }

  const names = cleanJids.map((jid) =>
    clampStr(groups.find((g) => g.jid === jid)?.subject ?? jid, 200),
  );

  return { sourceGroupJids: cleanJids, sourceGroupNames: names };
}

export function snapshotToCloudConfig(
  uid: string,
  snapshot: WhatsAppSnapshot,
): CloudConfigData {
  const { sourceGroupJids, sourceGroupNames } = sanitizeSourceGroups(
    snapshot.selection.sourceGroupJids,
    snapshot.selection.sourceGroupJid,
    snapshot.groups,
  );
  const targetName =
    snapshot.groups.find((g) => g.jid === snapshot.selection.targetGroupJid)
      ?.subject ?? '';

  return {
    ownerUid: clampStr(uid, 128),
    mirrorEnabled: Boolean(snapshot.mirrorSettings.mirrorEnabled),
    operationMode: normalizeOperationMode(snapshot.mirrorSettings.operationMode),
    affiliateMode: snapshot.mirrorSettings.affiliateMode,
    affiliateTag: clampStr(snapshot.mirrorSettings.affiliateTag, 120),
    mattTool: clampStr(snapshot.mirrorSettings.mattTool, 120),
    mattWord: clampStr(snapshot.mirrorSettings.mattWord, 120),
    webhookUrl: clampStr(snapshot.mirrorSettings.webhookUrl, 500),
    minIntervalMs: clampInt(snapshot.mirrorSettings.minIntervalMs, 500, 300000, 2000),
    duplicateWindowHours: clampInt(
      snapshot.mirrorSettings.duplicateWindowHours,
      1,
      720,
      24,
    ),
    sourceGroupJid: sourceGroupJids[0] ?? '',
    sourceGroupName: sourceGroupNames[0] ?? '',
    sourceGroupJids,
    sourceGroupNames,
    targetGroupJid: clampStr(snapshot.selection.targetGroupJid, 160),
    targetGroupName: clampStr(targetName, 200),
    botDesiredActive: Boolean(snapshot.botDesiredActive),
  };
}

export async function loadCloudConfig(uid: string): Promise<CloudConfigData | null> {
  const path = `users/${uid}/configs/default`;
  try {
    const snap = await getDoc(getConfigDocRef(uid));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    const legacySourceJid = clampStr(String(data.sourceGroupJid ?? ''), 160);
    const legacySourceName = clampStr(String(data.sourceGroupName ?? ''), 200);

    const rawJids = Array.isArray(data.sourceGroupJids)
      ? data.sourceGroupJids
          .map((item) => clampStr(String(item ?? ''), 160))
          .filter(Boolean)
          .slice(0, 20)
      : legacySourceJid
        ? [legacySourceJid]
        : [];

    const rawNames = Array.isArray(data.sourceGroupNames)
      ? data.sourceGroupNames
          .map((item) => clampStr(String(item ?? ''), 200))
          .slice(0, 20)
      : legacySourceName
        ? [legacySourceName]
        : [];

    return {
      ownerUid: String(data.ownerUid ?? uid),
      mirrorEnabled: Boolean(data.mirrorEnabled ?? true),
      operationMode: normalizeOperationMode(data.operationMode),
      affiliateMode: (data.affiliateMode as AffiliateProviderMode) ?? 'disabled',
      affiliateTag: String(data.affiliateTag ?? ''),
      mattTool: String(data.mattTool ?? ''),
      mattWord: String(data.mattWord ?? ''),
      webhookUrl: String(data.webhookUrl ?? ''),
      minIntervalMs: clampInt(Number(data.minIntervalMs), 500, 300000, 2000),
      duplicateWindowHours: clampInt(
        Number(data.duplicateWindowHours),
        1,
        720,
        24,
      ),
      sourceGroupJid: rawJids[0] ?? legacySourceJid,
      sourceGroupName: rawNames[0] ?? legacySourceName,
      sourceGroupJids: rawJids,
      sourceGroupNames: rawNames,
      targetGroupJid: String(data.targetGroupJid ?? ''),
      targetGroupName: String(data.targetGroupName ?? ''),
      botDesiredActive: Boolean(data.botDesiredActive ?? false),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveFullCloudConfig(
  uid: string,
  config: CloudConfigData,
): Promise<void> {
  const path = `users/${uid}/configs/default`;
  const ref = getConfigDocRef(uid);
  try {
    const existing = await getDoc(ref);
    const cleanSourceJids = (
      config.sourceGroupJids?.length
        ? config.sourceGroupJids
        : config.sourceGroupJid
          ? [config.sourceGroupJid]
          : []
    )
      .map((j) => clampStr(j, 160))
      .filter(Boolean)
      .slice(0, 20);
    const cleanSourceNames = (
      config.sourceGroupNames?.length
        ? config.sourceGroupNames
        : config.sourceGroupName
          ? [config.sourceGroupName]
          : []
    )
      .map((n) => clampStr(n, 200))
      .slice(0, 20);

    const sanitized: CloudConfigData = {
      ownerUid: clampStr(uid, 128),
      mirrorEnabled: Boolean(config.mirrorEnabled),
      operationMode: normalizeOperationMode(config.operationMode),
      affiliateMode: config.affiliateMode,
      affiliateTag: clampStr(config.affiliateTag, 120),
      mattTool: clampStr(config.mattTool, 120),
      mattWord: clampStr(config.mattWord, 120),
      webhookUrl: clampStr(config.webhookUrl, 500),
      minIntervalMs: clampInt(config.minIntervalMs, 500, 300000, 2000),
      duplicateWindowHours: clampInt(config.duplicateWindowHours, 1, 720, 24),
      sourceGroupJid: cleanSourceJids[0] ?? '',
      sourceGroupName: cleanSourceNames[0] ?? '',
      sourceGroupJids: cleanSourceJids,
      sourceGroupNames: cleanSourceNames,
      targetGroupJid: clampStr(config.targetGroupJid, 160),
      targetGroupName: clampStr(config.targetGroupName, 200),
      botDesiredActive: Boolean(config.botDesiredActive),
    };

    if (!existing.exists()) {
      await raceWithFirestoreQuota(
        setDoc(ref, {
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    } else {
      await raceWithFirestoreQuota(
        updateDoc(ref, {
          mirrorEnabled: sanitized.mirrorEnabled,
          operationMode: sanitized.operationMode,
          affiliateMode: sanitized.affiliateMode,
          affiliateTag: sanitized.affiliateTag,
          mattTool: sanitized.mattTool,
          mattWord: sanitized.mattWord,
          webhookUrl: sanitized.webhookUrl,
          minIntervalMs: sanitized.minIntervalMs,
          duplicateWindowHours: sanitized.duplicateWindowHours,
          sourceGroupJid: sanitized.sourceGroupJid,
          sourceGroupName: sanitized.sourceGroupName,
          sourceGroupJids: sanitized.sourceGroupJids,
          sourceGroupNames: sanitized.sourceGroupNames,
          targetGroupJid: sanitized.targetGroupJid,
          targetGroupName: sanitized.targetGroupName,
          botDesiredActive: sanitized.botDesiredActive,
          updatedAt: serverTimestamp(),
        }),
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadCloudSecret(uid: string): Promise<CloudSecretStatus> {
  const path = `users/${uid}/private/affiliate_session`;
  try {
    const snap = await getDoc(getSecretDocRef(uid));
    if (!snap.exists()) {
      return { hasEncryptedCookie: false, cookieMask: '', decryptedCookie: null };
    }
    const data = snap.data() as Record<string, unknown>;
    const encryptedCookie = String(data.encryptedCookie ?? '');
    const cookieMask = String(data.cookieMask ?? '');
    const decryptedCookie = await decryptCookieFromCloud(uid, encryptedCookie);
    return {
      hasEncryptedCookie: Boolean(encryptedCookie && decryptedCookie),
      cookieMask,
      decryptedCookie,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudSecret(
  uid: string,
  plainCookie: string,
): Promise<string> {
  const path = `users/${uid}/private/affiliate_session`;
  const ref = getSecretDocRef(uid);
  try {
    const encryptedCookie = clampStr(
      await encryptCookieForCloud(uid, plainCookie),
      8192,
    );
    const cookieMask = clampStr(maskCookiePreview(plainCookie), 64);
    const existing = await getDoc(ref);

    if (!existing.exists()) {
      await raceWithFirestoreQuota(
        setDoc(ref, {
          ownerUid: clampStr(uid, 128),
          encryptedCookie,
          cookieMask,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    } else {
      await raceWithFirestoreQuota(
        updateDoc(ref, {
          encryptedCookie,
          cookieMask,
          updatedAt: serverTimestamp(),
        }),
      );
    }
    return cookieMask;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function clearCloudSecret(uid: string): Promise<void> {
  const path = `users/${uid}/private/affiliate_session`;
  try {
    await raceWithFirestoreQuota(deleteDoc(getSecretDocRef(uid)));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadWhatsAppSessionSecret(
  uid: string,
): Promise<CloudWhatsAppSessionStatus> {
  const path = `users/${uid}/private/whatsapp_session`;
  try {
    const snap = await getDoc(getWhatsAppSecretDocRef(uid));
    if (!snap.exists()) {
      return {
        hasWhatsAppBackup: false,
        bundleHash: '',
        fileCount: 0,
        phoneLabel: '',
        decryptedBundle: null,
      };
    }
    const data = snap.data() as Record<string, unknown>;
    const encryptedBundle = String(data.encryptedBundle ?? '');
    const bundleHash = String(data.bundleHash ?? '');
    const fileCount = Number(data.fileCount ?? 0);
    const phoneLabel = String(data.phoneLabel ?? '');
    const decryptedBundle = await decryptCookieFromCloud(uid, encryptedBundle);

    return {
      hasWhatsAppBackup: Boolean(encryptedBundle && decryptedBundle),
      bundleHash,
      fileCount,
      phoneLabel,
      decryptedBundle,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveWhatsAppSessionSecret(
  uid: string,
  bundle: {
    bundleJson: string;
    hash: string;
    fileCount: number;
    phoneLabel: string;
  },
): Promise<void> {
  const path = `users/${uid}/private/whatsapp_session`;
  const ref = getWhatsAppSecretDocRef(uid);
  try {
    const encryptedBundle = await encryptCookieForCloud(uid, bundle.bundleJson);
    if (encryptedBundle.length > 650000 || encryptedBundle.length < 2) {
      throw new Error(
        'O pacote criptografado da sessão WhatsApp excedeu o limite seguro do cofre.',
      );
    }
    const bundleHash = clampStr(bundle.hash, 128) || `h_${Date.now()}`;
    const fileCount = clampInt(bundle.fileCount, 1, 200, 1);
    const phoneLabel = clampStr(bundle.phoneLabel, 64);

    const existing = await getDoc(ref);
    if (!existing.exists()) {
      await raceWithFirestoreQuota(
        setDoc(ref, {
          ownerUid: clampStr(uid, 128),
          encryptedBundle,
          bundleHash,
          fileCount,
          phoneLabel,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    } else {
      await raceWithFirestoreQuota(
        updateDoc(ref, {
          encryptedBundle,
          bundleHash,
          fileCount,
          phoneLabel,
          updatedAt: serverTimestamp(),
        }),
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function clearWhatsAppSessionSecret(uid: string): Promise<void> {
  const path = `users/${uid}/private/whatsapp_session`;
  try {
    await raceWithFirestoreQuota(deleteDoc(getWhatsAppSecretDocRef(uid)));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncOfferRecordToCloud(
  uid: string,
  item: MirrorActivityItem,
  knownCloudOffer?: CloudOfferSummary | null,
): Promise<void> {
  const docId = sanitizeFirestoreId(item.messageId);
  const path = `users/${uid}/offers/${docId}`;
  const ref = doc(db, 'users', uid, 'offers', docId);
  try {
    const payload = {
      ownerUid: clampStr(uid, 128),
      messageId: clampStr(item.messageId, 128) || docId,
      productItemId: clampStr(item.productItemId, 64),
      productTitle: clampStr(item.productTitle, 300),
      originalUrl: clampStr(item.originalUrl, 1000),
      convertedUrl: clampStr(item.convertedUrl, 1000),
      filterStatus: clampStr(item.filterStatus, 64),
      publicationStatus: clampStr(item.publicationStatus ?? 'pending', 64),
      conversionVerified: Boolean(item.conversionVerified),
    };

    if (knownCloudOffer) {
      if (knownCloudOffer.publicationStatus === 'published') {
        return;
      }
      if (
        knownCloudOffer.productItemId === payload.productItemId &&
        knownCloudOffer.productTitle === payload.productTitle &&
        knownCloudOffer.convertedUrl === payload.convertedUrl &&
        knownCloudOffer.filterStatus === payload.filterStatus &&
        knownCloudOffer.publicationStatus === payload.publicationStatus &&
        knownCloudOffer.conversionVerified === payload.conversionVerified
      ) {
        return;
      }
    }

    const existing = await getDoc(ref);

    if (!existing.exists()) {
      await raceWithFirestoreQuota(
        setDoc(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      return;
    }

    const prevStatus = String(existing.data()?.publicationStatus ?? '');
    if (prevStatus === 'published') {
      return;
    }

    await raceWithFirestoreQuota(
      updateDoc(ref, {
        productItemId: payload.productItemId,
        productTitle: payload.productTitle,
        convertedUrl: payload.convertedUrl,
        filterStatus: payload.filterStatus,
        publicationStatus: payload.publicationStatus,
        conversionVerified: payload.conversionVerified,
        updatedAt: serverTimestamp(),
      }),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeCloudOffers(
  uid: string,
  onOffers: (offers: CloudOfferSummary[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const path = `users/${uid}/offers`;
  const q = query(
    collection(db, 'users', uid, 'offers'),
    where('ownerUid', '==', uid),
    limit(40),
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: CloudOfferSummary[] = snapshot.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          messageId: String(data.messageId ?? d.id),
          productItemId: String(data.productItemId ?? ''),
          productTitle: String(data.productTitle ?? ''),
          originalUrl: String(data.originalUrl ?? ''),
          convertedUrl: String(data.convertedUrl ?? ''),
          filterStatus: String(data.filterStatus ?? ''),
          publicationStatus: String(data.publicationStatus ?? ''),
          conversionVerified: Boolean(data.conversionVerified ?? false),
        };
      });
      onOffers(items);
    },
    (error) => {
      onError?.(error);
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function syncCustomPostToCloud(
  uid: string,
  post: CustomPostRecord,
): Promise<void> {
  const docId = sanitizeFirestoreId(post.clientId);
  const path = `users/${uid}/custom_posts/${docId}`;
  const ref = doc(db, 'users', uid, 'custom_posts', docId);
  try {
    const existing = await getDoc(ref);
    const mutablePayload = {
      title: clampStr(post.title, 200),
      rawText: clampStr(post.rawText, 4000) || 'Oferta Mercado Livre',
      productUrl: clampStr(post.productUrl, 1000) || 'https://www.mercadolivre.com.br',
      convertedUrl: clampStr(post.convertedUrl, 1000),
      imageUrl: clampStr(post.imageUrl, 1000),
      scheduleType: post.scheduleType,
      intervalHours: clampInt(post.intervalHours ?? 0, 0, 720, 0),
      scheduledAt: clampStr(post.scheduledAt, 64),
      nextRunAt: clampStr(post.nextRunAt, 64),
      status: post.status,
      lastError: clampStr(post.lastError, 500),
      externalMessageId: clampStr(post.externalMessageId, 128),
      lastPublishedAt: clampStr(post.lastPublishedAt, 64),
    };

    if (!existing.exists()) {
      await raceWithFirestoreQuota(
        setDoc(ref, {
          ownerUid: clampStr(uid, 128),
          clientId: clampStr(post.clientId, 128) || docId,
          ...mutablePayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
    } else {
      await raceWithFirestoreQuota(
        updateDoc(ref, {
          ...mutablePayload,
          updatedAt: serverTimestamp(),
        }),
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadCloudCustomPosts(
  uid: string,
): Promise<CloudCustomPostData[]> {
  const path = `users/${uid}/custom_posts`;
  try {
    const q = query(
      collection(db, 'users', uid, 'custom_posts'),
      where('ownerUid', '==', uid),
      limit(60),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      const intervalNum = Number(data.intervalHours ?? 0);
      return {
        clientId: String(data.clientId ?? d.id),
        title: String(data.title ?? ''),
        rawText: String(data.rawText ?? ''),
        productUrl: String(data.productUrl ?? ''),
        convertedUrl: String(data.convertedUrl ?? '') || null,
        imageUrl: String(data.imageUrl ?? '') || null,
        scheduleType: (data.scheduleType as CustomPostScheduleType) ?? 'now',
        intervalHours: intervalNum > 0 ? intervalNum : null,
        scheduledAt: String(data.scheduledAt ?? '') || null,
        nextRunAt: String(data.nextRunAt ?? '') || null,
        status: (data.status as CustomPostStatus) ?? 'scheduled',
        lastError: String(data.lastError ?? '') || null,
        externalMessageId: String(data.externalMessageId ?? '') || null,
        lastPublishedAt: String(data.lastPublishedAt ?? '') || null,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteCustomPostFromCloud(
  uid: string,
  clientId: string,
): Promise<void> {
  const docId = sanitizeFirestoreId(clientId);
  const path = `users/${uid}/custom_posts/${docId}`;
  try {
    await raceWithFirestoreQuota(
      deleteDoc(doc(db, 'users', uid, 'custom_posts', docId)),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
