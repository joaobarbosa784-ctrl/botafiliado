import { Play, RefreshCw, Trash2 } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import type {
  FilterStatus,
  MirrorActivityItem,
  MirrorStats,
  PublicationStatus,
} from '../types.ts';

interface PipelineActivityViewProps {
  activity: MirrorActivityItem[];
  stats: MirrorStats;
  hasSourceAndTarget: boolean;
  busy: boolean;
  onSimulateMessage: (payload: { text: string; hasMedia: boolean }) => void;
  onClearHistory: () => void;
  onReprocessOffers?: (messageIds?: string[]) => void;
}

type ActivityFilter = 'all' | 'published' | 'rejected' | 'blocked_or_dup';

const FILTER_LABELS: Record<FilterStatus, { label: string; tone: string }> = {
  accepted: { label: 'Oferta ML aceita', tone: 'text-emerald-700' },
  rejected_self: { label: 'Próprio bot', tone: 'text-slate-500' },
  rejected_non_source: { label: 'Outro grupo', tone: 'text-slate-500' },
  rejected_no_urls: { label: 'Sem link', tone: 'text-slate-500' },
  rejected_other_store: { label: 'Outra loja', tone: 'text-amber-700' },
  rejected_no_offer_signal: { label: 'Sem oferta', tone: 'text-slate-500' },
};

const PUBLICATION_LABELS: Record<PublicationStatus, { label: string; tone: string }> = {
  queued: { label: 'Na fila', tone: 'text-slate-700' },
  published: { label: 'Publicada no destino', tone: 'text-emerald-700' },
  skipped_duplicate: { label: 'Duplicata ignorada', tone: 'text-amber-700' },
  blocked_unverified: { label: 'Bloqueada (sem verificação)', tone: 'text-red-700' },
  failed: { label: 'Falha no envio', tone: 'text-red-700' },
};

const SIMULATION_PRESETS = [
  {
    id: 'ml-offer',
    label: 'Oferta Mercado Livre',
    text:
      'Kit 12 Cuecas Boxer Algodão Selene\n\nDe R$189 | Por R$92 💵\n\n🛒 Achado no Mercado Livre\n👉 https://www.mercadolivre.com.br/p/MLB44556677?matt_tool=999999&matt_word=terceiro',
    hasMedia: true,
  },
  {
    id: 'other-store',
    label: 'Loja Concorrente (Shopee)',
    text: 'Promoção relâmpago R$ 59 na Shopee: https://shope.ee/9xYzAbC',
    hasMedia: false,
  },
  {
    id: 'chat',
    label: 'Mensagem sem oferta',
    text: 'Bom dia pessoal, o cupom de ontem já encerrou?',
    hasMedia: false,
  },
];

