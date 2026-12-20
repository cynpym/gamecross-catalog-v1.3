// GameCross Catalog — background.js (v1.3.0)
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const APPROX_TTL_MS = 45 * 60 * 1000;
const HLTB_EP_TTL_MS = 6 * 60 * 60 * 1000;

let cachedHltbBase = null;
let dnrSetupDone = false;
const sharedSteamPromises = new Map();
const sharedPcgwPromises = new Map();

// Модифицируем Origin/Referer строго для /api/ на HowLongToBeat, чтобы не ломать обычные HTML GET запросы /game/<id>
async function ensureHltbHeadersRule() {
  if (dnrSetupDone) return;
  dnrSetupDone = true;
  try {
    await Promise.race([
      chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [1001],
        addRules: [
          {
            id: 1001,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              requestHeaders: [
                { header: 'Referer', operation: 'set', value: 'https://howlongtobeat.com/' },
                { header: 'Origin', operation: 'set', value: 'https://howlongtobeat.com' }
              ]
            },
            condition: {
              urlFilter: '||howlongtobeat.com/api/',
              resourceTypes: ['xmlhttprequest', 'other']
            }
          }
        ]
      }),
      new Promise((r) => setTimeout(r, 900))
    ]);
  } catch (_) {}
}

chrome.runtime.onInstalled.addListener(() => { ensureHltbHeadersRule(); });
chrome.runtime.onStartup.addListener(() => { ensureHltbHeadersRule(); });

