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
    title: '01. Deploy 24h no Google Cloud Run (CPU sempre ativa)',
    command:
      'gcloud run deploy wa-ml-mirror --source . --region us-west2 --allow-unauthenticated --min-instances=1 --max-instances=1 --no-cpu-throttling --port=3000 --set-env-vars="WA_AUTO_CONNECT=true,MIRROR_AUTO_START=true"',
    note: 'Mantém 1 instância contínua 24h no Google Cloud sem hibernar o WebSocket do WhatsApp; as credenciais e configs são restauradas do Firebase Firestore.',
  },
  {
    title: '02. Rodar 24h em Docker com volume persistente',
    command:
      'docker build -t wa-ml-mirror . && docker run -d --name wa-ml-mirror --restart unless-stopped -p 3000:3000 -v wa_mirror_data:/app/applet/data wa-ml-mirror',
    note: 'Alternativa para VPS/Railway/Render preservando a sessão local e o SQLite entre reinicializações.',
  },
  {
    title: '03. Build de produção e servidor contínuo',
    command: 'npm run build && NODE_ENV=production npm start',
    note: 'Compila o painel React em dist/ e executa o servidor Express + bot WhatsApp diretamente com Node.js em produção.',
  },
  {
    title: '04. Suíte de testes e verificação TypeScript',
    command: 'npm test && npm run lint',
    note: 'Valida filtros multi-origem, conversão/SSRF, agendamento de posts próprios, SQLite e reconexão Baileys.',
  },
];

export function ArchitectureGuideView({ environment }: ArchitectureGuideViewProps) {
  return (
    <div className="flex flex-col gap-6">
      <section
        aria-labelledby="cloud-24h-heading"
        className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-6 flex flex-col gap-3"
      >
        <h2 id="cloud-24h-heading" className="text-base font-semibold text-slate-900">
          Execução 24h no Google Cloud (Sem Perder Login do WhatsApp nem Configurações)
        </h2>
        <p className="text-xs text-slate-700 leading-relaxed max-w-4xl">
          Ao entrar com sua conta Google no painel, suas configurações, IDs de afiliado, posts próprios e o pacote criptografado de credenciais do WhatsApp ficam salvos no <strong>Firebase Firestore</strong>. Quando um container novo sobe ou reinicia no Google Cloud Run, o servidor restaura sua sessão automaticamente sem exigir novo QR Code.
        </p>
        <p className="text-xs text-slate-700 leading-relaxed max-w-4xl">
          Para manter a conexão do WhatsApp sempre ativa sem pausas de CPU, suba o projeto no Google Cloud Run com <code className="whitespace-nowrap rounded bg-white px-1.5 py-0.5 border border-emerald-200 font-mono text-[11px]">--min-instances=1</code>, <code className="whitespace-nowrap rounded bg-white px-1.5 py-0.5 border border-emerald-200 font-mono text-[11px]">--max-instances=1</code> e <code className="whitespace-nowrap rounded bg-white px-1.5 py-0.5 border border-emerald-200 font-mono text-[11px]">--no-cpu-throttling</code>.
        </p>
        <p className="text-xs text-amber-800 leading-relaxed max-w-4xl">
          Nota técnica sobre API oficial vs. grupos: a <strong>WhatsApp Cloud API oficial da Meta</strong> não permite ler mensagens nem publicar em grupos comuns do WhatsApp (funciona apenas para chats 1:1 com números comerciais). Por isso este sistema utiliza protocolo WhatsApp Web (Baileys) com keepalive de 18s, watchdog de 8s, renovação automática e cofre na nuvem. Mantenha apenas <strong>1 instância ativa</strong> para evitar conflito código 440.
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
            Comandos de Execução e Deploy 24h
          </h2>
          <p className="text-xs text-slate-500">
            Fluxos validados para rodar 24h no Google Cloud Run, Docker ou testes locais.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {COMMAND_STEPS.map((step) => (
            <div
              key={step.title}
              className="rounded-lg border border-slate-200 bg-slate-50 p-4 flex flex-col gap-2"
            >
              <h3 className="text-xs font-semibold text-slate-900">{step.title}</h3>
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
