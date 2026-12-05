import { useCallback, useEffect, useState, useRef } from 'react';
import { AffiliateSettingsView } from './components/AffiliateSettingsView.tsx';
import { ArchitectureGuideView } from './components/ArchitectureGuideView.tsx';
import { ChromeExtensionView } from './components/ChromeExtensionView.tsx';
import { CloudSyncCard } from './components/CloudSyncCard.tsx';
import { ConnectionPanel } from './components/ConnectionPanel.tsx';
import { DashboardSidebar } from './components/DashboardSidebar.tsx';
import { GroupsRoutingView } from './components/GroupsRoutingView.tsx';
import { HeaderBar } from './components/HeaderBar.tsx';
import { OverviewGuideView } from './components/OverviewGuideView.tsx';
import { OwnPostsView } from './components/OwnPostsView.tsx';
import { PipelineActivityView } from './components/PipelineActivityView.tsx';
import {
  auth,
  googleProvider,
  onAuthStateChanged,
  resumeFirestoreForManualSync,
  signInWithPopup,
  signOut,
  subscribeFirestoreQuotaTripped,
  tripFirestoreQuotaLock,
  type User,
} from './firebase.ts';
import {
  clearCloudSecret,
  clearWhatsAppSessionSecret,
  deleteCustomPostFromCloud,
  loadCloudConfig,
  loadCloudCustomPosts,
  loadCloudSecret,
  loadWhatsAppSessionSecret,
  saveCloudSecret,
  saveFullCloudConfig,
  saveWhatsAppSessionSecret,
  snapshotToCloudConfig,
  subscribeCloudOffers,
  syncCustomPostToCloud,
  syncOfferRecordToCloud,
  type CloudConfigData,
  type CloudOfferSummary,
} from './services/cloudSync.ts';
import type {
  ActiveTab,
  ApiPayload,
  GroupSelection,
  MirrorSettings,
  WhatsAppSnapshot,
} from './types.ts';
import {
  computeBotSetupGuide,
  resolveSourceGroupJids,
} from './utils/botSetupSteps.ts';
import {
  areCloudConfigsEqual,
  clearPersistedQuotaPause,
  getFirestoreQuotaMessage,
  getNextQuotaBackoffUntilMs,
  isFirestoreQuotaExhaustedError,
  readPersistedAuthBackupMeta,
  readPersistedQuotaPauseUntil,
  shouldAllowAutomaticAuthBackup,
  shouldSyncOfferToCloud,
  writePersistedAuthBackupMeta,
  writePersistedQuotaPauseUntil,
} from './utils/cloudSyncQuota.ts';

function hasConfiguredServerState(snapshot: WhatsAppSnapshot): boolean {
  const sourceJids = resolveSourceGroupJids(snapshot.selection);
  return Boolean(
    snapshot.mirrorSettings.affiliateMode !== 'disabled' ||
      snapshot.mirrorSettings.operationMode !== 'mirror' ||
      snapshot.mirrorSettings.affiliateTag ||
      snapshot.mirrorSettings.mattTool ||
      snapshot.mirrorSettings.mattWord ||
      snapshot.mirrorSettings.webhookUrl ||
      snapshot.mirrorSettings.hasLinkBuilderCookie ||
      sourceJids.length > 0 ||
      snapshot.selection.targetGroupJid ||
      snapshot.customPosts.length > 0,
  );
}

