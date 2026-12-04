import { Check, Copy, Globe, Lock, Server, ShieldAlert, Terminal } from 'lucide-react';
import { useState } from 'react';
import {
  DEFAULT_GITHUB_REPO_URL,
  buildCloudflareQuickTunnelCommand,
  buildGcpFreeVmCreateCommand,
  buildVmInstallAndRunCommand,
  type FreeCloudProvider,
  type RepoVisibility,
} from '../utils/freeHostingCommands.ts';

interface ArchitectureGuideViewProps {
  environment: {
    nodeVersion: string;
    authDirLabel: string;
    databaseLabel: string;
    phase: string;
  };
}

const MODULES = [
  {
    name: '1. whatsapp/',
    status: 'Ativo',
    tone: 'text-emerald-700',
    scope:
      'Conexão persistente via Baileys com QR Code, cofre de sessão restaurado via Firestore, keepalive ativo (18s), watchdog (8s), renovação preventiva e suporte multi-origem + postagens próprias.',
  },
  {
    name: '2. filters/',
    status: 'Ativo',
    tone: 'text-emerald-700',
    scope:
      'Extração de URLs em múltiplos grupos de origem monitorados, identificação exclusiva de links do Mercado Livre, descarte de lojas concorrentes e proteção contra auto-processamento.',
  },
  {
    name: '3. affiliate/',
    status: 'Ativo',
    tone: 'text-emerald-700',
    scope:
      'Resolução SSRF-segura de links encurtados, conversão obrigatória via Link Builder ML (/sec/ e meli.la), extração da imagem oficial do produto e bloqueio de links não convertidos.',
  },
  {
    name: '4. formatter/',
    status: 'Ativo',
    tone: 'text-emerald-700',
    scope:
      'Preservação integral do texto promocional e quebras de linha, substituindo a URL pelo link afiliado e anexando exclusivamente a imagem oficial extraída do link do Mercado Livre.',
  },
  {
    name: '5. publisher/',
    status: 'Ativo',
    tone: 'text-emerald-700',
    scope:
      'Fila FIFO com intervalo mínimo configurável, espera inteligente por reconexão do WhatsApp, controle de duplicatas por janela de horas, agendador próprio e gate final de verificação.',
  },
  {
    name: '6. cloud + database/',
    status: 'Ativo',
    tone: 'text-emerald-700',
    scope:
      'Banco SQLite local sincronizado bidirecionalmente com Firebase Firestore (configs, IDs afiliados, cofre AES-GCM da sessão WhatsApp, ofertas e postagens próprias).',
  },
];

const COMMAND_STEPS = [
  {
    id: 'cmd-cloud-run',
    title: '01. Google Cloud Run 24h (usa créditos iniciais / pago após)',
    command:
      'gcloud run deploy wa-ml-mirror --source . --region us-west2 --allow-unauthenticated --min-instances=1 --max-instances=1 --no-cpu-throttling --port=3000 --set-env-vars="WA_AUTO_CONNECT=true,MIRROR_AUTO_START=true"',
    note: 'Mantém 1 instância contínua no Cloud Run sem hibernar o WebSocket; após os US$ 300 de teste inicial de 90 dias, a CPU contínua é tarifada pelo Google Cloud.',
  },
  {
    id: 'cmd-docker',
    title: '02. Rodar 24h com Docker Compose (VM Grátis / VPS)',
    command: 'docker compose up -d --build',
    note: 'Sobe o bot com limite seguro de memória (512 MB V8), rotação automática de logs e volume persistente para sessão WhatsApp e SQLite.',
  },
  {
    id: 'cmd-prod',
    title: '03. Build de produção e servidor contínuo',
    command: 'npm run build && NODE_ENV=production npm start',
    note: 'Compila o painel React em dist/ e executa o servidor Express + bot WhatsApp diretamente com Node.js em produção.',
  },
  {
    id: 'cmd-test',
    title: '04. Suíte de testes e verificação TypeScript',
    command: 'npm test && npm run lint',
    note: 'Valida filtros multi-origem, conversão/SSRF, agendamento de posts próprios, SQLite e reconexão Baileys.',
  },
];

