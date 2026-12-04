import { Menu } from 'lucide-react';
import type { ActiveTab, ConnectionState } from '../types.ts';

interface HeaderBarProps {
  activeTab: ActiveTab;
  onOpenMobileMenu: () => void;
  connectionState: ConnectionState;
  botDesiredActive: boolean;
  botRunning: boolean;
  busy: boolean;
  onActivateBot: () => void;
  onPauseBot: () => void;
}

const TAB_TITLES: Record<ActiveTab, { section: string; title: string }> = {
  overview: { section: 'Início', title: 'Visão Geral e Passo a Passo' },
  whatsapp: { section: 'Especialidades', title: 'WhatsApp e Conexão' },
  groups: { section: 'Especialidades', title: 'Grupos e Roteamento' },
  affiliate: { section: 'Especialidades', title: 'Afiliado Mercado Livre' },
  posts: { section: 'Especialidades', title: 'Meus Posts e Catálogo' },
  extension: { section: 'Especialidades', title: 'Extensão Chrome' },
  pipeline: { section: 'Especialidades', title: 'Monitor e Pipeline' },
  cloud: { section: 'Infraestrutura', title: 'Nuvem Google e Servidor 24h' },
};

export function HeaderBar({
  activeTab,
  onOpenMobileMenu,
  connectionState,
  botDesiredActive,
  botRunning,
  busy,
  onActivateBot,
  onPauseBot,
}: HeaderBarProps) {
  const isActive =
    botDesiredActive ||
    connectionState === 'connected' ||
    connectionState === 'qr_ready';

  const currentMeta = TAB_TITLES[activeTab];

  const statusLabel = botRunning
    ? 'Conectado · Constante'
    : connectionState === 'connected'
      ? 'Conectado'
      : botDesiredActive
        ? connectionState === 'reconnecting'
          ? 'Reconectando...'
          : 'Conectando...'
        : 'Desconectado';

  const statusTone =
    botRunning || connectionState === 'connected'
      ? 'text-emerald-700'
      : botDesiredActive
        ? 'text-amber-700'
        : 'text-slate-500';

  const dotClass =
    botRunning || connectionState === 'connected'
      ? 'bg-emerald-600'
      : botDesiredActive
        ? 'bg-amber-500 animate-pulse'
        : 'bg-slate-400';

  return (
    <header className="sticky top-0 z-20 h-16 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
      <div className="mx-auto flex h-full max-w-[1320px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            data-testid="mobile-menu-trigger"
            aria-label="Abrir navegação lateral"
            className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 shrink-0"
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
          </button>

          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="hidden sm:inline text-slate-400 font-medium whitespace-nowrap">
              {currentMeta.section}
            </span>
            <span className="hidden sm:inline text-slate-300" aria-hidden="true">
              /
            </span>
            <span className="font-display font-semibold text-slate-900 truncate">
              {currentMeta.title}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <div className={`hidden sm:flex items-center gap-2 text-xs font-medium whitespace-nowrap ${statusTone}`}>
            <span className={`h-2 w-2 rounded-full ${dotClass}`} aria-hidden="true" />
            <span>{statusLabel}</span>
          </div>

          {isActive ? (
            <button
              type="button"
              disabled={busy}
              onClick={onPauseBot}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
            >
              Desconectar
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onActivateBot}
              className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
            >
              Conectar Bot
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
