import { Search, Users, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { DiscoveredGroup, GroupSelection } from '../types.ts';

interface GroupsTableProps {
  groups: DiscoveredGroup[];
  selection: GroupSelection;
  busy: boolean;
  onSaveSelection: (next: GroupSelection) => void;
  onStartSandbox: () => void;
}

type GroupFilter = 'all' | 'writable' | 'restricted';

const MAX_SOURCE_GROUPS = 20;

export function GroupsTable({
  groups,
  selection,
  busy,
  onSaveSelection,
  onStartSandbox,
}: GroupsTableProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<GroupFilter>('all');
  const [validationError, setValidationError] = useState<string | null>(null);

  const selectedSourceJids = useMemo(() => {
    if (Array.isArray(selection.sourceGroupJids) && selection.sourceGroupJids.length > 0) {
      return selection.sourceGroupJids;
    }
    return selection.sourceGroupJid ? [selection.sourceGroupJid] : [];
  }, [selection.sourceGroupJids, selection.sourceGroupJid]);

  const filteredGroups = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return groups.filter((g) => {
      if (filter === 'writable' && !g.canBotPostHeuristic) return false;
      if (filter === 'restricted' && g.canBotPostHeuristic) return false;
      if (!normalizedQuery) return true;
      return (
        g.subject.toLowerCase().includes(normalizedQuery) ||
        g.jid.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [groups, query, filter]);

  const handleToggleSource = (jid: string) => {
    setValidationError(null);
    if (selection.targetGroupJid === jid) {
      setValidationError(
        'O grupo de destino não pode ser monitorado como origem ao mesmo tempo.',
      );
      return;
    }

    const exists = selectedSourceJids.includes(jid);
    if (!exists && selectedSourceJids.length >= MAX_SOURCE_GROUPS) {
      setValidationError(
        `Limite máximo de ${MAX_SOURCE_GROUPS} grupos de origem simultâneos atingido.`,
      );
      return;
    }

    const nextSources = exists
      ? selectedSourceJids.filter((item) => item !== jid)
      : [...selectedSourceJids, jid];

    onSaveSelection({
      sourceGroupJid: nextSources[0] ?? null,
      sourceGroupJids: nextSources,
      targetGroupJid: selection.targetGroupJid,
    });
  };

  const handleAssignTarget = (jid: string) => {
    setValidationError(null);
    if (selectedSourceJids.includes(jid)) {
      setValidationError(
        'Este grupo está ativo na lista de origens. Desmarque-o das origens antes de defini-lo como destino.',
      );
      return;
    }
    onSaveSelection({
      sourceGroupJid: selectedSourceJids[0] ?? null,
      sourceGroupJids: selectedSourceJids,
      targetGroupJid: selection.targetGroupJid === jid ? null : jid,
    });
  };

  const groupMap = useMemo(
    () => new Map(groups.map((g) => [g.jid, g])),
    [groups],
  );
  const targetGroup = selection.targetGroupJid
    ? groupMap.get(selection.targetGroupJid)
    : undefined;

  return (
    <section
      aria-labelledby="groups-heading"
      className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="space-y-1">
          <h2 id="groups-heading" className="text-base font-semibold text-slate-900">
            Grupos Identificados e Espelhamento Multi-Origem
          </h2>
          <p className="text-xs text-slate-500">
            Marque quantos grupos de origem quiser monitorar simultaneamente (até {MAX_SOURCE_GROUPS}) e escolha 1 grupo de destino para publicar suas ofertas convertidas.
          </p>
        </div>

        {(selectedSourceJids.length > 0 || selection.targetGroupJid) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setValidationError(null);
              onSaveSelection({
                sourceGroupJid: null,
                sourceGroupJids: [],
                targetGroupJid: null,
              });
            }}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline underline-offset-4 whitespace-nowrap shrink-0 min-h-[36px] px-2"
          >
            Limpar seleção
          </button>
        )}
      </div>

      {/* Resumo da seleção atual */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-y border-slate-200 bg-slate-50/70 -mx-6 px-6 py-4">
        <div className="space-y-2 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-500">
              Grupos de Origem (Monitorados)
            </span>
            <span className="text-[11px] font-semibold text-slate-700 font-mono tabular-nums">
              {selectedSourceJids.length} selecionado(s)
            </span>
          </div>

          {selectedSourceJids.length === 0 ? (
            <p className="text-sm font-semibold text-slate-900">Nenhum selecionado</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {selectedSourceJids.map((jid) => {
                const label = groupMap.get(jid)?.subject ?? jid;
                return (
                  <span
                    key={jid}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 max-w-full"
                  >
                    <span className="truncate max-w-[180px]">{label}</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleToggleSource(jid)}
                      aria-label={`Remover ${label} das origens`}
                      className="text-slate-400 hover:text-slate-800 shrink-0"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>

        <div className="space-y-1 min-w-0">
          <span className="text-xs font-medium text-slate-500">
            Grupo de Destino (Publicação)
          </span>
          <p className="text-sm font-semibold text-slate-900 truncate">
            {targetGroup
              ? targetGroup.subject
              : selection.targetGroupJid ?? 'Não selecionado'}
          </p>
          {selection.targetGroupJid && (
            <p className="text-[11px] font-mono text-slate-500 truncate">
              {selection.targetGroupJid}
            </p>
          )}
        </div>
      </div>

      {validationError && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900"
        >
          {validationError}
        </div>
      )}

      {/* Barra de busca e filtros */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <label htmlFor="group-search" className="sr-only">
            Buscar grupo por nome ou JID
          </label>
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            id="group-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filtrar por nome ou JID..."
            className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 min-h-[40px]"
          />
        </div>

        <div
          role="group"
          aria-label="Filtrar permissões de grupos"
          className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 self-start"
        >
          {(
            [
              { id: 'all', label: 'Todos' },
              { id: 'writable', label: 'Envio liberado' },
              { id: 'restricted', label: 'Somente admins' },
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
      </div>

      {/* Tabela de grupos */}
      {groups.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 py-12 px-4 text-center">
          <Users className="h-8 w-8 text-slate-400" aria-hidden="true" />
          <div className="space-y-1 max-w-md">
            <p className="text-sm font-semibold text-slate-900">
              Nenhum grupo identificado ainda
            </p>
            <p className="text-xs text-slate-500 leading-relaxed">
              Conecte seu WhatsApp via QR Code para sincronizar automaticamente os grupos participantes ou ative a simulação local para testar o fluxo agora.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onStartSandbox}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-100 disabled:opacity-50 transition-colors min-h-[40px]"
          >
            Carregar Grupos de Teste
          </button>
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50 py-8 text-center text-xs text-slate-500">
          Nenhum grupo corresponde ao filtro aplicado.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="px-3.5 py-3 font-semibold">
                  Grupo e JID
                </th>
                <th scope="col" className="px-3 py-3 font-semibold text-right whitespace-nowrap">
                  Membros
                </th>
                <th scope="col" className="px-3 py-3 font-semibold whitespace-nowrap">
                  Permissão
                </th>
                <th scope="col" className="px-3.5 py-3 font-semibold text-right whitespace-nowrap">
                  Atribuição
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {filteredGroups.map((group) => {
                const isSource = selectedSourceJids.includes(group.jid);
                const isTarget = selection.targetGroupJid === group.jid;
                return (
                  <tr
                    key={group.jid}
                    className={`transition-colors hover:bg-slate-50/80 ${
                      isSource || isTarget ? 'bg-emerald-50/30' : ''
                    }`}
                  >
                    <td className="px-3.5 py-3 align-middle max-w-[230px]">
                      <div className="font-semibold text-slate-900 truncate">
                        {group.subject}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                        {group.jid}
                      </div>
                    </td>
                    <td className="px-3 py-3 align-middle text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {group.participantCount}
                    </td>
                    <td className="px-3 py-3 align-middle whitespace-nowrap">
                      {group.canBotPostHeuristic ? (
                        <span className="text-emerald-700 font-medium">
                          {group.isAnnounce ? 'Admin · Envio OK' : 'Aberto'}
                        </span>
                      ) : (
                        <span className="text-amber-700 font-medium">
                          Somente admins
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-3 align-middle text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          aria-pressed={isSource}
                          aria-label={
                            isSource
                              ? `Remover ${group.subject} dos grupos de origem`
                              : `Adicionar ${group.subject} aos grupos de origem`
                          }
                          onClick={() => handleToggleSource(group.jid)}
                          className={`rounded-md px-2.5 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                            isSource
                              ? 'border-slate-900 bg-slate-900 text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {isSource ? 'Origem ativa' : '+ Origem'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          aria-pressed={isTarget}
                          aria-label={`Definir ${group.subject} como grupo de destino`}
                          onClick={() => handleAssignTarget(group.jid)}
                          className={`rounded-md px-2.5 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                            isTarget
                              ? 'border-emerald-700 bg-emerald-600 text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {isTarget ? 'Destino ativo' : 'Destino'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
