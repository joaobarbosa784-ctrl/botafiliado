import {
  ArrowRight,
  CheckCircle2,
  Cloud,
  Layers,
  Play,
  Puzzle,
  Sparkles,
} from 'lucide-react';
import type { ActiveTab, WhatsAppSnapshot } from '../types.ts';
import {
  computeBotSetupGuide,
  resolveSourceGroupJids,
} from '../utils/botSetupSteps.ts';

interface OverviewGuideViewProps {
  snapshot: WhatsAppSnapshot;
  cloudUserEmail: string | null;
  hasWhatsAppBackup: boolean;
  busy: boolean;
  onNavigateTab: (tab: ActiveTab) => void;
  onActivateBot: () => void;
  onStartSandbox: () => void;
}

const STATUS_SUMMARY: Record<WhatsAppSnapshot['state'], string> = {
  disconnected: 'Desconectado',
  connecting: 'Conectando...',
  qr_ready: 'QR Code pronto',
  connected: 'Conectado',
  reconnecting: 'Reconectando...',
  logged_out: 'Sessão encerrada',
  error: 'Erro de conexão',
};

const OPERATION_MODE_LABELS = {
  mirror: 'Espelhar grupos',
  own_posts: 'Meus Posts',
  both: 'Espelhar + Meus Posts',
} as const;

const AFFILIATE_MODE_LABELS = {
  disabled: 'Somente filtro',
  linkbuilder: 'Link Builder ML',
  tracking_params: 'Rastreio Direto (matt)',
  webhook: 'Webhook Autorizado',
} as const;

