import type { ActiveTab, GroupSelection, WhatsAppSnapshot } from '../types.ts';

export type SetupStepStatus = 'done' | 'current' | 'pending' | 'optional';

export interface BotSetupStep {
  id: 'cloud' | 'whatsapp' | 'affiliate' | 'groups' | 'activate';
  number: string;
  title: string;
  summary: string;
  detail: string;
  actionLabel: string;
  targetTab: ActiveTab;
  status: SetupStepStatus;
  completed: boolean;
  optional?: boolean;
}

export interface BotSetupGuide {
  steps: BotSetupStep[];
  completedRequiredCount: number;
  totalRequiredCount: number;
  progressPercent: number;
  readyToRun: boolean;
  nextStep: BotSetupStep | null;
}

export interface BotSetupContext {
  cloudUserEmail: string | null;
  hasWhatsAppBackup: boolean;
}

export function resolveSourceGroupJids(selection: GroupSelection | undefined): string[] {
  if (!selection) return [];
  if (Array.isArray(selection.sourceGroupJids) && selection.sourceGroupJids.length > 0) {
    return selection.sourceGroupJids;
  }
  return selection.sourceGroupJid ? [selection.sourceGroupJid] : [];
}

export function isAffiliateConfigured(snapshot: WhatsAppSnapshot): boolean {
  const s = snapshot.mirrorSettings;
  if (s.affiliateMode === 'linkbuilder') {
    return Boolean(s.affiliateTag && s.hasLinkBuilderCookie);
  }
  if (s.affiliateMode === 'tracking_params') {
    return Boolean(s.mattTool && s.mattWord);
  }
  if (s.affiliateMode === 'webhook') {
    return Boolean(s.webhookUrl);
  }
  return false;
}

export function isRoutingConfigured(snapshot: WhatsAppSnapshot): boolean {
  const target = Boolean(snapshot.selection.targetGroupJid);
  if (!target) return false;
  if (snapshot.mirrorSettings.operationMode === 'own_posts') {
    return true;
  }
  return resolveSourceGroupJids(snapshot.selection).length > 0;
}

