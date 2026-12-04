import {
  Activity,
  CheckSquare,
  Cloud,
  KeyRound,
  Layers,
  Power,
  Puzzle,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import { useEffect } from 'react';
import type { ActiveTab, ConnectionState } from '../types.ts';

interface DashboardSidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  connectionState: ConnectionState;
  botDesiredActive: boolean;
  botRunning: boolean;
  busy: boolean;
  onActivateBot: () => void;
  onPauseBot: () => void;
  counts: {
    setupCompleted: number;
    setupTotal: number;
    groups: number;
    ownPosts: number;
    inbox: number;
    published: number;
  };
  cloudUserEmail: string | null;
}

interface NavGroup {
  label: string;
  items: Array<{
    id: ActiveTab;
    label: string;
    icon: typeof CheckSquare;
    counter?: string;
  }>;
}

export function DashboardSidebar({
  activeTab,
  onSelectTab,
  mobileOpen,
  onCloseMobile,
  connectionState,
  botDesiredActive,
  botRunning,
  busy,
  onActivateBot,
  onPauseBot,
  counts,
  cloudUserEmail,
}: DashboardSidebarProps) {
  useEffect(() => {
    if (!mobileOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [mobileOpen, onCloseMobile]);

  const navGroups: NavGroup[] = [
    {
      label: 'Início e Guia',
      items: [
        {
          id: 'overview',
          label: 'Passo a Passo',
          icon: CheckSquare,
          counter: `${counts.setupCompleted}/${counts.setupTotal}`,
        },
      ],
    },
    {
      label: 'Especialidades',
      items: [
        {
          id: 'whatsapp',
          label: 'WhatsApp e Conexão',
          icon: Smartphone,
        },
        {
          id: 'groups',
          label: 'Grupos e Roteamento',
          icon: Users,
          counter: counts.groups > 0 ? String(counts.groups) : undefined,
        },
        {
          id: 'affiliate',
          label: 'Afiliado ML',
          icon: KeyRound,
        },
        {
          id: 'posts',
          label: 'Meus Posts e Catálogo',
          icon: Layers,
          counter: counts.ownPosts > 0 ? String(counts.ownPosts) : undefined,
        },
        {
          id: 'extension',
          label: 'Extensão Chrome',
          icon: Puzzle,
          counter: counts.inbox > 0 ? String(counts.inbox) : undefined,
        },
        {
          id: 'pipeline',
          label: 'Monitor e Pipeline',
          icon: Activity,
          counter: counts.published > 0 ? String(counts.published) : undefined,
        },
      ],
    },
    {
      label: 'Infraestrutura',
      items: [
        {
          id: 'cloud',
          label: 'Nuvem e Servidor 24h',
          icon: Cloud,
        },
      ],
    },
  ];

  const isActive =
    botDesiredActive ||
    connectionState === 'connected' ||
    connectionState === 'qr_ready';

  const statusText = botRunning
    ? 'WhatsApp constante'
    : connectionState === 'connected'
      ? 'Sessão conectada'
      : botDesiredActive
        ? connectionState === 'reconnecting'
          ? 'Reconectando...'
          : 'Conectando...'
        : 'Bot desconectado';

  const dotClass =
    botRunning || connectionState === 'connected'
      ? 'bg-emerald-600'
      : botDesiredActive
        ? 'bg-amber-500 animate-pulse'
        : 'bg-slate-400';

  const handleChoose = (tab: ActiveTab) => {
    onSelectTab(tab);
    onCloseMobile();
  };

  const renderSidebarContent = (isMobileDrawer: boolean) => (
    <div className="flex h-full flex-col bg-white">
      <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
        <button
          type="button"
          onClick={() => handleChoose('overview')}
          className="flex items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-emerald-600 text-white text-xs font-bold font-display">
            W
          </span>
          <span className="font-display text-[15px] font-semibold tracking-tight text-slate-900 whitespace-nowrap">
            WhatsApp Mirror
          </span>
        </button>

        {isMobileDrawer && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Fechar menu lateral"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <nav
        aria-label="Áreas especializadas do painel"
        className="flex-1 overflow-y-auto px-3 py-4 space-y-6"
      >
        {navGroups.map((group) => (
          <div key={group.label} className="space-y-1">
            <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`sidebar-nav-${item.id}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => handleChoose(item.id)}
                    className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-[13px] transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-emerald-50 text-emerald-950 font-semibold'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 font-medium'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          active ? 'text-emerald-700' : 'text-slate-400'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.counter && (
                      <span
                        className={`font-mono text-[11px] tabular-nums shrink-0 ${
                          active ? 'text-emerald-700' : 'text-slate-400'
                        }`}
                      >
                        {item.counter}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-slate-200 p-4 space-y-3 bg-slate-50/70">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-800">
            <span className={`h-2 w-2 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
            <span className="truncate">{statusText}</span>
          </div>
          <p className="text-[11px] text-slate-500 truncate pl-4">
            {cloudUserEmail ? `Nuvem: ${cloudUserEmail}` : 'Nuvem Google desconectada'}
          </p>
        </div>

        {isActive ? (
          <button
            type="button"
            disabled={busy}
            onClick={onPauseBot}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 transition-colors min-h-[38px]"
          >
            <Power className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
            Desconectar Bot
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={onActivateBot}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors min-h-[38px]"
          >
            <Power className="h-3.5 w-3.5" aria-hidden="true" />
            Conectar Bot 24h
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:flex lg:w-[256px] lg:shrink-0 lg:flex-col lg:fixed lg:inset-y-0 lg:left-0 border-r border-slate-200 bg-white z-30">
        {renderSidebarContent(false)}
      </aside>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Navegação do painel"
        >
          <button
            type="button"
            aria-label="Fechar fundo do menu"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-slate-900/35 backdrop-blur-[1px]"
          />
          <aside className="relative w-[272px] max-w-[85vw] h-full border-r border-slate-200 bg-white z-10 shadow-xl">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}
    </>
  );
}
