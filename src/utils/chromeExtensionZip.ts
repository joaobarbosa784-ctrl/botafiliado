import { strToU8, zipSync } from 'fflate';

export function sanitizeServerOrigin(rawOrigin?: string): string {
  const trimmed = (rawOrigin ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(trimmed)) {
    return trimmed;
  }
  return 'http://localhost:3000';
}

export function isValidZipBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 22) return false;
  // Local file header PK\x03\x04
  if (
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    return false;
  }
  // End of Central Directory signature PK\x05\x06 near tail
  const searchStart = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= searchStart; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      return true;
    }
  }
  return false;
}

export function buildChromeExtensionFileMap(
  defaultServerOrigin?: string,
): Record<string, string> {
  const safeOrigin = sanitizeServerOrigin(defaultServerOrigin);

  const manifestJson = JSON.stringify(
    {
      manifest_version: 3,
      name: 'Puxador Mercado Livre — Bot WhatsApp',
      version: '1.0.0',
      description:
        'Puxa vários produtos e ofertas de qualquer página do Mercado Livre e envia direto para Meus Posts no seu Bot WhatsApp.',
      permissions: ['activeTab', 'scripting', 'storage'],
      host_permissions: [
        '*://*.mercadolivre.com.br/*',
        '*://*.mercadolibre.com/*',
        'http://localhost:3000/*',
        'https://*/*',
      ],
      action: {
        default_popup: 'popup.html',
        default_title: 'Puxar Produtos Mercado Livre',
      },
    },
    null,
    2,
  );

  const popupHtml = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Puxador Mercado Livre</title>
  <style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { width: 420px; margin: 0; padding: 14px; background: #f8fafc; color: #0f172a; }
    h1 { font-size: 14px; margin: 0 0 4px; font-weight: 700; }
    p.sub { font-size: 11px; color: #475569; margin: 0 0 12px; line-height: 1.4; }
    label { display: block; font-size: 11px; font-weight: 600; color: #334155; margin-bottom: 4px; }
    input[type="url"] { width: 100%; padding: 7px 10px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 12px; margin-bottom: 10px; background: #fff; }
    .row { display: flex; gap: 8px; margin-bottom: 10px; }
    button { cursor: pointer; border-radius: 8px; font-size: 12px; font-weight: 600; padding: 8px 12px; border: 1px solid #cbd5e1; background: #fff; color: #0f172a; }
    button.primary { background: #059669; border-color: #059669; color: #fff; flex: 1; }
    button.primary:hover { background: #047857; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .status { font-size: 11px; padding: 8px 10px; border-radius: 8px; margin-bottom: 10px; display: none; line-height: 1.4; }
    .status.ok { display: block; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; }
    .status.err { display: block; background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; font-size: 11px; color: #475569; }
    .list { max-height: 300px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px; }
    .item { display: flex; gap: 8px; align-items: center; background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px; }
    .item img { width: 42px; height: 42px; object-fit: cover; border-radius: 6px; border: 1px solid #e2e8f0; flex-shrink: 0; }
    .item-body { min-width: 0; flex: 1; }
    .item-title { font-size: 11px; font-weight: 600; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .item-meta { font-size: 11px; color: #059669; font-weight: 700; margin-top: 2px; }
  </style>
</head>
<body>
  <h1>Puxador de Produtos — Mercado Livre</h1>
  <p class="sub">Abra qualquer página de busca, ofertas ou loja do Mercado Livre e clique abaixo para capturar os produtos.</p>

  <label for="serverUrl">URL do Painel do Bot</label>
  <input id="serverUrl" type="url" placeholder="https://seu-servidor..." />

  <div class="row">
    <button id="scanBtn" class="primary">Puxar Produtos desta Página</button>
  </div>

  <div id="statusBox" class="status"></div>

  <div id="toolbar" class="toolbar" style="display:none;">
    <span id="countLabel">0 produtos</span>
    <div style="display:flex; gap:6px;">
      <button id="toggleAllBtn" type="button" style="padding:4px 8px; font-size:11px;">Desmarcar todos</button>
    </div>
  </div>

  <div id="productList" class="list"></div>

  <div id="sendRow" class="row" style="display:none; margin-bottom:0;">
    <button id="sendBtn" class="primary">Enviar Selecionados para o Bot</button>
    <button id="copyBtn" type="button">Copiar JSON</button>
  </div>

  <script src="popup.js"></script>
</body>
</html>
`;

  const popupJs = `const DEFAULT_SERVER_URL = ${JSON.stringify(safeOrigin)};
const serverInput = document.getElementById('serverUrl');
const scanBtn = document.getElementById('scanBtn');
const sendBtn = document.getElementById('sendBtn');
const copyBtn = document.getElementById('copyBtn');
const toggleAllBtn = document.getElementById('toggleAllBtn');
const toolbar = document.getElementById('toolbar');
const sendRow = document.getElementById('sendRow');
const countLabel = document.getElementById('countLabel');
const productList = document.getElementById('productList');
const statusBox = document.getElementById('statusBox');

let scannedProducts = [];
let selectedIndexes = new Set();

function showStatus(msg, type) {
  statusBox.textContent = msg;
  statusBox.className = 'status ' + (type === 'err' ? 'err' : 'ok');
}

chrome.storage.local.get(['botServerUrl'], (res) => {
  serverInput.value = res.botServerUrl || DEFAULT_SERVER_URL;
});

serverInput.addEventListener('change', () => {
  const val = serverInput.value.trim().replace(/\\/+$/, '');
  if (val) {
    chrome.storage.local.set({ botServerUrl: val });
  }
});

function formatPrice(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Preço na página';
  return 'R$ ' + value.toFixed(2).replace('.', ',');
}

function renderList() {
  productList.innerHTML = '';
  if (scannedProducts.length === 0) {
    toolbar.style.display = 'none';
    sendRow.style.display = 'none';
    return;
  }
  toolbar.style.display = 'flex';
  sendRow.style.display = 'flex';
  countLabel.textContent = selectedIndexes.size + ' de ' + scannedProducts.length + ' selecionado(s)';
  toggleAllBtn.textContent = selectedIndexes.size === scannedProducts.length ? 'Desmarcar todos' : 'Selecionar todos';

  scannedProducts.forEach((p, idx) => {
    const row = document.createElement('label');
    row.className = 'item';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = selectedIndexes.has(idx);
    cb.addEventListener('change', () => {
      if (cb.checked) selectedIndexes.add(idx);
      else selectedIndexes.delete(idx);
      countLabel.textContent = selectedIndexes.size + ' de ' + scannedProducts.length + ' selecionado(s)';
      toggleAllBtn.textContent = selectedIndexes.size === scannedProducts.length ? 'Desmarcar todos' : 'Selecionar todos';
    });

    const img = document.createElement('img');
    img.src = p.imageUrl || 'https://http2.mlstatic.com/frontend-assets/ml-web-navigation/ui-navigation/6.6.73/mercadolibre/favicon.svg';
    img.alt = p.title;

    const body = document.createElement('div');
    body.className = 'item-body';

    const titleEl = document.createElement('div');
    titleEl.className = 'item-title';
    titleEl.textContent = p.title;

    const metaEl = document.createElement('div');
    metaEl.className = 'item-meta';
    metaEl.textContent = formatPrice(p.price) + (p.discountPercent ? ' (' + p.discountPercent + '% OFF)' : '');

    body.appendChild(titleEl);
    body.appendChild(metaEl);
    row.appendChild(cb);
    row.appendChild(img);
    row.appendChild(body);
    productList.appendChild(row);
  });
}

toggleAllBtn.addEventListener('click', () => {
  if (selectedIndexes.size === scannedProducts.length) {
    selectedIndexes.clear();
  } else {
    scannedProducts.forEach((_, i) => selectedIndexes.add(i));
  }
  renderList();
});

function scrapeMercadoLivreDom() {
  const stripParams = [
    'matt_tool', 'matt_word', 'matt_source', 'matt_campaign', 'position',
    'search_layout', 'type', 'tracking_id', 'is_advertising', 'ad_domain',
    'ad_position', 'ad_click_id', 'c_id', 'c_uid', 'sid'
  ];

  function cleanUrl(raw) {
    try {
      const u = new URL(raw, window.location.origin);
      if (!/mercadoli(?:vre|bre)\\.com/i.test(u.hostname)) return null;
      if (u.protocol === 'http:') u.protocol = 'https:';
      stripParams.forEach((p) => u.searchParams.delete(p));
      u.hash = '';
      return u.toString();
    } catch {
      return null;
    }
  }

  function extractItemId(url) {
    const m = url.match(/(MLBU?-?\\d{6,14})/i);
    return m ? m[1].replace('-', '').toUpperCase() : null;
  }

  function parseMoneyFromElement(el) {
    if (!el) return null;
    const fraction = el.querySelector('.andes-money-amount__fraction')?.textContent?.replace(/[^0-9]/g, '');
    if (!fraction) return null;
    const cents = el.querySelector('.andes-money-amount__cents')?.textContent?.replace(/[^0-9]/g, '') || '00';
    const val = parseFloat(fraction + '.' + cents.padEnd(2, '0').slice(0, 2));
    return Number.isFinite(val) ? val : null;
  }

  function pickImage(card) {
    const imgs = card.querySelectorAll('img');
    for (const img of imgs) {
      const src = img.getAttribute('data-src') || img.getAttribute('src') || '';
      if (!src || src.startsWith('data:') || /logo|svg|badge|full/i.test(src)) continue;
      if (src.includes('mlstatic.com')) {
        return src.replace(/-[ITV]\\.(jpg|jpeg|webp)$/i, '-O.$1');
      }
      if (src.startsWith('http')) return src;
    }
    return null;
  }

  const out = [];
  const seen = new Set();
  const cardSelectors = [
    '.poly-card',
    '.ui-search-result__wrapper',
    'li.ui-search-layout__item',
    '.promotion-item',
    '.andes-card',
    '[data-testid="product-card"]'
  ];
  const cards = document.querySelectorAll(cardSelectors.join(','));

  for (const card of cards) {
    if (out.length >= 40) break;
    const links = card.querySelectorAll('a[href]');
    let chosenUrl = null;
    let chosenAnchorText = '';

    for (const a of links) {
      const cleaned = cleanUrl(a.getAttribute('href') || a.href);
      if (!cleaned) continue;
      if (extractItemId(cleaned) || /\\/p\\/|\\/up\\/|produto\\.mercadolivre/i.test(cleaned)) {
        chosenUrl = cleaned;
        chosenAnchorText = (a.textContent || '').replace(/\\s+/g, ' ').trim();
        break;
      }
    }
    if (!chosenUrl) continue;

    const itemId = extractItemId(chosenUrl);
    const dedupKey = itemId || chosenUrl.split('?')[0].toLowerCase();
    if (seen.has(dedupKey)) continue;

    const titleEl = card.querySelector('.poly-component__title, .ui-search-item__title, .promotion-item__title, h2, h3');
    const title = ((titleEl && titleEl.textContent) || chosenAnchorText || '').replace(/\\s+/g, ' ').trim();
    if (!title || title.length < 4) continue;

    const prevPriceEl = card.querySelector('.andes-money-amount--previous, s .andes-money-amount');
    const priceEls = Array.from(card.querySelectorAll('.andes-money-amount')).filter(
      (el) => !el.classList.contains('andes-money-amount--previous') && !el.closest('s') && !el.closest('.poly-price__installments')
    );

    const price = parseMoneyFromElement(priceEls[0]);
    const originalPrice = parseMoneyFromElement(prevPriceEl);
    let discountPercent = null;
    if (price && originalPrice && originalPrice > price) {
      discountPercent = Math.round(((originalPrice - price) / originalPrice) * 100);
    }

    seen.add(dedupKey);
    out.push({
      id: dedupKey,
      itemId,
      title: title.slice(0, 180),
      price,
      originalPrice,
      discountPercent,
      currencyId: 'BRL',
      imageUrl: pickImage(card),
      permalink: chosenUrl,
      freeShipping: /frete gr[aá]tis/i.test(card.textContent || ''),
      source: 'chrome_extension'
    });
  }

  // Fallback for pages with direct MLB links
  if (out.length === 0) {
    const anchors = document.querySelectorAll('a[href*="MLB"], a[href*="/p/"]');
    for (const a of anchors) {
      if (out.length >= 40) break;
      const cleaned = cleanUrl(a.getAttribute('href') || a.href);
      if (!cleaned) continue;
      const itemId = extractItemId(cleaned);
      if (!itemId || seen.has(itemId)) continue;
      const title = (a.textContent || a.getAttribute('title') || '').replace(/\\s+/g, ' ').trim();
      if (title.length < 4) continue;
      seen.add(itemId);
      out.push({
        id: itemId,
        itemId,
        title: title.slice(0, 180),
        price: null,
        originalPrice: null,
        discountPercent: null,
        currencyId: 'BRL',
        imageUrl: null,
        permalink: cleaned,
        freeShipping: false,
        source: 'chrome_extension'
      });
    }
  }

  return out;
}

scanBtn.addEventListener('click', async () => {
  scanBtn.disabled = true;
  statusBox.className = 'status';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id || !tab.url || !/mercadoli(?:vre|bre)\\.com/i.test(tab.url)) {
      showStatus('Abra uma aba do Mercado Livre (busca, ofertas ou categoria) antes de puxar os produtos.', 'err');
      return;
    }

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: scrapeMercadoLivreDom,
    });

    scannedProducts = Array.isArray(result) ? result : [];
    selectedIndexes = new Set(scannedProducts.map((_, i) => i));
    renderList();

    if (scannedProducts.length === 0) {
      showStatus('Nenhum produto encontrado nesta página. Role a página ou abra uma busca/ofertas do Mercado Livre.', 'err');
    } else {
      showStatus(scannedProducts.length + ' produto(s) capturados da página!', 'ok');
    }
  } catch (err) {
    showStatus('Erro ao ler a aba do Mercado Livre: ' + (err.message || err), 'err');
  } finally {
    scanBtn.disabled = false;
  }
});

sendBtn.addEventListener('click', async () => {
  const chosen = scannedProducts.filter((_, i) => selectedIndexes.has(i));
  if (chosen.length === 0) {
    showStatus('Selecione ao menos 1 produto para enviar ao bot.', 'err');
    return;
  }

  const baseUrl = serverInput.value.trim().replace(/\\/+$/, '');
  if (!baseUrl) {
    showStatus('Informe a URL do painel do bot.', 'err');
    return;
  }
  chrome.storage.local.set({ botServerUrl: baseUrl });

  sendBtn.disabled = true;
  try {
    const res = await fetch(baseUrl + '/api/whatsapp/catalog/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ products: chosen }),
    });
    const data = await res.json();
    if (!res.ok) {
      showStatus(data.error || 'O servidor recusou a importação.', 'err');
      return;
    }
    showStatus(
      (data.importedCount || chosen.length) + ' produto(s) enviados com sucesso! Eles já estão disponíveis na aba Meus Posts e Catálogo.',
      'ok'
    );
  } catch (err) {
    showStatus('Não foi possível conectar ao servidor do bot (' + baseUrl + '). Verifique a URL ou use "Copiar JSON".', 'err');
  } finally {
    sendBtn.disabled = false;
  }
});

copyBtn.addEventListener('click', async () => {
  const chosen = scannedProducts.filter((_, i) => selectedIndexes.has(i));
  if (chosen.length === 0) {
    showStatus('Selecione ao menos 1 produto para copiar.', 'err');
    return;
  }
  try {
    await navigator.clipboard.writeText(JSON.stringify(chosen, null, 2));
    showStatus('JSON com ' + chosen.length + ' produto(s) copiado! Cole no painel Meus Posts.', 'ok');
  } catch {
    showStatus('Não foi possível acessar a área de transferência.', 'err');
  }
});
`;

  const readmeTxt = `EXTENSÃO CHROME — PUXADOR DE PRODUTOS MERCADO LIVRE
=====================================================

Como instalar no Google Chrome / Microsoft Edge / Brave (leva 30 segundos):

1. Extraia este arquivo ZIP para uma pasta no seu computador.
2. Abra o navegador e acesse: chrome://extensions
3. Ative a chave "Modo do desenvolvedor" (canto superior direito).
4. Clique em "Carregar sem compactação" e selecione a pasta extraída.
5. Abra qualquer página de ofertas ou busca no Mercado Livre, clique no ícone da extensão e clique em "Puxar Produtos desta Página"!

Os produtos puxados aparecem automaticamente na seção "Meus Posts e Catálogo" do seu painel (${safeOrigin}).
`;

  return {
    'manifest.json': manifestJson,
    'popup.html': popupHtml,
    'popup.js': popupJs,
    'README.txt': readmeTxt,
  };
}

export function buildChromeExtensionZipBytes(
  defaultServerOrigin?: string,
): Uint8Array {
  const files = buildChromeExtensionFileMap(defaultServerOrigin);
  const mtime = new Date();
  return zipSync(
    {
      'manifest.json': [strToU8(files['manifest.json']!), { mtime }],
      'popup.html': [strToU8(files['popup.html']!), { mtime }],
      'popup.js': [strToU8(files['popup.js']!), { mtime }],
      'README.txt': [strToU8(files['README.txt']!), { mtime }],
    },
    { level: 6 },
  );
}
