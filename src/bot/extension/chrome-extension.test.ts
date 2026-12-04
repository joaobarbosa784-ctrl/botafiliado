import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { buildChromeExtensionZipBuffer, isValidZipBytes } from './chrome-extension.ts';

test('buildChromeExtensionZipBuffer creates a valid DEFLATE PKZIP archive containing MV3 manifest and popup scripts', () => {
  const zipBuffer = buildChromeExtensionZipBuffer('https://bot.example.com');

  // PKZIP local header magic bytes: PK\x03\x04
  assert.equal(zipBuffer.subarray(0, 4).toString('binary'), 'PK\x03\x04');
  assert.equal(isValidZipBytes(zipBuffer), true);
  assert.equal(isValidZipBytes(Buffer.from('<!doctype html><html></html>')), false);

  // EOCD magic signature near end
  const eocdIndex = zipBuffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocdIndex > 0);
  // Central directory entries count at offset +10 from EOCD
  const totalEntries = zipBuffer.readUInt16LE(eocdIndex + 10);
  assert.equal(totalEntries, 4);

  // Verify real DEFLATE extraction yields valid files
  const extracted = unzipSync(new Uint8Array(zipBuffer));
  assert.deepEqual(Object.keys(extracted).sort(), [
    'README.txt',
    'manifest.json',
    'popup.html',
    'popup.js',
  ]);

  const manifest = JSON.parse(strFromU8(extracted['manifest.json']!)) as {
    manifest_version: number;
    action?: { default_popup?: string };
  };
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.action?.default_popup, 'popup.html');

  const popupJs = strFromU8(extracted['popup.js']!);
  assert.ok(popupJs.includes('https://bot.example.com'));
  assert.ok(strFromU8(extracted['popup.html']!).includes('<script src="popup.js">'));
  assert.ok(strFromU8(extracted['README.txt']!).includes('chrome://extensions'));
});
