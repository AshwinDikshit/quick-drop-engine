import { chromium } from 'playwright';
import fs from 'fs';

// ==========================================
// 1. CONTROL PANEL (Your 8 Products + Custom %)
// ==========================================
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const TARGETS = [
  { keyword: "High Protein Paneer", minDiscount: 50 },
  { keyword: "Greek Yogurt", minDiscount: 50 },
  { keyword: "Protein Bar", minDiscount: 50 },
  { keyword: "Whey Protein", minDiscount: 50 },
  { keyword: "Peanut Butter", minDiscount: 50 },
  { keyword: "High Protein Eggs", minDiscount: 55 },
  { keyword: "Kiwi", minDiscount: 65 },
  { keyword: "Banana", minDiscount: 65 },
  { keyword: "High Protein Chips", minDiscount: 59 },
  { keyword: "Lays", minDiscount: 59 },
  { keyword: "Fruits", minDiscount: 70 },
];

// All 4 Instamart stores active 24/7 (Aya Nagar time limit removed)
const INSTAMART_STORES = [
  { name: "Aya Nagar", storeId: "1404592", secondaryStoreId: "1404592" },
  { name: "Nawada", storeId: "1405027", secondaryStoreId: "1405027" },
  { name: "Gurgaon (S1)", storeId: "1402609", secondaryStoreId: "1395428" },
  { name: "Gurgaon (S2)", storeId: "1395428", secondaryStoreId: "1402609" },
];

const AYA_NAGAR_GPS = { lat: 28.4795041, lon: 77.1295325 };
const INSTAMART_COOLDOWN_MS = 22000; // Beats Swiggy's 3-req/min rate limit
const ALERT_COOLDOWN_HOURS = 6;      // Re-alerts same deal if still live after 6 hrs
const SEEN_FILE = 'seen_deals.json';
const DEALS_FILE = 'deals.json';

// ==========================================
// 2. HELPERS
// ==========================================
function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/yoghurt/g, 'yogurt')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Checks that EVERY word in your keyword exists ANYWHERE inside the item name
// (handles singular/plural like egg/eggs, kiwi/kiwis, banana/bananas)
function matchesKeyword(productName, kw) {
  const normName = normalize(productName);
  const tokens = normalize(kw).split(' ').filter(Boolean);
  return tokens.every((t) => {
    const singular = t.endsWith('s') && t.length > 3 ? t.slice(0, -1) : t;
    return normName.includes(t) || normName.includes(singular);
  });
}

function extractNum(val) {
  if (typeof val === 'number') return val;
  if (typeof val === 'string') return parseFloat(val.replace(/[^0-9.]/g, '')) || 0;
  if (val && typeof val === 'object') {
    for (const k of ['text', 'units', 'value', 'amount', 'mrp', 'offerPrice', 'offer_price', 'storePrice', 'store_price']) {
      if (val[k] !== undefined) return extractNum(val[k]);
    }
  }
  return 0;
}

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

  const text =
    `🎯 <b>${deal.disc}% SNIPER HIT — ${escapeHtml(deal.city.toUpperCase())} (${escapeHtml(deal.platform)})</b>\n` +
    `🔎 <b>Target:</b> ${escapeHtml(deal.aisle)} (≥${deal.minDiscount}%)\n\n` +
    `📦 <b>Product:</b> ${escapeHtml(deal.name)}\n` +
    `❌ <b>MRP:</b> <s>₹${deal.mrp}</s>  👉  ✅ <b>NOW: ₹${deal.sell}</b>\n` +
    `💰 <b>You Save:</b> ₹${deal.saved}\n` +
    `⚡ <b>Stock Left:</b> ${escapeHtml(deal.stock)}\n\n` +
    `🛒 <a href="${deal.url}">Tap to Grab Deal on ${escapeHtml(deal.platform)} →</a>`;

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

