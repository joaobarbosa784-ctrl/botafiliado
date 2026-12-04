import { ArrowRight, ImageIcon } from 'lucide-react';
import type { CatalogInboxItemRecord } from '../types.ts';
import { ChromeExtensionPanel } from './ChromeExtensionPanel.tsx';

interface ChromeExtensionViewProps {
  catalogInbox: CatalogInboxItemRecord[];
  onImported: () => Promise<void>;
  onOpenCatalogTab: () => void;
}

export function ChromeExtensionView({
  catalogInbox,
  onImported,
  onOpenCatalogTab,
}: ChromeExtensionViewProps) {
  const fromExtension = catalogInbox.filter(
    (item) => item.source === 'chrome_extension',
  );

  return (
    <div className="flex flex-col gap-6">
      <ChromeExtensionPanel
        onImported={onImported}
        onOpenCatalogTab={onOpenCatalogTab}
      />

      <section
        aria-labelledby="extension-inbox-summary-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div className="space-y-0.5">
            <h2
              id="extension-inbox-summary-heading"
              className="font-display text-base font-semibold text-slate-900"
            >
              Produtos Recebidos pela Extensão
            </h2>
            <p className="text-xs text-slate-500">
              Todos os itens enviados pelo navegador ficam prontos para conversão e agendamento em lote em Meus Posts e Catálogo.
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenCatalogTab}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
          >
            Agendar em Meus Posts ({catalogInbox.length})
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {fromExtension.length === 0 ? (
          <p className="text-xs text-slate-500 py-4">
            Nenhum produto recebido pela extensão até o momento. Instale o pacote <code className="font-mono text-slate-700">.zip</code> acima ou importe um JSON para vê-los aqui.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {fromExtension.slice(0, 9).map((item) => (
              <div
                key={item.inboxId}
                className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3"
              >
                {item.imageUrl ? (
                  <img
                    src={item.imageUrl}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    className="h-12 w-12 rounded border border-slate-200 object-cover bg-white shrink-0"
                  />
                ) : (
                  <div className="h-12 w-12 rounded border border-slate-200 bg-white flex items-center justify-center shrink-0">
                    <ImageIcon className="h-4 w-4 text-slate-400" aria-hidden="true" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {item.title}
                  </p>
                  <p className="font-mono text-[11px] text-emerald-700 tabular-nums mt-0.5">
                    {typeof item.price === 'number'
                      ? `R$ ${item.price.toFixed(2).replace('.', ',')}`
                      : 'Preço no link'}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
