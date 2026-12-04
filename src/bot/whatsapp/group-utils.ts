import type {
  CapturedGroupMessage,
  DiscoveredGroup,
  GroupSelection,
  MinimalWAMessage,
  RawBaileysGroupMetadata,
} from './types.ts';

const GROUP_JID_PATTERN = /^[0-9]+(-[0-9]+)?@g\.us$/;

export function isGroupJid(jid: string | null | undefined): jid is string {
  if (!jid || typeof jid !== 'string') {
    return false;
  }
  return GROUP_JID_PATTERN.test(jid.trim());
}

export function normalizeGroupMetadata(
  raw: RawBaileysGroupMetadata,
  botJid?: string | null,
): DiscoveredGroup | null {
  if (!isGroupJid(raw.id)) {
    return null;
  }

  const participants = Array.isArray(raw.participants) ? raw.participants : [];
  const participantCount =
    typeof raw.size === 'number' && raw.size > 0 ? raw.size : participants.length;
  const isAnnounce = Boolean(raw.announce);
  const isLocked = Boolean(raw.restrict);

  let canBotPostHeuristic = !isAnnounce;
  if (isAnnounce && botJid) {
    const normalizedBotUser = botJid.split(':')[0]?.split('@')[0];
    const botParticipant = participants.find((p) => {
      const pUser = p.id.split(':')[0]?.split('@')[0];
      return Boolean(normalizedBotUser && pUser === normalizedBotUser);
    });
    if (botParticipant && (botParticipant.admin === 'admin' || botParticipant.admin === 'superadmin')) {
      canBotPostHeuristic = true;
    }
  }

  const trimmedSubject = raw.subject?.trim();
  const trimmedDesc = raw.desc?.trim();

  return {
    jid: raw.id.trim(),
    subject: trimmedSubject && trimmedSubject.length > 0 ? trimmedSubject : 'Grupo sem nome',
    participantCount,
    isAnnounce,
    isLocked,
    ownerJid: raw.owner ?? null,
    description: trimmedDesc && trimmedDesc.length > 0 ? trimmedDesc : null,
    canBotPostHeuristic,
    updatedAt: new Date().toISOString(),
  };
}

export const MAX_SOURCE_GROUPS = 20;

export function normalizeSourceGroupJids(selection: {
  sourceGroupJid?: string | null;
  sourceGroupJids?: string[] | null;
}): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  if (Array.isArray(selection.sourceGroupJids)) {
    for (const raw of selection.sourceGroupJids) {
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
    return result;
  }

  const single = selection.sourceGroupJid?.trim();
  if (single) {
    result.push(single);
  }
  return result;
}

export function validateGroupPairSelection(selection: GroupSelection): {
  valid: boolean;
  error?: string;
} {
  const sourceGroupJids = normalizeSourceGroupJids(selection);
  const targetGroupJid = selection.targetGroupJid?.trim() || null;

  if (sourceGroupJids.length > MAX_SOURCE_GROUPS) {
    return {
      valid: false,
      error: `É permitido monitorar no máximo ${MAX_SOURCE_GROUPS} grupos de origem simultaneamente.`,
    };
  }

  for (const jid of sourceGroupJids) {
    if (!isGroupJid(jid)) {
      return {
        valid: false,
        error: 'Todo JID do grupo de origem deve terminar com @g.us.',
      };
    }
  }

  if (targetGroupJid !== null && !isGroupJid(targetGroupJid)) {
    return {
      valid: false,
      error: 'O JID do grupo de destino deve terminar com @g.us.',
    };
  }

  if (targetGroupJid && sourceGroupJids.includes(targetGroupJid)) {
    return {
      valid: false,
      error: 'Um grupo de origem não pode ser igual ao grupo de destino.',
    };
  }

  return { valid: true };
}

function getTemplateVariant(
  content: NonNullable<MinimalWAMessage['message']>,
) {
  return (
    content.buttonsMessage ??
    content.templateMessage?.hydratedFourRowTemplate ??
    content.templateMessage?.hydratedTemplate ??
    content.templateMessage?.fourRowTemplate ??
    null
  );
}