export default function App() {
  const [payload, setPayload] = useState<ApiPayload | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [postsSubWorkspace, setPostsSubWorkspace] = useState<'single' | 'catalog'>('single');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Firebase Cloud Sync State
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [hasCloudSecret, setHasCloudSecret] = useState(false);
  const [hasWhatsAppBackup, setHasWhatsAppBackup] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);

  const hydratedUidRef = useRef<string | null>(null);
  const syncedOfferSignaturesRef = useRef<Map<string, string>>(new Map());
  const syncedCustomPostSignaturesRef = useRef<Map<string, string>>(new Map());
  const cloudOffersMapRef = useRef<Map<string, CloudOfferSummary>>(new Map());
  const cloudOffersReadyRef = useRef(false);
  const lastBackedUpAuthHashRef = useRef<string | null>(null);
  const lastBackedUpAtRef = useRef<number>(0);
  const hasCloudBackupRef = useRef(false);
  const authBackupInFlightRef = useRef(false);
  const lastSyncedConfigRef = useRef<CloudConfigData | null>(null);
  const quotaPausedUntilRef = useRef<number>(0);
  const snapshotVersionRef = useRef(0);

  const fetchSnapshot = useCallback(async () => {
    const reqVersion = snapshotVersionRef.current;
    try {
      const res = await fetch('/api/whatsapp/snapshot');
      const data = (await res.json()) as ApiPayload;
      if (snapshotVersionRef.current !== reqVersion) {
        return;
      }
      setPayload(data);
      setActionError(null);
    } catch {
      if (snapshotVersionRef.current === reqVersion) {
        setActionError('Não foi possível consultar o servidor.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSnapshot();
  }, [fetchSnapshot]);

  const isQuotaPausedForUser = useCallback((uid: string): boolean => {
    const now = Date.now();
    if (quotaPausedUntilRef.current > now) return true;
    const persisted = readPersistedQuotaPauseUntil(uid);
    if (persisted > now) {
      quotaPausedUntilRef.current = persisted;
      return true;
    }
    quotaPausedUntilRef.current = 0;
    return false;
  }, []);

  const handleCloudWriteError = useCallback(
    (uid: string, err: unknown, fallbackMessage: string) => {
      if (isFirestoreQuotaExhaustedError(err)) {
        const until = getNextQuotaBackoffUntilMs();
        quotaPausedUntilRef.current = until;
        writePersistedQuotaPauseUntil(uid, until);
        tripFirestoreQuotaLock();
        setCloudError(getFirestoreQuotaMessage());
        return;
      }
      setCloudError(err instanceof Error ? err.message : fallbackMessage);
    },
    [],
  );

  useEffect(() => {
    return subscribeFirestoreQuotaTripped(() => {
      const uid = cloudUser?.uid ?? auth.currentUser?.uid;
      if (uid) {
        const until = getNextQuotaBackoffUntilMs();
        quotaPausedUntilRef.current = until;
        writePersistedQuotaPauseUntil(uid, until);
      }
      setCloudSyncing(false);
      setCloudError(getFirestoreQuotaMessage());
    });
  }, [cloudUser?.uid]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setCloudUser(user);
      setAuthReady(true);
      if (!user) {
        hydratedUidRef.current = null;
        lastBackedUpAuthHashRef.current = null;
        lastBackedUpAtRef.current = 0;
        hasCloudBackupRef.current = false;
        lastSyncedConfigRef.current = null;
        cloudOffersMapRef.current.clear();
        cloudOffersReadyRef.current = false;
        syncedOfferSignaturesRef.current.clear();
        syncedCustomPostSignaturesRef.current.clear();
        quotaPausedUntilRef.current = 0;
        setHasCloudSecret(false);
        setHasWhatsAppBackup(false);
        setLastSyncedAt(null);
      } else {
        const persistedMeta = readPersistedAuthBackupMeta(user.uid);
        if (persistedMeta) {
          lastBackedUpAuthHashRef.current = persistedMeta.hash;
          lastBackedUpAtRef.current = persistedMeta.atMs;
        }
        const pausedUntil = readPersistedQuotaPauseUntil(user.uid);
        quotaPausedUntilRef.current = pausedUntil;
        if (pausedUntil > Date.now()) {
          setCloudError(getFirestoreQuotaMessage());
        }
      }
    });
    return () => unsub();
  }, []);

  const backupWhatsAppSessionToCloud = useCallback(
    async (user: User, authRevisionHash: string, force = false) => {
      if (authBackupInFlightRef.current) return;
      if (!force && isQuotaPausedForUser(user.uid)) return;
      if (
        !force &&
        !shouldAllowAutomaticAuthBackup({
          nowMs: Date.now(),
          lastBackupAtMs: lastBackedUpAtRef.current,
          lastBackedUpHash: lastBackedUpAuthHashRef.current,
          currentHash: authRevisionHash,
          hasExistingCloudBackup: hasCloudBackupRef.current,
        })
      ) {
        return;
      }

      authBackupInFlightRef.current = true;
      try {
        const res = await fetch('/api/whatsapp/auth/backup');
        if (!res.ok) return;
        const data = (await res.json()) as {
          bundle?: {
            bundleJson: string;
            hash: string;
            fileCount: number;
            phoneLabel: string;
          } | null;
        };
        if (!data.bundle?.bundleJson) return;
        await saveWhatsAppSessionSecret(user.uid, data.bundle);
        const nowMs = Date.now();
        lastBackedUpAuthHashRef.current = authRevisionHash;
        lastBackedUpAtRef.current = nowMs;
        hasCloudBackupRef.current = true;
        writePersistedAuthBackupMeta(user.uid, {
          hash: authRevisionHash,
          atMs: nowMs,
        });
        setHasWhatsAppBackup(true);
        setLastSyncedAt(new Date().toISOString());
      } catch (err) {
        handleCloudWriteError(
          user.uid,
          err,
          'Falha ao salvar backup criptografado do WhatsApp na nuvem.',
        );
      } finally {
        authBackupInFlightRef.current = false;
      }
    },
    [handleCloudWriteError, isQuotaPausedForUser],
  );

  const pushSnapshotToCloud = useCallback(
    async (user: User, nextSnapshot: WhatsAppSnapshot, isManual = false) => {
      if (!isManual && isQuotaPausedForUser(user.uid)) {
        return;
      }
      if (isManual) {
        quotaPausedUntilRef.current = 0;
        clearPersistedQuotaPause(user.uid);
        await resumeFirestoreForManualSync();
      }
      setCloudSyncing(true);
      setCloudError(null);
      try {
        const nextConfig = snapshotToCloudConfig(user.uid, nextSnapshot);
        if (isManual || !areCloudConfigsEqual(lastSyncedConfigRef.current, nextConfig)) {
          await saveFullCloudConfig(user.uid, nextConfig);
          lastSyncedConfigRef.current = nextConfig;
        }
        if (
          nextSnapshot.mode === 'baileys' &&
          nextSnapshot.hasPersistedAuth &&
          nextSnapshot.authRevisionHash
        ) {
          await backupWhatsAppSessionToCloud(
            user,
            nextSnapshot.authRevisionHash,
            isManual,
          );
        }
        setLastSyncedAt(new Date().toISOString());
      } catch (err) {
        handleCloudWriteError(
          user.uid,
          err,
          'Falha ao salvar configurações na nuvem.',
        );
      } finally {
        setCloudSyncing(false);
      }
    },
    [backupWhatsAppSessionToCloud, handleCloudWriteError, isQuotaPausedForUser],
  );

  const performInitialCloudSync = useCallback(
    async (user: User, currentSnapshot: WhatsAppSnapshot) => {
      setCloudSyncing(true);
      setCloudError(null);
      try {
        const [cloudConfig, cloudSecret, cloudWaSecret, cloudCustomPosts] =
          await Promise.all([
            loadCloudConfig(user.uid),
            loadCloudSecret(user.uid),
            loadWhatsAppSessionSecret(user.uid),
            loadCloudCustomPosts(user.uid),
          ]);

        setHasCloudSecret(cloudSecret.hasEncryptedCookie);
        setHasWhatsAppBackup(cloudWaSecret.hasWhatsAppBackup);
        hasCloudBackupRef.current = cloudWaSecret.hasWhatsAppBackup;
        if (cloudWaSecret.bundleHash) {
          lastBackedUpAuthHashRef.current = cloudWaSecret.bundleHash;
          if (lastBackedUpAtRef.current === 0) {
            lastBackedUpAtRef.current = Date.now();
          }
        }
        if (cloudConfig) {
          lastSyncedConfigRef.current = cloudConfig;
        }

        for (const post of cloudCustomPosts) {
          const sig = `${post.title}|${post.rawText}|${post.productUrl}|${post.convertedUrl ?? ''}|${post.imageUrl ?? ''}|${post.scheduleType}|${post.intervalHours ?? ''}|${post.scheduledAt ?? ''}|${post.nextRunAt ?? ''}|${post.status}|${post.lastError ?? ''}|${post.externalMessageId ?? ''}|${post.lastPublishedAt ?? ''}`;
          syncedCustomPostSignaturesRef.current.set(post.clientId, sig);
        }

        const needsAuthRestore = Boolean(
          cloudWaSecret.decryptedBundle && !currentSnapshot.hasPersistedAuth,
        );
        const needsCustomPostsRestore = Boolean(
          cloudCustomPosts.length > 0 && currentSnapshot.customPosts.length === 0,
        );

        let latestSnapshot = currentSnapshot;

        if (cloudConfig) {
          const cloudSources =
            cloudConfig.sourceGroupJids.length > 0
              ? cloudConfig.sourceGroupJids
              : cloudConfig.sourceGroupJid
                ? [cloudConfig.sourceGroupJid]
                : [];
          const currentSources = resolveSourceGroupJids(currentSnapshot.selection);

          const cloudHasSettings = Boolean(
            cloudConfig.affiliateMode !== 'disabled' ||
              cloudConfig.operationMode !== 'mirror' ||
              cloudConfig.affiliateTag ||
              cloudConfig.mattTool ||
              cloudSources.length > 0 ||
              cloudConfig.targetGroupJid ||
              cloudSecret.decryptedCookie ||
              needsAuthRestore ||
              needsCustomPostsRestore,
          );

          const serverMissingAffiliate =
            (cloudConfig.affiliateMode !== 'disabled' &&
              currentSnapshot.mirrorSettings.affiliateMode === 'disabled') ||
            (cloudConfig.operationMode !== 'mirror' &&
              currentSnapshot.mirrorSettings.operationMode === 'mirror') ||
            (Boolean(cloudConfig.affiliateTag) &&
              !currentSnapshot.mirrorSettings.affiliateTag) ||
            (Boolean(cloudSecret.decryptedCookie) &&
              !currentSnapshot.mirrorSettings.hasLinkBuilderCookie);

          const serverMissingGroups =
            (cloudSources.length > 0 && currentSources.length === 0) ||
            (Boolean(cloudConfig.targetGroupJid) &&
              !currentSnapshot.selection.targetGroupJid);

          if (
            (cloudHasSettings &&
              (serverMissingAffiliate ||
                serverMissingGroups ||
                !hasConfiguredServerState(currentSnapshot))) ||
            needsAuthRestore ||
            needsCustomPostsRestore
          ) {
            const res = await fetch('/api/whatsapp/cloud/hydrate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                mirrorEnabled: cloudConfig.mirrorEnabled,
                operationMode: cloudConfig.operationMode,
                affiliateMode: cloudConfig.affiliateMode,
                affiliateTag: cloudConfig.affiliateTag || null,
                mattTool: cloudConfig.mattTool || null,
                mattWord: cloudConfig.mattWord || null,
                webhookUrl: cloudConfig.webhookUrl || null,
                minIntervalMs: cloudConfig.minIntervalMs,
                duplicateWindowHours: cloudConfig.duplicateWindowHours,
                sourceGroupJid: cloudSources[0] ?? null,
                sourceGroupJids: cloudSources,
                targetGroupJid: cloudConfig.targetGroupJid || null,
                botDesiredActive: cloudConfig.botDesiredActive,
                cookieOrSsid: cloudSecret.decryptedCookie,
                whatsappAuthBackupJson: needsAuthRestore
                  ? cloudWaSecret.decryptedBundle
                  : undefined,
                customPosts:
                  cloudCustomPosts.length > 0 ? cloudCustomPosts : undefined,
              }),
            });
            const hydrated = (await res.json()) as ApiPayload;
            if (res.ok && hydrated.snapshot) {
              setPayload(hydrated);
              latestSnapshot = hydrated.snapshot;
            }
          } else if (
            cloudSecret.decryptedCookie &&
            !currentSnapshot.mirrorSettings.hasLinkBuilderCookie
          ) {
            const res = await fetch('/api/whatsapp/cloud/hydrate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                cookieOrSsid: cloudSecret.decryptedCookie,
                affiliateTag:
                  cloudConfig.affiliateTag ||
                  currentSnapshot.mirrorSettings.affiliateTag,
              }),
            });
            const hydrated = (await res.json()) as ApiPayload;
            if (res.ok && hydrated.snapshot) {
              setPayload(hydrated);
              latestSnapshot = hydrated.snapshot;
            }
          } else if (
            hasConfiguredServerState(currentSnapshot) &&
            !isQuotaPausedForUser(user.uid)
          ) {
            const candidateConfig = snapshotToCloudConfig(user.uid, currentSnapshot);
            if (!areCloudConfigsEqual(cloudConfig, candidateConfig)) {
              await saveFullCloudConfig(user.uid, candidateConfig);
              lastSyncedConfigRef.current = candidateConfig;
            }
          }
        } else {
          if (needsAuthRestore || needsCustomPostsRestore) {
            const res = await fetch('/api/whatsapp/cloud/hydrate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                whatsappAuthBackupJson: needsAuthRestore
                  ? cloudWaSecret.decryptedBundle
                  : undefined,
                customPosts:
                  cloudCustomPosts.length > 0 ? cloudCustomPosts : undefined,
              }),
            });
            const hydrated = (await res.json()) as ApiPayload;
            if (res.ok && hydrated.snapshot) {
              setPayload(hydrated);
              latestSnapshot = hydrated.snapshot;
            }
          }
          if (!isQuotaPausedForUser(user.uid)) {
            const initialConfig = snapshotToCloudConfig(user.uid, latestSnapshot);
            await saveFullCloudConfig(user.uid, initialConfig);
            lastSyncedConfigRef.current = initialConfig;
          }
        }

        if (
          latestSnapshot.mode === 'baileys' &&
          latestSnapshot.hasPersistedAuth &&
          latestSnapshot.authRevisionHash &&
          latestSnapshot.authRevisionHash !== cloudWaSecret.bundleHash
        ) {
          await backupWhatsAppSessionToCloud(
            user,
            latestSnapshot.authRevisionHash,
            false,
          );
        }

        setLastSyncedAt(new Date().toISOString());
      } catch (err) {
        handleCloudWriteError(
          user.uid,
          err,
          'Erro ao sincronizar configurações com o Firebase.',
        );
      } finally {
        setCloudSyncing(false);
      }
    },
    [backupWhatsAppSessionToCloud, handleCloudWriteError, isQuotaPausedForUser],
  );

  // Automatic bidirectional cloud hydration/backup once user signs in & snapshot loads
  useEffect(() => {
    if (!authReady || !cloudUser || !payload?.snapshot) return;
    if (hydratedUidRef.current === cloudUser.uid) return;
    hydratedUidRef.current = cloudUser.uid;
    void performInitialCloudSync(cloudUser, payload.snapshot);
  }, [authReady, cloudUser, payload?.snapshot, performInitialCloudSync]);

  // Throttled encrypted backup when WhatsApp creds rotate while connected (min 30m cooldown if backup exists)
  useEffect(() => {
    if (!authReady || !cloudUser || !payload?.snapshot) return;
    const snap = payload.snapshot;
    if (
      snap.mode !== 'baileys' ||
      snap.state !== 'connected' ||
      !snap.hasPersistedAuth ||
      !snap.authRevisionHash
    ) {
      return;
    }
    void backupWhatsAppSessionToCloud(cloudUser, snap.authRevisionHash, false);
  }, [
    authReady,
    cloudUser,
    payload?.snapshot,
    backupWhatsAppSessionToCloud,
  ]);

  // Subscribe to cloud offers & seed deduplication map so reloads cause zero redundant writes
  useEffect(() => {
    if (!authReady || !cloudUser) return;
    const unsub = subscribeCloudOffers(
      cloudUser.uid,
      (offers) => {
        cloudOffersReadyRef.current = true;
        cloudOffersMapRef.current.clear();
        for (const offer of offers) {
          cloudOffersMapRef.current.set(offer.messageId, offer);
          const sig = `${offer.filterStatus}|${offer.publicationStatus ?? ''}|${offer.convertedUrl ?? ''}|${offer.conversionVerified}`;
          syncedOfferSignaturesRef.current.set(offer.messageId, sig);
        }
      },
      (err) => {
        if (isFirestoreQuotaExhaustedError(err)) {
          handleCloudWriteError(cloudUser.uid, err, getFirestoreQuotaMessage());
        }
      },
    );
    return () => unsub();
  }, [authReady, cloudUser, handleCloudWriteError]);

  useEffect(() => {
    if (
      !authReady ||
      !cloudUser ||
      !cloudOffersReadyRef.current ||
      !payload?.snapshot.mirrorActivity.length ||
      isQuotaPausedForUser(cloudUser.uid)
    ) {
      return;
    }
    const items = payload.snapshot.mirrorActivity.slice(0, 15);
    for (const item of items) {
      if (!shouldSyncOfferToCloud(item)) {
        continue;
      }
      const sig = `${item.filterStatus}|${item.publicationStatus ?? ''}|${item.convertedUrl ?? ''}|${item.conversionVerified}`;
      if (syncedOfferSignaturesRef.current.get(item.messageId) === sig) {
        continue;
      }
      syncedOfferSignaturesRef.current.set(item.messageId, sig);
      const knownCloud = cloudOffersMapRef.current.get(item.messageId) ?? null;
      void syncOfferRecordToCloud(cloudUser.uid, item, knownCloud).catch((err) => {
        handleCloudWriteError(
          cloudUser.uid,
          err,
          'Falha ao sincronizar histórico de ofertas na nuvem.',
        );
      });
    }
  }, [
    authReady,
    cloudUser,
    payload?.snapshot.mirrorActivity,
    handleCloudWriteError,
    isQuotaPausedForUser,
  ]);

  // Mirror custom posts into Firestore whenever created/updated
  useEffect(() => {
    if (
      !authReady ||
      !cloudUser ||
      !payload?.snapshot.customPosts.length ||
      isQuotaPausedForUser(cloudUser.uid)
    ) {
      return;
    }
    for (const post of payload.snapshot.customPosts) {
      const sig = `${post.title}|${post.rawText}|${post.productUrl}|${post.convertedUrl ?? ''}|${post.imageUrl ?? ''}|${post.scheduleType}|${post.intervalHours ?? ''}|${post.scheduledAt ?? ''}|${post.nextRunAt ?? ''}|${post.status}|${post.lastError ?? ''}|${post.externalMessageId ?? ''}|${post.lastPublishedAt ?? ''}`;
      if (syncedCustomPostSignaturesRef.current.get(post.clientId) === sig) {
        continue;
      }
      syncedCustomPostSignaturesRef.current.set(post.clientId, sig);
      void syncCustomPostToCloud(cloudUser.uid, post).catch((err) => {
        handleCloudWriteError(
          cloudUser.uid,
          err,
          'Falha ao sincronizar postagens próprias na nuvem.',
        );
      });
    }
  }, [
    authReady,
    cloudUser,
    payload?.snapshot.customPosts,
    handleCloudWriteError,
    isQuotaPausedForUser,
  ]);

  useEffect(() => {
    const state = payload?.snapshot.state;
    const botDesiredActive = payload?.snapshot.botDesiredActive;
    if (
      !botDesiredActive &&
      state !== 'connecting' &&
      state !== 'qr_ready' &&
      state !== 'reconnecting' &&
      state !== 'connected'
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      void fetchSnapshot();
    }, 2500);

    return () => window.clearInterval(timer);
  }, [payload?.snapshot.state, payload?.snapshot.botDesiredActive, fetchSnapshot]);

  const runAction = async (
    url: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body?: unknown,
    syncToCloudAfter = false,
  ): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    snapshotVersionRef.current += 1;
    try {
      const res = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json()) as ApiPayload;
      if (data.snapshot) {
        snapshotVersionRef.current += 1;
        setPayload(data);
        if (res.ok && syncToCloudAfter && cloudUser) {
          void pushSnapshotToCloud(cloudUser, data.snapshot);
        }
      }
      if (!res.ok) {
        setActionError(data.error ?? 'A operação retornou um erro.');
        return false;
      }
      return true;
    } catch {
      setActionError('Falha de comunicação com a API do servidor.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSelection = (next: GroupSelection) => {
    void runAction('/api/whatsapp/groups/selection', 'PUT', next, true);
  };

  const handleSaveMirrorSettings = (next: Partial<MirrorSettings>) => {
    return runAction('/api/whatsapp/mirror/settings', 'PUT', next, true);
  };

  const handleActivateBot = () => {
    void runAction('/api/whatsapp/bot/toggle', 'POST', { enabled: true }, true);
  };

  const handlePauseBot = () => {
    void runAction('/api/whatsapp/bot/toggle', 'POST', { enabled: false }, true);
  };

  const handleGoogleSignIn = async () => {
    setCloudError(null);
    setCloudSyncing(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setCloudError(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o login Google.',
      );
    } finally {
      setCloudSyncing(false);
    }
  };

  const handleGoogleSignOut = async () => {
    setCloudError(null);
    await signOut(auth);
  };

  const handleManualCloudSync = async () => {
    if (!cloudUser || !payload?.snapshot) return;
    await pushSnapshotToCloud(cloudUser, payload.snapshot, true);
  };

  if (loading && !payload) {
    return (
      <div className="min-h-screen bg-slate-50 flex">
        <aside className="hidden lg:block w-[256px] border-r border-slate-200 bg-white p-5 space-y-4">
          <div className="h-7 w-36 rounded bg-slate-200 animate-pulse" />
          <div className="space-y-2 pt-4">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-8 rounded-lg bg-slate-100 animate-pulse" />
            ))}
          </div>
        </aside>
        <div className="flex-1 flex flex-col">
          <div className="h-16 border-b border-slate-200 bg-white px-6 flex items-center">
            <div className="h-5 w-48 rounded bg-slate-200 animate-pulse" />
          </div>
          <main className="p-6 lg:p-8 space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((item) => (
                <div
                  key={item}
                  className="h-24 rounded-xl border border-slate-200 bg-white animate-pulse"
                />
              ))}
            </div>
            <div className="h-96 rounded-xl border border-slate-200 bg-white animate-pulse" />
          </main>
        </div>
      </div>
    );
  }

  const snapshot = payload?.snapshot;
  const logs = payload?.logs ?? [];
  const environment = payload?.environment ?? {
    nodeVersion: 'v22',
    authDirLabel: './data/whatsapp-auth',
    databaseLabel: './data/affiliate-mirror.db',
    phase: 'Sistema Completo · Espelhamento Automático Mercado Livre',
  };

  const sourceJids = resolveSourceGroupJids(snapshot?.selection);
  const hasSourceAndTarget = Boolean(
    snapshot?.selection.targetGroupJid &&
      (snapshot.mirrorSettings.operationMode === 'own_posts' ||
        sourceJids.length > 0),
  );

  const setupGuide = snapshot
    ? computeBotSetupGuide(snapshot, {
        cloudUserEmail: cloudUser?.email ?? null,
        hasWhatsAppBackup,
      })
    : null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      <DashboardSidebar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          if (tab !== 'posts') {
            setPostsSubWorkspace('single');
          }
        }}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        connectionState={snapshot?.state ?? 'disconnected'}
        botDesiredActive={snapshot?.botDesiredActive ?? false}
        botRunning={snapshot?.botRunning ?? false}
        busy={busy}
        onActivateBot={handleActivateBot}
        onPauseBot={handlePauseBot}
        counts={{
          setupCompleted: setupGuide?.completedRequiredCount ?? 0,
          setupTotal: setupGuide?.totalRequiredCount ?? 4,
          groups: snapshot?.groups.length ?? 0,
          ownPosts: snapshot?.customPosts.length ?? 0,
          inbox: snapshot?.catalogInbox?.length ?? 0,
          published: snapshot?.mirrorStats.publishedCount ?? 0,
        }}
        cloudUserEmail={cloudUser?.email ?? null}
      />

      <div className="flex-1 min-w-0 lg:pl-[256px] flex flex-col min-h-screen">
        <HeaderBar
          activeTab={activeTab}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          connectionState={snapshot?.state ?? 'disconnected'}
          botDesiredActive={snapshot?.botDesiredActive ?? false}
          botRunning={snapshot?.botRunning ?? false}
          busy={busy}
          onActivateBot={handleActivateBot}
          onPauseBot={handlePauseBot}
        />

        <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 sm:px-6 lg:px-8 py-6 lg:py-8 flex flex-col gap-6">
          {actionError && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800"
            >
              {actionError}
            </div>
          )}

          {activeTab === 'overview' && snapshot && (
            <OverviewGuideView
              snapshot={snapshot}
              cloudUserEmail={cloudUser?.email ?? null}
              hasWhatsAppBackup={hasWhatsAppBackup}
              busy={busy}
              onNavigateTab={(tab) => {
                if (tab === 'posts') {
                  setPostsSubWorkspace('catalog');
                }
                setActiveTab(tab);
              }}
              onActivateBot={handleActivateBot}
              onStartSandbox={async () => {
                const ok = await runAction('/api/whatsapp/demo/start', 'POST');
                if (ok) {
                  setActiveTab('groups');
                }
              }}
            />
          )}

          {activeTab === 'whatsapp' && snapshot && (
            <ConnectionPanel
              snapshot={snapshot}
              logs={logs}
              busy={busy}
              onConnect={handleActivateBot}
              onDisconnect={handlePauseBot}
              onRenewConnection={() =>
                void runAction('/api/whatsapp/renew', 'POST')
              }
              onRefreshGroups={() =>
                void runAction('/api/whatsapp/groups/refresh', 'POST')
              }
              onResetSession={async () => {
                const ok = await runAction(
                  '/api/whatsapp/reset-session',
                  'POST',
                  undefined,
                  true,
                );
                if (ok && cloudUser) {
                  lastBackedUpAuthHashRef.current = null;
                  await clearWhatsAppSessionSecret(cloudUser.uid).catch(
                    () => undefined,
                  );
                  setHasWhatsAppBackup(false);
                }
              }}
              onStartSandbox={() =>
                void runAction('/api/whatsapp/demo/start', 'POST')
              }
              onSimulateMessage={() =>
                void runAction('/api/whatsapp/demo/message', 'POST', {})
              }
            />
          )}

          {activeTab === 'groups' && snapshot && (
            <GroupsRoutingView
              operationMode={snapshot.mirrorSettings.operationMode}
              groups={snapshot.groups}
              selection={snapshot.selection}
              busy={busy}
              onChangeOperationMode={(mode) =>
                handleSaveMirrorSettings({ operationMode: mode })
              }
              onSaveSelection={handleSaveSelection}
              onStartSandbox={() =>
                void runAction('/api/whatsapp/demo/start', 'POST')
              }
            />
          )}

          {activeTab === 'affiliate' && snapshot && (
            <AffiliateSettingsView
              settings={snapshot.mirrorSettings}
              busy={busy}
              onSaveSettings={handleSaveMirrorSettings}
              onPayloadUpdated={(nextPayload) => {
                if (nextPayload.snapshot) {
                  setPayload(nextPayload);
                }
              }}
              onCredentialsSavedToCloud={async (rawCookie, nextSnapshot) => {
                if (!cloudUser) return;
                await pushSnapshotToCloud(cloudUser, nextSnapshot);
                if (rawCookie) {
                  await saveCloudSecret(cloudUser.uid, rawCookie);
                  setHasCloudSecret(true);
                }
              }}
              onCredentialsClearedFromCloud={async () => {
                if (!cloudUser) return;
                await clearCloudSecret(cloudUser.uid);
                setHasCloudSecret(false);
              }}
            />
          )}

          {activeTab === 'posts' && snapshot && (
            <OwnPostsView
              initialWorkspace={postsSubWorkspace}
              targetGroupSubject={
                snapshot.groups.find(
                  (g) => g.jid === snapshot.selection.targetGroupJid,
                )?.subject ?? null
              }
              targetGroupJid={snapshot.selection.targetGroupJid}
              posts={snapshot.customPosts}
              catalogInbox={snapshot.catalogInbox ?? []}
              busy={busy}
              onOpenChromeExtensionTab={() => setActiveTab('extension')}
              onCreatedOrUpdated={fetchSnapshot}
              onDispatchPost={async (postId) => {
                await runAction(
                  `/api/whatsapp/own-posts/${postId}/publish`,
                  'POST',
                );
              }}
              onTogglePausePost={async (postId, paused) => {
                await runAction(
                  `/api/whatsapp/own-posts/${postId}/toggle`,
                  'POST',
                  { paused },
                );
              }}
              onDeletePost={async (postId, clientId) => {
                const ok = await runAction(
                  `/api/whatsapp/own-posts/${postId}`,
                  'DELETE',
                );
                if (ok && cloudUser) {
                  syncedCustomPostSignaturesRef.current.delete(clientId);
                  void deleteCustomPostFromCloud(cloudUser.uid, clientId).catch(
                    () => undefined,
                  );
                }
              }}
            />
          )}

          {activeTab === 'extension' && snapshot && (
            <ChromeExtensionView
              catalogInbox={snapshot.catalogInbox ?? []}
              onImported={fetchSnapshot}
              onOpenCatalogTab={() => {
                setPostsSubWorkspace('catalog');
                setActiveTab('posts');
              }}
            />
          )}

          {activeTab === 'pipeline' && snapshot && (
            <PipelineActivityView
              activity={snapshot.mirrorActivity}
              stats={snapshot.mirrorStats}
              hasSourceAndTarget={hasSourceAndTarget}
              busy={busy}
              onSimulateMessage={(sim) =>
                void runAction('/api/whatsapp/demo/message', 'POST', sim)
              }
              onClearHistory={() =>
                void runAction('/api/whatsapp/mirror/clear-history', 'POST')
              }
              onReprocessOffers={(messageIds) => {
                if (messageIds && messageIds.length > 0) {
                  void runAction('/api/whatsapp/mirror/reprocess', 'POST', {
                    messageIds,
                    skipDuplicateCheck: true,
                  });
                  return;
                }
                void runAction('/api/whatsapp/mirror/reprocess', 'POST', {
                  forceAllAccepted: true,
                });
              }}
            />
          )}

          {activeTab === 'cloud' && (
            <div className="flex flex-col gap-6">
              <CloudSyncCard
                user={cloudUser}
                authReady={authReady}
                syncing={cloudSyncing}
                hasCloudSecret={hasCloudSecret}
                hasWhatsAppBackup={hasWhatsAppBackup}
                lastSyncedAt={lastSyncedAt}
                cloudError={cloudError}
                onSignIn={() => void handleGoogleSignIn()}
                onSignOut={() => void handleGoogleSignOut()}
                onSyncNow={() => void handleManualCloudSync()}
              />
              <ArchitectureGuideView environment={environment} />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
