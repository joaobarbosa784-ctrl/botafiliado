const LIBSIGNAL_NOISE_PATTERNS = [
  'failed to decrypt message with any known session',
  'session error:error: bad mac',
  'session error: error: bad mac',
  'closing stale open session for new outgoing prekey bundle',
  'closing session: sessionentry',
] as const;

const FILTER_SYMBOL = Symbol.for('wa_mirror_libsignal_console_filter');

function stringifyArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  if (arg && typeof arg === 'object') {
    const msg = (arg as { message?: unknown }).message;
    if (typeof msg === 'string') return msg;
    try {
      return String(arg);
    } catch {
      return '';
    }
  }
  return String(arg ?? '');
}

export function isLibsignalNoiseLog(args: unknown[]): boolean {
  if (!args || args.length === 0) return false;
  const combined = args.map(stringifyArg).join(' ').toLowerCase();
  if (!combined) return false;

  if (LIBSIGNAL_NOISE_PATTERNS.some((pattern) => combined.includes(pattern))) {
    return true;
  }

  return (
    combined.includes('bad mac') &&
    (combined.includes('session error') || combined.includes('verifymac'))
  );
}

export function installLibsignalConsoleFilter(
  onFiltered?: (summary: string) => void,
): () => void {
  const globalConsole = console as unknown as Record<symbol, boolean | undefined>;
  if (globalConsole[FILTER_SYMBOL]) {
    return () => undefined;
  }

  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  const origInfo = console.info.bind(console);

  const handleCall = (
    fallback: (...args: unknown[]) => void,
    args: unknown[],
  ) => {
    if (isLibsignalNoiseLog(args)) {
      const summary = args
        .map(stringifyArg)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);
      if (summary) {
        onFiltered?.(summary);
      }
      return;
    }
    fallback(...args);
  };

  console.error = (...args: unknown[]) => handleCall(origError, args);
  console.warn = (...args: unknown[]) => handleCall(origWarn, args);
  console.info = (...args: unknown[]) => handleCall(origInfo, args);
  globalConsole[FILTER_SYMBOL] = true;

  return () => {
    console.error = origError;
    console.warn = origWarn;
    console.info = origInfo;
    delete globalConsole[FILTER_SYMBOL];
  };
}
