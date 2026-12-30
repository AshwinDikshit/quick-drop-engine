import { chromium } from 'playwright';
import fs from 'fs';

// ==========================================
// 1. CONTROL PANEL (9 Targets × 3 Stores)
// ==========================================
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const TARGETS = [
  { keyword: "High Protein Paneer", minDiscount: 50 },
  { keyword: "Greek Yogurt", minDiscount: 50 },
  { keyword: "Protein Bar", minDiscount: 50 },
  { keyword: "Whey Protein", minDiscount: 50 },
  { keyword: "Peanut Butter", minDiscount: 55 },
  { keyword: "High Protein Eggs", minDiscount: 50 },
  { keyword: "Protein Chips", minDiscount: 59 },
  { keyword: "Lays", minDiscount: 59 },
  {
    keyword: "Fruits",
    minDiscount: 60,
    pages: 2,
    skipNameFilter: true,
    excludeWords: [
      "juice", "jam", "cake", "candy", "jelly", "biscuit", "cookie", "rusk",
      "face", "wash", "cream", "soap", "shampoo", "scrub", "serum", "mask", "lotion",
      "drink", "squash", "syrup", "tea", "ice", "curd",
      "milk", "shake", "dry", "nut", "nuts", "almond", "cashew", "raisin", "pistachio",
      "walnut", "muesli", "oats", "cereal", "chocolate", "toffee", "gummy", "gum",
      "pickle", "chutney", "sauce", "vinegar", "powder", "bar", "wafer"
    ],
  },
];

// Scanned AND alerted in this exact order — Aya Nagar hits Telegram first!
const INSTAMART_STORES = [
  { name: "Aya Nagar", storeId: "1404592", secondaryStoreId: "1404592" },
  { name: "Nawada", storeId: "1405027", secondaryStoreId: "1405027" },
  { name: "Gurgaon (S1)", storeId: "1402609", secondaryStoreId: "1395428" },
];

const AYA_NAGAR_GPS = { lat: 28.4795041, lon: 77.1295325 };
const INSTAMART_COOLDOWN_MS = 22000;
const ALERT_COOLDOWN_HOURS = 6;
const SEEN_FILE = 'seen_deals.json';
const DEALS_FILE = 'deals.json';

// ==========================================
// 2. HELPERS
// ==========================================
function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/yoghurt/g, 'yogurt')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesTarget(searchableText, displayName, target) {
  const normSearch = normalize(searchableText);
  const normDisplay = normalize(displayName);

  if (target.excludeWords && target.excludeWords.length > 0) {
    const blocked = target.excludeWords.some((w) => {
      const re = new RegExp(`\\b${w}\\b`, 'i');
      return re.test(normDisplay);
    });
    if (blocked) return false;
  }

  if (target.skipNameFilter) return true;

  const tokens = normalize(target.keyword).split(' ').filter(Boolean);
  return tokens.every((t) => {
    const singular = t.endsWith('s') && t.length > 3 && t !== 'lays' ? t.slice(0, -1) : t;
    return normSearch.includes(t) || normSearch.includes(singular);
  });
}

function extractNum(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string') {
    const m = val.replace(/,/g, '').match(/\d+(\.\d+)?/);
    return m ? parseFloat(m[0]) : 0;
  }
  if (val && typeof val === 'object') {
    if (val.units !== undefined) {
      const u = extractNum(val.units);
      const n = val.nanos ? Number(val.nanos) / 1e9 : 0;
      return u + n;
    }
    for (const k of ['text', 'value', 'amount', 'mrp', 'offerPrice', 'offer_price', 'storePrice', 'store_price']) {
      if (val[k] !== undefined) {
        const num = extractNum(val[k]);
        if (num > 0) return num;
      }
    }
  }
  return 0;
}

