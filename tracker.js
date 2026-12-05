import { chromium } from 'playwright';
import fs from 'fs';

// ==========================================
// 1. SNIPER CONTROL PANEL (Per-Product %!)
// ==========================================
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

// Set a custom minDiscount % for EVERY product you track:
const TARGETS = [
  { keyword: "High Protein Paneer", minDiscount: 50 },
  { keyword: "Greek Yogurt", minDiscount: 50 },
];

const AYA_NAGAR_GPS = {
  name: "Aya Nagar",
  lat: 28.4795041,
  lon: 77.1295325,
};

// Your 4 Instamart Dark Stores
const INSTAMART_STORES = [
  { name: "Aya Nagar", storeId: "1404592", secondaryStoreId: "1404592" },
  { name: "Nawada", storeId: "1405027", secondaryStoreId: "1405027" },
  { name: "Gurgaon (S1)", storeId: "1402609", secondaryStoreId: "1395428" },
  { name: "Gurgaon (S2)", storeId: "1395428", secondaryStoreId: "1402609" },
];

const INSTAMART_COOLDOWN_MS = 11500; // Beats Swiggy's 10-second rate limit!
const SEEN_FILE = 'seen_deals.json';
const DEALS_FILE = 'deals.json';

// ==========================================
// 2. SHARED HELPERS
// ==========================================
function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/yoghurt/g, 'yogurt')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesKeyword(productName, kw) {
  const normName = normalize(productName);
  const tokens = normalize(kw).split(' ').filter(Boolean);
  return tokens.every((t) => normName.includes(t));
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

async function createStealthContext(browser, cleanUA) {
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
  return context;
}

// ==========================================
// 3. PLATFORM 1: SWIGGY INSTAMART (With 11.5s Cooldown)
// ==========================================
async function scanInstamart(browser, cleanUA) {
  console.log("\n🟠 === PLATFORM 1: SWIGGY INSTAMART ===");
  const deals = [];
  const context = await createStealthContext(browser, cleanUA);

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
  } catch {}
  await page.waitForTimeout(4000);

  const fetchInstamartSearch = async (store, target) => {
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
          return { ok: false, status: `HTTP ${r.status} (${txt.length}b: ${txt.slice(0, 80)})`, raw: null };
        }
        return { ok: true, status: `HTTP 200 (${txt.length}b)`, raw: JSON.parse(txt) };
      } catch (e) {
        return { ok: false, status: `ERR: ${e.message}`, raw: null };
      }
    }, { store, target });
  };

  let isFirstRequest = true;

  for (const store of INSTAMART_STORES) {
    console.log(`   📍 Store: ${store.name} (#${store.storeId})`);
    for (const target of TARGETS) {
      if (!isFirstRequest) {
        await page.waitForTimeout(INSTAMART_COOLDOWN_MS);
      }
      isFirstRequest = false;

      let res = await fetchInstamartSearch(store, target);

      // Auto-retry once after 12s if we still hit a tiny rate-limit response
      if (!res.ok) {
        console.log(`      ⏳ Rate-limit/short reply (${res.status}) — waiting 12s & retrying once...`);
        await page.waitForTimeout(12000);
        res = await fetchInstamartSearch(store, target);
      }

      let matchedCount = 0;
      let oosCount = 0;
      let hitCount = 0;
      let bestSample = '';
      let bestDisc = -1;
      const topReturnedNames = [];

      if (res.ok && res.raw) {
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

              if (topReturnedNames.length < 3) topReturnedNames.push(`${name}${inStock ? '' : ' [OOS]'}`);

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

      let extra = bestSample ? ` | Best: ${bestSample}` : '';
      if (matchedCount === 0 && topReturnedNames.length > 0) {
        extra = ` | Top items returned: ${topReturnedNames.join(' ; ')}`;
      }
      console.log(`      🔎 "${target.keyword}" -> ${res.status} | In-Stock: ${matchedCount} (OOS: ${oosCount}) | ≥${target.minDiscount}% Hits: ${hitCount}${extra}`);
    }
  }

  await context.close();
  return deals;
}

