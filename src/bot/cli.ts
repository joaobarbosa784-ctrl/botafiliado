import 'dotenv/config';
import { loadConfig } from './config/env.ts';
import { BotDatabase } from './database/index.ts';
import { createAppLogger, createLogBuffer } from './logger/index.ts';
import { WhatsAppConnectionService } from './whatsapp/client.ts';

function parseCliArgs(argv: string[]) {
  const args = new Set(argv);
  const getArgValue = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    if (idx !== -1 && idx + 1 < argv.length) {
      return argv[idx + 1];
    }
    return undefined;
  };

  return {
    resetSession: args.has('--reset-session'),
    listOnly: args.has('--list-groups'),
    sourceJid: getArgValue('--source'),
    targetJid: getArgValue('--target'),
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createAppLogger(config.LOG_LEVEL, true);
  const logBuffer = createLogBuffer(100);
  const db = new BotDatabase(config.resolvedDatabasePath);
  const cli = parseCliArgs(process.argv.slice(2));

  const service = new WhatsAppConnectionService({
    config,
    db,
    logger,
    logBuffer,
  });

  if (cli.sourceJid || cli.targetJid) {
    const current = db.getGroupSelection();
    service.updateGroupSelection({
      sourceGroupJid: cli.sourceJid ?? current.sourceGroupJid,
      targetGroupJid: cli.targetJid ?? current.targetGroupJid,
    });
  }

  if (cli.listOnly) {
    const groups = db.listGroups();
    console.log('\nGrupos armazenados no SQLite local:\n');
    if (groups.length === 0) {
      console.log('Nenhum grupo em cache ainda. Execute sem --list-groups para conectar.');
    } else {
      console.table(
        groups.map((g) => ({
          Nome: g.subject,
          JID: g.jid,
          Participantes: g.participantCount,
          SomenteAdmin: g.isAnnounce ? 'Sim' : 'Não',
          BotPodePostar: g.canBotPostHeuristic ? 'Sim' : 'Não',
        })),
      );
    }
    db.close();
    return;
  }

  if (cli.resetSession) {
    await service.resetSession();
  }

  console.log('======================================================');
  console.log(' WhatsApp Affiliate Mirror — Fase 1 (CLI Experimental)');
  console.log('======================================================');
  console.log(`Diretório de sessão : ${config.resolvedAuthDir}`);
  console.log(`Banco SQLite        : ${config.resolvedDatabasePath}`);
  console.log('Escaneie o QR Code no terminal quando exibido.\n');

  await service.connect();

  const pollInterval = setInterval(() => {
    const snap = service.getSnapshot();
    if (snap.state === 'connected') {
      clearInterval(pollInterval);
      const settings = service.getMirrorSettings();
      console.log('\nConexão estabelecida com sucesso!');
      console.log(`Conta: ${snap.connectedName ?? 'N/A'} (${snap.connectedPhone ?? 'N/A'})`);
      console.log(
        `Espelhamento automático: ${settings.mirrorEnabled ? 'ATIVO' : 'PAUSADO'} | Modo afiliado: ${settings.affiliateMode}`,
      );
      console.log(
        `Origem: ${snap.selection.sourceGroupJid ?? 'não definido'} -> Destino: ${snap.selection.targetGroupJid ?? 'não definido'}`,
      );
      console.log('\nGrupos identificados:\n');
      console.table(
        snap.groups.map((g) => ({
          Nome: g.subject,
          JID: g.jid,
          Membros: g.participantCount,
          SomenteAdmin: g.isAnnounce ? 'Sim' : 'Não',
          BotPodePostar: g.canBotPostHeuristic ? 'Sim' : 'Não',
        })),
      );
      console.log(
        '\nPara definir origem e destino via CLI, execute:\n' +
          '  npx tsx src/bot/cli.ts --source <JID_ORIGEM> --target <JID_DESTINO>\n',
      );
      console.log('Bot em monitoramento contínuo. Pressione Ctrl+C para sair.');
    }
  }, 1500);

  const shutdown = async () => {
    clearInterval(pollInterval);
    await service.disconnect();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('Erro fatal na CLI do WhatsApp Affiliate Mirror:', err);
  process.exit(1);
});
