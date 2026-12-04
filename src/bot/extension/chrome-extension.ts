import { zipSync, type Zippable } from 'fflate';
import {
  buildChromeExtensionZipBytes,
  isValidZipBytes,
} from '../../utils/chromeExtensionZip.ts';

export interface ZipFileEntry {
  name: string;
  content: Buffer;
}

export function buildStoredZipArchive(entries: ZipFileEntry[]): Buffer {
  const input: Zippable = {};
  const mtime = new Date();
  for (const entry of entries) {
    input[entry.name] = [new Uint8Array(entry.content), { mtime }];
  }
  return Buffer.from(zipSync(input, { level: 6 }));
}

export function buildChromeExtensionZipBuffer(defaultServerOrigin?: string): Buffer {
  return Buffer.from(buildChromeExtensionZipBytes(defaultServerOrigin));
}

export { isValidZipBytes };
