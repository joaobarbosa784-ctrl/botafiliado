import { initializeApp, onLog } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  disableNetwork,
  enableNetwork,
  getFirestore,
  doc,
  getDocFromServer,
  setLogLevel as setFirestoreLogLevel,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  getFirestoreQuotaMessage,
  isFirestoreQuotaExhaustedError,
} from './utils/cloudSyncQuota.ts';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

let firestoreQuotaTripped = false;
const quotaTrippedListeners = new Set<() => void>();
const pendingWriteAborters = new Set<(err: Error) => void>();

export function tripFirestoreQuotaLock(): void {
  if (!firestoreQuotaTripped) {
    firestoreQuotaTripped = true;
    try {
      setFirestoreLogLevel('silent');
    } catch {
      // Ignore logger state errors
    }
    void disableNetwork(db).catch(() => undefined);
  }
  const err = new Error(getFirestoreQuotaMessage());
  for (const abort of Array.from(pendingWriteAborters)) {
    abort(err);
  }
  for (const listener of Array.from(quotaTrippedListeners)) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeFirestoreQuotaTripped(listener: () => void): () => void {
  quotaTrippedListeners.add(listener);
  return () => {
    quotaTrippedListeners.delete(listener);
  };
}

export async function resumeFirestoreForManualSync(): Promise<void> {
  firestoreQuotaTripped = false;
  try {
    setFirestoreLogLevel('error');
  } catch {
    // Ignore logger errors
  }
  await enableNetwork(db).catch(() => undefined);
}

export function raceWithFirestoreQuota<T>(
  promise: Promise<T>,
  timeoutMs = 12000,
): Promise<T> {
  if (firestoreQuotaTripped) {
    return Promise.reject(new Error(getFirestoreQuotaMessage()));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onQuotaAbort = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pendingWriteAborters.delete(onQuotaAbort);
      reject(err);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      pendingWriteAborters.delete(onQuotaAbort);
      reject(
        new Error(
          'Tempo esgotado ao aguardar resposta de gravação do Firebase Firestore.',
        ),
      );
    }, timeoutMs);

    pendingWriteAborters.add(onQuotaAbort);
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingWriteAborters.delete(onQuotaAbort);
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingWriteAborters.delete(onQuotaAbort);
        reject(err);
      },
    );
  });
}

// Intercept @firebase/firestore WriteStream resource-exhausted logs before default
// console.error and before PersistentStream enters its 60-second retry backoff loop.
try {
  onLog(
    (entry) => {
      if (
        isFirestoreQuotaExhaustedError(entry.message) ||
        entry.message.includes('Using maximum backoff delay')
      ) {
        tripFirestoreQuotaLock();
      }
    },
    { level: 'warn' },
  );
} catch {
  // Ignore if running in environments without browser log hooks
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  if (isFirestoreQuotaExhaustedError(error)) {
    tripFirestoreQuotaLock();
    throw new Error(getFirestoreQuotaMessage());
  }

  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Verifique a configuração do Firebase: cliente offline.');
    }
  }
}

void testConnection();

export {
  disableNetwork,
  enableNetwork,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
};
export type { User };