// ==========================================
// 3. SWIGGY INSTAMART SCANNER (24/7)
// ==========================================
async function scanInstamart(browser, cleanUA) {
  console.log("\n🟠 === SWIGGY INSTAMART (24/7 — 4 Stores × 8 Targets) ===");
  const deals = [];

  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    geolocation: { latitude: AYA_NAGAR_GPS.lat, longitude: AYA_NAGAR_GPS.lon },
    permissions: ['geolocation'],
    userAgent: cleanUA,
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  const encodedLoc = encodeURIComponent(
    JSON.stringify({
      address: "Aya Nagar Extn, Aya Nagar, New Delhi, Delhi 110047, India",
      lat: AYA_NAGAR_GPS.lat,
      lng: AYA_NAGAR_GPS.lon,
      id: "",
      annotation: "Aya Nagar Extn, Aya Nagar, New Delhi, Delhi 110047, India",
      name: "",
    })
  );

  await context.addCookies([
    { name: 'userLocation', value: encodedLoc, domain: '.instamart.in', path: '/' },
    { name: 'platform', value: 'web', domain: '.instamart.in', path: '/' },
    { name: 'subplatform', value: 'dweb', domain: '.instamart.in', path: '/' },
    { name: 'versionCode', value: '1200', domain: '.instamart.in', path: '/' },
    { name: 'userLocation', value: encodedLoc, domain: '.swiggy.com', path: '/' },
  ]);

  const page = await context.newPage();
  try {
    await page.goto('https://instamart.in/', { waitUntil: 'networkidle', timeout: 30000 });
  } catch (e) {
    // Analytics scripts keep network open; safe to continue
  }
  await page.waitForTimeout(4000);

  const fetchSearch = async (store, target) => {
    return await page.evaluate(async ({ store, target }) => {
      const url = `${window.location.origin}/api/instamart/search/v2?offset=0&ageConsent=false&voiceSearchTrackingId=&storeId=${store.storeId}&primaryStoreId=${store.storeId}&secondaryStoreId=${store.secondaryStoreId}`;
      try {
        const r = await fetch(url, {
          method: 'POST',
          cache: 'no-store',
          credentials: 'include',
          headers: {
            accept: '*/*',
            'content-type': 'application/json',
            'x-build-version': '2.399.0',
          },
          body: JSON.stringify({
            facets: [],
            sortAttribute: "",
            query: target.keyword.toLowerCase(),
            search_results_offset: "0",
            page_type: "INSTAMART_SEARCH_PAGE",
            is_pre_search_tag: false,
          }),
        });
        const txt = await r.text();
        if (r.status !== 200 || txt.trim().length < 200) {
          return { ok: false, status: `HTTP ${r.status} (${txt.length}b)`, raw: null };
        }
        return { ok: true, status: `HTTP 200 (${txt.length}b)`, raw: JSON.parse(txt) };
      } catch (e) {
        return { ok: false, status: `ERR: ${e.message}`, raw: null };
      }
    }, { store, target });
  };

  let isFirstRequest = true;

  for (const store of INSTAMART_STORES) {
    console.log(`\n   📍 Store: ${store.name} (#${store.storeId})`);

    for (const target of TARGETS) {
      if (!isFirstRequest) {
        await page.waitForTimeout(INSTAMART_COOLDOWN_MS);
      }
      isFirstRequest = false;

      let res = await fetchSearch(store, target);
      if (!res.ok) {
        console.log(`      ⏳ Rate limit (${res.status}) — cooling 25s & retrying...`);
        await page.waitForTimeout(25000);
        res = await fetchSearch(store, target);
      }

      let matchedCount = 0;
      let oosCount = 0;
      let hitCount = 0;
      let bestSample = '';
      let bestDisc = -1;

      if (res.ok && res.raw) {
        const hunt = (node) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node.variations)) {
            const baseName = node.displayName || node.display_name || node.name || '';
            for (const v of node.variations) {
              if (!v || typeof v !== 'object') continue;
              const p = v.price || v;
              const mrp = extractNum(p.mrp);
              const sell = extractNum(p.offerPrice ?? p.offer_price ?? p.storePrice ?? p.store_price ?? p.price);
              const qty = v.skuQuantityWithCombo || v.sku_quantity_with_combo || v.quantityDescription || v.quantity || '';

              // Keep BOTH parent product name + variation name so words like "Kiwi" are never lost
              const vName = v.displayName || v.display_name || '';
              let fullName = baseName;
              if (vName && !normalize(vName).includes(normalize(baseName))) {
                fullName = baseName ? `${baseName} ${vName}` : vName;
              } else if (vName) {
                fullName = vName;
              }
              const name = `${fullName || 'Unknown'} (${qty})`.replace(/\(\s*\)/g, '').trim();

              const inStock = v.inventory ? (v.inventory.inStock ?? v.inventory.in_stock ?? true) : true;
              const stockQty = v.inventory?.total ?? 'Available';
              const imgId = Array.isArray(v.images) && v.images[0] ? v.images[0] : '';

              if (matchesKeyword(name, target.keyword) && mrp > 0 && sell > 0) {
                if (!inStock) {
                  oosCount++;
                  continue;
                }
                matchedCount++;
                const disc = Math.round(((mrp - sell) / mrp) * 1000) / 10;
                if (disc > bestDisc) {
                  bestDisc = disc;
                  bestSample = `${name} ₹${sell}/${mrp} (${disc}%)`;
                }
                if (sell < mrp && disc >= target.minDiscount) {
                  hitCount++;
                  const cleanQ = name.split('(')[0].trim();
                  deals.push({
                    name,
                    aisle: target.keyword,
                    minDiscount: target.minDiscount,
                    city: store.name,
                    platform: 'Swiggy Instamart',
                    mrp: Math.round(mrp),
                    sell: Math.round(sell),
                    disc,
                    saved: Math.round(mrp - sell),
                    stock: stockQty,
                    image: imgId ? `https://instamart-media-assets.swiggy.com/swiggy/image/upload/fl_lossy,f_auto,q_auto,h_400/${imgId}` : '',
                    url: `https://instamart.in/search?custom_back=true&query=${encodeURIComponent(cleanQ)}`,
                    updatedAt: new Date().toISOString(),
                  });
                }
              }
            }
            return;
          }
          for (const k of Object.keys(node)) hunt(node[k]);
        };
        hunt(res.raw);
      }

      console.log(`      🔎 "${target.keyword}" (≥${target.minDiscount}%) -> ${res.status} | In-Stock: ${matchedCount} (OOS: ${oosCount}) | Hits: ${hitCount}${bestSample ? ` | Best: ${bestSample}` : ''}`);
    }
  }

  await context.close();
  return deals;
}