export function OverviewGuideView({
  snapshot,
  cloudUserEmail,
  hasWhatsAppBackup,
  busy,
  onNavigateTab,
  onActivateBot,
  onStartSandbox,
}: OverviewGuideViewProps) {
  const guide = computeBotSetupGuide(snapshot, {
    cloudUserEmail,
    hasWhatsAppBackup,
  });

  const sourceJids = resolveSourceGroupJids(snapshot.selection);
  const firstSourceSubject =
    sourceJids.length > 0
      ? snapshot.groups.find((g) => g.jid === sourceJids[0])?.subject ??
        sourceJids[0]
      : null;

  const sourceLabel =
    sourceJids.length === 0
      ? snapshot.mirrorSettings.operationMode === 'own_posts'
        ? 'Somente Meus Posts'
        : 'Nenhuma origem'
      : sourceJids.length === 1
        ? firstSourceSubject!
        : `${firstSourceSubject} (+${sourceJids.length - 1})`;

  const targetLabel =
    snapshot.groups.find((g) => g.jid === snapshot.selection.targetGroupJid)
      ?.subject ??
    snapshot.selection.targetGroupJid ??
    'Destino pendente';

  return (
    <div className="flex flex-col gap-6">
      {/* Faixa de métricas em largura total */}
      <section
        aria-label="Métricas principais do sistema"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Sessão WhatsApp</span>
          <span className="font-display text-lg font-semibold text-slate-900">
            {STATUS_SUMMARY[snapshot.state]}
          </span>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {snapshot.groups.length} grupo(s) ·{' '}
            {snapshot.botRunning ? 'Constante ativo' : 'Em espera'}
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Modo e Afiliado</span>
          <span className="font-display text-lg font-semibold text-slate-900 truncate">
            {OPERATION_MODE_LABELS[snapshot.mirrorSettings.operationMode]}
          </span>
          <span className="text-xs text-slate-500 truncate">
            {AFFILIATE_MODE_LABELS[snapshot.mirrorSettings.affiliateMode]}
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-1">
          <span className="text-xs font-medium text-slate-500">Publicações e Fila</span>
          <span className="font-display text-lg font-semibold text-slate-900 font-mono tabular-nums">
            {snapshot.mirrorStats.publishedCount} ofertas
          </span>
          <span className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
            {snapshot.customPosts.length} próprios ·{' '}
            {(snapshot.catalogInbox ?? []).length} no catálogo
          </span>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-1 min-w-0">
          <span className="text-xs font-medium text-slate-500">Roteamento Ativo</span>
          <span className="text-sm font-semibold text-slate-900 truncate pt-0.5">
            {sourceLabel}
          </span>
          <span className="text-xs text-emerald-700 truncate">
            → {targetLabel}
          </span>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Passo a passo interativo para rodar o bot */}
        <section
          aria-labelledby="step-by-step-heading"
          data-testid="setup-guide-panel"
          className="xl:col-span-8 rounded-xl border border-slate-200 bg-white overflow-hidden"
        >
          <div className="border-b border-slate-200 px-6 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h1
                id="step-by-step-heading"
                className="font-display text-lg font-semibold text-slate-900 text-balance"
              >
                Passo a Passo para Rodar o Bot
              </h1>
              <p className="text-xs text-slate-500 leading-relaxed">
                Siga a ordem abaixo para configurar a nuvem, parear seu WhatsApp uma única vez e automatizar suas ofertas do Mercado Livre 24h.
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="text-right">
                <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                  {guide.completedRequiredCount}/{guide.totalRequiredCount} concluídas
                </div>
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {guide.progressPercent}% pronto
                </div>
              </div>
              {guide.readyToRun && !snapshot.botDesiredActive ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onActivateBot}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Ligar Bot 24h
                </button>
              ) : guide.nextStep ? (
                <button
                  type="button"
                  onClick={() => onNavigateTab(guide.nextStep!.targetTab)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
                >
                  Próximo passo
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {/* Barra de progresso sutil */}
          <div className="h-1 w-full bg-slate-100" aria-hidden="true">
            <div
              className="h-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${guide.progressPercent}%` }}
            />
          </div>

          <ol className="divide-y divide-slate-200">
            {guide.steps.map((step) => {
              const statusText =
                step.status === 'done'
                  ? 'Concluído'
                  : step.status === 'current'
                    ? 'Ação necessária'
                    : step.status === 'optional'
                      ? 'Recomendado'
                      : 'Pendente';

              const statusTone =
                step.status === 'done'
                  ? 'text-emerald-700'
                  : step.status === 'current'
                    ? 'text-amber-700'
                    : step.status === 'optional'
                      ? 'text-slate-600'
                      : 'text-slate-400';

              return (
                <li
                  key={step.id}
                  data-testid={`setup-step-${step.id}`}
                  className={`px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                    step.status === 'current' ? 'bg-slate-50/80' : 'bg-white'
                  }`}
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="pt-0.5 shrink-0">
                      {step.completed ? (
                        <CheckCircle2
                          className="h-5 w-5 text-emerald-600"
                          aria-hidden="true"
                        />
                      ) : (
                        <span
                          className={`inline-flex h-5 w-5 items-center justify-center rounded-full border font-mono text-[11px] font-semibold tabular-nums ${
                            step.status === 'current'
                              ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                              : 'border-slate-300 bg-white text-slate-500'
                          }`}
                        >
                          {step.number.replace(/^0/, '')}
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-mono text-[11px] font-semibold text-slate-400 tabular-nums">
                          {step.number}
                        </span>
                        <h2 className="text-sm font-semibold text-slate-900">
                          {step.title}
                        </h2>
                        <span className={`text-xs font-semibold ${statusTone}`}>
                          {statusText}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        {step.summary}
                      </p>
                      <p className="text-[11px] font-medium text-slate-500">
                        {step.detail}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid={`setup-step-cta-${step.id}`}
                    onClick={() => onNavigateTab(step.targetTab)}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                      step.status === 'current'
                        ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                        : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    {step.actionLabel}
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ol>
        </section>

        {/* Coluna lateral: Atalhos e Guia Rápido */}
        <aside className="xl:col-span-4 flex flex-col gap-5">
          <section
            aria-labelledby="quick-launch-heading"
            className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col gap-3.5"
          >
            <h2
              id="quick-launch-heading"
              className="font-display text-sm font-semibold text-slate-900"
            >
              Acesso Rápido por Especialidade
            </h2>

            <div className="flex flex-col divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
              <button
                type="button"
                disabled={busy}
                onClick={onStartSandbox}
                className="flex items-center justify-between gap-3 bg-white px-4 py-3 text-left hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Sparkles className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span className="text-xs font-semibold text-slate-800 truncate">
                    Testar sem celular (Modo Sandbox)
                  </span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('posts')}
                className="flex items-center justify-between gap-3 bg-white px-4 py-3 text-left hover:bg-slate-50 transition-colors"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Layers className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span className="text-xs font-semibold text-slate-800 truncate">
                    Puxar vários produtos ML
                  </span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('extension')}
                className="flex items-center justify-between gap-3 bg-white px-4 py-3 text-left hover:bg-slate-50 transition-colors"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Puzzle className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span className="text-xs font-semibold text-slate-800 truncate">
                    Baixar Extensão Chrome (.zip)
                  </span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('cloud')}
                className="flex items-center justify-between gap-3 bg-white px-4 py-3 text-left hover:bg-slate-50 transition-colors"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Cloud className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span className="text-xs font-semibold text-slate-800 truncate">
                    Deploy 24h no Google Cloud
                  </span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </section>

          <section
            aria-labelledby="tips-heading"
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
          >
            <h2
              id="tips-heading"
              className="font-display text-sm font-semibold text-slate-900"
            >
              Boas práticas para rodar sem quedas
            </h2>

            <dl className="space-y-3 text-xs leading-relaxed">
              <div>
                <dt className="font-semibold text-slate-800">
                  Conexão constante (Evite conflito 440)
                </dt>
                <dd className="text-slate-600 mt-0.5">
                  Deixe apenas 1 instância conectada por número. O servidor mantém keepalive automático e reconexão em segundo plano mesmo com a aba fechada.
                </dd>
              </div>
              <div className="border-t border-slate-200 pt-2.5">
                <dt className="font-semibold text-slate-800">
                  Imagens oficiais do Mercado Livre
                </dt>
                <dd className="text-slate-600 mt-0.5">
                  Tanto no espelhamento quanto em Meus Posts, a imagem é extraída diretamente do anúncio do Mercado Livre, nunca copiada de grupos concorrentes.
                </dd>
              </div>
              <div className="border-t border-slate-200 pt-2.5">
                <dt className="font-semibold text-slate-800">
                  Anti-bloqueio ao puxar catálogos
                </dt>
                <dd className="text-slate-600 mt-0.5">
                  Se o Mercado Livre limitar a coleta pelo servidor, use a <strong>Extensão Chrome</strong> diretamente no seu navegador logado.
                </dd>
              </div>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}