function cleanGameTitle(raw) {
  return (raw || '')
    .replace(/[™®©]/g, '')
    .replace(/\s+\(\d{4}\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripEditionSuffix(title) {
  return cleanGameTitle(title)
    .replace(/\s*[:\-–—]\s*(?:Game of the Year(?:\s+YoRHa)?|GOTY|Definitive|Director'?s Cut|Complete|Ultimate|Enhanced|Anniversary|Remastered|Special|Deluxe|Gold|Standard|Legacy|Digital|Collector'?s)\s*(?:Edition|Cut|Version|Bundle)?$/i, '')
    .replace(/\s+(?:GOTY|Definitive Edition|Complete Edition|Director'?s Cut|Ultimate Edition|Enhanced Edition)$/i, '')
    .trim();
}

function slugify(title) {
  return cleanGameTitle(title)
    .toLowerCase()
    .replace(/['’"`]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function canonicalKey(raw) {
  return cleanGameTitle(raw)
    .toLowerCase()
    .replace(/^the\s+/i, '')
    .replace(/&/g, 'and')
    .replace(/\bviii\b/g, '8')
    .replace(/\bvii\b/g, '7')
    .replace(/\bvi\b/g, '6')
    .replace(/\biv\b/g, '4')
    .replace(/\biii\b/g, '3')
    .replace(/\bii\b/g, '2')
    .replace(/[^a-z0-9\u0400-\u04ff]+/g, '');
}

function titlesMatch(a, b) {
  const ka = canonicalKey(a);
  const kb = canonicalKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const ba = canonicalKey(stripEditionSuffix(a));
  const bb = canonicalKey(stripEditionSuffix(b));
  return Boolean(ba && bb && ba === bb);
}

function hasNonAscii(str) {
  return /[^\x00-\x7F]/.test(str || '');
}

function decodeEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#8217;/g, "'")
    .replace(/&#8211;|&#8212;|&ndash;|&mdash;/gi, '-')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&frac12;|&#189;|&#xbd;/gi, '½')
    .replace(/&frac14;|&#188;|&#xbc;/gi, '¼')
    .replace(/&frac34;|&#190;|&#xbe;/gi, '¾')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : _;
    });
}

async function fetchText(url, options = {}, timeoutMs = 3600) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text, finalUrl: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

// Быстрое получение целевого URL редиректа без скачивания тяжелого 400KB HTML тела
async function fetchRedirectUrlOnly(url, timeoutMs = 2200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: controller.signal });
    const finalUrl = res.url || url;
    const ok = res.ok;
    // Прерываем чтение тела сразу после получения заголовков редиректа
    try { controller.abort(); } catch (_) {}
    return { ok, finalUrl };
  } catch (_) {
    return { ok: false, finalUrl: null };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, options = {}, timeoutMs = 3600) {
  try {
    const { ok, status, text } = await fetchText(url, options, timeoutMs);
    if (!ok) return { ok: false, status, data: null };
    return { ok: true, status, data: JSON.parse(text) };
  } catch (_) {
    return { ok: false, status: 0, data: null };
  }
}

function withDeadline(promise, ms, fallbackValue) {
  return Promise.race([
    promise.catch(() => fallbackValue),
    new Promise((resolve) => setTimeout(() => resolve(fallbackValue), ms))
  ]);
}

function formatHoursNum(h) {
  if (!h || h <= 0 || Number.isNaN(h)) return null;
  if (h >= 10) {
    // Сохраняем половинки часа (например 12.5), иначе округляем до целых
    const roundedHalf = Math.round(h * 2) / 2;
    return Number.isInteger(roundedHalf) ? String(roundedHalf) : roundedHalf.toFixed(1);
  }
  const oneDec = Math.round(h * 10) / 10;
  return Number.isInteger(oneDec) ? String(oneDec) : oneDec.toFixed(1);
}

// Универсальный парсер текстового значения времени HLTB ("25½ Hours", "45 Mins", "15h 24m", "12.5 Hrs")
function parseHltbTimeToken(rawStr) {
  if (!rawStr) return null;
  const s = decodeEntities(rawStr)
    .replace(/½/g, '.5')
    .replace(/¼/g, '.25')
    .replace(/¾/g, '.75')
    .trim();
  if (!s || s === '--' || s === '-' || /^0+(?:\.0+)?\s*(?:h|m)/i.test(s)) return null;

  const hm = s.match(/(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s+(\d+)\s*m(?:ins?|inutes?)?\b/i);
  if (hm) {
    const totalH = parseFloat(hm[1]) + (parseFloat(hm[2]) / 60);
    return formatHoursNum(totalH);
  }

  const um = s.match(/(\d+(?:\.\d+)?)\s*(Hours?|Hrs?|Mins?|Minutes?|h|m)\b/i);
  if (um) {
    const val = parseFloat(um[1]);
    if (Number.isNaN(val) || val <= 0) return null;
    const unit = um[2].toLowerCase();
    if (unit.startsWith('m')) {
      return formatHoursNum(Math.max(0.1, val / 60));
    }
    return formatHoursNum(val);
  }
  return null;
}

// Поиск Steam AppID по названию
async function resolveSteamAppId(title, country = 'UA') {
  if (!title) return null;
  const clean = cleanGameTitle(title);
  const stripped = stripEditionSuffix(clean);

  for (const queryTerm of [...new Set([clean, stripped].filter(Boolean))]) {
    for (const cc of [country, 'US']) {
      const lang = hasNonAscii(queryTerm) ? 'russian' : 'english';
      const { ok, data } = await fetchJson(
        `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(queryTerm)}&l=${lang}&cc=${cc}`,
        {},
        2600
      );
      if (ok && data?.items?.length) {
        const exact = data.items.find((i) => titlesMatch(i.name, clean) || titlesMatch(i.name, queryTerm));
        return String((exact || data.items[0]).id);
      }
    }
  }

  const cs = await fetchJson(`https://www.cheapshark.com/api/1.0/games?title=${encodeURIComponent(stripped || clean)}&limit=6`, {}, 2500);
  if (cs.ok && Array.isArray(cs.data)) {
    const hit = cs.data.find((g) => g.steamAppID && titlesMatch(g.external, clean)) || cs.data.find((g) => g.steamAppID);
    if (hit?.steamAppID) return String(hit.steamAppID);
  }
  return null;
}

// Единый быстрый пакет Steam + SteamSpy + CheapShark
// Важно: num_per_page=0 дает глобальный рейтинг за 200мс, а filter=recent&num_per_page=40 дает реальные часы для ЛЮБЫХ (даже старых) игр!
function getSharedSteamBundle(appId, country) {
  if (!appId) return Promise.resolve(null);
  const key = `${appId}_${country}`;
  if (sharedSteamPromises.has(key)) return sharedSteamPromises.get(key);

  const task = (async () => {
    const [detLocal, revSummaryRes, revRecentRes, revHelpfulRes, spyRes, csDeals, csGames] = await Promise.all([
      fetchJson(`https://store.steampowered.com/api/appdetails?appids=${appId}&cc=${country}&l=english`, {}, 3000),
      fetchJson(`https://store.steampowered.com/appreviews/${appId}?json=1&language=all&purchase_type=all&num_per_page=0`, {}, 2200),
      fetchJson(`https://store.steampowered.com/appreviews/${appId}?json=1&language=all&purchase_type=all&filter=recent&num_per_page=40`, {}, 2800),
      fetchJson(`https://store.steampowered.com/appreviews/${appId}?json=1&language=all&purchase_type=all&filter=all&day_range=365&num_per_page=25`, {}, 2800),
      withDeadline(fetchJson(`https://steamspy.com/api.php?request=appdetails&appid=${appId}`, {}, 2400), 2500, { ok: false, data: null }),
      fetchJson(`https://www.cheapshark.com/api/1.0/deals?steamAppID=${appId}&pageSize=1`, {}, 2600),
      fetchJson(`https://www.cheapshark.com/api/1.0/games?steamAppID=${appId}`, {}, 2600)
    ]);

    let appData = detLocal.data?.[appId]?.data;
    if (!appData && country !== 'US') {
      const detUs = await fetchJson(`https://store.steampowered.com/api/appdetails?appids=${appId}&cc=US&l=english`, {}, 2300);
      appData = detUs.data?.[appId]?.data;
    }

    let currentPrice = null;
    if (appData) {
      if (appData.is_free) {
        currentPrice = 'Бесплатно (F2P)';
      } else if (appData.price_overview) {
        const po = appData.price_overview;
        currentPrice = po.discount_percent > 0
          ? `${po.final_formatted} (-${po.discount_percent}%)`
          : po.final_formatted;
      }
    }

    const hasSteamGfnCategory = Array.isArray(appData?.categories) &&
      appData.categories.some((c) => Number(c?.id) === 46 || /cloud gaming \(nvidia\)/i.test(c?.description || ''));

    // Оценка пользователей Steam: каскад Steam Summary -> Steam Helpful -> SteamSpy -> CheapShark
    let positivePercent = null;
    let totalReviews = null;
    let reviewDesc = null;
    let ratingSource = null;

    const qs =
      (Number(revSummaryRes.data?.query_summary?.total_reviews) > 0 ? revSummaryRes.data.query_summary : null) ||
      (Number(revHelpfulRes.data?.query_summary?.total_reviews) > 0 ? revHelpfulRes.data.query_summary : null) ||
      (Number(revRecentRes.data?.query_summary?.total_reviews) > 0 ? revRecentRes.data.query_summary : null);

    const spy = spyRes?.ok ? spyRes.data : null;
    const deal = Array.isArray(csDeals.data) ? csDeals.data[0] : null;

    if (qs && Number(qs.total_reviews) > 0) {
      totalReviews = Number(qs.total_reviews);
      positivePercent = Math.round((Number(qs.total_positive) / totalReviews) * 1000) / 10;
      reviewDesc = qs.review_score_desc || null;
      ratingSource = 'Steam';
    } else if (spy && (Number(spy.positive) + Number(spy.negative)) > 0) {
      const pos = Number(spy.positive) || 0;
      const neg = Number(spy.negative) || 0;
      totalReviews = pos + neg;
      positivePercent = Math.round((pos / totalReviews) * 1000) / 10;
      ratingSource = 'SteamSpy';
    } else if (deal && Number(deal.steamRatingCount) > 0) {
      positivePercent = Number(deal.steamRatingPercent);
      totalReviews = Number(deal.steamRatingCount);
      reviewDesc = deal.steamRatingText || null;
      ratingSource = 'CheapShark';
    } else if (deal && Number(deal.metacriticScore) > 0) {
      reviewDesc = `Metacritic: ${deal.metacriticScore}/100`;
    }

    // Объединяем отзывы из filter=recent (работает для игр любого года!) и filter=all (самые полезные)
    const seenRecIds = new Set();
    const combinedReviews = [];
    for (const list of [revRecentRes.data?.reviews, revHelpfulRes.data?.reviews]) {
      if (!Array.isArray(list)) continue;
      for (const r of list) {
        const rid = r?.recommendationid || Math.random();
        if (!seenRecIds.has(rid)) {
          seenRecIds.add(rid);
          combinedReviews.push(r);
        }
      }
    }

    let approxMainHours = null;
    let approxExtraHours = null;
    let approxSource = null;

    const atReviewMins = combinedReviews
      .map((r) => Number(r?.author?.playtime_at_review || r?.author?.playtime_forever || 0))
      .filter((m) => m >= 10 && m <= 36000)
      .sort((a, b) => a - b);

    if (atReviewMins.length >= 1) {
      const slice = atReviewMins.length >= 6
        ? atReviewMins.slice(Math.floor(atReviewMins.length * 0.15), Math.ceil(atReviewMins.length * 0.82))
        : atReviewMins;
      const mid = slice[Math.floor(slice.length / 2)];
      approxMainHours = formatHoursNum(mid / 60);
      approxSource = `медиана Steam (${atReviewMins.length} обз.)`;

      const totalMins = combinedReviews
        .map((r) => Number(r?.author?.playtime_forever || 0))
        .filter((m) => m >= mid && m <= 60000)
        .sort((a, b) => a - b);
      if (totalMins.length >= 3) {
        const p65 = totalMins[Math.floor(totalMins.length * 0.65)];
        if (p65 > mid * 1.18) approxExtraHours = formatHoursNum(p65 / 60);
      }
    } else if (spy) {
      const spyMins = Number(spy.median_forever) >= 10
        ? Number(spy.median_forever)
        : (Number(spy.average_forever) >= 10 ? Number(spy.average_forever) : 0);
      if (spyMins > 0) {
        approxMainHours = formatHoursNum(spyMins / 60);
        approxSource = 'SteamSpy (среднее)';
      }
    }

    const csGame = Array.isArray(csGames.data) ? csGames.data[0] : null;
    const cheapSharkLow = csGame?.cheapestPriceEver?.price ? `$${csGame.cheapestPriceEver.price}` : null;

    return {
      englishTitle: appData?.name || spy?.name || deal?.title || null,
      currentPrice,
      hasSteamGfnCategory,
      positivePercent,
      totalReviews,
      reviewDesc,
      ratingSource,
      approxMainHours,
      approxExtraHours,
      approxSource,
      cheapSharkLow
    };
  })();

  sharedSteamPromises.set(key, task);
  setTimeout(() => sharedSteamPromises.delete(key), 45000);
  return task;
}

// Быстрый запрос к PCGamingWiki без скачивания тяжелого HTML (возвращает HLTB ID и статус Cloud Gaming)
function getPcgwMetaByAppId(appId, fallbackTitle = '') {
  if (!appId && !fallbackTitle) return Promise.resolve(null);
  const key = appId ? `app_${appId}` : `title_${slugify(fallbackTitle)}`;
  if (sharedPcgwPromises.has(key)) return sharedPcgwPromises.get(key);

  const task = (async () => {
    try {
      let wt = '';
      let wikiUrl = '';

      if (appId) {
        const redir = await fetchRedirectUrlOnly(`https://www.pcgamingwiki.com/api/appid.php?appid=${appId}`, 2000);
        if (redir.ok && redir.finalUrl && /\/wiki\//i.test(redir.finalUrl)) {
          wikiUrl = redir.finalUrl;
          const rawUrl = wikiUrl.includes('?') ? `${wikiUrl}&action=raw` : `${wikiUrl}?action=raw`;
          const rawRes = await fetchText(rawUrl, {}, 2200);
          if (rawRes.ok) wt = rawRes.text;
        }
      }

      // Если по AppID редирект не сработал, пробуем MediaWiki API по названию игры
      if (!wt && fallbackTitle) {
        const cleanT = stripEditionSuffix(fallbackTitle) || cleanGameTitle(fallbackTitle);
        const apiRes = await fetchJson(
          `https://www.pcgamingwiki.com/w/api.php?action=query&titles=${encodeURIComponent(cleanT)}&prop=revisions&rvprop=content&rvslots=main&redirects=1&format=json`,
          {},
          2200
        );
        const pages = apiRes.data?.query?.pages;
        if (pages) {
          const firstPage = Object.values(pages)[0];
          const rev = firstPage?.revisions?.[0];
          wt = rev?.slots?.main?.['*'] || rev?.['*'] || '';
          if (wt && firstPage?.title) {
            wikiUrl = `https://www.pcgamingwiki.com/wiki/${encodeURIComponent(firstPage.title.replace(/ /g, '_'))}`;
          }
        }
      }

      if (!wt) return null;

      const hltbMatch =
        wt.match(/howlongtobeat\s*\|\s*(\d{1,8})\b/i) ||
        wt.match(/\|\s*howlongtobeat\s*=\s*(\d{1,8})\b/i) ||
        wt.match(/howlongtobeat\.com\/game(?:\/|\?id=)(\d{1,8})\b/i);
      const hltbId = hltbMatch ? hltbMatch[1] : null;

      const cloudBlockMatch = wt.match(/\{\{Cloud\b([\s\S]*?)\n\}\}/i);
      let gfnState = null;
      const services = [];

      if (cloudBlockMatch) {
        const cb = cloudBlockMatch[1];
        const readFlag = (paramPattern) => {
          const m = cb.match(new RegExp(`\\|\\s*(?:${paramPattern})\\s*=\\s*([^\\n|]+)`, 'i'));
          if (!m) return null;
          const v = m[1].trim().toLowerCase();
          if (v === 'true' || v === 'always on' || v === 'hackable') return true;
          if (v === 'false') return false;
          return null;
        };

        gfnState = readFlag('geforce now');
        if (gfnState === true) services.push('GeForce Now');
        if (readFlag('boosteroid') === true) services.push('Boosteroid');
        if (readFlag('xbox cloud gaming') === true) services.push('Xbox Cloud');
        if (readFlag('shadow|shadow pc') === true) services.push('Shadow');
        if (readFlag('amazon luna|luna') === true) services.push('Amazon Luna');
      }

      return { hltbId, gfnState, services, wikiUrl };
    } catch (_) {
      return null;
    }
  })();

  sharedPcgwPromises.set(key, task);
  setTimeout(() => sharedPcgwPromises.delete(key), 45000);
  return task;
}

async function fetchItadTwoYearSteamLow(appId, country, apiKey) {
  const lookup = await fetchJson(
    `https://api.isthereanydeal.com/games/lookup/v1?key=${encodeURIComponent(apiKey)}&appid=${appId}`,
    {},
    2500
  );
  const gameId = lookup.data?.game?.id;
  if (!gameId) return null;

  const since = new Date(Date.now() - 730 * 24 * 60 * 60 * 1000).toISOString();
  const hist = await fetchJson(
    `https://api.isthereanydeal.com/games/history/v2?key=${encodeURIComponent(apiKey)}&id=${encodeURIComponent(gameId)}&country=${country}&shops=61&since=${encodeURIComponent(since)}`,
    {},
    2700
  );

  if (hist.ok && Array.isArray(hist.data) && hist.data.length > 0) {
    let best = null;
    for (const entry of hist.data) {
      const p = entry?.deal?.price;
      if (p && typeof p.amount === 'number' && (!best || p.amount < best.amount)) {
        best = { amount: p.amount, currency: p.currency || '', cut: entry?.deal?.cut || 0 };
      }
    }
    if (best) return `${best.amount} ${best.currency}${best.cut > 0 ? ` (-${best.cut}%)` : ''}`.trim();
  }
  return null;
}

async function fetchSteamData(appId, title, settings) {
  const country = (settings.country || 'UA').toUpperCase();
  const resolvedAppId = appId || (await resolveSteamAppId(title, country));
  if (!resolvedAppId) return { appId: null };

  const [bundle, itadLow] = await Promise.all([
    getSharedSteamBundle(resolvedAppId, country),
    settings.itadKey ? fetchItadTwoYearSteamLow(resolvedAppId, country, settings.itadKey) : Promise.resolve(null)
  ]);

  return {
    appId: resolvedAppId,
    resolvedTitle: bundle?.englishTitle || null,
    currentPrice: bundle?.currentPrice || null,
    twoYearLow: itadLow || bundle?.cheapSharkLow || null,
    twoYearLowSource: itadLow ? `Steam 2г (${country})` : (bundle?.cheapSharkLow ? 'Мин. USD (CheapShark)' : null),
    positivePercent: bundle?.positivePercent ?? null,
    totalReviews: bundle?.totalReviews ?? null,
    reviewDesc: bundle?.reviewDesc || null,
    ratingSource: bundle?.ratingSource || null
  };
}

// 2. Проверка GeForce NOW и облачного гейминга
async function fetchCloudAndGfn(title, slug, steamAppId, settings) {
  const country = (settings.country || 'UA').toUpperCase();
  const resolvedAppId = steamAppId || (await resolveSteamAppId(title, country));
  const [steamBundle, pcgw] = await Promise.all([
    resolvedAppId ? getSharedSteamBundle(resolvedAppId, country) : Promise.resolve(null),
    getPcgwMetaByAppId(resolvedAppId, title)
  ]);

  const effectiveTitle = (steamBundle?.englishTitle && hasNonAscii(title)) ? steamBundle.englishTitle : (steamBundle?.englishTitle || title);
  const baseTitle = stripEditionSuffix(effectiveTitle);
  const enSlug = slugify(effectiveTitle);
  const baseSlug = slugify(baseTitle);
  const searchUrl = `https://cloudbase.gg/?s=${encodeURIComponent(baseTitle || effectiveTitle || '')}`;

  let cbPage = null;
  const slugCandidates = [...new Set([enSlug, baseSlug, slug].filter(Boolean))];
  for (const s of slugCandidates) {
    const url = `https://cloudbase.gg/g/${s}/`;
    const res = await fetchText(url, {}, 2600);
    if (res.ok && !/Just a moment/i.test(res.text)) {
      cbPage = { html: res.text, url };
      break;
    }
  }

  if (!cbPage && baseTitle) {
    const sRes = await fetchText(searchUrl, {}, 2500);
    if (sRes.ok) {
      const bodyOnly = sRes.text.replace(/<(?:header|nav|aside|footer)[\s\S]*?<\/(?:header|nav|aside|footer)>/gi, ' ');
      const links = [...bodyOnly.matchAll(/https:\/\/cloudbase\.gg\/g\/([a-z0-9-]+)\//gi)];
      const targetKey = canonicalKey(baseTitle);
      const hit = links.find((m) => {
        const k = m[1].replace(/-/g, '');
        return targetKey && (k === targetKey || k.includes(targetKey) || targetKey.includes(k));
      });
      if (hit) {
        const res = await fetchText(hit[0], {}, 2400);
        if (res.ok && !/Just a moment/i.test(res.text)) cbPage = { html: res.text, url: hit[0] };
      }
    }
  }

  let cbMatched = false;
  let cbServices = [];
  let cbExplicitNotGfn = false;
  let gfnStoresNote = '';
  let finalUrl = cbPage?.url || (enSlug ? `https://cloudbase.gg/g/${enSlug}/` : searchUrl);

  if (cbPage?.html) {
    const html = cbPage.html;
    const pageAppIds = [...html.matchAll(/store\.steampowered\.com\/app\/(\d+)\b/gi)].map((m) => m[1]);
    const appIdMismatch = resolvedAppId && pageAppIds.length > 0 && !pageAppIds.includes(String(resolvedAppId));

    const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const h1Title = h1Match
      ? decodeEntities(h1Match[1].replace(/<[^>]+>/g, '')).replace(/^Is\s+/i, '').replace(/\s+on Cloud Gaming.*$/i, '').trim()
      : '';
    const titleOk = !h1Title || !effectiveTitle || titlesMatch(h1Title, effectiveTitle) ||
      canonicalKey(h1Title).includes(canonicalKey(baseTitle)) || canonicalKey(baseTitle).includes(canonicalKey(h1Title));

    if (!appIdMismatch && titleOk) {
      cbMatched = true;
      const stripped = html.replace(/<(?:header|nav|aside|footer|script|style)[\s\S]*?<\/(?:header|nav|aside|footer|script|style)>/gi, ' ');
      const plain = decodeEntities(stripped.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));

      const negIdx = plain.search(/is\s+not\s+available\s+on\s*:/i);
      const recIdx = plain.search(/You might also like these games|A free account lets you/i);
      const cutPos = negIdx !== -1 ? negIdx : (recIdx !== -1 ? recIdx : plain.length);
      const posZone = plain.slice(0, cutPos);
      const negZone = negIdx !== -1 ? plain.slice(negIdx, recIdx !== -1 && recIdx > negIdx ? recIdx : negIdx + 1200) : '';

      const notPlayableAtAll = /not currently playable on cloud gaming|not available on any cloud gaming|supported on 0 cloud/i.test(posZone);
      if (notPlayableAtAll || /GeForce\s+Now/i.test(negZone)) {
        cbExplicitNotGfn = true;
      }

      if (!notPlayableAtAll) {
        for (const srv of ['GeForce Now', 'Boosteroid', 'Xbox Cloud', 'Shadow', 'Amazon Luna']) {
          const esc = srv.replace(/\s+/g, '\\s+');
          const supportsMatch = posZone.match(new RegExp(`${esc}\\s+supports\\s+the\\s+([^.]{2,100}?)\\s+versions?\\b`, 'i'));
          const playableCard = new RegExp(`is\\s+available\\s+on\\s*:[\\s\\S]{0,900}?${esc}[\\s\\S]{0,95}?(?:Game\\s+playable|Available\\s+now)`, 'i').test(posZone);
          const summaryPlayable = new RegExp(`\\b(?:is\\s+playable|can\\s+be\\s+played)\\s+on\\s+(?:\\d+\\s+cloud\\s+gaming\\s+services?[^.]{0,160}?)?${esc}`, 'i').test(posZone) &&
                                  !new RegExp(`not\\s+(?:currently\\s+)?(?:playable|available)[^.]{0,120}?${esc}`, 'i').test(posZone);

          if (supportsMatch || playableCard || summaryPlayable) {
            cbServices.push(srv);
            if (srv === 'GeForce Now' && supportsMatch?.[1]) {
              gfnStoresNote = supportsMatch[1].replace(/\s+and\s+/gi, ', ').trim();
            }
          }
        }
      }
    } else {
      finalUrl = searchUrl;
    }
  }

  const steamCatGfn = Boolean(steamBundle?.hasSteamGfnCategory);
  const pcgwHasDecision = pcgw && pcgw.gfnState !== null;

  if (!cbMatched && !pcgwHasDecision && !steamCatGfn) {
    return { found: false, verified: false, gfnAvailable: false, services: [], url: finalUrl };
  }

  let gfnAvailable = false;
  let gfnSource = '';

  if (cbMatched) {
    if (cbServices.includes('GeForce Now')) {
      gfnAvailable = true;
      gfnSource = 'CloudBase';
    } else if (cbExplicitNotGfn) {
      gfnAvailable = false;
      gfnSource = 'CloudBase';
    } else if (pcgw?.gfnState === true || steamCatGfn) {
      gfnAvailable = true;
      gfnSource = pcgw?.gfnState === true ? 'PCGamingWiki' : 'Steam';
    }
  } else if (pcgwHasDecision) {
    gfnAvailable = pcgw.gfnState === true;
    gfnSource = 'PCGamingWiki';
  } else if (steamCatGfn) {
    gfnAvailable = true;
    gfnSource = 'Steam Cat#46';
  }

  const mergedServices = new Set(cbServices);
  if (pcgw?.services?.length) {
    for (const s of pcgw.services) {
      if (s === 'GeForce Now' && cbExplicitNotGfn) continue;
      mergedServices.add(s);
    }
  }
  if (gfnAvailable) mergedServices.add('GeForce Now');
  else mergedServices.delete('GeForce Now');

  const gfnSteamSupported = steamCatGfn || !gfnStoresNote || /steam/i.test(gfnStoresNote);

  return {
    found: true,
    verified: true,
    gfnAvailable,
    gfnSteamSupported,
    gfnStoresNote,
    gfnSource,
    services: [...mergedServices],
    url: finalUrl
  };
}

// 3. Время прохождения: параллельная гонка точного HLTB (страница /game/<id> + динамический API) и гарантированного фолбэка
function parseHltbHtmlPayload(html, pageUrl) {
  if (!html || /Just a moment|cf-challenge/i.test(html)) return null;
  const toH = (sec) => {
    const n = Number(sec);
    return n > 0 ? formatHoursNum(n / 3600) : null;
  };

  // 1) Прямое извлечение секунд из JSON / Next.js __NEXT_DATA__ и App Router RSC (__next_f)
  const mCompMain = html.match(/\\?"comp_main\\?"\s*:\s*(\d+)/);
  const mCompPlus = html.match(/\\?"comp_plus\\?"\s*:\s*(\d+)/);
  const mComp100 = html.match(/\\?"comp_100\\?"\s*:\s*(\d+)/);
  const mCompAll = html.match(/\\?"comp_all\\?"\s*:\s*(\d+)/);

  if (mCompMain || mCompPlus || mComp100 || mCompAll) {
    const mainH = toH(mCompMain?.[1]) || toH(mCompAll?.[1]);
    const extraH = toH(mCompPlus?.[1]);
    const compH = toH(mComp100?.[1]);
    if (mainH || extraH || compH) {
      return {
        found: true,
        isApproximate: false,
        source: 'HLTB',
        mainHours: mainH || extraH || compH,
        mainExtraHours: extraH,
        completionistHours: compH,
        url: pageUrl
      };
    }
  }

  // 2) Извлечение из SEO <meta name="description"> ("is about 25½ Hours in length ... around 105 Hours to obtain 100%")
  const metaMatch = html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]+content=["']([^"']+)["']/i);
  if (metaMatch) {
    const metaDesc = decodeEntities(metaMatch[1]);
    const mmMain = metaDesc.match(/is\s+about\s+([\d.½¼¾]+\s*(?:Hours?|Hrs?|Mins?))\s+in\s+length/i);
    const mm100 = metaDesc.match(/around\s+([\d.½¼¾]+\s*(?:Hours?|Hrs?|Mins?))\s+to\s+obtain\s+100%/i);
    const mainH = parseHltbTimeToken(mmMain?.[1]);
    const compH = parseHltbTimeToken(mm100?.[1]);
    if (mainH || compH) {
      // Дополнительно проверяем текст страницы на Main + Sides
      const plain = decodeEntities(html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
      const mEx = plain.match(/Main\s*\+\s*(?:Sides|Extras)\s+([\d.½¼¾]+\s*(?:Hours?|Hrs?|Mins?)|\d+h(?:\s*\d+m)?)/i);
      return {
        found: true,
        isApproximate: false,
        source: 'HLTB',
        mainHours: mainH || compH,
        mainExtraHours: parseHltbTimeToken(mEx?.[1]),
        completionistHours: compH,
        url: pageUrl
      };
    }
  }

  // 3) Извлечение из карточек и таблиц HTML после полного декодирования HTML-сущностей (&#189; -> ½ и т.д.)
  const cleanHtml = html
    .replace(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, '');
  const plain = decodeEntities(cleanHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));

  const tokenRe = '([\\d.½¼¾]+\\s*(?:Hours?|Hrs?|Mins?|Minutes?)|\\d+h(?:\\s*\\d+m)?|\\d+m)';
  const mMain =
    plain.match(new RegExp(`Main\\s+Story\\s+${tokenRe}`, 'i')) ||
    plain.match(new RegExp(`All\\s+Styles\\s+${tokenRe}`, 'i')) ||
    plain.match(new RegExp(`Single-Player\\s+(?:\\d+[\\d.,KkMm]*\\s+)?${tokenRe}`, 'i')) ||
    plain.match(new RegExp(`Solo\\s+${tokenRe}`, 'i'));
  const mExtra =
    plain.match(new RegExp(`Main\\s*\\+\\s*(?:Sides|Extras)\\s+${tokenRe}`, 'i')) ||
    plain.match(new RegExp(`Co-Op\\s+${tokenRe}`, 'i'));
  const m100 = plain.match(new RegExp(`Completionist\\s+${tokenRe}`, 'i'));

  const mainH = parseHltbTimeToken(mMain?.[1]);
  const extraH = parseHltbTimeToken(mExtra?.[1]);
  const compH = parseHltbTimeToken(m100?.[1]);

  if (mainH || extraH || compH) {
    return {
      found: true,
      isApproximate: false,
      source: 'HLTB',
      mainHours: mainH || extraH || compH,
      mainExtraHours: extraH,
      completionistHours: compH,
      url: pageUrl
    };
  }
  return null;
}

async function tryFetchHltbDirectPage(hltbId) {
  if (!hltbId) return null;
  const pageUrl = `https://howlongtobeat.com/game/${hltbId}`;
  try {
    const res = await fetchText(
      pageUrl,
      { headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } },
      2800
    );
    if (!res.ok) return null;
    return parseHltbHtmlPayload(res.text, pageUrl);
  } catch (_) {
    return null;
  }
}

async function discoverHltbApiPaths() {
  const defaults = ['/api/find', '/api/seek', '/api/locate', '/api/s', '/api/search'];
  if (cachedHltbBase) return [cachedHltbBase, ...defaults];

  try {
    const stored = await chrome.storage.local.get(['hltb_ep_v3']);
    if (stored?.hltb_ep_v3 && Date.now() - stored.hltb_ep_v3.ts < HLTB_EP_TTL_MS) {
      cachedHltbBase = stored.hltb_ep_v3.path;
      return [cachedHltbBase, ...defaults];
    }

    const home = await fetchText('https://howlongtobeat.com/', {}, 2000);
    if (home.ok) {
      const chunkUrls = [...home.text.matchAll(/\/_next\/static\/chunks\/[^"'\s>]+\.js/g)]
        .map((m) => m[0])
        .filter((u) => /_app|main|page|search|index|webpack/i.test(u))
        .slice(0, 4);
      const scripts = await Promise.all(chunkUrls.map((u) => fetchText(`https://howlongtobeat.com${u}`, {}, 1800)));
      const found = [];
      for (const s of scripts) {
        if (!s.ok) continue;
        for (const m of s.text.matchAll(/["'](\/api\/[a-z0-9_/-]+?)(?:\/init)?["']/gi)) {
          const p = m[1].replace(/\/+$/, '');
          if (p && p !== '/api' && !found.includes(p)) found.push(p);
        }
      }
      if (found.length) return [...found, ...defaults];
    }
  } catch (_) {}
  return defaults;
}

async function probeHltbInit(basePath) {
  const { ok, data } = await fetchJson(`https://howlongtobeat.com${basePath}/init?t=${Date.now()}`, {}, 1900);
  if (!ok || !data?.token) throw new Error('No token');
  cachedHltbBase = basePath;
  chrome.storage.local.set({ hltb_ep_v3: { path: basePath, ts: Date.now() } });
  return { endpoint: `https://howlongtobeat.com${basePath}`, token: data.token, hpKey: data.hpKey, hpVal: data.hpVal };
}

async function tryFetchHltbSearchApi(title) {
  if (!title) return null;
  await ensureHltbHeadersRule();

  const candidates = await discoverHltbApiPaths();
  let auth = null;
  try {
    auth = await Promise.any([...new Set(candidates)].slice(0, 6).map(probeHltbInit));
  } catch (_) {
    cachedHltbBase = null;
  }
  if (!auth) return null;

  const headers = { 'Content-Type': 'application/json', 'x-auth-token': auth.token };
  if (auth.hpKey && auth.hpVal) {
    headers['x-hp-key'] = auth.hpKey;
    headers['x-hp-val'] = auth.hpVal;
  }

  const searchTitle = stripEditionSuffix(title) || cleanGameTitle(title);
  const payload = {
    searchType: 'games',
    searchTerms: searchTitle.split(/\s+/).filter(Boolean),
    searchPage: 1,
    size: 5,
    searchOptions: {
      games: {
        userId: 0, platform: '', sortCategory: 'popular', rangeCategory: 'main',
        rangeTime: { min: null, max: null },
        gameplay: { perspective: '', flow: '', genre: '', difficulty: '' },
        rangeYear: { min: '', max: '' }, modifier: ''
      },
      users: { sortCategory: 'postcount' },
      lists: { sortCategory: 'follows' },
      filter: '', sort: 0, randomizer: 0
    },
    useCache: true
  };
  if (auth.hpKey && auth.hpVal) payload[auth.hpKey] = auth.hpVal;

  const { ok, data } = await fetchJson(auth.endpoint, { method: 'POST', headers, body: JSON.stringify(payload) }, 2300);
  const list = data?.data;
  if (!ok || !Array.isArray(list) || !list.length) return null;

  const best = list.find((g) => titlesMatch(g.game_name, title) || titlesMatch(g.game_name, searchTitle)) || list[0];
  const toH = (sec) => (sec && sec > 0 ? formatHoursNum(sec / 3600) : null);
  const mainH = toH(best.comp_main || best.comp_all);
  const extraH = toH(best.comp_plus);
  const compH = toH(best.comp_100);
  if (!mainH && !extraH && !compH) return null;

  return {
    found: true,
    isApproximate: false,
    source: 'HLTB',
    mainHours: mainH || extraH || compH,
    mainExtraHours: extraH,
    completionistHours: compH,
    url: best.game_id ? `https://howlongtobeat.com/game/${best.game_id}` : `https://howlongtobeat.com/?q=${encodeURIComponent(searchTitle)}`
  };
}

async function fetchPlaytime(title, steamAppId, settings) {
  const country = (settings.country || 'UA').toUpperCase();
  const resolvedAppId = steamAppId || (await withDeadline(resolveSteamAppId(title, country), 2800, null));

  // Запускаем ВСЕ источники времени параллельно: Steam/SteamSpy (фолбэк) НИКОГДА не ждет окончания HLTB!
  const steamBundlePromise = resolvedAppId
    ? withDeadline(getSharedSteamBundle(resolvedAppId, country), 4400, null)
    : Promise.resolve(null);

  const pcgwPromise = withDeadline(getPcgwMetaByAppId(resolvedAppId, title), 3000, null);

  const exactHltbPromise = withDeadline((async () => {
    // Запускаем поиск по API HLTB и прямой переход через PCGW ID параллельно
    const directViaPcgw = pcgwPromise.then((pcgw) => (pcgw?.hltbId ? tryFetchHltbDirectPage(pcgw.hltbId) : null));
    const searchViaApi = (async () => {
      let queryTitle = title;
      if (hasNonAscii(queryTitle) && resolvedAppId) {
        const b = await steamBundlePromise;
        if (b?.englishTitle) queryTitle = b.englishTitle;
      }
      return tryFetchHltbSearchApi(queryTitle);
    })();

    const [directRes, apiRes] = await Promise.all([directViaPcgw, searchViaApi]);
    return directRes || apiRes || null;
  })(), 4500, null);

  const [exactHltb, bundle, pcgw] = await Promise.all([exactHltbPromise, steamBundlePromise, pcgwPromise]);

  if (exactHltb) return exactHltb;

  const effectiveTitle = (bundle?.englishTitle && hasNonAscii(title)) ? bundle.englishTitle : (bundle?.englishTitle || title);
  const bestHltbUrl = pcgw?.hltbId
    ? `https://howlongtobeat.com/game/${pcgw.hltbId}`
    : `https://howlongtobeat.com/?q=${encodeURIComponent(stripEditionSuffix(effectiveTitle) || effectiveTitle || title || '')}`;

  if (bundle?.approxMainHours) {
    return {
      found: true,
      isApproximate: true,
      source: bundle.approxSource || 'медиана Steam',
      mainHours: `~${bundle.approxMainHours}`,
      mainExtraHours: bundle.approxExtraHours ? `~${bundle.approxExtraHours}` : null,
      completionistHours: null,
      url: bestHltbUrl
    };
  }

  return { found: false, isApproximate: false, url: bestHltbUrl };
}

// 4 & 5. Glitchwave и Backloggd
function parseJsonLdRating(html) {
  const scripts = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const s of scripts) {
    try {
      const parsed = JSON.parse(s[1].trim());
      for (const item of (Array.isArray(parsed) ? parsed : [parsed])) {
        const agg = item?.aggregateRating;
        if (agg?.ratingValue) {
          return { score: String(agg.ratingValue), count: String(agg.ratingCount || agg.reviewCount || '0') };
        }
      }
    } catch (_) {}
  }
  return null;
}

async function resolveEnglishTitleIfNeeded(title, steamAppId, settings) {
  if (!steamAppId && !hasNonAscii(title)) return title;
  const country = (settings.country || 'UA').toUpperCase();
  const appId = steamAppId || (await resolveSteamAppId(title, country));
  if (!appId) return title;
  const b = await getSharedSteamBundle(appId, country);
  return (b?.englishTitle && (hasNonAscii(title) || !title)) ? b.englishTitle : (title || b?.englishTitle || '');
}

async function fetchGlitchwave(title, slug, steamAppId, settings) {
  const enTitle = await resolveEnglishTitleIfNeeded(title, steamAppId, settings);
  const enSlug = slugify(enTitle) || slug;
  const searchUrl = `https://glitchwave.com/search?type=g&q=${encodeURIComponent(enTitle || title || '')}`;
  if (!enSlug) return { status: 'not_found', score: null, count: null, url: searchUrl };

  const directUrl = `https://glitchwave.com/game/${enSlug}/`;
  try {
    const res = await fetchText(directUrl, { credentials: 'include' }, 3200);
    if (res.status === 403 || res.status === 503 || /Just a moment|cf-challenge/i.test(res.text)) {
      return { status: 'cloudflare', score: null, count: null, url: directUrl };
    }
    if (!res.ok) return { status: 'not_found', score: null, count: null, url: searchUrl };
    const ld = parseJsonLdRating(res.text);
    if (ld?.score) return { status: 'ok', ...ld, url: directUrl };

    const sm = res.text.match(/itemprop=["']ratingValue["'][^>]*>\s*([0-5]\.\d{1,2})/i) ||
               res.text.match(/([0-5]\.\d{2})\s*(?:<\/span>\s*)?\/\s*(?:<span[^>]*>)?5\.0/i);
    const cm = res.text.match(/([\d,]+)\s*ratings?/i);
    if (sm) return { status: 'ok', score: sm[1], count: cm ? cm[1] : '—', url: directUrl };
  } catch (_) {}
  return { status: 'not_found', score: null, count: null, url: searchUrl };
}

async function fetchBackloggd(title, slug, steamAppId, settings) {
  const enTitle = await resolveEnglishTitleIfNeeded(title, steamAppId, settings);
  const enSlug = slugify(enTitle) || slug;
  const searchUrl = `https://backloggd.com/search/games/${encodeURIComponent(enTitle || title || '')}/`;
  if (!enSlug && !enTitle) return { status: 'not_found', score: null, count: null, url: searchUrl };

  let targetUrl = enSlug ? `https://backloggd.com/games/${enSlug}/` : searchUrl;
  try {
    let res = enSlug ? await fetchText(targetUrl, {}, 3200) : { ok: false, status: 404, text: '' };
    if (res.status === 404 && enTitle) {
      const sRes = await fetchText(searchUrl, {}, 2600);
      const m = sRes.ok && sRes.text.match(/href=["']\/games\/(?!lib\/|search\/)([a-z0-9-]+)\/["']/i);
      if (m) {
        targetUrl = `https://backloggd.com/games/${m[1]}/`;
        res = await fetchText(targetUrl, {}, 2600);
      }
    }
    if (!res.ok || /Just a moment/i.test(res.text)) return { status: 'not_found', score: null, count: null, url: searchUrl };
    const ld = parseJsonLdRating(res.text);
    if (ld?.score) return { status: 'ok', ...ld, url: targetUrl };

    const sm = res.text.match(/id=["']game-rating["'][\s\S]{0,600}?<h1[^>]*>\s*([0-5](?:\.\d{1,2})?)\s*<\/h1>/i);
    const cm = res.text.match(/([\d,.]+[KkMm]?)\s*Ratings?/i);
    if (sm) return { status: 'ok', score: sm[1], count: cm ? cm[1] : '—', url: targetUrl };
  } catch (_) {}
  return { status: 'not_found', score: null, count: null, url: searchUrl };
}

function getCacheTtl(source, data) {
  if (!data) return 0;
  if (source === 'steam') return (data.currentPrice && data.positivePercent != null && data.twoYearLow) ? CACHE_TTL_MS : 0;
  if (source === 'cloudbase') return data.verified ? CACHE_TTL_MS : 0;
  if (source === 'hltb') return (data.found && data.mainHours) ? (data.isApproximate ? APPROX_TTL_MS : CACHE_TTL_MS) : 0;
  if (source === 'glitchwave' || source === 'backloggd') return (data.status === 'ok' && data.score) ? CACHE_TTL_MS : 0;
  return 0;
}

async function handleSingleSource({ source, title, steamAppId, forceRefresh }) {
  const stored = await chrome.storage.local.get(['settings']);
  const settings = stored.settings || { country: 'UA', itadKey: '' };
  const clean = cleanGameTitle(title);
  const slug = slugify(clean);
  const baseSlug = slugify(stripEditionSuffix(clean));
  const idPart = steamAppId ? `app_${steamAppId}` : `slug_${slug}`;
  const cacheKey = `v130_${source}_${idPart}_${settings.country}`;

  if (!forceRefresh && (steamAppId || slug)) {
    const keys = [cacheKey];
    if (slug) keys.push(`domSync_${slug}`);
    if (baseSlug && baseSlug !== slug) keys.push(`domSync_${baseSlug}`);
    const c = await chrome.storage.local.get(keys);

    const domSynced = (slug && c[`domSync_${slug}`]?.[source]) || (baseSlug && c[`domSync_${baseSlug}`]?.[source]);
    if (domSynced && source !== 'cloudbase') {
      return { ok: true, source, data: domSynced };
    }
    const cached = c[cacheKey];
    if (cached && Date.now() - cached.timestamp < (cached.ttl || CACHE_TTL_MS)) {
      return { ok: true, source, data: cached.data };
    }
  }

  let data = null;
  if (source === 'steam') data = await withDeadline(fetchSteamData(steamAppId, clean, settings), 5500, null);
  else if (source === 'cloudbase') data = await withDeadline(fetchCloudAndGfn(clean, slug, steamAppId, settings), 6000, null);
  else if (source === 'hltb') data = await withDeadline(fetchPlaytime(clean, steamAppId, settings), 6200, null);
  else if (source === 'glitchwave') data = await withDeadline(fetchGlitchwave(clean, slug, steamAppId, settings), 4500, null);
  else if (source === 'backloggd') data = await withDeadline(fetchBackloggd(clean, slug, steamAppId, settings), 4500, null);

  const ttl = getCacheTtl(source, data);
  if (ttl > 0 && (steamAppId || slug)) {
    chrome.storage.local.set({ [cacheKey]: { timestamp: Date.now(), ttl, data } });
  }
  return { ok: Boolean(data), source, data };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.action === 'FETCH_SOURCE') {
    handleSingleSource(msg)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  sendResponse({ ok: true });
  return false;
});
