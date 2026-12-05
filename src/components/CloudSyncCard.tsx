import { Cloud, CloudOff, KeyRound, LogIn, LogOut, RefreshCw, ShieldCheck } from 'lucide-react';
import type { User } from '../firebase.ts';

interface CloudSyncCardProps {
  user: User | null;
  authReady: boolean;
  syncing: boolean;
  hasCloudSecret: boolean;
  hasWhatsAppBackup: boolean;
  lastSyncedAt: string | null;
  cloudError: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  onSyncNow: () => void;
}

export function CloudSyncCard({
  user,
  authReady,
  syncing,
  hasCloudSecret,
  hasWhatsAppBackup,
  lastSyncedAt,
  cloudError,
  onSignIn,
  onSignOut,
  onSyncNow,
}: CloudSyncCardProps) {
  const syncedTimeLabel = lastSyncedAt
    ? new Date(lastSyncedAt).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

  return (
    <section
      aria-label="Persistência e execução na nuvem"
      data-testid="cloud-sync-card"
      className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {user ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                <Cloud className="h-4 w-4 shrink-0" aria-hidden="true" />
                Nuvem Firebase Ativa
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700">
                <CloudOff className="h-4 w-4 shrink-0" aria-hidden="true" />
                Nuvem Desconectada
              </span>
            )}
            {syncedTimeLabel && (
              <>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Sincronizado às {syncedTimeLabel}
                </span>
              </>
            )}
          </div>

          <h1 className="font-display text-base font-semibold text-slate-900">
            {user
              ? `Sincronizado com ${user.email ?? 'sua conta Google'}`
              : 'Conecte sua conta Google para salvar tudo na nuvem'}
          </h1>

          <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
            {user ? (
              <>
                Seu ID de afiliado, grupos de origem/destino, postagens próprias, modo de operação e sessão do WhatsApp ficam salvos com criptografia no{' '}
                <strong>Firebase Firestore</strong>. Ao reiniciar ou publicar no Google Cloud Run, tudo é restaurado sem precisar escanear o QR Code de novo.
              </>
            ) : (
              <>
                Ao entrar com o Google, sua sessão WhatsApp criptografada, IDs de afiliado (Etiqueta, matt_tool/matt_word e SSID), grupos selecionados e seus próprios posts ficam salvos no{' '}
                <strong>Firebase Firestore</strong> e são restaurados automaticamente em qualquer reinício ou deploy no Google Cloud.
              </>
            )}
          </p>

          {user && (hasWhatsAppBackup || hasCloudSecret) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-slate-600">
              {hasWhatsAppBackup && (
                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  Cofre WhatsApp ativo
                </span>
              )}
              {hasCloudSecret && (
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                  Cofre SSID ativo
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!authReady ? (
            <span className="text-xs text-slate-500">Verificando conta...</span>
          ) : user ? (
            <>
              <button
                type="button"
                disabled={syncing}
                onClick={onSyncNow}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 transition-colors min-h-[38px]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {syncing ? 'Sincronizando...' : 'Sincronizar Nuvem'}
              </button>
              <button
                type="button"
                disabled={syncing}
                onClick={onSignOut}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors min-h-[38px]"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                Sair
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={syncing}
              onClick={onSignIn}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 transition-colors min-h-[40px]"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              Entrar com Google (Salvar na Nuvem)
            </button>
          )}
        </div>
      </div>

      {cloudError && (
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900 space-y-1.5"
        >
          <p>{cloudError}</p>
          {(cloudError.toLowerCase().includes('cota') ||
            cloudError.toLowerCase().includes('quota') ||
            cloudError.toLowerCase().includes('resource-exhausted')) && (
            <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11px]">
              <a
                href="https://console.firebase.google.com/project/cryptic-lightning-jxjsq/firestore/databases/ai-studio-whatsappaffiliat-b07afa16-a1b0-4b36-a8ca-b2bd32ca5a37/data?openUpgradeDialog=true"
                target="_blank"
                rel="noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-700"
              >
                Abrir banco Firestore no Console Firebase
              </a>
              <a
                href="https://firebase.google.com/pricing#cloud-firestore"
                target="_blank"
                rel="noreferrer"
                className="underline text-amber-900 hover:text-amber-700"
              >
                Ver limites do plano Spark (Enterprise)
              </a>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
