import { chromium } from 'playwright';
import fs from 'fs';

// ==========================================
// 1. SNIPER CONTROL PANEL
// ==========================================
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const MIN_DISCOUNT = 50; // Fires alerts for 50% OFF or higher

// Your 4 exact Instamart Dark Stores
const STORES = [
  { name: "Aya Nagar", storeId: "1404592", secondaryStoreId: "1404592" },
  { name: "Nawada", storeId: "1405027", secondaryStoreId: "1405027" },
  { name: "Gurgaon (S1)", storeId: "1402609", secondaryStoreId: "1395428" },
  { name: "Gurgaon (S2)", storeId: "1395428", secondaryStoreId: "1402609" },
];

// Add or remove exact search terms here anytime!
const KEYWORDS = [
  "High Protein Paneer",
  "Greek Yogurt",
  // Add more whenever you want:
  // "Protein Bar",
  // "Whey Protein",
];

const SEEN_FILE = 'seen_deals.json';
const DEALS_FILE = 'deals.json';

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function sendTelegramAlert(deal) {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.log("⚠️ Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID in GitHub Secrets.");
    return;
  }

  const cleanQuery = deal.name.split('(')[0].trim();
  const searchUrl = `https://www.swiggy.com/instamart/search?custom_back=true&query=${encodeURIComponent(cleanQuery)}`;

  const text =
    `🎯 <b>${deal.disc}% SNIPER HIT — ${escapeHtml(deal.city.toUpperCase())} (${escapeHtml(deal.platform)})</b>\n` +
    `🔎 <b>Keyword:</b> ${escapeHtml(deal.aisle)}\n\n` +
    `📦 <b>Product:</b> ${escapeHtml(deal.name)}\n` +
    `❌ <b>MRP:</b> <s>₹${deal.mrp}</s>  👉  ✅ <b>NOW: ₹${deal.sell}</b>\n` +
    `💰 <b>You Save:</b> ₹${deal.saved}\n` +
    `⚡ <b>Stock Left:</b> ${escapeHtml(deal.stock)}\n\n` +
    `🛒 <a href="${searchUrl}">Tap to Grab Deal on Instamart →</a>`;

  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: CHAT_ID,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });

  if (!res.ok) {
    console.log(`⚠️ Telegram error (${res.status}):`, await res.text());
  }
}

