import pino, { type Logger } from 'pino';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export interface LogEntry {
  id: number;
  level: 'info' | 'warn' | 'error' | 'debug';
  module: string;
  message: string;
  timestamp: string;
}

export interface LogBuffer {
  push(level: LogEntry['level'], module: string, message: string): void;
  list(limit?: number): LogEntry[];
  clear(): void;
}

export function createLogBuffer(maxEntries = 120): LogBuffer {
  const entries: LogEntry[] = [];
  let seq = 1;

  return {
    push(level, module, message) {
      entries.unshift({
        id: seq++,
        level,
        module,
        message,
        timestamp: new Date().toISOString(),
      });
      if (entries.length > maxEntries) {
        entries.length = maxEntries;
      }
    },
    list(limit = 50) {
      return entries.slice(0, Math.max(1, Math.min(limit, maxEntries)));
    },
    clear() {
      entries.length = 0;
    },
  };
}

export function createAppLogger(level: LogLevel = 'info', pretty = false): Logger {
  return pino({
    level,
    name: 'whatsapp-affiliate-mirror',
    redact: {
      paths: [
        'creds',
        'keys',
        'authState',
        'qrRaw',
        '*.token',
        '*.secret',
        '*.apiKey',
        '*.password',
      ],
      censor: '[REDACTED]',
    },
    ...(pretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              colorize: true,
              translateTime: 'SYS:HH:MM:ss',
              ignore: 'pid,hostname',
            },
          },
        }
      : {}),
  });
}