function getBestSellPrice(priceObj) {
  if (!priceObj || typeof priceObj !== 'object') return 0;
  const candidates = [
    extractNum(priceObj.offerPrice),
    extractNum(priceObj.offer_price),
    extractNum(priceObj.storePrice),
    extractNum(priceObj.store_price),
    extractNum(priceObj.sellingPrice),
    extractNum(priceObj.selling_price),
    extractNum(priceObj.price),
  ].filter((n) => n > 0);
  return candidates.length > 0 ? Math.min(...candidates) : 0;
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
// 3. SWIGGY INSTAMART SCANNER (Instant Store-by-Store Alerts)
// ==========================================
async function scanInstamart(browser, cleanUA, onStoreComplete) {
  console.log(`\n🟠 === SWIGGY INSTAMART (24/7 — ${INSTAMART_STORES.length} Stores × ${TARGETS.length} Targets) ===`);
  const allDeals = [];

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

  const warmSession = async () => {
    try {
      await page.goto('https://instamart.in/', { waitUntil: 'networkidle', timeout: 30000 });
    } catch (e) {
      // Analytics scripts keep network open; safe to continue
    }
    await page.waitForTimeout(4000);
  };

  await warmSession();

  const fetchSearch = async (store, keyword, pageIdx, searchOffset) => {
    return await page.evaluate(async ({ store, keyword, pageIdx, searchOffset }) => {
      const url = `${window.location.origin}/api/instamart/search/v2?offset=${pageIdx}&ageConsent=false&voiceSearchTrackingId=&storeId=${store.storeId}&primaryStoreId=${store.storeId}&secondaryStoreId=${store.secondaryStoreId}`;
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
            query: keyword.toLowerCase(),
            search_results_offset: String(searchOffset),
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
    }, { store, keyword, pageIdx, searchOffset });
  };

  let isFirstRequest = true;

  for (let sIdx = 0; sIdx < INSTAMART_STORES.length; sIdx++) {
    const store = INSTAMART_STORES[sIdx];
    const storeDeals = [];

    if (sIdx === 2) {
      console.log("\n   🔄 Refreshing Instamart session token before Gurgaon store...");
      await warmSession();
    }

    console.log(`\n   📍 Store: ${store.name} (#${store.storeId})`);

    for (const target of TARGETS) {
      const maxPages = target.pages || 1;
      let searchOffset = "0";
      let matchedCount = 0;
      let oosCount = 0;
      let hitCount = 0;
      const topMatches = [];
      const seenInTarget = new Set();
      const statusLogs = [];

      for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
        if (!isFirstRequest) {
          await page.waitForTimeout(INSTAMART_COOLDOWN_MS);
        }
        isFirstRequest = false;

        let res = await fetchSearch(store, target.keyword, pageIdx, searchOffset);
        if (!res.ok) {
          console.log(`      ⏳ Short/rate-limit reply on "${target.keyword}" p${pageIdx} (${res.status}) — cooling 25s & retrying...`);
          await page.waitForTimeout(25000);
          res = await fetchSearch(store, target.keyword, pageIdx, searchOffset);
        }

        statusLogs.push(`p${pageIdx}:${res.status}`);
        if (!res.ok || !res.raw) break;

        const hunt = (node) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node.variations)) {
            const baseName = node.displayName || node.display_name || node.name || '';
            const parentBrand = node.brand || node.brandName || node.brand_name || '';

            for (const v of node.variations) {
              if (!v || typeof v !== 'object') continue;
              const p = v.price || v;
              const mrp = extractNum(p.mrp);
              const sell = getBestSellPrice(p);
              const qty = v.skuQuantityWithCombo || v.sku_quantity_with_combo || v.quantityDescription || v.quantity || '';

              const brand = v.brand || v.brandName || v.brand_name || parentBrand || '';
              const vName = v.displayName || v.display_name || '';
              const shortDesc = v.shortDescription || v.short_description || v.meta?.shortDescription || '';

              let fullName = baseName;
              if (vName && !normalize(vName).includes(normalize(baseName))) {
                fullName = baseName ? `${baseName} ${vName}` : vName;
              } else if (vName) {
                fullName = vName;
              }
              if (brand && !normalize(fullName).includes(normalize(brand))) {
                fullName = `${brand} ${fullName}`.trim();
              }

              const name = `${fullName || 'Unknown'} (${qty})`.replace(/\(\s*\)/g, '').trim();
              const searchable = `${fullName} ${shortDesc} ${qty}`;

              const inv = v.inventory || {};
              const inStock = (inv.inStock ?? inv.in_stock ?? v.inStock ?? v.in_stock ?? v.is_avail ?? v.isAvail ?? true) !== false;
              const stockQty = inv.total ?? 'Available';
              const imgId = Array.isArray(v.images) && v.images[0] ? v.images[0] : '';

              if (matchesTarget(searchable, name, target) && mrp > 0 && sell > 0) {
                const dedupKey = `${name}_${sell}`;
                if (seenInTarget.has(dedupKey)) continue;
                seenInTarget.add(dedupKey);

                if (!inStock) {
                  oosCount++;
                  continue;
                }

                matchedCount++;
                const disc = Math.round(((mrp - sell) / mrp) * 1000) / 10;
                topMatches.push({ name, sell: Math.round(sell), mrp: Math.round(mrp), disc });

                if (sell < mrp && disc >= target.minDiscount) {
                  hitCount++;
                  const cleanQ = name.split('(')[0].trim();
                  storeDeals.push({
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

        const nextOff = res.raw?.data?.searchResultsOffset || res.raw?.data?.pageOffset?.nextOffset;
        if (nextOff && String(nextOff) !== "0" && String(nextOff) !== String(searchOffset)) {
          searchOffset = String(nextOff);
        } else {
          break;
        }
      }

      topMatches.sort((a, b) => b.disc - a.disc);
      const topSummary = topMatches
        .slice(0, 2)
        .map((m) => `${m.name} ₹${m.sell}/${m.mrp} (${m.disc}%)`)
        .join(' | ');

      console.log(`      🔎 "${target.keyword}" (≥${target.minDiscount}%) -> [${statusLogs.join(', ')}] | In-Stock: ${matchedCount} (OOS: ${oosCount}) | Hits: ${hitCount}${topSummary ? ` | Top: ${topSummary}` : ''}`);
    }

    // Fire Telegram alerts IMMEDIATELY as soon as this store finishes!
    if (onStoreComplete) {
      await onStoreComplete(store.name, storeDeals);
    }
    allDeals.push(...storeDeals);
  }

  await context.close();
  return allDeals;
}

// ==========================================
// 4. MASTER RUNNER
// ==========================================
async function run() {
  console.log("🚀 Launching QuickDrop Instamart Sniper (Priority Order: Aya Nagar First)...");

  let seenMemory = {};
  if (fs.existsSync(SEEN_FILE)) {
    try {
      seenMemory = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8'));
    } catch (e) {
      seenMemory = {};
    }
  }

  const cooldownMs = ALERT_COOLDOWN_HOURS * 60 * 60 * 1000;
  let alertsSent = 0;

  const handleStoreAlerts = async (storeName, rawStoreDeals) => {
    const storeMap = new Map();
    for (const d of rawStoreDeals) {
      const key = `${d.platform}__${d.city}__${d.name}`;
      if (!storeMap.has(key) || d.sell < storeMap.get(key).sell) {
        storeMap.set(key, d);
      }
    }
    const sortedStoreDeals = Array.from(storeMap.values()).sort((a, b) => b.disc - a.disc);
    const nowMs = Date.now();

    for (const deal of sortedStoreDeals) {
      const memKey = `${deal.platform}__${deal.city}__${deal.name}`;
      const prev = seenMemory[memKey];
      const prevPrice = typeof prev === 'number' ? prev : prev?.price;
      const prevTs = typeof prev === 'number' ? 0 : (prev?.ts || 0);
      const expired = (nowMs - prevTs) >= cooldownMs;

      if (!prevPrice || expired || deal.sell < prevPrice) {
        console.log(`   📣 Sending INSTANT alert [${storeName}]: ${deal.name} ₹${deal.sell}/${deal.mrp} (${deal.disc}%)`);
        await sendTelegramAlert(deal);
        seenMemory[memKey] = { price: deal.sell, ts: nowMs };
        alertsSent++;
        await new Promise((r) => setTimeout(r, 600));
      } else {
        console.log(`   🔇 Skipped [${storeName}] (already alerted at ₹${prevPrice} within ${ALERT_COOLDOWN_HOURS}h): ${deal.name} ₹${deal.sell}`);
      }
    }

    fs.writeFileSync(SEEN_FILE, JSON.stringify(seenMemory, null, 2));
  };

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
    allLiveDeals = await scanInstamart(browser, cleanUA, handleStoreAlerts);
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