export function decodeThumbnailToBuffer(
  raw: Uint8Array | Buffer | string | null | undefined,
): Buffer | undefined {
  if (!raw) return undefined;
  if (Buffer.isBuffer(raw)) {
    return raw.byteLength > 0 ? raw : undefined;
  }
  if (raw instanceof Uint8Array) {
    const buf = Buffer.from(raw);
    return buf.byteLength > 0 ? buf : undefined;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const cleaned = raw.replace(/^data:image\/[^;]+;base64,/i, '').trim();
      const buf = Buffer.from(cleaned, 'base64');
      return buf.byteLength > 0 ? buf : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function unwrapMessageContent(
  content: MinimalWAMessage['message'],
  maxDepth = 8,
): MinimalWAMessage['message'] {
  let current = content;
  for (let i = 0; i < maxDepth && current; i += 1) {
    const nested =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      current.viewOnceMessageV2Extension?.message ??
      current.documentWithCaptionMessage?.message ??
      current.editedMessage?.message ??
      current.associatedChildMessage?.message ??
      current.groupStatusMessage?.message ??
      current.groupStatusMessageV2?.message ??
      current.deviceSentMessage?.message ??
      current.protocolMessage?.editedMessage;

    if (nested) {
      current = nested;
      continue;
    }

    const template = getTemplateVariant(current);
    if (template) {
      const textParts = [
        template.contentText ?? template.hydratedContentText,
        template.footerText ?? template.hydratedFooterText,
      ]
        .map((s) => s?.trim())
        .filter((s): s is string => Boolean(s));
      const fallbackCaption = textParts.length > 0 ? textParts.join('\n') : null;
      if (template.imageMessage) {
        current = {
          imageMessage: {
            ...template.imageMessage,
            caption: template.imageMessage.caption ?? fallbackCaption,
          },
        };
        continue;
      }
      if (template.documentMessage) {
        current = {
          documentMessage: {
            ...template.documentMessage,
            caption: template.documentMessage.caption ?? fallbackCaption,
          },
        };
        continue;
      }
      if (template.videoMessage) {
        current = {
          videoMessage: {
            ...template.videoMessage,
            caption: template.videoMessage.caption ?? fallbackCaption,
          },
        };
        continue;
      }
      if (fallbackCaption) {
        current = { conversation: fallbackCaption };
        continue;
      }
    }

    if (current.interactiveMessage) {
      const interactive = current.interactiveMessage;
      const interactiveText = extractInteractiveText(interactive);
      const header = interactive.header;
      if (header?.imageMessage) {
        current = {
          imageMessage: {
            ...header.imageMessage,
            caption: header.imageMessage.caption ?? interactiveText,
          },
        };
        continue;
      }
      if (header?.documentMessage) {
        current = {
          documentMessage: {
            ...header.documentMessage,
            caption: header.documentMessage.caption ?? interactiveText,
          },
        };
        continue;
      }
      if (header?.videoMessage) {
        current = {
          videoMessage: {
            ...header.videoMessage,
            caption: header.videoMessage.caption ?? interactiveText,
          },
        };
        continue;
      }
      if (interactiveText) {
        current = { conversation: interactiveText };
        continue;
      }
    }

    if (current.listMessage) {
      const parts = [
        current.listMessage.title,
        current.listMessage.description,
        current.listMessage.footerText,
      ]
        .map((p) => p?.trim())
        .filter((p): p is string => Boolean(p));
      if (parts.length > 0) {
        current = { conversation: parts.join('\n') };
        continue;
      }
    }

    break;
  }
  return current;
}

function extractInteractiveButtonUrls(
  interactive: NonNullable<MinimalWAMessage['message']>['interactiveMessage'],
): string[] {
  const urls: string[] = [];
  const buttons = interactive?.nativeFlowMessage?.buttons;
  if (!Array.isArray(buttons)) return urls;

  for (const btn of buttons) {
    if (!btn?.buttonParamsJson) continue;
    try {
      const parsed = JSON.parse(btn.buttonParamsJson) as Record<string, unknown>;
      for (const field of ['url', 'merchant_url', 'link']) {
        const val = parsed[field];
        if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) {
          urls.push(val.trim());
        }
      }
    } catch {
      // Ignore malformed JSON in interactive button params
    }
  }
  return urls;
}

function extractInteractiveText(
  interactive: NonNullable<MinimalWAMessage['message']>['interactiveMessage'],
): string | null {
  if (!interactive) return null;
  const parts = [
    interactive.header?.title,
    interactive.header?.subtitle,
    interactive.body?.text,
    interactive.footer?.text,
  ]
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p));

  const joined = parts.join('\n');
  const buttonUrls = extractInteractiveButtonUrls(interactive).filter(
    (u) => !joined.includes(u),
  );
  if (buttonUrls.length > 0) {
    parts.push(...buttonUrls);
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

export interface IncomingImageMediaInfo {
  kind: 'image' | 'document_image' | 'link_thumbnail';
  mimetype: string;
  hasRemoteMedia: boolean;
  embeddedThumbnail?: Buffer;
}

export function extractIncomingImageInfo(
  content: MinimalWAMessage['message'],
): IncomingImageMediaInfo | null {
  const unwrapped = unwrapMessageContent(content);
  if (!unwrapped) return null;

  if (unwrapped.imageMessage) {
    const img = unwrapped.imageMessage;
    return {
      kind: 'image',
      mimetype: img.mimetype || 'image/jpeg',
      hasRemoteMedia: Boolean(img.url || img.directPath),
      embeddedThumbnail: decodeThumbnailToBuffer(img.jpegThumbnail),
    };
  }

  if (
    unwrapped.documentMessage &&
    unwrapped.documentMessage.mimetype?.toLowerCase().startsWith('image/')
  ) {
    const doc = unwrapped.documentMessage;
    return {
      kind: 'document_image',
      mimetype: doc.mimetype || 'image/jpeg',
      hasRemoteMedia: Boolean(doc.url || doc.directPath),
      embeddedThumbnail: decodeThumbnailToBuffer(doc.jpegThumbnail),
    };
  }

  if (unwrapped.extendedTextMessage) {
    const ext = unwrapped.extendedTextMessage;
    const thumb = decodeThumbnailToBuffer(ext.jpegThumbnail);
    if (ext.thumbnailDirectPath || thumb) {
      return {
        kind: 'link_thumbnail',
        mimetype: 'image/jpeg',
        hasRemoteMedia: Boolean(ext.thumbnailDirectPath),
        embeddedThumbnail: thumb,
      };
    }
  }

  return null;
}

export function extractMessageText(content: MinimalWAMessage['message']): string | null {
  const unwrapped = unwrapMessageContent(content);
  if (!unwrapped) return null;

  if (unwrapped.extendedTextMessage) {
    const ext = unwrapped.extendedTextMessage;
    const baseText = ext.text?.trim() ?? '';
    const extraUrl = ext.canonicalUrl?.trim() || ext.matchedText?.trim() || '';
    if (baseText) {
      if (extraUrl && /^https?:\/\//i.test(extraUrl) && !/https?:\/\//i.test(baseText)) {
        return `${baseText}\n${extraUrl}`;
      }
      return ext.text ?? baseText;
    }
    if (extraUrl) {
      return extraUrl;
    }
  }

  return (
    unwrapped.conversation ??
    unwrapped.imageMessage?.caption ??
    unwrapped.videoMessage?.caption ??
    unwrapped.documentMessage?.caption ??
    unwrapped.buttonsMessage?.contentText ??
    unwrapped.templateMessage?.hydratedFourRowTemplate?.hydratedContentText ??
    unwrapped.templateMessage?.hydratedFourRowTemplate?.contentText ??
    unwrapped.templateMessage?.hydratedTemplate?.hydratedContentText ??
    unwrapped.templateMessage?.hydratedTemplate?.contentText ??
    unwrapped.templateMessage?.fourRowTemplate?.contentText ??
    extractInteractiveText(unwrapped.interactiveMessage) ??
    null
  );
}

export function extractMessageTimestampMs(msg: MinimalWAMessage): number | null {
  const raw = msg.messageTimestamp;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1_000_000_000_000 ? raw : raw * 1000;
  }
  if (raw && typeof raw === 'object' && typeof raw.toNumber === 'function') {
    const num = raw.toNumber();
    if (Number.isFinite(num) && num > 0) {
      return num > 1_000_000_000_000 ? num : num * 1000;
    }
  }
  return null;
}

