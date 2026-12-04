import {
  CalendarClock,
  ExternalLink,
  ImageIcon,
  Layers,
  Pause,
  Play,
  Puzzle,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  CatalogInboxItemRecord,
  CustomPostRecord,
  CustomPostScheduleType,
  OwnPostPreviewResult,
} from '../types.ts';
import { CatalogPullerPanel } from './CatalogPullerPanel.tsx';

interface OwnPostsViewProps {
  initialWorkspace?: 'single' | 'catalog';
  targetGroupSubject: string | null;
  targetGroupJid: string | null;
  posts: CustomPostRecord[];
  catalogInbox: CatalogInboxItemRecord[];
  busy: boolean;
  onOpenChromeExtensionTab: () => void;
  onCreatedOrUpdated: () => Promise<void>;
  onDispatchPost: (postId: number) => Promise<void>;
  onTogglePausePost: (postId: number, paused: boolean) => Promise<void>;
  onDeletePost: (postId: number, clientId: string) => Promise<void>;
}

type OwnPostsWorkspace = 'single' | 'catalog';

const SCHEDULE_LABELS: Record<CustomPostScheduleType, string> = {
  now: 'Envio imediato',
  once: 'Agendado',
  recurring_hours: 'Recorrente',
  daily: 'Diário (24h)',
};

const STATUS_LABELS: Record<
  CustomPostRecord['status'],
  { label: string; tone: string }
> = {
  published: {
    label: 'Publicado',
    tone: 'text-emerald-700',
  },
  scheduled: {
    label: 'Agendado',
    tone: 'text-sky-700',
  },
  paused: {
    label: 'Pausado',
    tone: 'text-slate-500',
  },
  failed: {
    label: 'Falhou',
    tone: 'text-red-700',
  },
};

function formatDateTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function OwnPostsView({
  initialWorkspace = 'single',
  targetGroupSubject,
  targetGroupJid,
  posts,
  catalogInbox,
  busy,
  onOpenChromeExtensionTab,
  onCreatedOrUpdated,
  onDispatchPost,
  onTogglePausePost,
  onDeletePost,
}: OwnPostsViewProps) {
  const [workspace, setWorkspace] = useState<OwnPostsWorkspace>(initialWorkspace);

  useEffect(() => {
    setWorkspace(initialWorkspace);
  }, [initialWorkspace]);

  const [productUrl, setProductUrl] = useState('');
  const [title, setTitle] = useState('');
  const [rawText, setRawText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [scheduleType, setScheduleType] = useState<CustomPostScheduleType>('now');
  const [intervalHours, setIntervalHours] = useState(4);
  const [scheduledAt, setScheduledAt] = useState('');

  const [previewLoading, setPreviewLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [preview, setPreview] = useState<OwnPostPreviewResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const handleFetchPreview = async () => {
    setFormError(null);
    setFormSuccess(null);
    const trimmed = productUrl.trim();
    if (!trimmed) {
      setFormError('Cole a URL do produto no Mercado Livre antes de puxar os dados.');
      return;
    }

    setPreviewLoading(true);
    try {
      const res = await fetch('/api/whatsapp/own-posts/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = (await res.json()) as {
        preview?: OwnPostPreviewResult;
        error?: string;
      };
      if (!res.ok || !data.preview) {
        setFormError(data.error ?? 'Não foi possível carregar os dados do link.');
        return;
      }

      setPreview(data.preview);
      if (data.preview.title && !title.trim()) {
        setTitle(data.preview.title);
      }
      setRawText(data.preview.suggestedText);
      if (!data.preview.verified && data.preview.error) {
        setFormError(data.preview.error);
      }
    } catch {
      setFormError('Falha de conexão ao buscar detalhes do Mercado Livre.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCreatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (!productUrl.trim()) {
      setFormError('Informe o link do produto no Mercado Livre.');
      return;
    }
    if (!rawText.trim()) {
      setFormError(
        'Escreva o texto da postagem ou clique em "Puxar Produto e Converter Link".',
      );
      return;
    }
    if (scheduleType === 'now' && !targetGroupJid) {
      setFormError(
        'Selecione o Grupo de Destino em Grupos e Roteamento antes de publicar.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const isoSchedule =
        scheduledAt &&
        (scheduleType === 'once' ||
          scheduleType === 'daily' ||
          scheduleType === 'recurring_hours')
          ? new Date(scheduledAt).toISOString()
          : null;

      const res = await fetch('/api/whatsapp/own-posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || null,
          rawText: rawText.trim(),
          productUrl: productUrl.trim(),
          imageUrl: imageUrl.trim() || null,
          scheduleType,
          intervalHours: scheduleType === 'recurring_hours' ? intervalHours : null,
          scheduledAt: isoSchedule,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setFormError(data.error ?? 'Não foi possível salvar a postagem própria.');
        return;
      }

      setFormSuccess(
        scheduleType === 'now'
          ? 'Postagem própria convertida e enviada com sucesso ao grupo de destino.'
          : 'Postagem própria salva, convertida e agendada com sucesso.',
      );
      setProductUrl('');
      setTitle('');
      setRawText('');
      setImageUrl('');
      setPreview(null);
      setScheduledAt('');
      await onCreatedOrUpdated();
    } catch {
      setFormError('Falha ao comunicar com o servidor para salvar o post.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Barra de ferramentas especializada de Meus Posts e Catálogo */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div
          role="tablist"
          aria-label="Modo de criação de posts"
          className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 self-start"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspace === 'single'}
            data-testid="workspace-tab-single"
            onClick={() => setWorkspace('single')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              workspace === 'single'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            Post Único
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={workspace === 'catalog'}
            data-testid="workspace-tab-catalog"
            onClick={() => setWorkspace('catalog')}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              workspace === 'catalog'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            Puxar Vários Produtos ML
            {catalogInbox.length > 0 && (
              <span className="font-mono text-[11px] text-emerald-700 tabular-nums">
                ({catalogInbox.length})
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          data-testid="open-extension-from-posts"
          onClick={onOpenChromeExtensionTab}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
        >
          <Puzzle className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
          Capturar com Extensão Chrome
        </button>
      </div>

      {workspace === 'catalog' && (
        <CatalogPullerPanel
          inbox={catalogInbox}
          targetGroupJid={targetGroupJid}
          busy={busy}
          onRefreshSnapshot={onCreatedOrUpdated}
          onOpenChromeExtensionTab={onOpenChromeExtensionTab}
        />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {workspace === 'single' && (
          <section
            aria-labelledby="own-post-composer-heading"
            className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-4"
          >
            <div className="border-b border-slate-200 pb-4 space-y-1">
              <h1
                id="own-post-composer-heading"
                className="font-display text-base font-semibold text-slate-900"
              >
                Criar Postagem Própria (Mercado Livre)
              </h1>
              <p className="text-xs text-slate-500">
                Destino atual:{' '}
                <strong className="text-slate-800">
                  {targetGroupSubject ?? targetGroupJid ?? 'Nenhum grupo selecionado'}
                </strong>
                . Todo post converte o link para seu afiliado e anexa automaticamente a imagem do produto.
              </p>
            </div>

            {!targetGroupJid && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                Defina um <strong>Grupo de Destino</strong> na seção Grupos e Roteamento antes de publicar seus posts.
              </div>
            )}

            {formError && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
              >
                {formError}
              </div>
            )}

            {formSuccess && (
              <div
                role="status"
                className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
              >
                {formSuccess}
              </div>
            )}

            <form onSubmit={(e) => void handleCreatePost(e)} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="own-post-url"
                  className="text-xs font-semibold text-slate-700"
                >
                  Link do Produto (Mercado Livre)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="own-post-url"
                    type="url"
                    required
                    value={productUrl}
                    onChange={(e) => setProductUrl(e.target.value)}
                    placeholder="https://www.mercadolivre.com.br/..."
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                  />
                  <button
                    type="button"
                    disabled={previewLoading || submitting}
                    onClick={() => void handleFetchPreview()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 transition-colors whitespace-nowrap min-h-[40px]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                    {previewLoading ? 'Carregando...' : 'Puxar Produto e Converter Link'}
                  </button>
                </div>
              </div>

              {preview && (
                <div className="border-y border-slate-200 bg-slate-50/70 -mx-6 px-6 py-3 flex items-start gap-3">
                  {preview.imagePreviewDataUrl ? (
                    <img
                      src={preview.imagePreviewDataUrl}
                      alt={preview.title ?? 'Prévia do produto'}
                      className="h-16 w-16 rounded-md border border-slate-200 object-cover bg-white shrink-0"
                    />
                  ) : (
                    <div className="h-16 w-16 rounded-md border border-slate-200 bg-white flex items-center justify-center shrink-0">
                      <ImageIcon className="h-5 w-5 text-slate-400" aria-hidden="true" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-1 text-xs">
                    <p className="font-semibold text-slate-900 line-clamp-2">
                      {preview.title ?? 'Produto Mercado Livre'}
                    </p>
                    {preview.convertedUrl ? (
                      <p className="font-mono text-[11px] text-emerald-700 truncate">
                        Link afiliado: {preview.convertedUrl}
                      </p>
                    ) : (
                      <p className="text-[11px] text-amber-800">
                        Link ainda não convertido — configure seu SSID ou matt_tool na seção Afiliado ML.
                      </p>
                    )}
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="own-post-title"
                  className="text-xs font-semibold text-slate-700"
                >
                  Título Interno / Identificação (opcional)
                </label>
                <input
                  id="own-post-title"
                  type="text"
                  maxLength={200}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ex.: Oferta Relâmpago Fone JBL"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="own-post-text"
                  className="text-xs font-semibold text-slate-700"
                >
                  Texto da Mensagem no WhatsApp
                </label>
                <textarea
                  id="own-post-text"
                  required
                  rows={6}
                  maxLength={4000}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  placeholder="Escreva sua chamada promocional. O link original será trocado automaticamente pelo seu link de afiliado convertido."
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 leading-relaxed"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="own-post-image-url"
                  className="text-xs font-semibold text-slate-700"
                >
                  Imagem personalizada HTTPS (opcional — padrão: imagem oficial do Mercado Livre)
                </label>
                <input
                  id="own-post-image-url"
                  type="url"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://..."
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="own-post-schedule-type"
                    className="text-xs font-semibold text-slate-700"
                  >
                    Quando publicar
                  </label>
                  <select
                    id="own-post-schedule-type"
                    value={scheduleType}
                    onChange={(e) =>
                      setScheduleType(e.target.value as CustomPostScheduleType)
                    }
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                  >
                    <option value="now">Publicar Agora</option>
                    <option value="once">Agendar Data e Hora</option>
                    <option value="recurring_hours">Repetir a cada X horas</option>
                    <option value="daily">Repetir Todo Dia (24h)</option>
                  </select>
                </div>

                {scheduleType === 'recurring_hours' && (
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="own-post-interval-hours"
                      className="text-xs font-semibold text-slate-700"
                    >
                      Intervalo (horas)
                    </label>
                    <input
                      id="own-post-interval-hours"
                      type="number"
                      min={1}
                      max={720}
                      value={intervalHours}
                      onChange={(e) =>
                        setIntervalHours(
                          Math.max(1, Math.min(720, Number(e.target.value) || 1)),
                        )
                      }
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                    />
                  </div>
                )}

                {(scheduleType === 'once' ||
                  scheduleType === 'daily' ||
                  scheduleType === 'recurring_hours') && (
                  <div className="flex flex-col gap-1.5 sm:col-span-2">
                    <label
                      htmlFor="own-post-datetime"
                      className="text-xs font-semibold text-slate-700"
                    >
                      {scheduleType === 'once'
                        ? 'Data e Hora da Publicação'
                        : 'Primeiro Envio (opcional — vazio inicia após o intervalo)'}
                    </label>
                    <input
                      id="own-post-datetime"
                      type="datetime-local"
                      value={scheduledAt}
                      onChange={(e) => setScheduledAt(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
                    />
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={submitting || busy}
                data-testid="submit-own-post"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors min-h-[42px]"
              >
                {scheduleType === 'now' ? (
                  <>
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    {submitting ? 'Convertendo e enviando...' : 'Publicar no Grupo Agora'}
                  </>
                ) : (
                  <>
                    <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                    {submitting ? 'Salvando...' : 'Salvar e Agendar Postagem'}
                  </>
                )}
              </button>
            </form>
          </section>
        )}

        {/* Fila e Histórico de Meus Posts */}
        <section
          aria-labelledby="own-posts-list-heading"
          className={`${workspace === 'single' ? 'lg:col-span-6' : 'lg:col-span-12'} rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col`}
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
            <div className="space-y-0.5">
              <h2
                id="own-posts-list-heading"
                className="font-display text-base font-semibold text-slate-900"
              >
                Fila e Histórico de Meus Posts
              </h2>
              <p className="text-xs text-slate-500">
                Sincronizados no Firestore para continuar rodando 24h mesmo após reinícios.
              </p>
            </div>
            <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
              {posts.length} item(ns)
            </span>
          </div>

          {posts.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Nenhuma postagem própria criada ainda. Crie um post no compositor, puxe vários produtos ou envie pela Extensão Chrome para iniciar sua fila.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 max-h-[680px] overflow-y-auto">
              {posts.map((post) => {
                const statusMeta = STATUS_LABELS[post.status];
                const nextLabel = formatDateTime(post.nextRunAt);
                const lastLabel = formatDateTime(post.lastPublishedAt);

                return (
                  <article
                    key={post.id}
                    data-testid={`own-post-item-${post.id}`}
                    className="px-6 py-4 flex flex-col gap-2 hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <h3 className="text-sm font-semibold text-slate-900 truncate">
                          {post.title}
                        </h3>
                        <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                          {SCHEDULE_LABELS[post.scheduleType]}
                          {post.scheduleType === 'recurring_hours' && post.intervalHours
                            ? ` (${post.intervalHours}h)`
                            : ''}
                          {nextLabel && post.status === 'scheduled'
                            ? ` · Próximo: ${nextLabel}`
                            : ''}
                          {lastLabel ? ` · Enviado: ${lastLabel}` : ''}
                        </p>
                      </div>

                      <span
                        className={`text-xs font-semibold whitespace-nowrap shrink-0 ${statusMeta.tone}`}
                      >
                        {statusMeta.label}
                      </span>
                    </div>

                    <p className="text-xs text-slate-700 whitespace-pre-line line-clamp-3 leading-relaxed">
                      {post.rawText}
                    </p>

                    {post.convertedUrl && (
                      <a
                        href={post.convertedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-700 hover:underline truncate max-w-full"
                      >
                        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{post.convertedUrl}</span>
                      </a>
                    )}

                    {post.lastError && (
                      <p className="text-[11px] font-medium text-red-700">
                        {post.lastError}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy || !targetGroupJid}
                        onClick={() => void onDispatchPost(post.id)}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-45 transition-colors"
                      >
                        <Send className="h-3 w-3" aria-hidden="true" />
                        Publicar Agora
                      </button>

                      {(post.scheduleType === 'recurring_hours' ||
                        post.scheduleType === 'daily' ||
                        post.scheduleType === 'once') &&
                        post.status !== 'published' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void onTogglePausePost(post.id, post.status !== 'paused')
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-45 transition-colors"
                          >
                            {post.status === 'paused' ? (
                              <>
                                <Play className="h-3 w-3" aria-hidden="true" />
                                Retomar
                              </>
                            ) : (
                              <>
                                <Pause className="h-3 w-3" aria-hidden="true" />
                                Pausar
                              </>
                            )}
                          </button>
                        )}

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onDeletePost(post.id, post.clientId)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-red-700 hover:bg-red-50 disabled:opacity-45 transition-colors ml-auto"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        Excluir
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