// ==========================================
// 4. PLATFORM 2: BLINKIT (X-Ray Check)
// ==========================================
async function scanBlinkit(browser, cleanUA) {
  console.log("\n🟡 === PLATFORM 2: BLINKIT (X-Ray Check) ===");
  const context = await createStealthContext(browser, cleanUA);
  const page = await context.newPage();

  try {
    const resp = await page.goto('https://blinkit.com/', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(3000);
    console.log(`   🧭 Blinkit HTTP: ${resp?.status()} | Title: "${await page.title()}" | URL: ${page.url()}`);
  } catch (e) {
    console.log(`   ⚠️ Blinkit load failed: ${e.message}`);
  }

  await context.close();
  return [];
}

// ==========================================
// 5. PLATFORM 3: ZEPTO (Aya Nagar + X-Ray)
// ==========================================
async function scanZepto(browser, cleanUA) {
  console.log("\n🟣 === PLATFORM 3: ZEPTO (Aya Nagar) ===");
  const deals = [];
  const context = await createStealthContext(browser, cleanUA);
  const page = await context.newPage();

  try {
    const resp = await page.goto('https://www.zepto.com/', { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(4000);
    console.log(`   🧭 Zepto Home HTTP: ${resp?.status()} | Title: "${await page.title()}" | URL: ${page.url()}`);

    // Try setting Aya Nagar location if Zepto shows a location box
    const locTrigger = page.locator('button:has-text("Select Location"), button:has-text("Use Current Location"), button:has-text("Detect")').first();
    if (await locTrigger.isVisible({ timeout: 2000 }).catch(() => false)) {
      await locTrigger.click().catch(() => {});
      await page.waitForTimeout(2000);
      const locInput = page.locator('input[placeholder*="address" i], input[placeholder*="location" i], input[placeholder*="area" i]').first();
      if (await locInput.isVisible({ timeout: 2000 }).catch(() => false)) {
        await locInput.fill('Aya Nagar, New Delhi');
        await page.waitForTimeout(2500);
        const firstSuggestion = page.locator('div[role="button"]:has-text("Aya Nagar"), li:has-text("Aya Nagar"), button:has-text("Aya Nagar")').first();
        if (await firstSuggestion.isVisible({ timeout: 2000 }).catch(() => false)) {
          await firstSuggestion.click().catch(() => {});
          await page.waitForTimeout(3000);
          console.log("   📍 Selected Aya Nagar in Zepto location modal.");
        }
      }
    }
  } catch (e) {
    console.log(`   ⚠️ Zepto home error: ${e.message}`);
  }

  for (const target of TARGETS) {
    const capturedPayloads = [];
    const apiStatuses = [];

    const onResponse = async (res) => {
      const u = res.url();
      if (u.includes('search') && (u.includes('zepto.com') || u.includes('zeptonow.com'))) {
        apiStatuses.push(`${res.status()} ${u.split('?')[0].split('/').slice(-2).join('/')}`);
        if (res.status() === 200) {
          try {
            capturedPayloads.push(await res.json());
          } catch {}
        }
      }
    };
    page.on('response', onResponse);

    try {
      await page.goto(`https://www.zepto.com/search?query=${encodeURIComponent(target.keyword)}`, {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      });
      await page.waitForTimeout(5000);
    } catch {}
    page.off('response', onResponse);

    let matchedCount = 0;
    let hitCount = 0;
    let bestSample = '';
    const seenLocal = new Set();

    const huntZepto = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.productResponse && typeof node.productResponse === 'object') {
        const pr = node.productResponse;
        const prod = pr.product || {};
        const pv = pr.productVariant || {};
        const baseName = prod.name || pr.name || '';
        const qty = pv.formattedPacksize || pv.packsize || (pv.weightInGms ? `${pv.weightInGms}g` : '');
        const name = `${baseName} (${qty})`.replace(/\(\s*\)/g, '').trim();

        const rawMrp = extractNum(pr.mrp ?? pv.mrp);
        const rawSell = extractNum(pr.discountedSellingPrice ?? pr.sellingPrice ?? pv.sellingPrice);
        const mrp = rawMrp > 500 && rawMrp % 10 === 0 ? rawMrp / 100 : rawMrp;
        const sell = rawSell > 500 && rawSell % 10 === 0 ? rawSell / 100 : rawSell;
        const inStock = !pr.outOfStock && (pr.availableQuantity === undefined || Number(pr.availableQuantity) > 0);
        const imgPath = Array.isArray(pv.images) && pv.images[0]?.path ? pv.images[0].path : '';

        if (name && inStock && matchesKeyword(name, target.keyword) && mrp > 0 && sell > 0 && !seenLocal.has(name)) {
          seenLocal.add(name);
          matchedCount++;
          const disc = Math.round(((mrp - sell) / mrp) * 1000) / 10;
          if (!bestSample) bestSample = `${name} ₹${sell}/${mrp} (${disc}%)`;
          if (sell < mrp && disc >= target.minDiscount) {
            hitCount++;
            deals.push({
              name,
              aisle: target.keyword,
              minDiscount: target.minDiscount,
              city: AYA_NAGAR_GPS.name,
              platform: 'Zepto',
              mrp: Math.round(mrp),
              sell: Math.round(sell),
              disc,
              saved: Math.round(mrp - sell),
              stock: pr.availableQuantity ?? 'Available',
              image: imgPath ? `https://cdn.zeptonow.com/production/${imgPath}` : '',
              url: `https://www.zepto.com/search?query=${encodeURIComponent(name.split('(')[0].trim())}`,
              updatedAt: new Date().toISOString(),
            });
          }
        }
        return;
      }
      for (const k of Object.keys(node)) huntZepto(node[k]);
    };

    for (const payload of capturedPayloads) huntZepto(payload);
    console.log(`   🔎 "${target.keyword}" -> API hits: [${apiStatuses.join(', ') || 'NONE'}] | Matched: ${matchedCount} | ≥${target.minDiscount}% Hits: ${hitCount}${bestSample ? ` | e.g. ${bestSample}` : ''}`);
  }

  await context.close();
  return deals;
}

// ==========================================
// 6. MASTER RUNNER
// ==========================================
async function run() {
  console.log("🚀 Launching Multi-Platform Keyword Sniper...");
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

  const allLiveDeals = [];

  try { allLiveDeals.push(...(await scanInstamart(browser, cleanUA))); }
  catch (e) { console.error("❌ Instamart module failed:", e.message); }

  try { allLiveDeals.push(...(await scanBlinkit(browser, cleanUA))); }
  catch (e) { console.error("❌ Blinkit module failed:", e.message); }

  try { allLiveDeals.push(...(await scanZepto(browser, cleanUA))); }
  catch (e) { console.error("❌ Zepto module failed:", e.message); }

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
    try { seenMemory = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')); }
    catch { seenMemory = {}; }
  }

  let alertsSent = 0;
  for (const deal of finalDeals) {
    const memKey = `${deal.platform}__${deal.city}__${deal.name}`;
    if (!seenMemory[memKey] || deal.sell < seenMemory[memKey]) {
      console.log(`   📣 Sending NEW Telegram alert: ${deal.city} | ${deal.name} ₹${deal.sell}/${deal.mrp} (${deal.disc}%)`);
      await sendTelegramAlert(deal);
      seenMemory[memKey] = deal.sell;
      alertsSent++;
      await new Promise((r) => setTimeout(r, 600));
    } else {
      console.log(`   🔇 Skipped duplicate (already alerted at ₹${seenMemory[memKey]}): ${deal.city} | ${deal.name} ₹${deal.sell}`);
    }
  }

  fs.writeFileSync(SEEN_FILE, JSON.stringify(seenMemory, null, 2));
  fs.writeFileSync(
    DEALS_FILE,
    JSON.stringify({ lastUpdated: new Date().toISOString(), count: finalDeals.length, deals: finalDeals }, null, 2)
  );

  console.log(`\n✅ ALL PLATFORMS DONE! Total hits: ${finalDeals.length} | New Telegram alerts fired: ${alertsSent}`);
}

run().catch((err) => {
  console.error("❌ Fatal error:", err);
  process.exit(1);
});