export function computeBotSetupGuide(
  snapshot: WhatsAppSnapshot,
  context: BotSetupContext,
): BotSetupGuide {
  const cloudDone = Boolean(context.cloudUserEmail);
  const whatsappDone =
    snapshot.state === 'connected' || snapshot.hasPersistedAuth;
  const affiliateDone = isAffiliateConfigured(snapshot);
  const routingDone = isRoutingConfigured(snapshot);
  const runningDone =
    snapshot.botRunning ||
    (snapshot.botDesiredActive && snapshot.state === 'connected') ||
    snapshot.mirrorStats.publishedCount > 0;

  const sourceCount = resolveSourceGroupJids(snapshot.selection).length;
  const targetName =
    snapshot.groups.find((g) => g.jid === snapshot.selection.targetGroupJid)?.subject ??
    snapshot.selection.targetGroupJid;

  const rawSteps: Array<Omit<BotSetupStep, 'status'>> = [
    {
      id: 'cloud',
      number: '01',
      title: 'Conectar Nuvem Google',
      summary:
        'Salve seu QR Code criptografado, IDs de afiliado e grupos no Firebase para nunca perder dados ao reiniciar.',
      detail: cloudDone
        ? `Sincronizado em ${context.cloudUserEmail}${context.hasWhatsAppBackup ? ' · Cofre WhatsApp salvo' : ''}.`
        : 'Entre com sua conta Google na aba Nuvem e Servidor 24h antes ou logo após parear.',
      actionLabel: cloudDone ? 'Gerenciar Nuvem' : 'Conectar Conta Google',
      targetTab: 'cloud',
      completed: cloudDone,
      optional: true,
    },
    {
      id: 'whatsapp',
      number: '02',
      title: 'Parear WhatsApp Web com Conexão Constante',
      summary:
        'Escaneie o QR Code uma única vez ou inicie o modo Sandbox para testar sem celular.',
      detail:
        snapshot.state === 'connected'
          ? `Conectado (${snapshot.connectedPhone ?? snapshot.mode})${snapshot.groups.length ? ` · ${snapshot.groups.length} grupos carregados` : ''}.`
          : snapshot.hasPersistedAuth
            ? 'Sessão salva encontrada no servidor. Clique em Conectar para retomar sem novo QR.'
            : 'Nenhum aparelho pareado ainda. Abra WhatsApp e Conexão para gerar o QR Code.',
      actionLabel:
        snapshot.state === 'connected'
          ? 'Ver Conexão e Logs'
          : 'Parear WhatsApp / QR',
      targetTab: 'whatsapp',
      completed: whatsappDone,
    },
    {
      id: 'affiliate',
      number: '03',
      title: 'Configurar IDs de Afiliado Mercado Livre',
      summary:
        'Informe sua Etiqueta + SSID (gera meli.la/...) ou matt_tool / matt_word para substituir links de terceiros.',
      detail: affiliateDone
        ? snapshot.mirrorSettings.affiliateMode === 'linkbuilder'
          ? `Link Builder ativo · Etiqueta ${snapshot.mirrorSettings.affiliateTag ?? 'configurada'}.`
          : snapshot.mirrorSettings.affiliateMode === 'tracking_params'
            ? `Rastreio direto ativo (${snapshot.mirrorSettings.mattWord ?? 'etiqueta'}).`
            : 'Webhook conversor autorizado configurado.'
        : 'Nenhum conversor de afiliado ativo. O bot retém links até você salvar sua etiqueta/SSID.',
      actionLabel: affiliateDone ? 'Revisar Afiliado' : 'Configurar Afiliado',
      targetTab: 'affiliate',
      completed: affiliateDone,
    },
    {
      id: 'groups',
      number: '04',
      title: 'Escolher Grupos de Origem, Destino e Modo',
      summary:
        'Defina até 20 grupos de origem para espelhar, 1 grupo de destino e escolha entre Espelhar, Meus Posts ou Ambos.',
      detail: routingDone
        ? snapshot.mirrorSettings.operationMode === 'own_posts'
          ? `Somente Meus Posts → Destino: ${targetName}.`
          : `${sourceCount} origem(ns) → Destino: ${targetName}.`
        : 'Selecione o grupo onde o bot vai publicar (e os grupos de origem se usar espelhamento).',
      actionLabel: routingDone ? 'Ajustar Grupos' : 'Selecionar Grupos',
      targetTab: 'groups',
      completed: routingDone,
    },
    {
      id: 'activate',
      number: '05',
      title: 'Ativar Bot 24h e Validar Primeira Oferta',
      summary:
        'Ligue a conexão constante, puxe produtos do Mercado Livre ou teste uma oferta no simulador antes de divulgar.',
      detail: runningDone
        ? `Bot ativo · ${snapshot.mirrorStats.publishedCount} oferta(s) espelhada(s) · ${snapshot.customPosts.length} post(s) próprio(s).`
        : 'Tudo pronto para ativar o bot em modo contínuo ou puxar seus primeiros produtos ML.',
      actionLabel: runningDone ? 'Abrir Monitor / Posts' : 'Ir para Meus Posts',
      targetTab: runningDone ? 'pipeline' : 'posts',
      completed: runningDone,
    },
  ];

  const requiredSteps = rawSteps.filter((step) => !step.optional);
  const completedRequiredCount = requiredSteps.filter((step) => step.completed).length;
  const totalRequiredCount = requiredSteps.length;
  const progressPercent = Math.round(
    (completedRequiredCount / Math.max(1, totalRequiredCount)) * 100,
  );

  let foundCurrent = false;
  const steps: BotSetupStep[] = rawSteps.map((step) => {
    if (step.completed) {
      return { ...step, status: 'done' };
    }
    if (step.optional) {
      return { ...step, status: 'optional' };
    }
    if (!foundCurrent) {
      foundCurrent = true;
      return { ...step, status: 'current' };
    }
    return { ...step, status: 'pending' };
  });

  const nextStep =
    steps.find((step) => step.status === 'current') ??
    steps.find((step) => !step.completed && !step.optional) ??
    null;

  return {
    steps,
    completedRequiredCount,
    totalRequiredCount,
    progressPercent,
    readyToRun: whatsappDone && affiliateDone && routingDone,
    nextStep,
  };
}
