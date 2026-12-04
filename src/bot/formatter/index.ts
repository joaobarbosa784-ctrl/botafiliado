export interface LinkReplacementPair {
  originalUrl: string;
  convertedUrl: string;
}

export interface FormattedOfferMessage {
  text: string;
  hasMedia: boolean;
  imageBuffer?: Buffer;
  imageMimetype?: string;
  jpegThumbnail?: Buffer;
  imageWidth?: number;
  imageHeight?: number;
  replacedCount: number;
}

export function formatOfferMessage(input: {
  originalText: string;
  replacements: LinkReplacementPair[];
  imageBuffer?: Buffer;
  imageMimetype?: string;
  jpegThumbnail?: Buffer;
  imageWidth?: number;
  imageHeight?: number;
  hasMedia?: boolean;
  allowUnconverted?: boolean;
}): FormattedOfferMessage {
  const hasMedia = Boolean(input.imageBuffer || input.hasMedia);

  if (input.replacements.length === 0) {
    if (input.allowUnconverted) {
      return {
        text: input.originalText.trim(),
        hasMedia,
        imageBuffer: input.imageBuffer,
        imageMimetype: input.imageMimetype,
        jpegThumbnail: input.jpegThumbnail,
        imageWidth: input.imageWidth,
        imageHeight: input.imageHeight,
        replacedCount: 0,
      };
    }
    throw new Error(
      'Nenhuma substituição de link de afiliado fornecida para formatação.',
    );
  }

  let formattedText = input.originalText;
  let replacedCount = 0;

  // Replace longest URLs first to prevent partial prefix collisions
  const sorted = [...input.replacements].sort(
    (a, b) => b.originalUrl.length - a.originalUrl.length,
  );

  for (const pair of sorted) {
    if (!pair.convertedUrl) {
      if (input.allowUnconverted) continue;
      throw new Error('Link de afiliado vazio não pode ser formatado.');
    }
    if (formattedText.includes(pair.originalUrl)) {
      formattedText = formattedText.split(pair.originalUrl).join(pair.convertedUrl);
      replacedCount += 1;
      continue;
    }
    const bareOriginal = pair.originalUrl.replace(/^https?:\/\//i, '');
    if (bareOriginal && bareOriginal !== pair.originalUrl && formattedText.includes(bareOriginal)) {
      formattedText = formattedText.split(bareOriginal).join(pair.convertedUrl);
      replacedCount += 1;
    }
  }

  if (replacedCount === 0 && !input.allowUnconverted) {
    throw new Error(
      'Não foi possível localizar o link original no texto para substituição segura.',
    );
  }

  return {
    text: formattedText.trim(),
    hasMedia,
    imageBuffer: input.imageBuffer,
    imageMimetype: input.imageMimetype,
    jpegThumbnail: input.jpegThumbnail,
    imageWidth: input.imageWidth,
    imageHeight: input.imageHeight,
    replacedCount,
  };
}
