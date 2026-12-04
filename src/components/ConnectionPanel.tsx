import { Power, QrCode, RefreshCw, ShieldAlert, Smartphone, Trash2 } from 'lucide-react';
import type { LogEntry, WhatsAppSnapshot } from '../types.ts';

interface ConnectionPanelProps {
  snapshot: WhatsAppSnapshot;
  logs: LogEntry[];
  busy: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onRenewConnection: () => void;
  onRefreshGroups: () => void;
  onResetSession: () => void;
  onStartSandbox: () => void;
  onSimulateMessage: () => void;
}

const STATE_LABELS: Record<WhatsAppSnapshot['state'], { text: string; tone: string }> = {
  disconnected: { text: 'Desconectado', tone: 'text-slate-700' },
  connecting: { text: 'Conectando ao WhatsApp Web', tone: 'text-amber-700' },
  qr_ready: { text: 'Aguardando leitura do QR Code', tone: 'text-amber-700' },
  connected: { text: 'Conexão constante ativa', tone: 'text-emerald-700' },
  reconnecting: { text: 'Reconectando automaticamente', tone: 'text-amber-700' },
  logged_out: { text: 'Sessão encerrada pelo celular', tone: 'text-red-700' },
  error: { text: 'Falha na conexão', tone: 'text-red-700' },
};

function formatTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ConnectionPanel({
  snapshot,
  logs,
  busy,
  onConnect,
  onDisconnect,
  onRenewConnection,
  onRefreshGroups,
  onResetSession,
  onStartSandbox,
  onSimulateMessage,
}: ConnectionPanelProps) {
  const statusInfo = STATE_LABELS[snapshot.state];
  const sinceLabel = formatTime(snapshot.connectedSince);
  const heartbeatLabel = formatTime(snapshot.lastHeartbeatAt);
  const isConflictError = Boolean(
    snapshot.lastError &&
      (snapshot.lastError.includes('440') ||
        snapshot.lastError.toLowerCase().includes('conflito')),
  );
  const canConnect =
    snapshot.state === 'disconnected' ||
    snapshot.state === 'error' ||
    snapshot.state === 'logged_out';
  const canDisconnect =
    snapshot.botDesiredActive ||
    snapshot.state === 'connected' ||
    snapshot.state === 'connecting' ||
    snapshot.state === 'reconnecting' ||
    snapshot.state === 'qr_ready';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Coluna Esquerda: Pareamento, QR Code e Controle Constante */}
      <section
        aria-labelledby="connection-heading"
        className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-5"
      >
        <div className="flex flex-col gap-1 border-b border-slate-200 pb-4">
          <h1
            id="connection-heading"
            className="font-display text-base font-semibold text-slate-900"
          >
            Conexão Persistente WhatsApp Web
          </h1>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span className={`font-semibold ${statusInfo.tone}`}>{statusInfo.text}</span>
            <span aria-hidden="true">·</span>
            <span>
              {snapshot.mode === 'sandbox'
                ? 'Modo: Simulação local'
                : snapshot.mode === 'baileys'
                  ? 'Modo: WhatsApp Web'
                  : 'Modo: Inativo'}
            </span>
            <span aria-hidden="true">·</span>
            <span>Sessão salva: {snapshot.hasPersistedAuth ? 'Sim' : 'Não'}</span>
          </div>
        </div>

        {snapshot.lastError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-900"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <div className="space-y-1">
              <p>{snapshot.lastError}</p>
              {isConflictError && (
                <p className="text-[11px] text-amber-800">
                  Dica: o código 440 ocorre se outra janela ou container usar este mesmo pareamento ao mesmo tempo. Não precisa escanear QR novamente — o servidor reconecta automaticamente.
                </p>
              )}
            </div>
          </div>
        )}

        {snapshot.state === 'qr_ready' && snapshot.qrDataUrl ? (
          <div className="flex flex-col items-center gap-4 py-2">
            <div className="rounded-lg border border-slate-200 bg-white p-3">
              <img
                src={snapshot.qrDataUrl}
                alt="QR Code para pareamento do WhatsApp Web"
                className="h-60 w-60 object-contain"
              />
            </div>
            <p className="text-xs text-slate-600 text-center max-w-xs leading-relaxed">
              No celular, abra <strong>WhatsApp &gt; Aparelhos conectados &gt; Conectar aparelho</strong> e aponte a câmera para o código acima.
            </p>
          </div>
        ) : snapshot.state === 'connected' ? (
          <div className="flex flex-col gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-emerald-950">
              <Smartphone className="h-4 w-4 text-emerald-700" aria-hidden="true" />
              <span>{snapshot.connectedName ?? 'Conta WhatsApp'}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-emerald-800 font-mono tabular-nums">
              <span>{snapshot.connectedPhone ?? 'Número autenticado'}</span>
              <span aria-hidden="true">·</span>
              <span>{snapshot.groups.length} grupos sincronizados</span>
              {sinceLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Desde {sinceLabel}</span>
                </>
              )}
              {heartbeatLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Keepalive {heartbeatLabel}</span>
                </>
              )}
            </div>
            <p className="text-[11px] text-emerald-900/80 leading-relaxed pt-1">
              Conexão constante ativa: permanece conectado mesmo fechando este painel até você clicar em Desconectar.
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-9 text-center">
            <QrCode className="h-8 w-8 text-slate-400" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-slate-900">
                {snapshot.state === 'connecting' || snapshot.state === 'reconnecting'
                  ? 'Estabelecendo conexão constante com WhatsApp Web...'
                  : snapshot.hasPersistedAuth
                    ? 'Sessão salva e pronta para conectar'
                    : 'Sessão pronta para pareamento'}
              </p>
              <p className="text-xs text-slate-500 max-w-sm leading-relaxed">
                {snapshot.hasPersistedAuth
                  ? 'Clique em Conectar para retomar a sessão salva no servidor sem precisar de novo QR Code.'
                  : 'Clique em Conectar para gerar o QR Code. Conecte sua conta Google em Nuvem e Servidor 24h para manter a sessão protegida entre reinícios.'}
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          {canConnect && (
            <button
              type="button"
              disabled={busy}
              onClick={onConnect}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Power className="h-3.5 w-3.5" aria-hidden="true" />
              {snapshot.hasPersistedAuth ? 'Conectar' : 'Conectar (Gerar QR Code)'}
            </button>
          )}

          {canDisconnect && (
            <button
              type="button"
              disabled={busy}
              onClick={onDisconnect}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Power className="h-3.5 w-3.5" aria-hidden="true" />
              Desconectar
            </button>
          )}

          {(snapshot.state === 'connected' || snapshot.state === 'reconnecting') &&
            snapshot.mode === 'baileys' && (
              <button
                type="button"
                disabled={busy}
                onClick={onRenewConnection}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Renovar Conexão
              </button>
            )}

          <button
            type="button"
            disabled={busy || snapshot.state !== 'connected'}
            onClick={onRefreshGroups}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Atualizar Grupos
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={onResetSession}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Limpar Sessão
          </button>
        </div>
      </section>

      {/* Coluna Direita: Sandbox e Eventos em Tempo Real */}
      <div className="lg:col-span-6 flex flex-col gap-6">
        <section
          aria-labelledby="sandbox-heading"
          className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-3"
        >
          <h2
            id="sandbox-heading"
            className="font-display text-sm font-semibold text-slate-900"
          >
            Ambiente de Teste Offline (Sandbox)
          </h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            Valide a seleção de grupos, conversão de afiliados, fila de publicações e extração de imagem sem precisar escanear um aparelho real.
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onStartSandbox}
              className="rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              Simular Sessão de Teste
            </button>
            {snapshot.state === 'connected' && (
              <button
                type="button"
                disabled={busy}
                onClick={onSimulateMessage}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
              >
                Simular Mensagem Recebida
              </button>
            )}
          </div>
        </section>

        <section
          aria-labelledby="socket-logs-heading"
          className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2
              id="socket-logs-heading"
              className="font-display text-sm font-semibold text-slate-900"
            >
              Eventos da Sessão e Reconexão
            </h2>
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              {logs.length} entradas
            </span>
          </div>

          <div className="max-h-[340px] overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3.5 font-mono text-[11px] leading-relaxed text-slate-700 space-y-2">
            {logs.length === 0 ? (
              <p className="text-slate-400">Nenhum evento registrado nesta sessão.</p>
            ) : (
              logs.slice(0, 20).map((entry) => (
                <div key={entry.id} className="flex items-start gap-2.5">
                  <span className="text-slate-400 shrink-0 tabular-nums">
                    {new Date(entry.timestamp).toLocaleTimeString('pt-BR', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                  <span
                    className={
                      entry.level === 'error'
                        ? 'text-red-700'
                        : entry.level === 'warn'
                          ? 'text-amber-700'
                          : 'text-slate-700'
                    }
                  >
                    {entry.message}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
