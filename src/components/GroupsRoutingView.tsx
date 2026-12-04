import type { BotOperationMode, DiscoveredGroup, GroupSelection } from '../types.ts';
import { GroupsTable } from './GroupsTable.tsx';

interface GroupsRoutingViewProps {
  operationMode: BotOperationMode;
  groups: DiscoveredGroup[];
  selection: GroupSelection;
  busy: boolean;
  onChangeOperationMode: (mode: BotOperationMode) => Promise<boolean>;
  onSaveSelection: (next: GroupSelection) => void;
  onStartSandbox: () => void;
}

const MODE_OPTIONS: Array<{
  id: BotOperationMode;
  title: string;
  description: string;
}> = [
  {
    id: 'mirror',
    title: 'Espelhar Grupos',
    description:
      'Monitora os grupos de origem selecionados e publica as ofertas convertidas no grupo de destino.',
  },
  {
    id: 'own_posts',
    title: 'Somente Meus Posts',
    description:
      'Ignora mensagens de outros grupos e publica apenas postagens próprias e produtos puxados do Mercado Livre.',
  },
  {
    id: 'both',
    title: 'Ambos (Espelhar + Meus Posts)',
    description:
      'Espelha ofertas dos grupos de origem e também dispara seus próprios posts agendados no mesmo destino.',
  },
];

export function GroupsRoutingView({
  operationMode,
  groups,
  selection,
  busy,
  onChangeOperationMode,
  onSaveSelection,
  onStartSandbox,
}: GroupsRoutingViewProps) {
  return (
    <div className="flex flex-col gap-6">
      <section
        aria-labelledby="op-mode-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-4"
      >
        <div className="border-b border-slate-200 pb-3.5 space-y-1">
          <h1
            id="op-mode-heading"
            className="font-display text-base font-semibold text-slate-900"
          >
            Modo de Operação e Roteamento
          </h1>
          <p className="text-xs text-slate-500">
            Defina se o bot trabalha espelhando múltiplos grupos, disparando apenas suas postagens próprias ou combinando os dois modos.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {MODE_OPTIONS.map((opt) => {
            const active = operationMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={busy}
                aria-pressed={active}
                data-testid={`operation-mode-${opt.id}`}
                onClick={() => void onChangeOperationMode(opt.id)}
                className={`text-left rounded-lg border p-4 flex flex-col gap-1.5 transition-colors ${
                  active
                    ? 'border-emerald-600 bg-emerald-50/60 ring-1 ring-emerald-600'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">
                    {opt.title}
                  </span>
                  {active && (
                    <span className="text-[11px] font-semibold text-emerald-700">
                      Ativo
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {opt.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      <GroupsTable
        groups={groups}
        selection={selection}
        busy={busy}
        onSaveSelection={onSaveSelection}
        onStartSandbox={onStartSandbox}
      />
    </div>
  );
}
