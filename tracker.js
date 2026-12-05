import { chromium } from 'playwright';
import fs from 'fs';

// ==========================================
// 1. CONFIGURATION
// ==========================================
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const MIN_DISCOUNT = 60;

// Ready for Upgrade 2: We will drop Delhi, Mumbai, Bengaluru, Hyderabad & Pune right here!
const CITIES = [
  {
    name: "Gurugram",
    storeId: "1402609",
    secondaryStoreId: "1398454",
  },
];

const CATEGORIES = [
  { name: "Protein & Sports", layoutId: "31731" },
  { name: "Electronics & Cables", layoutId: "32826" },
  { name: "Skincare & Grooming", layoutId: "38952" },
  { name: "Home & Kitchen", layoutId: "38444" },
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
    `🚨 <b>${deal.disc}% PRICE DROP — ${escapeHtml(deal.city.toUpperCase())} (${escapeHtml(deal.platform)})</b>\n` +
    `🏷️ <b>Aisle:</b> ${escapeHtml(deal.aisle)}\n\n` +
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
  console.log("🚀 Launching stealth Chromium...");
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
    geolocation: { latitude: 28.42210381778555, longitude: 77.0718319276474 },
    permissions: ['geolocation'],
    userAgent: cleanUA,
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  const encodedLocation = encodeURIComponent(
    JSON.stringify({
      address: "Block F, Sector 57, Gurugram, Haryana 122011, India",
      lat: 28.42210381778555,
      lng: 77.0718319276474,
      id: "",
      annotation: "Block F, Sector 57, Gurugram, Haryana 122011, India",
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

  console.log("🌐 Opening Instamart and waiting for security pass...");
  try {
    await page.goto('https://www.swiggy.com/instamart', {
      waitUntil: 'networkidle',
      timeout: 35000,
    });
  } catch {
    // Analytics scripts can keep network active; safe to continue
  }
  await page.waitForTimeout(5000);

  const allLiveDeals = [];

  for (const city of CITIES) {
    console.log(`\n📍 Scanning City: ${city.name} (Store #${city.storeId})`);

    for (const cat of CATEGORIES) {
      console.log(`   🔎 Aisle: ${cat.name} (layoutId: ${cat.layoutId})...`);

      const aisleDeals = await page.evaluate(
        async ({ city, cat, MIN_DISCOUNT }) => {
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

          const found = [];
          const logs = [];

          for (const offset of [0, 1]) {
            const url = `${window.location.origin}/api/instamart/campaign/mxn/v2?layoutId=${cat.layoutId}&offset=${offset}&customerPage=STORES_MxN_46&metaInfo=&storeId=${city.storeId}&primaryStoreId=${city.storeId}&secondaryStoreId=${city.secondaryStoreId || city.storeId}`;
            try {
              const res = await fetch(url, {
                method: 'GET',
                cache: 'no-store',
                credentials: 'include',
                headers: {
                  accept: '*/*',
                  'content-type': 'application/json',
                  'x-build-version': '2.393.0',
                },
              });

              const rawText = await res.text();
              if (res.status !== 200 || !rawText || rawText.trim().length === 0) {
                logs.push(`offset=${offset} -> HTTP ${res.status} (${rawText.length}b)`);
                continue;
              }

              let raw;
              try {
                raw = JSON.parse(rawText);
              } catch {
                logs.push(`offset=${offset} -> NOT JSON`);
                continue;
              }

              logs.push(`offset=${offset} -> 200 OK`);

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

                    if (mrp > 0 && sell > 0 && sell < mrp && inStock) {
                      const disc = Math.round(((mrp - sell) / mrp) * 1000) / 10;
                      if (disc >= MIN_DISCOUNT) {
                        found.push({
                          name,
                          aisle: cat.name,
                          city: city.name,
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
                  return;
                }
                for (const key of Object.keys(node)) hunt(node[key]);
              };

              hunt(raw);
            } catch (err) {
              logs.push(`offset=${offset} -> ERR: ${err.message}`);
            }
            await new Promise((r) => setTimeout(r, 1500));
          }
          return { found, logs };
        },
        { city, cat, MIN_DISCOUNT }
      );

      console.log(`      ↳ ${aisleDeals.logs.join(' | ')} | Deals: ${aisleDeals.found.length}`);
      allLiveDeals.push(...aisleDeals.found);
    }
  }

  await browser.close();

  // Deduplicate per city + product for the website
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

  // Deduplicate Telegram alerts by product name so city-wide drops don't spam 5x
  let alertsSent = 0;
  for (const deal of finalDeals) {
    if (!seenMemory[deal.name] || deal.sell < seenMemory[deal.name]) {
      await sendTelegramAlert(deal);
      seenMemory[deal.name] = deal.sell;
      alertsSent++;
      await new Promise((r) => setTimeout(r, 600));
    }
  }

  fs.writeFileSync(SEEN_FILE, JSON.stringify(seenMemory, null, 2));
  fs.writeFileSync(
    DEALS_FILE,
    JSON.stringify({ lastUpdated: new Date().toISOString(), count: finalDeals.length, deals: finalDeals }, null, 2)
  );

  console.log(`\n✅ Done! Total live 60%+ deals: ${finalDeals.length} | New Telegram alerts fired: ${alertsSent}`);
}

run().catch((err) => {
  console.error("❌ Fatal error:", err);
  process.exit(1);
});