export function PipelineActivityView({
  activity,
  stats,
  hasSourceAndTarget,
  busy,
  onSimulateMessage,
  onClearHistory,
  onReprocessOffers,
}: PipelineActivityViewProps) {
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [customText, setCustomText] = useState(SIMULATION_PRESETS[0]!.text);
  const [hasMedia, setHasMedia] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const visibleItems = useMemo(() => {
    return activity.filter((item) => {
      if (filter === 'published') return item.publicationStatus === 'published';
      if (filter === 'rejected') return item.filterStatus !== 'accepted';
      if (filter === 'blocked_or_dup') {
        return (
          item.publicationStatus === 'skipped_duplicate' ||
          item.publicationStatus === 'blocked_unverified' ||
          item.publicationStatus === 'failed'
        );
      }
      return true;
    });
  }, [activity, filter]);

  const activeMessageIdSet = useMemo(
    () => new Set(activity.map((item) => item.messageId)),
    [activity],
  );

  const selectedActiveIds = useMemo(
    () => selectedIds.filter((id) => activeMessageIdSet.has(id)),
    [selectedIds, activeMessageIdSet],
  );

  const visibleIds = useMemo(
    () => visibleItems.map((item) => item.messageId),
    [visibleItems],
  );

  const selectedVisibleCount = useMemo(
    () => visibleIds.filter((id) => selectedActiveIds.includes(id)).length,
    [visibleIds, selectedActiveIds],
  );

  const allVisibleSelected =
    visibleIds.length > 0 && selectedVisibleCount === visibleIds.length;

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleIds);
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
      return;
    }
    setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
  };

  const toggleSelectOne = (messageId: string) => {
    setSelectedIds((prev) =>
      prev.includes(messageId)
        ? prev.filter((id) => id !== messageId)
        : [...prev, messageId],
    );
  };

  const handleReprocessSelected = () => {
    if (!onReprocessOffers || selectedActiveIds.length === 0) return;
    onReprocessOffers(selectedActiveIds);
    setSelectedIds([]);
  };

  const handleReprocessSingle = (messageId: string) => {
    if (!onReprocessOffers) return;
    onReprocessOffers([messageId]);
    setSelectedIds((prev) => prev.filter((id) => id !== messageId));
  };

  const handleSimulateSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!customText.trim()) return;
    onSimulateMessage({ text: customText.trim(), hasMedia });
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Simulador ponta a ponta */}
      <section
        aria-labelledby="simulator-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="space-y-1">
            <h2 id="simulator-heading" className="text-base font-semibold text-slate-900">
              Simulador do Pipeline Completo
            </h2>
            <p className="text-xs text-slate-500">
              Executa filtro, resolução de URL, conversão de afiliado, preservação integral da legenda multilinhas e controle de duplicatas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {SIMULATION_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setCustomText(preset.text);
                  setHasMedia(preset.hasMedia);
                }}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {!hasSourceAndTarget && (
          <div
            role="status"
            className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
          >
            Defina um grupo de origem e um grupo de destino na seção <strong>Grupos e Roteamento</strong> para testar o espelhamento completo.
          </div>
        )}

        <form onSubmit={handleSimulateSubmit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="sim-message-text" className="text-xs font-medium text-slate-700">
              Texto / legenda simulada recebida no grupo de origem
            </label>
            <textarea
              id="sim-message-text"
              rows={4}
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 leading-relaxed focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 py-1 cursor-pointer">
              <input
                type="checkbox"
                checked={hasMedia}
                onChange={(e) => setHasMedia(e.target.checked)}
                className="h-4 w-4 accent-emerald-600 rounded"
              />
              Post com imagem preservada
            </label>

            <button
              type="submit"
              disabled={busy || !hasSourceAndTarget}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Processar no Pipeline
            </button>
          </div>
        </form>
      </section>

      {/* Tabela de auditoria */}
      <section
        aria-labelledby="audit-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="space-y-1">
            <h2 id="audit-heading" className="text-base font-semibold text-slate-900">
              Histórico de Processamento e Publicações
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
              <span>{stats.totalProcessed} processadas</span>
              <span aria-hidden="true">·</span>
              <span>{stats.publishedCount} publicadas</span>
              <span aria-hidden="true">·</span>
              <span>{stats.rejectedMessages} descartadas</span>
              <span aria-hidden="true">·</span>
              <span>{stats.duplicatesSkipped} duplicatas</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Filtrar histórico do pipeline"
              className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 max-w-full"
            >
              {(
                [
                  { id: 'all', label: 'Todas' },
                  { id: 'published', label: 'Publicadas' },
                  { id: 'rejected', label: 'Descartadas' },
                  { id: 'blocked_or_dup', label: 'Bloqueios / Dup.' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    filter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {activity.length > 0 && (
              <>
                {onReprocessOffers && selectedActiveIds.length > 0 && (
                  <button
                    type="button"
                    data-testid="reprocess-selected-button"
                    disabled={busy || !hasSourceAndTarget}
                    onClick={handleReprocessSelected}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0 min-h-[38px]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    {selectedActiveIds.length === 1
                      ? 'Reprocessar Selecionada (1)'
                      : `Reprocessar Selecionadas (${selectedActiveIds.length})`}
                  </button>
                )}

                {onReprocessOffers && (
                  <button
                    type="button"
                    data-testid="reprocess-all-button"
                    disabled={busy || !hasSourceAndTarget}
                    onClick={() => onReprocessOffers()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 min-h-[38px]"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
                    Reprocessar Todas
                  </button>
                )}

                <button
                  type="button"
                  disabled={busy}
                  onClick={onClearHistory}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 min-h-[38px]"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Limpar
                </button>
              </>
            )}
          </div>
        </div>

        {visibleItems.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 py-12 px-4 text-center space-y-1">
            <p className="text-sm font-semibold text-slate-900">
              Nenhuma execução registrada neste filtro
            </p>
            <p className="text-xs text-slate-500">
              Mensagens recebidas do grupo de origem ou executadas pelo simulador aparecerão aqui com detalhes de filtro, link convertido e status de envio.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th scope="col" className="w-10 px-3 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label="Selecionar todas as ofertas visíveis"
                      className="h-4 w-4 accent-emerald-600 rounded cursor-pointer"
                    />
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold whitespace-nowrap">
                    Horário
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold">
                    Oferta e Produto
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold whitespace-nowrap">
                    Filtro
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold">
                    Conversão de Afiliado
                  </th>
                  <th scope="col" className="px-3.5 py-3 font-semibold whitespace-nowrap">
                    Publicação
                  </th>
                  {onReprocessOffers && (
                    <th scope="col" className="px-3.5 py-3 font-semibold whitespace-nowrap text-right">
                      Ação
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {visibleItems.map((item) => {
                  const filterMeta = FILTER_LABELS[item.filterStatus];
                  const pubMeta = item.publicationStatus
                    ? PUBLICATION_LABELS[item.publicationStatus]
                    : null;
                  const isSelected = selectedActiveIds.includes(item.messageId);
                  const rowTitle = item.productTitle || item.messageId;

                  return (
                    <tr
                      key={item.id}
                      data-testid={`activity-row-${item.messageId}`}
                      className={
                        isSelected
                          ? 'bg-emerald-50/55 hover:bg-emerald-50/80'
                          : 'hover:bg-slate-50/70'
                      }
                    >
                      <td className="w-10 px-3 py-3 text-center align-top">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectOne(item.messageId)}
                          aria-label={`Selecionar oferta ${rowTitle}`}
                          className="h-4 w-4 accent-emerald-600 rounded cursor-pointer mt-0.5"
                        />
                      </td>
                      <td className="px-3.5 py-3 font-mono tabular-nums text-slate-500 whitespace-nowrap align-top">
                        {new Date(item.createdAt).toLocaleTimeString('pt-BR')}
                      </td>
                      <td className="px-3.5 py-3 align-top max-w-xs">
                        {item.productTitle && (
                          <div className="font-semibold text-slate-900 truncate">
                            {item.productItemId ? `${item.productItemId} · ` : ''}
                            {item.productTitle}
                          </div>
                        )}
                        <p className="text-slate-600 line-clamp-2 leading-relaxed">
                          {item.rawText}
                        </p>
                        {item.hasMedia && (
                          <span className="text-[11px] text-slate-400">Com imagem</span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 align-top whitespace-nowrap">
                        <div className={`font-semibold ${filterMeta.tone}`}>
                          {filterMeta.label}
                        </div>
                      </td>
                      <td className="px-3.5 py-3 align-top max-w-xs">
                        {item.convertedUrl ? (
                          <div className="space-y-0.5">
                            <span className="font-semibold text-emerald-700">
                              Convertido e verificado
                            </span>
                            <div className="font-mono text-[11px] text-slate-600 truncate">
                              {item.convertedUrl}
                            </div>
                          </div>
                        ) : item.conversionError ? (
                          <span className="text-red-700">{item.conversionError}</span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 align-top whitespace-nowrap">
                        {pubMeta ? (
                          <div className="space-y-0.5">
                            <div className={`font-semibold ${pubMeta.tone}`}>
                              {pubMeta.label}
                            </div>
                            {item.publicationError && (
                              <div className="text-[11px] text-slate-500 max-w-[200px] whitespace-normal">
                                {item.publicationError}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Não enfileirada</span>
                        )}
                      </td>
                      {onReprocessOffers && (
                        <td className="px-3.5 py-3 align-top whitespace-nowrap text-right">
                          <button
                            type="button"
                            disabled={busy || !hasSourceAndTarget}
                            onClick={() => handleReprocessSingle(item.messageId)}
                            aria-label={`Reprocessar oferta ${rowTitle}`}
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 transition-colors"
                          >
                            <RefreshCw className="h-3 w-3" aria-hidden="true" />
                            Reprocessar
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