interface CopyButtonProps {
  id: string;
  label: string;
  copiedId: string | null;
  onCopy: (id: string, value: string) => void;
  value: string;
}

function CopyButton({ id, label, copiedId, onCopy, value }: CopyButtonProps) {
  const isCopied = copiedId === id;
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => onCopy(id, value)}
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors shrink-0 ${
        isCopied
          ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
      }`}
    >
      {isCopied ? (
        <>
          <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
          Copiado
        </>
      ) : (
        <>
          <Copy className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
          Copiar
        </>
      )}
    </button>
  );
}

export function ArchitectureGuideView({ environment }: ArchitectureGuideViewProps) {
  const [provider, setProvider] = useState<FreeCloudProvider>('oracle');
  const [repoUrl, setRepoUrl] = useState(DEFAULT_GITHUB_REPO_URL);
  const [repoVisibility, setRepoVisibility] = useState<RepoVisibility>('private');
  const [enableHttps, setEnableHttps] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleSelectProvider = (nextProvider: FreeCloudProvider) => {
    setProvider(nextProvider);
    if (nextProvider === 'oracle') {
      setEnableHttps(true);
    }
  };

  const handleCopy = async (id: string, value: string) => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = value;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        textarea.style.pointerEvents = 'none';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 2200);
    }
  };

  const vmCreateCommand = buildGcpFreeVmCreateCommand();
  const vmInstallCommand = buildVmInstallAndRunCommand(repoUrl, repoVisibility, {
    provider,
    enableHttps,
  });
  const cloudflareTunnelCommand = buildCloudflareQuickTunnelCommand();

  const specBadge =
    provider === 'oracle'
      ? 'Oracle Always Free · Ubuntu · 10 TB/mês · R$ 0/mês'
      : 'Google Always Free · e2-micro · us-central1 · R$ 0/mês';

  return (
    <div className="flex flex-col gap-6">
      <section
        aria-labelledby="free-24h-heading"
        data-testid="free-24h-guide"
        className="rounded-xl border border-emerald-200 bg-emerald-50/45 p-6 flex flex-col gap-5"
      >
        <div className="flex flex-col gap-2 border-b border-emerald-200/80 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="free-24h-heading"
              className="font-display text-base font-semibold text-slate-900 flex items-center gap-2"
            >
              <Terminal className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
              Opção 100% Grátis para Sempre — Servidor 24h
            </h2>
            <span className="text-[11px] font-semibold text-emerald-800 bg-white border border-emerald-200 rounded-md px-2.5 py-1">
              {specBadge}
            </span>
          </div>
          <p className="text-xs text-slate-700 leading-relaxed max-w-4xl">
            O script automático do projeto (<code className="rounded bg-white px-1.5 py-0.5 border border-emerald-200 font-mono text-[11px]">scripts/setup-free-vm.sh</code>) já deixa tudo pronto em 1 comando: cria <strong>2 GB de memória Swap</strong>, instala Docker com reinício automático, libera a porta 3000 no firewall do Ubuntu/Oracle e gera o link HTTPS grátis se ativado.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="group" aria-label="Escolher nuvem gratuita">
          <button
            type="button"
            data-testid="provider-oracle"
            aria-pressed={provider === 'oracle'}
            onClick={() => handleSelectProvider('oracle')}
            className={`rounded-lg border p-3.5 text-left transition-colors flex flex-col gap-1 ${
              provider === 'oracle'
                ? 'border-emerald-500 bg-white ring-2 ring-emerald-500/20'
                : 'border-emerald-200/80 bg-white/75 hover:bg-white'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <Server className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                Oracle Cloud (Always Free)
              </span>
              <span className="text-[10px] font-semibold text-emerald-700">10 TB/mês</span>
            </div>
            <p className="text-[11px] text-slate-600 leading-snug">
              Mais tráfego grátis e opção ARM/AMD. Ideal usando túnel HTTPS automático para pular firewall duplo.
            </p>
          </button>

          <button
            type="button"
            data-testid="provider-gcp"
            aria-pressed={provider === 'gcp'}
            onClick={() => handleSelectProvider('gcp')}
            className={`rounded-lg border p-3.5 text-left transition-colors flex flex-col gap-1 ${
              provider === 'gcp'
                ? 'border-emerald-500 bg-white ring-2 ring-emerald-500/20'
                : 'border-emerald-200/80 bg-white/75 hover:bg-white'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <Server className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                Google Cloud (e2-micro)
              </span>
              <span className="text-[10px] font-semibold text-slate-600">Cloud Shell rápido</span>
            </div>
            <p className="text-[11px] text-slate-600 leading-snug">
              Cria a VM em 1 comando pelo Cloud Shell sem fila de estoque (1 GB/mês de saída em us-central1).
            </p>
          </button>
        </div>

        <div className="rounded-lg border border-emerald-200/80 bg-white p-4 flex flex-col gap-3">
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto] gap-3 items-end">
            <div className="flex flex-col gap-1.5 min-w-0">
              <label
                htmlFor="free-vm-repo-url"
                className="text-xs font-semibold text-slate-800"
              >
                Link do seu repositório no GitHub
              </label>
              <input
                id="free-vm-repo-url"
                type="url"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder={DEFAULT_GITHUB_REPO_URL}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-slate-800">Visibilidade no GitHub</span>
              <div className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5">
                <button
                  type="button"
                  aria-pressed={repoVisibility === 'private'}
                  onClick={() => setRepoVisibility('private')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    repoVisibility === 'private'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Lock className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                  Privado
                </button>
                <button
                  type="button"
                  aria-pressed={repoVisibility === 'public'}
                  onClick={() => setRepoVisibility('public')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    repoVisibility === 'public'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Globe className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  Público
                </button>
              </div>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none pt-1">
            <input
              type="checkbox"
              checked={enableHttps}
              onChange={(e) => setEnableHttps(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
            />
            <span>
              Incluir link <strong>HTTPS grátis automático</strong> (<code className="font-mono text-[11px]">trycloudflare.com</code>) já no comando de instalação
            </span>
          </label>
        </div>

        <div className="flex flex-col gap-3">
          {provider === 'oracle' ? (
            <div className="rounded-lg border border-emerald-200/90 bg-white p-4 flex flex-col gap-2.5">
              <div className="space-y-0.5">
                <h3 className="text-xs font-semibold text-slate-900">
                  Passo 1 — Criar a VM gratuita no painel da Oracle Cloud (cloud.oracle.com)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Em Compute → Instances → Create Instance (dentro da sua Home Region):
                </p>
              </div>
              <ol className="list-decimal pl-5 space-y-1.5 text-xs text-slate-700 leading-relaxed">
                <li>
                  Em <strong>Image</strong>, selecione <strong>Ubuntu 24.04</strong> (ou Ubuntu 22.04).
                </li>
                <li>
                  Em <strong>Shape</strong>, escolha <strong>VM.Standard.E2.1.Micro</strong> (1 GB RAM, mais fácil de aprovar) ou <strong>VM.Standard.A1.Flex</strong> com <strong>1 OCPU e 2 GB de RAM</strong> (evita suspensão por ociosidade de 7 dias e falta de capacidade).
                </li>
                <li>
                  Em <strong>Add SSH keys</strong>, clique em <strong>Save private key</strong> (arquivo <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">.key</code>) e clique em <strong>Create</strong>.
                </li>
                <li>
                  Quando aparecer <strong>Running</strong>, copie o <strong>Public IP address</strong> e entre via SSH pelo terminal do seu computador: <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">ssh -i ~/Downloads/ssh-key-*.key ubuntu@SEU_IP</code>
                </li>
              </ol>
            </div>
          ) : (
            <div className="rounded-lg border border-emerald-200/90 bg-white p-4 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Passo 1 — Criar a VM gratuita (e2-micro) no Google Cloud Shell
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Abra shell.cloud.google.com na sua conta Google e cole este comando:
                  </p>
                </div>
                <CopyButton
                  id="free-step-1"
                  label="Copiar comando do Passo 1 para criar VM gratuita"
                  copiedId={copiedId}
                  onCopy={handleCopy}
                  value={vmCreateCommand}
                />
              </div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-slate-200 bg-slate-950 px-3.5 py-2.5 text-[11px] font-mono text-emerald-200 leading-relaxed">
                <code>{vmCreateCommand}</code>
              </pre>
              <p className="text-xs text-slate-600 leading-relaxed">
                Usa exatamente a cota Always Free: região us-central1-a, máquina e2-micro e disco pd-standard de 25 GB (limite grátis: até 30 GB). Abre a porta 3000 e já entra no terminal SSH da VM.
              </p>
            </div>
          )}

          <div className="rounded-lg border border-emerald-200/90 bg-white p-4 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <h3 className="text-xs font-semibold text-slate-900">
                  Passo 2 — Dentro do terminal da VM, instalar tudo e rodar o Bot 24h em 1 comando
                </h3>
                <p className="text-[11px] text-slate-500">
                  Cole dentro do terminal SSH da VM ({provider === 'oracle' ? 'ubuntu@...' : 'Debian SSH'}):
                </p>
              </div>
              <CopyButton
                id="free-step-2"
                label="Copiar comando do Passo 2 para instalar e iniciar o bot na VM"
                copiedId={copiedId}
                onCopy={handleCopy}
                value={vmInstallCommand}
              />
            </div>
            <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-slate-200 bg-slate-950 px-3.5 py-2.5 text-[11px] font-mono text-emerald-200 leading-relaxed">
              <code>{vmInstallCommand}</code>
            </pre>
            <p className="text-xs text-slate-600 leading-relaxed">
              {repoVisibility === 'private'
                ? 'Repositório privado selecionado: o comando instala o GitHub CLI, mostra um código rápido para você autorizar em github.com/login/device, cria 2 GB de Swap, libera a porta 3000 no firewall interno, sobe o Docker 24h e exibe a URL final de acesso.'
                : 'Repositório público selecionado: baixa o código direto via git clone, cria 2 GB de Swap, libera a porta 3000 no firewall interno e sobe o container Docker 24h com reinício automático.'}
            </p>
          </div>

          {!enableHttps && (
            <div className="rounded-lg border border-emerald-200/90 bg-white p-4 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Passo 3 (Opcional) — Gerar link HTTPS grátis via Cloudflare Tunnel
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Se quiser acessar o painel por HTTPS (trycloudflare.com) depois de subir a VM:
                  </p>
                </div>
                <CopyButton
                  id="free-step-3"
                  label="Copiar comando do Passo 3 para gerar link HTTPS grátis"
                  copiedId={copiedId}
                  onCopy={handleCopy}
                  value={cloudflareTunnelCommand}
                />
              </div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-slate-200 bg-slate-950 px-3.5 py-2.5 text-[11px] font-mono text-emerald-200 leading-relaxed">
                <code>{cloudflareTunnelCommand}</code>
              </pre>
              <p className="text-xs text-slate-600 leading-relaxed">
                Expõe o mesmo painel com HTTPS grátis sem precisar configurar certificado SSL manual nem abrir porta no painel da nuvem.
              </p>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-amber-200 bg-amber-50/90 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-950 leading-relaxed">
          <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <strong>Antes de rodar na VM:</strong> clique em <strong>Save to GitHub</strong> no topo do AI Studio para enviar as atualizações para o seu repositório e, se o WhatsApp já estiver pareado aqui no preview, clique em <strong>Desconectar Bot</strong> no menu esquerdo para manter apenas 1 conexão ativa (evitando erro 440).
          </div>
        </div>
      </section>

      <section
        aria-labelledby="cloud-24h-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-3"
      >
        <h2 id="cloud-24h-heading" className="text-base font-semibold text-slate-900">
          Persistência de Login WhatsApp e Regras da API
        </h2>
        <p className="text-xs text-slate-700 leading-relaxed max-w-4xl">
          Ao entrar com sua conta Google no painel, suas configurações, IDs de afiliado, posts próprios e o pacote criptografado de credenciais do WhatsApp ficam salvos no <strong>Firebase Firestore</strong>. No Docker com volume persistente (<code className="rounded bg-slate-50 px-1.5 py-0.5 border border-slate-200 font-mono text-[11px]">wa_mirror_data</code>), sua sessão também sobrevive a reinicializações da VM sem exigir novo QR Code.
        </p>
        <p className="text-xs text-amber-800 leading-relaxed max-w-4xl">
          Nota técnica sobre API oficial vs. grupos: a <strong>WhatsApp Cloud API oficial da Meta</strong> não permite ler mensagens nem publicar em grupos comuns do WhatsApp (funciona apenas para chats 1:1 com números comerciais). Por isso este sistema utiliza protocolo WhatsApp Web (Baileys) com keepalive de 18s, watchdog de 8s, renovação automática e cofre na nuvem. Mantenha sempre apenas <strong>1 instância ativa</strong> para evitar conflito código 440.
        </p>
      </section>

      <section
        aria-labelledby="modules-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-4"
      >
        <div className="border-b border-slate-200 pb-4 space-y-1">
          <h2 id="modules-heading" className="text-base font-semibold text-slate-900">
            Arquitetura Modular Integrada
          </h2>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span>Node {environment.nodeVersion}</span>
            <span aria-hidden="true">·</span>
            <span>
              Sessão: <code className="text-slate-700">{environment.authDirLabel}</code>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              SQLite: <code className="text-slate-700">{environment.databaseLabel}</code>
            </span>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">
                  Módulo
                </th>
                <th scope="col" className="px-4 py-3 font-semibold whitespace-nowrap">
                  Estado
                </th>
                <th scope="col" className="px-4 py-3 font-semibold">
                  Responsabilidade Integrada
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {MODULES.map((mod) => (
                <tr key={mod.name}>
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap align-top">
                    {mod.name}
                  </td>
                  <td className={`px-4 py-3 font-semibold whitespace-nowrap align-top ${mod.tone}`}>
                    {mod.status}
                  </td>
                  <td className="px-4 py-3 text-slate-600 leading-relaxed align-top">
                    {mod.scope}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section
        aria-labelledby="guide-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col gap-4"
      >
        <div className="border-b border-slate-200 pb-4 space-y-1">
          <h2 id="guide-heading" className="text-base font-semibold text-slate-900">
            Outras Opções de Execução e Comandos Locais
          </h2>
          <p className="text-xs text-slate-500">
            Alternativas para Cloud Run (créditos/pago), Docker local, produção Node e suíte de testes.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {COMMAND_STEPS.map((step) => (
            <div
              key={step.id}
              className="rounded-lg border border-slate-200 bg-slate-50 p-4 flex flex-col gap-2"
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">{step.title}</h3>
                <CopyButton
                  id={step.id}
                  label={`Copiar comando: ${step.title}`}
                  copiedId={copiedId}
                  onCopy={handleCopy}
                  value={step.command}
                />
              </div>
              <pre className="overflow-x-auto rounded border border-slate-200 bg-white px-3 py-2 text-[11px] font-mono text-slate-800">
                <code>{step.command}</code>
              </pre>
              <p className="text-xs text-slate-600 leading-relaxed">{step.note}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