export function extractCapturedMessage(
  msg: MinimalWAMessage,
  options: {
    sourceGroupJid: string | null;
    sourceGroupJids?: string[];
    groupNameResolver?: (jid: string) => string | null;
  },
): CapturedGroupMessage | null {
  const key = msg.key;
  if (!key || key.fromMe) {
    return null;
  }

  const groupJid = key.remoteJid?.trim();
  if (!isGroupJid(groupJid)) {
    return null;
  }

  const content = unwrapMessageContent(msg.message);
  if (!content) {
    return null;
  }

  const rawText = extractMessageText(content);
  const hasImageDoc = Boolean(
    content.documentMessage?.mimetype?.toLowerCase().startsWith('image/'),
  );
  const hasMedia = Boolean(
    content.imageMessage || content.videoMessage || hasImageDoc,
  );
  const textPreview = rawText ? rawText.trim().slice(0, 280) : null;

  if (!textPreview && !hasMedia) {
    return null;
  }

  const normalizedSources = normalizeSourceGroupJids(options);

  return {
    messageId: key.id ?? `msg-${Date.now()}`,
    groupJid,
    groupName: options.groupNameResolver ? options.groupNameResolver(groupJid) : null,
    senderJid: key.participant ?? null,
    textPreview,
    hasMedia,
    isFromSelectedSource: normalizedSources.includes(groupJid),
    capturedAt: new Date().toISOString(),
  };
}

