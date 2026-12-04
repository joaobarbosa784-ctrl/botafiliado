import { Check, Copy, Download, Puzzle, Upload } from 'lucide-react';
import { useState } from 'react';
import {
  buildChromeExtensionZipBytes,
  isValidZipBytes,
} from '../utils/chromeExtensionZip.ts';

interface ChromeExtensionPanelProps {
  onImported: () => Promise<void>;
  onOpenCatalogTab: () => void;
}

export function ChromeExtensionPanel({
  onImported,
  onOpenCatalogTab,
}: ChromeExtensionPanelProps) {
  const serverOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const [copiedUrl, setCopiedUrl] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [jsonInput, setJsonInput] = useState('');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleDownloadExtensionZip = async () => {
    setError(null);
    setDownloadingZip(true);
    try {
      let zipBytes: Uint8Array | null = null;
      try {
        const res = await fetch('/api/whatsapp/extension/download', {
          credentials: 'include',
          cache: 'no-store',
        });
        if (res.ok) {
          const candidate = new Uint8Array(await res.arrayBuffer());
          if (isValidZipBytes(candidate)) {
            zipBytes = candidate;
          }
        }
      } catch {
        // Fallback to local isomorphic ZIP builder below
      }

      if (!zipBytes) {
        zipBytes = buildChromeExtensionZipBytes(serverOrigin);
      }

      const blobCopy = new Uint8Array(zipBytes.length);
      blobCopy.set(zipBytes);
      const blob = new Blob([blobCopy.buffer], { type: 'application/zip' });
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = 'extensao-ml-whatsapp-mirror.zip';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
    } catch {
      setError('Não foi possível gerar o arquivo ZIP da extensão neste navegador.');
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleCopyServerUrl = async () => {
    try {
      await navigator.clipboard.writeText(serverOrigin);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleImportJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonInput);
    } catch {
      setError('O texto colado não é um JSON válido exportado pela extensão.');
      return;
    }

    const products = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { products?: unknown }).products)
        ? (parsed as { products: unknown[] }).products
        : null;

    if (!products || products.length === 0) {
      setError('Nenhum produto encontrado dentro do JSON.');
      return;
    }

    setImporting(true);
    try {
      const res = await fetch('/api/whatsapp/catalog/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ products }),
      });
      const data = (await res.json()) as {
        error?: string;
        importedCount?: number;
      };
      if (!res.ok) {
        setError(data.error ?? 'Falha ao importar produtos.');
        return;
      }

      setJsonInput('');
      setSuccess(
        `${data.importedCount ?? products.length} produto(s) importados! Clique em "Ver Produtos Capturados" para selecionar e agendar.`,
      );
      await onImported();
    } catch {
      setError('Falha de comunicação ao enviar produtos ao servidor.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <section
      aria-labelledby="chrome-extension-heading"
      className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="space-y-1">
          <h2
            id="chrome-extension-heading"
            className="text-base font-semibold text-slate-900 flex items-center gap-2"
          >
            <Puzzle className="h-4 w-4 text-emerald-600" aria-hidden="true" />
            Extensão Chrome — Puxador de Produtos Mercado Livre
          </h2>
          <p className="text-xs text-slate-500">
            Captura até 40 produtos de qualquer busca, ofertas do dia ou loja oficial direto do seu navegador Google Chrome sem bloqueios de servidor.
          </p>
        </div>

        <button
          type="button"
          disabled={downloadingZip}
          onClick={() => void handleDownloadExtensionZip()}
          data-testid="download-chrome-extension"
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[42px]"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          {downloadingZip ? 'Preparando .zip...' : 'Baixar Extensão Chrome (.zip)'}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">
            Como instalar no navegador (30 segundos)
          </h3>

          <ol className="space-y-2.5 text-xs text-slate-700 leading-relaxed">
            <li className="flex gap-2.5">
              <span className="font-mono font-semibold text-emerald-700 shrink-0">01.</span>
              <span>
                Clique em <strong>Baixar Extensão Chrome (.zip)</strong> acima e extraia o arquivo em uma pasta do seu computador.
              </span>
            </li>
            <li className="flex gap-2.5">
              <span className="font-mono font-semibold text-emerald-700 shrink-0">02.</span>
              <span>
                No Chrome, Edge ou Brave, abra{' '}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-900">
                  chrome://extensions
                </code>{' '}
                e ative o <strong>Modo do desenvolvedor</strong> no canto superior direito.
              </span>
            </li>
            <li className="flex gap-2.5">
              <span className="font-mono font-semibold text-emerald-700 shrink-0">03.</span>
              <span>
                Clique em <strong>Carregar sem compactação</strong> e selecione a pasta extraída.
              </span>
            </li>
            <li className="flex gap-2.5">
              <span className="font-mono font-semibold text-emerald-700 shrink-0">04.</span>
              <span>
                Abra qualquer página do Mercado Livre, clique no ícone da extensão e clique em{' '}
                <strong>Puxar Produtos desta Página</strong> → <strong>Enviar Selecionados para o Bot</strong>.
              </span>
            </li>
          </ol>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2">
            <p className="text-xs font-semibold text-slate-800">
              URL do seu servidor (já vai preenchida no arquivo baixado):
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={serverOrigin}
                aria-label="URL do painel para a extensão Chrome"
                className="flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-800"
              />
              <button
                type="button"
                onClick={() => void handleCopyServerUrl()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                {copiedUrl ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                    Copiado
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copiar URL
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        <form onSubmit={(e) => void handleImportJson(e)} className="lg:col-span-6 flex flex-col gap-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">
              Importar JSON manualmente (opcional)
            </h3>
            <p className="text-xs text-slate-500">
              Caso prefira usar o botão &ldquo;Copiar JSON&rdquo; da extensão, cole o conteúdo abaixo para enviar os produtos para a fila de seleção.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800"
            >
              {error}
            </div>
          )}

          {success && (
            <div
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 flex items-center justify-between gap-2"
            >
              <span>{success}</span>
              <button
                type="button"
                onClick={onOpenCatalogTab}
                className="rounded border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 shrink-0"
              >
                Ver Produtos Capturados
              </button>
            </div>
          )}

          <textarea
            rows={7}
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            placeholder='[{"title": "Produto ML", "permalink": "https://www.mercadolivre.com.br/p/MLB...", "price": 149.9}]'
            className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
          />

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={importing || !jsonInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 transition-colors min-h-[40px]"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {importing ? 'Importando...' : 'Importar Produtos do JSON'}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
