import {
  CalendarClock,
  CheckSquare,
  ExternalLink,
  ImageIcon,
  Link2,
  Puzzle,
  Search,
  Send,
  Square,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type {
  BatchCreateOwnPostsResult,
  CatalogInboxItemRecord,
  CatalogPullResult,
} from '../types.ts';

interface CatalogPullerPanelProps {
  inbox: CatalogInboxItemRecord[];
  targetGroupJid: string | null;
  busy: boolean;
  onRefreshSnapshot: () => Promise<void>;
  onOpenChromeExtensionTab: () => void;
}

type PullMethod = 'bulk_links' | 'search' | 'url';

const SOURCE_LABELS: Record<CatalogInboxItemRecord['source'], string> = {
  chrome_extension: 'Extensão Chrome',
  bulk_links: 'Links em Lote',
  ml_api: 'API ML',
  ml_html: 'Página ML',
};

function formatBrl(value: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'Preço no link';
  }
  return `R$ ${value.toFixed(2).replace('.', ',')}`;
}

export function CatalogPullerPanel({
  inbox,
  targetGroupJid,
  busy,
  onRefreshSnapshot,
  onOpenChromeExtensionTab,
}: CatalogPullerPanelProps) {
  const [pullMethod, setPullMethod] = useState<PullMethod>('search');
  const [query, setQuery] = useState('ofertas');
  const [discountOnly, setDiscountOnly] = useState(true);
  const [limit, setLimit] = useState(20);
  const [pageUrl, setPageUrl] = useState('https://www.mercadolivre.com.br/ofertas');
  const [bulkText, setBulkText] = useState('');

  const [pulling, setPulling] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [pullWarning, setPullWarning] = useState<string | null>(null);
  const [blockedByAntiBot, setBlockedByAntiBot] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const [filterText, setFilterText] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [brokenImages, setBrokenImages] = useState<Set<number>>(new Set());

  const [scheduleMode, setScheduleMode] = useState<'stagger' | 'now'>('stagger');
  const [staggerMinutes, setStaggerMinutes] = useState(30);

  // Auto-select newly arriving items when inbox grows from empty
  useEffect(() => {
    setSelectedIds((prev) => {
      const validIds = new Set(inbox.map((i) => i.inboxId));
      const next = new Set<number>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      if (next.size === 0 && inbox.length > 0 && prev.size === 0) {
        for (const item of inbox) next.add(item.inboxId);
      }
      return next;
    });
  }, [inbox]);

  const filteredInbox = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return inbox;
    return inbox.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.itemId ?? '').toLowerCase().includes(q) ||
        item.permalink.toLowerCase().includes(q),
    );
  }, [inbox, filterText]);

  const selectedItems = useMemo(
    () => inbox.filter((item) => selectedIds.has(item.inboxId)),
    [inbox, selectedIds],
  );

  const handlePullProducts = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setActionSuccess(null);
    setPullWarning(null);
    setBlockedByAntiBot(false);
    setPulling(true);

    try {
      const bodyPayload =
        pullMethod === 'search'
          ? { mode: 'search', query: query.trim(), discountOnly, limit }
          : pullMethod === 'url'
            ? { mode: 'url', url: pageUrl.trim(), limit }
            : { mode: 'bulk_links', bulkText, limit: 30 };

      const res = await fetch('/api/whatsapp/catalog/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });

      const data = (await res.json()) as {
        error?: string;
        pullResult?: CatalogPullResult;
      };

      if (!res.ok) {
        setActionError(data.error ?? 'Falha ao capturar produtos do Mercado Livre.');
        return;
      }

      const pr = data.pullResult;
      if (pr?.blockedByAntiBot) {
        setBlockedByAntiBot(true);
      }
      if (pr?.warning) {
        setPullWarning(pr.warning);
      }
      if (pr && pr.products.length > 0) {
        setActionSuccess(
          `${pr.products.length} produto(s) capturados e adicionados à lista de seleção abaixo.`,
        );
        if (pullMethod === 'bulk_links') {
          setBulkText('');
        }
      }
      await onRefreshSnapshot();
    } catch {
      setActionError('Falha de comunicação com o servidor ao buscar produtos.');
    } finally {
      setPulling(false);
    }
  };

  const handleToggleItem = (inboxId: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(inboxId)) next.delete(inboxId);
      else next.add(inboxId);
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredInbox) {
        next.add(item.inboxId);
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedIds(new Set());
  };

  const handleDeleteInboxItem = async (inboxId: number) => {
    await fetch(`/api/whatsapp/catalog/inbox/${inboxId}`, { method: 'DELETE' });
    await onRefreshSnapshot();
  };

  const handleClearInbox = async () => {
    await fetch('/api/whatsapp/catalog/inbox', { method: 'DELETE' });
    setSelectedIds(new Set());
    await onRefreshSnapshot();
  };

  const handleBatchSubmit = async () => {
    setActionError(null);
    setActionSuccess(null);

    if (selectedItems.length === 0) {
      setActionError('Selecione pelo menos 1 produto para converter e enviar.');
      return;
    }

    if (scheduleMode === 'now' && !targetGroupJid) {
      setActionError(
        'Selecione o Grupo de Destino na seção Grupos e Roteamento antes de publicar agora.',
      );
      return;
    }

    setBatchSubmitting(true);
    try {
      const res = await fetch('/api/whatsapp/own-posts/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: selectedItems.map((item) => ({
            inboxId: item.inboxId,
            title: item.title,
            productUrl: item.permalink,
            price: item.price,
            originalPrice: item.originalPrice,
            discountPercent: item.discountPercent,
            imageUrl: item.imageUrl,
            freeShipping: item.freeShipping,
          })),
          scheduleMode,
          staggerMinutes: scheduleMode === 'stagger' ? staggerMinutes : undefined,
        }),
      });

      const data = (await res.json()) as {
        error?: string;
        batchResult?: BatchCreateOwnPostsResult;
      };

      if (!res.ok) {
        setActionError(
          data.error ??
            'Não foi possível converter e adicionar os produtos selecionados.',
        );
        return;
      }

      const createdCount = data.batchResult?.created.length ?? 0;
      const errCount = data.batchResult?.errors.length ?? 0;

      if (errCount > 0) {
        const firstErr = data.batchResult?.errors[0]?.reason ?? '';
        setPullWarning(
          `${createdCount} produto(s) enviados/agendados com sucesso e ${errCount} não puderam ser convertidos (${firstErr}).`,
        );
      } else {
        setActionSuccess(
          scheduleMode === 'now'
            ? `${createdCount} produto(s) convertidos para seu link de afiliado e publicados no grupo!`
            : `${createdCount} produto(s) convertidos e agendados na fila (1 a cada ${staggerMinutes} min).`,
        );
      }

      await onRefreshSnapshot();
    } catch {
      setActionError('Falha ao enviar lote de produtos para o servidor.');
    } finally {
      setBatchSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby="catalog-puller-heading"
      className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 pb-4">
        <div className="space-y-1">
          <h2
            id="catalog-puller-heading"
            className="text-base font-semibold text-slate-900"
          >
            Puxar Vários Produtos do Mercado Livre
          </h2>
          <p className="text-xs text-slate-500">
            Capture dezenas de produtos por palavra-chave, URL de ofertas, lista de links ou direto pela Extensão Chrome. Todos são convertidos com seu afiliado antes de postar.
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenChromeExtensionTab}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
        >
          <Puzzle className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
          Extensão Chrome (.zip)
        </button>
      </div>

      {/* Método de captura */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Fonte de captura">
        <button
          type="button"
          role="tab"
          aria-selected={pullMethod === 'search'}
          onClick={() => setPullMethod('search')}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors min-h-[38px] ${
            pullMethod === 'search'
              ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Search className="h-3.5 w-3.5" aria-hidden="true" />
          Buscar Produtos / Ofertas
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={pullMethod === 'bulk_links'}
          onClick={() => setPullMethod('bulk_links')}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors min-h-[38px] ${
            pullMethod === 'bulk_links'
              ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
          Colar Vários Links em Lote
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={pullMethod === 'url'}
          onClick={() => setPullMethod('url')}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors min-h-[38px] ${
            pullMethod === 'url'
              ? 'border-emerald-600 bg-emerald-50 text-emerald-900'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          URL de Página / Categoria ML
        </button>
      </div>

      <form onSubmit={(e) => void handlePullProducts(e)} className="flex flex-col gap-3">
        {pullMethod === 'search' && (
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-6 flex flex-col gap-1.5">
              <label htmlFor="catalog-query" className="text-xs font-semibold text-slate-700">
                Palavra-chave ou Categoria
              </label>
              <input
                id="catalog-query"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ex.: fone bluetooth, air fryer, ofertas"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
              />
            </div>

            <div className="sm:col-span-2 flex flex-col gap-1.5">
              <label htmlFor="catalog-limit" className="text-xs font-semibold text-slate-700">
                Quantidade
              </label>
              <select
                id="catalog-limit"
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
              >
                <option value={10}>Até 10</option>
                <option value={20}>Até 20</option>
                <option value={30}>Até 30</option>
              </select>
            </div>

            <div className="sm:col-span-4 flex items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={discountOnly}
                  onChange={(e) => setDiscountOnly(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                />
                Só com desconto
              </label>

              <button
                type="submit"
                disabled={pulling || busy}
                data-testid="catalog-pull-submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap min-h-[40px]"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                {pulling ? 'Puxando...' : 'Puxar Produtos'}
              </button>
            </div>
          </div>
        )}

        {pullMethod === 'url' && (
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
            <div className="flex-1 flex flex-col gap-1.5">
              <label htmlFor="catalog-url" className="text-xs font-semibold text-slate-700">
                URL de Ofertas, Lista ou Categoria do Mercado Livre
              </label>
              <input
                id="catalog-url"
                type="url"
                required
                value={pageUrl}
                onChange={(e) => setPageUrl(e.target.value)}
                placeholder="https://www.mercadolivre.com.br/ofertas"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
              />
            </div>
            <button
              type="submit"
              disabled={pulling || busy}
              data-testid="catalog-pull-submit"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap min-h-[40px]"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              {pulling ? 'Lendo página...' : 'Puxar da Página'}
            </button>
          </div>
        )}

        {pullMethod === 'bulk_links' && (
          <div className="flex flex-col gap-2">
            <label htmlFor="catalog-bulk-text" className="text-xs font-semibold text-slate-700">
              Cole até 30 links ou textos com ofertas do Mercado Livre (uma lista, mensagens copiadas, etc.)
            </label>
            <textarea
              id="catalog-bulk-text"
              rows={4}
              required
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'https://www.mercadolivre.com.br/p/MLB...\nhttps://meli.la/...\nhttps://produto.mercadolivre.com.br/MLB-...'}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 font-mono"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={pulling || busy || !bulkText.trim()}
                data-testid="catalog-pull-submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap min-h-[40px]"
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                {pulling ? 'Extraindo produtos...' : 'Extrair Todos os Produtos'}
              </button>
            </div>
          </div>
        )}
      </form>

      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
        >
          {actionError}
        </div>
      )}

      {pullWarning && (
        <div
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
        >
          <span>{pullWarning}</span>
          {blockedByAntiBot && (
            <button
              type="button"
              onClick={onOpenChromeExtensionTab}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
            >
              <Puzzle className="h-3.5 w-3.5" aria-hidden="true" />
              Instalar Extensão Chrome
            </button>
          )}
        </div>
      )}

      {actionSuccess && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
        >
          {actionSuccess}
        </div>
      )}

      {/* Lista / Grade de Produtos Capturados */}
      <div className="border-t border-slate-200 pt-4 flex flex-col gap-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Catálogo Capturado
            </h3>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {inbox.length} produto(s)
            </span>
          </div>

          {inbox.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filtrar produtos..."
                aria-label="Filtrar produtos capturados"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none min-h-[36px] w-44 sm:w-52"
              />
              <button
                type="button"
                onClick={handleSelectAllFiltered}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 min-h-[36px]"
              >
                <CheckSquare className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                Selecionar Todos
              </button>
              <button
                type="button"
                onClick={handleClearSelection}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 min-h-[36px]"
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                Desmarcar
              </button>
              <button
                type="button"
                onClick={() => void handleClearInbox()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 min-h-[36px]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Limpar Tudo
              </button>
            </div>
          )}
        </div>

        {inbox.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 py-10 px-4 text-center flex flex-col items-center gap-3">
            <p className="text-xs text-slate-600 max-w-md">
              Nenhum produto capturado no momento. Use a <strong>Extensão Chrome</strong> direto nas páginas do Mercado Livre ou cole vários links acima para preencher sua fila de seleção.
            </p>
            <button
              type="button"
              onClick={onOpenChromeExtensionTab}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100"
            >
              <Puzzle className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              Baixar Extensão Chrome
            </button>
          </div>
        ) : filteredInbox.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 py-8 px-4 text-center text-xs text-slate-500">
            Nenhum produto corresponde ao filtro &ldquo;{filterText}&rdquo;.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[520px] overflow-y-auto pr-1">
            {filteredInbox.map((item) => {
              const checked = selectedIds.has(item.inboxId);
              const showImg = Boolean(item.imageUrl && !brokenImages.has(item.inboxId));

              return (
                <div
                  key={item.inboxId}
                  data-testid={`catalog-item-${item.inboxId}`}
                  className={`rounded-lg border p-3 flex gap-3 items-start transition-colors ${
                    checked
                      ? 'border-emerald-600 bg-emerald-50/40'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    aria-label={`Selecionar ${item.title}`}
                    onChange={() => handleToggleItem(item.inboxId)}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600 shrink-0 cursor-pointer"
                  />

                  {showImg ? (
                    <img
                      src={item.imageUrl!}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setBrokenImages((prev) => new Set(prev).add(item.inboxId))
                      }
                      className="h-14 w-14 rounded-md border border-slate-200 object-cover bg-white shrink-0"
                    />
                  ) : (
                    <div className="h-14 w-14 rounded-md border border-slate-200 bg-slate-50 flex items-center justify-center shrink-0">
                      <ImageIcon className="h-5 w-5 text-slate-400" aria-hidden="true" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1 flex flex-col gap-1">
                    <div className="flex items-start justify-between gap-1.5">
                      <p className="text-xs font-semibold text-slate-900 line-clamp-2 leading-snug">
                        {item.title}
                      </p>
                      <button
                        type="button"
                        aria-label={`Remover ${item.title}`}
                        onClick={() => void handleDeleteInboxItem(item.inboxId)}
                        className="text-slate-400 hover:text-red-600 p-0.5 shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                        {formatBrl(item.price)}
                      </span>
                      {item.discountPercent && (
                        <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800 tabular-nums">
                          {item.discountPercent}% OFF
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="truncate">{SOURCE_LABELS[item.source]}</span>
                      <a
                        href={item.permalink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-slate-600 hover:text-emerald-700 hover:underline shrink-0"
                      >
                        Abrir
                        <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Barra de Envio / Agendamento em Lote */}
        {inbox.length > 0 && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-semibold text-slate-900 font-mono tabular-nums">
                {selectedItems.length} selecionado(s)
              </span>

              <select
                aria-label="Modo de envio em lote"
                value={scheduleMode}
                onChange={(e) =>
                  setScheduleMode(e.target.value as 'stagger' | 'now')
                }
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none min-h-[38px]"
              >
                <option value="stagger">Agendar em Fila (espaçado)</option>
                <option value="now">Publicar Agora em Sequência</option>
              </select>

              {scheduleMode === 'stagger' && (
                <select
                  aria-label="Intervalo entre postagens"
                  value={staggerMinutes}
                  onChange={(e) => setStaggerMinutes(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none min-h-[38px]"
                >
                  <option value={15}>1 post a cada 15 min</option>
                  <option value={30}>1 post a cada 30 min</option>
                  <option value={60}>1 post a cada 1 hora</option>
                  <option value={120}>1 post a cada 2 horas</option>
                  <option value={240}>1 post a cada 4 horas</option>
                </select>
              )}
            </div>

            <button
              type="button"
              disabled={batchSubmitting || busy || selectedItems.length === 0}
              data-testid="catalog-batch-submit"
              onClick={() => void handleBatchSubmit()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap min-h-[40px]"
            >
              {scheduleMode === 'now' ? (
                <>
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  {batchSubmitting
                    ? 'Convertendo e publicando...'
                    : `Converter e Publicar Agora (${selectedItems.length})`}
                </>
              ) : (
                <>
                  <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                  {batchSubmitting
                    ? 'Convertendo e agendando...'
                    : `Converter Links e Agendar (${selectedItems.length})`}
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
