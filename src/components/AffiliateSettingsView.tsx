import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  ShieldAlert,
  Trash2,
  Wand2,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type {
  AffiliateProviderMode,
  AffiliateTestResult,
  ApiPayload,
  ExtractedCredentialsResult,
  MercadoLivreValidationResult,
  MirrorSettings,
  WhatsAppSnapshot,
} from '../types.ts';

interface AffiliateSettingsViewProps {
  settings: MirrorSettings;
  busy: boolean;
  onSaveSettings: (next: Partial<MirrorSettings>) => Promise<boolean>;
  onPayloadUpdated?: (payload: ApiPayload) => void;
  onCredentialsSavedToCloud?: (rawCookie: string | null, snapshot: WhatsAppSnapshot) => Promise<void>;
  onCredentialsClearedFromCloud?: () => Promise<void>;
}

export function AffiliateSettingsView({
  settings,
  busy,
  onSaveSettings,
  onPayloadUpdated,
  onCredentialsSavedToCloud,
  onCredentialsClearedFromCloud,
}: AffiliateSettingsViewProps) {
  const [mirrorEnabled, setMirrorEnabled] = useState(settings.mirrorEnabled);
  const [affiliateMode, setAffiliateMode] = useState<AffiliateProviderMode>(
    settings.affiliateMode,
  );
  const [affiliateTag, setAffiliateTag] = useState(settings.affiliateTag ?? '');
  const [mattTool, setMattTool] = useState(settings.mattTool ?? '');
  const [mattWord, setMattWord] = useState(settings.mattWord ?? '');
  const [webhookUrl, setWebhookUrl] = useState(settings.webhookUrl ?? '');
  const [minIntervalMs, setMinIntervalMs] = useState(String(settings.minIntervalMs));
  const [duplicateWindowHours, setDuplicateWindowHours] = useState(
    String(settings.duplicateWindowHours),
  );
  const [isDirty, setIsDirty] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // IDs de Afiliada (write-only SSID credential panel inspired by Espelha Grupos)
  const [ssidInput, setSsidInput] = useState('');
  const [showSsid, setShowSsid] = useState(false);
  const [savingCreds, setSavingCreds] = useState(false);
  const [credStatusMessage, setCredStatusMessage] = useState<string | null>(null);
  const [credError, setCredError] = useState<string | null>(null);
  const [discoveredTags, setDiscoveredTags] = useState<string[]>([]);

  const [sampleImportUrl, setSampleImportUrl] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [extractResult, setExtractResult] = useState<ExtractedCredentialsResult | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);

  const [testUrl, setTestUrl] = useState(
    'https://www.mercadolivre.com.br/p/MLB123456789?matt_tool=999999&matt_word=terceiro',
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AffiliateTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const serverSettingsKey = JSON.stringify([
    settings.mirrorEnabled,
    settings.affiliateMode,
    settings.affiliateTag ?? '',
    settings.mattTool ?? '',
    settings.mattWord ?? '',
    settings.webhookUrl ?? '',
    settings.minIntervalMs,
    settings.duplicateWindowHours,
    settings.hasLinkBuilderCookie,
    settings.affiliateCookieMask ?? '',
  ]);

  useEffect(() => {
    if (isDirty) return;
    setMirrorEnabled(settings.mirrorEnabled);
    setAffiliateMode(settings.affiliateMode);
    setAffiliateTag(settings.affiliateTag ?? '');
    setMattTool(settings.mattTool ?? '');
    setMattWord(settings.mattWord ?? '');
    setWebhookUrl(settings.webhookUrl ?? '');
    setMinIntervalMs(String(settings.minIntervalMs));
    setDuplicateWindowHours(String(settings.duplicateWindowHours));
  }, [serverSettingsKey, isDirty, settings]);

  const handleSaveAndValidateCredentials = async () => {
    const trimmedSsid = ssidInput.trim();
    const trimmedTag = affiliateTag.trim();

    if (!trimmedSsid && !settings.hasLinkBuilderCookie) {
      setCredError('Cole o valor do seu SSID (cookie de sessão do Mercado Livre) antes de validar.');
      return;
    }

    setSavingCreds(true);
    setCredError(null);
    setCredStatusMessage(null);

    try {
      const res = await fetch('/api/whatsapp/affiliate/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cookieOrSsid: trimmedSsid || null,
          affiliateTag: trimmedTag || null,
          validateSession: true,
        }),
      });
      const data = (await res.json()) as ApiPayload & {
        validation?: MercadoLivreValidationResult | null;
      };

      if (!res.ok) {
        setCredError(data.error ?? 'Falha ao validar e armazenar credenciais do Mercado Livre.');
        return;
      }

      if (data.snapshot) {
        onPayloadUpdated?.(data);
        setAffiliateMode(data.snapshot.mirrorSettings.affiliateMode);
        setAffiliateTag(data.snapshot.mirrorSettings.affiliateTag ?? trimmedTag);
        setIsDirty(false);
        await onCredentialsSavedToCloud?.(trimmedSsid || null, data.snapshot);
      }

      if (data.validation?.discoveredTags?.length) {
        setDiscoveredTags(data.validation.discoveredTags);
      }

      // Clear raw secret from component state immediately (write-only storage)
      setSsidInput('');
      setShowSsid(false);

      const activeTagLabel =
        data.validation?.activeTag ??
        data.snapshot?.mirrorSettings.affiliateTag ??
        trimmedTag;
      setCredStatusMessage(
        `Sessão Mercado Livre validada e salva com criptografia${activeTagLabel ? ` · Etiqueta ativa: ${activeTagLabel}` : ''}.`,
      );
    } catch {
      setCredError('Erro de comunicação ao validar e salvar credenciais.');
    } finally {
      setSavingCreds(false);
    }
  };

  const handleClearCredentials = async () => {
    setSavingCreds(true);
    setCredError(null);
    setCredStatusMessage(null);

    try {
      const res = await fetch('/api/whatsapp/affiliate/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearCookie: true }),
      });
      const data = (await res.json()) as ApiPayload;
      if (!res.ok) {
        setCredError(data.error ?? 'Não foi possível remover o SSID armazenado.');
        return;
      }

      if (data.snapshot) {
        onPayloadUpdated?.(data);
      }
      await onCredentialsClearedFromCloud?.();
      setSsidInput('');
      setDiscoveredTags([]);
      setCredStatusMessage('SSID removido do cofre na nuvem e do servidor.');
    } catch {
      setCredError('Erro de comunicação ao remover SSID.');
    } finally {
      setSavingCreds(false);
    }
  };

  const handleExtractFromSample = async () => {
    const trimmed = sampleImportUrl.trim();
    if (!trimmed) {
      setExtractError('Cole um link seu do Mercado Livre gerado no Link Builder.');
      return;
    }

    setExtracting(true);
    setExtractError(null);
    setExtractResult(null);

    try {
      const res = await fetch('/api/whatsapp/affiliate/extract-credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await res.json()) as {
        result?: ExtractedCredentialsResult;
        error?: string;
      };
      if (!res.ok || !data.result) {
        setExtractError(data.error ?? 'Não foi possível analisar este link.');
        return;
      }

      setExtractResult(data.result);
      if (data.result.mattTool) {
        setMattTool(data.result.mattTool);
        setIsDirty(true);
      }
      if (data.result.mattWord) {
        setMattWord(data.result.mattWord);
        if (!affiliateTag.trim()) {
          setAffiliateTag(data.result.mattWord);
        }
        setIsDirty(true);
      }
    } catch {
      setExtractError('Erro de comunicação ao ler o link informado.');
    } finally {
      setExtracting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaveMessage(null);
    setFormError(null);

    if (affiliateMode === 'linkbuilder' && !affiliateTag.trim()) {
      setFormError(
        'Informe sua Etiqueta (tag) do Mercado Livre Afiliados antes de ativar o Link Builder ML.',
      );
      return;
    }

    if (affiliateMode === 'tracking_params' && (!mattTool.trim() || !mattWord.trim())) {
      setFormError(
        'Importe um link seu ou informe matt_tool e matt_word da sua conta antes de ativar o rastreio direto.',
      );
      return;
    }

    if (affiliateMode === 'webhook' && !webhookUrl.trim()) {
      setFormError('Informe uma URL HTTPS válida para o webhook autorizado.');
      return;
    }

    const ok = await onSaveSettings({
      mirrorEnabled,
      affiliateMode,
      affiliateTag: affiliateTag.trim() || null,
      mattTool: mattTool.trim() || null,
      mattWord: mattWord.trim() || null,
      webhookUrl: webhookUrl.trim() || null,
      minIntervalMs: Number(minIntervalMs) || 2000,
      duplicateWindowHours: Number(duplicateWindowHours) || 24,
    });

    if (ok) {
      setIsDirty(false);
      setSaveMessage('Configurações salvas e aplicadas ao pipeline em tempo real.');
    }
  };

  const handleTestConversion = async (e: FormEvent) => {
    e.preventDefault();
    setTesting(true);
    setTestError(null);
    setTestResult(null);

    try {
      const res = await fetch('/api/whatsapp/affiliate/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: testUrl.trim() }),
      });
      const data = (await res.json()) as {
        result?: AffiliateTestResult;
        error?: string;
      };
      if (!res.ok || !data.result) {
        setTestError(data.error ?? 'Falha ao testar link.');
      } else {
        setTestResult(data.result);
      }
    } catch {
      setTestError('Erro de comunicação ao testar conversão.');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <section
        aria-labelledby="affiliate-config-heading"
        className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-5"
      >
        <div className="border-b border-slate-200 pb-4 space-y-1">
          <h2 id="affiliate-config-heading" className="text-base font-semibold text-slate-900">
            IDs de Afiliada e Regras de Conversão (Mercado Livre)
          </h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            Configure sua <strong>Etiqueta + SSID</strong> para gerar links curtos oficiais (<code className="text-slate-700">meli.la/...</code>) automaticamente via Link Builder do Mercado Livre, ou use rastreio direto <code className="text-slate-700">matt_tool</code> / <code className="text-slate-700">matt_word</code>.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          {/* Ativação geral */}
          <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3.5">
            <div className="space-y-0.5">
              <label htmlFor="mirror-enabled-toggle" className="text-sm font-semibold text-slate-900">
                Espelhamento automático em tempo real
              </label>
              <p className="text-xs text-slate-500">
                Assim que uma oferta do Mercado Livre cai no grupo de origem, converte o link e posta no destino preservando imagem e texto.
              </p>
            </div>
            <input
              id="mirror-enabled-toggle"
              type="checkbox"
              checked={mirrorEnabled}
              onChange={(e) => {
                setMirrorEnabled(e.target.checked);
                setIsDirty(true);
              }}
              className="h-5 w-5 accent-emerald-600 rounded cursor-pointer shrink-0"
            />
          </div>

          {/* Modo de conversão */}
          <fieldset className="space-y-2.5">
            <legend className="text-xs font-semibold text-slate-700">
              Mecanismo de Conversão de Afiliado
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(
                [
                  {
                    id: 'linkbuilder',
                    title: 'Link Builder ML (Oficial)',
                    desc: 'Injeta seu SSID criptografado em todas as chamadas ML e gera links curtos meli.la/... automaticamente.',
                  },
                  {
                    id: 'tracking_params',
                    title: 'Rastreio Direto (Sem Cookie)',
                    desc: 'Substitui os parâmetros por matt_tool e matt_word da sua conta. Nunca expira.',
                  },
                  {
                    id: 'webhook',
                    title: 'Webhook Autorizado',
                    desc: 'Delega a conversão para um endpoint HTTPS seu.',
                  },
                  {
                    id: 'disabled',
                    title: 'Somente Filtro ML',
                    desc: 'Audita ofertas do Mercado Livre, mas retém o envio até ativar um conversor.',
                  },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={affiliateMode === option.id}
                  onClick={() => {
                    setAffiliateMode(option.id);
                    setIsDirty(true);
                  }}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    affiliateMode === option.id
                      ? 'border-emerald-600 bg-emerald-50/60'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900">
                    {option.title}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                    {option.desc}
                  </div>
                </button>
              ))}
            </div>
          </fieldset>

          {affiliateMode === 'linkbuilder' && (
            <div className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    IDs de Afiliada — Mercado Livre
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Armazenamento criptografado na nuvem Firebase (quando conectado) e em memória protegida do servidor.
                  </p>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                    settings.hasLinkBuilderCookie
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {settings.hasLinkBuilderCookie
                    ? `SSID ativo (${settings.affiliateCookieMask ?? '••••'})`
                    : 'SSID pendente'}
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="affiliate-tag-input" className="text-xs font-medium text-slate-700">
                  Etiqueta (ID de Afiliada / Tag no Mercado Livre)
                </label>
                <input
                  id="affiliate-tag-input"
                  type="text"
                  value={affiliateTag}
                  onChange={(e) => {
                    setAffiliateTag(e.target.value);
                    setIsDirty(true);
                  }}
                  placeholder="Ex.: joneachados"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                />
                {discoveredTags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] text-slate-500">Etiquetas encontradas na conta:</span>
                    {discoveredTags.map((tagName) => (
                      <button
                        key={tagName}
                        type="button"
                        onClick={() => {
                          setAffiliateTag(tagName);
                          setIsDirty(true);
                        }}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-mono transition-colors ${
                          affiliateTag === tagName
                            ? 'border-emerald-600 bg-emerald-50 text-emerald-800 font-semibold'
                            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {tagName}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="ml-ssid-input" className="text-xs font-medium text-slate-700">
                  SSID ou Cookie ML (<code className="text-slate-600">ML_AFFILIATE_COOKIE</code>)
                </label>
                <div className="flex gap-2">
                  <input
                    id="ml-ssid-input"
                    type={showSsid ? 'text' : 'password'}
                    autoComplete="off"
                    value={ssidInput}
                    onChange={(e) => setSsidInput(e.target.value)}
                    placeholder={
                      settings.hasLinkBuilderCookie
                        ? `Salvo (${settings.affiliateCookieMask ?? '••••'}) — cole novo SSID apenas para substituir`
                        : 'Cole o valor do cookie ssid do Mercado Livre (ex.: ghy-...)'
                    }
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                  />
                  <button
                    type="button"
                    aria-label={showSsid ? 'Ocultar SSID digitado' : 'Mostrar SSID digitado'}
                    onClick={() => setShowSsid((prev) => !prev)}
                    className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-slate-700 hover:bg-slate-100 min-h-[40px]"
                  >
                    {showSsid ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Ao validar, o servidor executa o handshake de sessão e injeta esse cookie automaticamente em todas as requisições HTTP ao Mercado Livre.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={savingCreds || busy}
                    onClick={() => void handleSaveAndValidateCredentials()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-700 bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors min-h-[38px]"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    {savingCreds
                      ? 'Validando sessão ML...'
                      : ssidInput.trim()
                        ? 'Validar e Salvar SSID'
                        : 'Validar Sessão & Etiqueta'}
                  </button>

                  {settings.hasLinkBuilderCookie && (
                    <button
                      type="button"
                      disabled={savingCreds || busy}
                      onClick={() => void handleClearCredentials()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-red-50 hover:text-red-700 hover:border-red-200 disabled:opacity-50 transition-colors min-h-[38px]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Remover SSID
                    </button>
                  )}
                </div>

                <span className="text-[11px] text-slate-500">
                  Origem:{' '}
                  <strong className="text-slate-700">
                    {settings.affiliateCookieSource === 'env'
                      ? 'Variável de ambiente (.env)'
                      : settings.affiliateCookieSource === 'database'
                        ? 'Banco SQLite local'
                        : 'Não configurado'}
                  </strong>
                </span>
              </div>

              {credError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] font-medium text-red-800"
                >
                  {credError}
                </div>
              )}

              {credStatusMessage && (
                <div
                  role="status"
                  className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-medium text-emerald-800"
                >
                  {credStatusMessage}
                </div>
              )}
            </div>
          )}

          {affiliateMode === 'tracking_params' && (
            <div className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-slate-900">
                  Importar automaticamente de 1 link convertido no Link Builder
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Converta qualquer produto na aba <strong>Link Builder</strong> do Mercado Livre, abra esse link no navegador e cole aqui a URL longa da barra de endereços (contendo <code className="text-slate-700">matt_word</code> e <code className="text-slate-700">matt_tool</code>) ou o link <code className="text-slate-700">/sec/</code>:
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <label htmlFor="sample-import-url" className="sr-only">
                    Link de exemplo da sua conta de afiliado
                  </label>
                  <input
                    id="sample-import-url"
                    type="url"
                    value={sampleImportUrl}
                    onChange={(e) => setSampleImportUrl(e.target.value)}
                    placeholder="https://www.mercadolivre.com.br/...?matt_word=...&matt_tool=..."
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[38px]"
                  />
                  <button
                    type="button"
                    disabled={extracting}
                    onClick={() => void handleExtractFromSample()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-200 disabled:opacity-50 whitespace-nowrap shrink-0 min-h-[38px]"
                  >
                    <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {extracting ? 'Extraindo...' : 'Extrair Dados'}
                  </button>
                </div>

                {extractError && (
                  <p role="alert" className="text-[11px] font-medium text-red-700">
                    {extractError}
                  </p>
                )}

                {extractResult && (
                  <p
                    role="status"
                    className={`text-[11px] leading-relaxed ${
                      extractResult.found ? 'font-medium text-emerald-700' : 'text-amber-800'
                    }`}
                  >
                    {extractResult.found
                      ? `Credenciais extraídas com sucesso: matt_tool=${extractResult.mattTool} e matt_word=${extractResult.mattWord}. Clique em Salvar Configurações abaixo.`
                      : extractResult.hint}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="matt-tool-input" className="text-xs font-medium text-slate-700">
                    Parâmetro matt_tool
                  </label>
                  <input
                    id="matt-tool-input"
                    type="text"
                    value={mattTool}
                    onChange={(e) => {
                      setMattTool(e.target.value);
                      setIsDirty(true);
                    }}
                    placeholder="Ex.: 12345678"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="matt-word-input" className="text-xs font-medium text-slate-700">
                    Parâmetro matt_word (sua Etiqueta)
                  </label>
                  <input
                    id="matt-word-input"
                    type="text"
                    value={mattWord}
                    onChange={(e) => {
                      setMattWord(e.target.value);
                      setIsDirty(true);
                    }}
                    placeholder="Ex.: meu_canal_ofertas"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Tags de outros afiliados vindas no grupo de origem são removidas automaticamente antes de aplicar os seus parâmetros.
              </p>
            </div>
          )}

          {affiliateMode === 'webhook' && (
            <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <label htmlFor="webhook-url-input" className="text-xs font-medium text-slate-700">
                URL HTTPS do Webhook Conversor
              </label>
              <input
                id="webhook-url-input"
                type="url"
                value={webhookUrl}
                onChange={(e) => {
                  setWebhookUrl(e.target.value);
                  setIsDirty(true);
                }}
                placeholder="https://seu-servidor.exemplo/api/convert-ml"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
              />
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Token Bearer opcional é lido exclusivamente da variável de ambiente <code className="text-slate-700">ML_AFFILIATE_WEBHOOK_TOKEN</code> no servidor (estado atual:{' '}
                <strong>{settings.hasWebhookToken ? 'configurado' : 'não definido'}</strong>).
              </p>
            </div>
          )}

          {/* Intervalos e duplicatas */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="min-interval-input" className="text-xs font-medium text-slate-700">
                Intervalo mínimo entre envios (ms)
              </label>
              <input
                id="min-interval-input"
                type="number"
                min={500}
                max={300000}
                step={500}
                value={minIntervalMs}
                onChange={(e) => {
                  setMinIntervalMs(e.target.value);
                  setIsDirty(true);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
              />
              <p className="text-[11px] text-slate-500">
                500 a 2000 ms garante postagem praticamente instantânea ao receber a oferta.
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="dedup-hours-input" className="text-xs font-medium text-slate-700">
                Janela anti-duplicata (horas)
              </label>
              <input
                id="dedup-hours-input"
                type="number"
                min={1}
                max={720}
                value={duplicateWindowHours}
                onChange={(e) => {
                  setDuplicateWindowHours(e.target.value);
                  setIsDirty(true);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
              />
            </div>
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
            >
              {formError}
            </div>
          )}

          {saveMessage && (
            <div
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
            >
              {saveMessage}
            </div>
          )}

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              Salvar Configurações
            </button>
          </div>
        </form>
      </section>

      {/* Coluna Direita: Validador de Link ao Vivo */}
      <section
        aria-labelledby="link-tester-heading"
        className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-5"
      >
        <div className="border-b border-slate-200 pb-4 space-y-1">
          <h2 id="link-tester-heading" className="text-base font-semibold text-slate-900">
            Testar Conversão de Link
          </h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            Verifica resolução de redirecionamentos, identificação do produto MLB e validação final sem publicar nada no WhatsApp.
          </p>
        </div>

        <form onSubmit={handleTestConversion} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="test-ml-url" className="text-xs font-medium text-slate-700">
              URL do Mercado Livre para validação
            </label>
            <input
              id="test-ml-url"
              type="url"
              required
              value={testUrl}
              onChange={(e) => setTestUrl(e.target.value)}
              placeholder="https://www.mercadolivre.com.br/p/MLB..."
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
            />
          </div>

          <button
            type="submit"
            disabled={testing}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50 transition-colors min-h-[40px]"
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            {testing ? 'Validando link...' : 'Testar Conversão'}
          </button>
        </form>

        {testError && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
          >
            {testError}
          </div>
        )}

        {testResult && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs">
            <div className="flex items-center gap-2 font-semibold">
              {testResult.verified ? (
                <>
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span className="text-emerald-800">
                    Link validado e autorizado para publicação
                  </span>
                </>
              ) : (
                <>
                  <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" aria-hidden="true" />
                  <span className="text-amber-800">
                    Envio retido (conversão de link obrigatória)
                  </span>
                </>
              )}
            </div>

            {testResult.error && (
              <p className="text-red-700 leading-relaxed">{testResult.error}</p>
            )}

            <dl className="space-y-2 border-t border-slate-200 pt-3">
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Produto Identificado</dt>
                <dd className="text-slate-900 font-medium mt-0.5">
                  {testResult.product.itemId
                    ? `${testResult.product.itemId} · ${testResult.product.title ?? 'Sem título público'}`
                    : testResult.product.title ?? 'Não identificado'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-slate-500">URL Resolvida</dt>
                <dd className="font-mono text-[11px] text-slate-700 break-all mt-0.5">
                  {testResult.resolvedUrl ?? '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-slate-500">URL Afiliado Convertida</dt>
                <dd className="font-mono text-[11px] text-emerald-800 break-all mt-0.5">
                  {testResult.convertedUrl ?? 'Não convertida'}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </section>
    </div>
  );
}