// ==========================================
// 4. MASTER RUNNER
// ==========================================
async function run() {
  console.log("🚀 Launching QuickDrop Instamart Sniper...");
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
  const cleanUA = (await tempPage.evaluate(() => navigator.userAgent)).replace(/HeadlessChrome/g, 'Chrome');
  await tempCtx.close();

  let allLiveDeals = [];
  try {
    allLiveDeals = await scanInstamart(browser, cleanUA);
  } catch (err) {
    console.error("❌ Instamart scan failed:", err.message);
  }

  await browser.close();

  const uniqueMap = new Map();
  for (const d of allLiveDeals) {
    const key = `${d.platform}__${d.city}__${d.name}`;
    if (!uniqueMap.has(key) || d.sell < uniqueMap.get(key).sell) {
      uniqueMap.set(key, d);
    }
  }
  const finalDeals = Array.from(uniqueMap.values()).sort((a, b) => b.disc - a.disc);

  let seenMemory = {};
  if (fs.existsSync(SEEN_FILE)) {
    try {
      seenMemory = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8'));
    } catch (e) {
      seenMemory = {};
    }
  }

  const nowMs = Date.now();
  const cooldownMs = ALERT_COOLDOWN_HOURS * 60 * 60 * 1000;
  let alertsSent = 0;

  for (const deal of finalDeals) {
    const memKey = `${deal.platform}__${deal.city}__${deal.name}`;
    const prev = seenMemory[memKey];
    const prevPrice = typeof prev === 'number' ? prev : prev?.price;
    const prevTs = typeof prev === 'number' ? 0 : (prev?.ts || 0);
    const expired = (nowMs - prevTs) >= cooldownMs;

    if (!prevPrice || expired || deal.sell < prevPrice) {
      console.log(`   📣 Sending Telegram alert: ${deal.city} | ${deal.name} ₹${deal.sell}/${deal.mrp} (${deal.disc}%)`);
      await sendTelegramAlert(deal);
      seenMemory[memKey] = { price: deal.sell, ts: nowMs };
      alertsSent++;
      await new Promise((r) => setTimeout(r, 600));
    } else {
      console.log(`   🔇 Skipped (already alerted at ₹${prevPrice} within last ${ALERT_COOLDOWN_HOURS}h): ${deal.city} | ${deal.name} ₹${deal.sell}`);
    }
  }

  fs.writeFileSync(SEEN_FILE, JSON.stringify(seenMemory, null, 2));
  fs.writeFileSync(
    DEALS_FILE,
    JSON.stringify({ lastUpdated: new Date().toISOString(), count: finalDeals.length, deals: finalDeals }, null, 2)
  );

  console.log(`\n✅ DONE! Total live hits: ${finalDeals.length} | New Telegram alerts fired: ${alertsSent}`);
}

run().catch((err) => {
  console.error("❌ Fatal error:", err);
  process.exit(1);
});

// === END OF FILE ===