export function formatPhoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const userPart = jid.split('@')[0]?.split(':')[0];
  if (!userPart) return null;
  return `+${userPart}`;
}

export function buildSandboxDemoGroups(): DiscoveredGroup[] {
  const now = new Date().toISOString();
  return [
    {
      jid: '5511990001001-1700000001@g.us',
      subject: 'Achados & Ofertas Tech BR',
      participantCount: 418,
      isAnnounce: false,
      isLocked: false,
      ownerJid: '5511988881111@s.whatsapp.net',
      description: 'Grupo de monitoramento de promoções eletrônicas e casa.',
      canBotPostHeuristic: true,
      updatedAt: now,
    },
    {
      jid: '5511990002002-1700000002@g.us',
      subject: 'Meus Achados Selecionados (Canal VIP)',
      participantCount: 194,
      isAnnounce: true,
      isLocked: true,
      ownerJid: '5511977772222@s.whatsapp.net',
      description: 'Grupo privado de destino gerenciado pelo administrador.',
      canBotPostHeuristic: true,
      updatedAt: now,
    },
    {
      jid: '5511990003003-1700000003@g.us',
      subject: 'Promoções Casa & Cozinha',
      participantCount: 263,
      isAnnounce: false,
      isLocked: false,
      ownerJid: '5511966663333@s.whatsapp.net',
      description: 'Ofertas diárias de eletroportáteis e utilidades.',
      canBotPostHeuristic: true,
      updatedAt: now,
    },
    {
      jid: '5511990004004-1700000004@g.us',
      subject: 'Avisos Condomínio (Somente Admins)',
      participantCount: 82,
      isAnnounce: true,
      isLocked: true,
      ownerJid: '5511955554444@s.whatsapp.net',
      description: 'Grupo restrito onde o bot não possui permissão de envio.',
      canBotPostHeuristic: false,
      updatedAt: now,
    },
  ];
}