async function run() {
  console.log("🚀 Launching stealth Chromium for Keyword Sniper...");
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
    ],
  });

  const tempCtx = await browser.newContext();
  const tempPage = await tempCtx.newPage();
  const rawUA = await tempPage.evaluate(() => navigator.userAgent);
  const cleanUA = rawUA.replace(/HeadlessChrome/g, 'Chrome');
  await tempCtx.close();

  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    geolocation: { latitude: 28.4744, longitude: 77.1297 }, // Aya Nagar, New Delhi
    permissions: ['geolocation'],
    userAgent: cleanUA,
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  const encodedLocation = encodeURIComponent(
    JSON.stringify({
      address: "Aya Nagar, New Delhi, Delhi 110047, India",
      lat: 28.4744,
      lng: 77.1297,
      id: "",
      annotation: "Aya Nagar, New Delhi, Delhi 110047, India",
      name: "",
    })
  );

  await context.addCookies([
    { name: 'userLocation', value: encodedLocation, domain: '.swiggy.com', path: '/' },
    { name: 'platform', value: 'web', domain: '.swiggy.com', path: '/' },
    { name: 'subplatform', value: 'dweb', domain: '.swiggy.com', path: '/' },
    { name: 'versionCode', value: '1200', domain: '.swiggy.com', path: '/' },
    { name: 'userLocation', value: encodedLocation, domain: '.instamart.in', path: '/' },
  ]);

  const page = await context.newPage();

  console.log("🌐 Opening Instamart to arm session...");
  try {
    await page.goto('https://www.swiggy.com/instamart', {
      waitUntil: 'networkidle',
      timeout: 35000,
    });
  } catch {
    // Safe to continue if background trackers keep firing
  }
  await page.waitForTimeout(4500);

  const allLiveDeals = [];

  for (const store of STORES) {
    console.log(`\n📍 Scanning Store: ${store.name} (#${store.storeId})`);

    for (const keyword of KEYWORDS) {
      const result = await page.evaluate(
        async ({ store, keyword, MIN_DISCOUNT }) => {
          const normalize = (s) =>
            String(s || '')
              .toLowerCase()
              .replace(/yoghurt/g, 'yogurt')
              .replace(/[^a-z0-9\s]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();

          // Ensures every word in your keyword actually exists in the product title
          const matchesKeyword = (productName, kw) => {
            const normName = normalize(productName);
            const tokens = normalize(kw).split(' ').filter(Boolean);
            return tokens.every((t) => normName.includes(t));
          };

          const extractNum = (val) => {
            if (typeof val === 'number') return val;
            if (typeof val === 'string') return parseFloat(val.replace(/[^0-9.]/g, '')) || 0;
            if (val && typeof val === 'object') {
              for (const k of ['units', 'value', 'amount', 'mrp', 'offerPrice', 'offer_price', 'storePrice', 'store_price']) {
                if (val[k] !== undefined) return extractNum(val[k]);
              }
            }
            return 0;
          };

          const q = encodeURIComponent(keyword);
          const endpoints = [
            {
              method: 'POST',
              url: `${window.location.origin}/api/instamart/search?pageNumber=0&searchResultsOffset=0&limit=40&query=${q}&ageConsent=false&pageType=INSTAMART_SEARCH_PAGE&storeId=${store.storeId}&primaryStoreId=${store.storeId}&secondaryStoreId=${store.secondaryStoreId}`,
              body: JSON.stringify({ facets: {}, sortAttribute: '' }),
            },
            {
              method: 'GET',
              url: `${window.location.origin}/api/instamart/search/v2?offset=0&ageConsent=false&voiceSearchTrackingId=&storeId=${store.storeId}&primaryStoreId=${store.storeId}&secondaryStoreId=${store.secondaryStoreId}&query=${q}`,
              body: null,
            },
          ];

          let raw = null;
          let statusLog = '';

          for (const ep of endpoints) {
            try {
              const opts = {
                method: ep.method,
                cache: 'no-store',
                credentials: 'include',
                headers: {
                  accept: '*/*',
                  'content-type': 'application/json',
                  'x-build-version': '2.393.0',
                },
              };
              if (ep.body) opts.body = ep.body;

              const res = await fetch(ep.url, opts);
              const txt = await res.text();
              statusLog += `[${ep.method} -> HTTP ${res.status} (${txt.length}b)] `;

              if (res.status === 200 && txt.trim().length > 50) {
                raw = JSON.parse(txt);
                break;
              }
            } catch (e) {
              statusLog += `[${ep.method} -> ERR: ${e.message}] `;
            }
          }

          if (!raw) return { found: [], totalMatchedProducts: 0, statusLog };

          const found = [];
          let totalMatchedProducts = 0;

          const hunt = (node) => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node.variations)) {
              const baseName = node.displayName || node.display_name || node.name || 'Unknown';
              for (const v of node.variations) {
                if (!v || typeof v !== 'object') continue;
                const p = v.price || v;
                const mrp = extractNum(p.mrp);
                const sell = extractNum(p.offerPrice ?? p.offer_price ?? p.storePrice ?? p.store_price ?? p.price);
                const qty = v.skuQuantityWithCombo || v.sku_quantity_with_combo || v.quantityDescription || v.quantity || '';
                const name = `${v.displayName || v.display_name || baseName} (${qty})`.replace(/\(\s*\)/g, '').trim();
                const inStock = v.inventory ? (v.inventory.inStock ?? v.inventory.in_stock ?? true) : true;
                const stockQty = v.inventory?.total ?? 'Available';
                const imgId = Array.isArray(v.images) && v.images[0] ? v.images[0] : '';

                if (inStock && matchesKeyword(name, keyword)) {
                  totalMatchedProducts++;
                  if (mrp > 0 && sell > 0 && sell < mrp) {
                    const disc = Math.round(((mrp - sell) / mrp) * 1000) / 10;
                    if (disc >= MIN_DISCOUNT) {
                      found.push({
                        name,
                        aisle: keyword,
                        city: store.name,
                        platform: 'Swiggy Instamart',
                        mrp,
                        sell,
                        disc,
                        saved: mrp - sell,
                        stock: stockQty,
                        image: imgId ? `https://instamart-media-assets.swiggy.com/swiggy/image/upload/fl_lossy,f_auto,q_auto,h_400/${imgId}` : '',
                        updatedAt: new Date().toISOString(),
                      });
                    }
                  }
                }
              }
              return;
            }
            for (const key of Object.keys(node)) hunt(node[key]);
          };

          hunt(raw);
          return { found, totalMatchedProducts, statusLog };
        },
        { store, keyword, MIN_DISCOUNT }
      );

      console.log(`   🔎 "${keyword}" -> ${result.statusLog}| Matched SKUs: ${result.totalMatchedProducts} | >=${MIN_DISCOUNT}% Hits: ${result.found.length}`);
      allLiveDeals.push(...result.found);
      await page.waitForTimeout(1200);
    }
  }

  await browser.close();

  // Deduplicate per store + product
  const uniqueMap = new Map();
  for (const d of allLiveDeals) {
    const key = `${d.city}__${d.name}`;
    if (!uniqueMap.has(key) || d.sell < uniqueMap.get(key).sell) {
      uniqueMap.set(key, d);
    }
  }
  const finalDeals = Array.from(uniqueMap.values()).sort((a, b) => b.disc - a.disc);

  let seenMemory = {};
  if (fs.existsSync(SEEN_FILE)) {
    try {
      seenMemory = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8'));
    } catch {
      seenMemory = {};
    }
  }

  let alertsSent = 0;
  for (const deal of finalDeals) {
    const memKey = `${deal.city}__${deal.name}`;
    if (!seenMemory[memKey] || deal.sell < seenMemory[memKey]) {
      await sendTelegramAlert(deal);
      seenMemory[memKey] = deal.sell;
      alertsSent++;
      await new Promise((r) => setTimeout(r, 600));
    }
  }

  fs.writeFileSync(SEEN_FILE, JSON.stringify(seenMemory, null, 2));
  fs.writeFileSync(
    DEALS_FILE,
    JSON.stringify({ lastUpdated: new Date().toISOString(), count: finalDeals.length, deals: finalDeals }, null, 2)
  );

  console.log(`\n✅ Sniper Sweep Complete! Total >=${MIN_DISCOUNT}% hits: ${finalDeals.length} | New Telegram alerts: ${alertsSent}`);
}

run().catch((err) => {
  console.error("❌ Fatal error:", err);
  process.exit(1);
});
