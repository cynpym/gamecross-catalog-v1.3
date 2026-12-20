// GameCross Catalog — background.js (v1.4.0)
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const APPROX_TTL_MS = 10 * 60 * 1000; // Короткий кэш для приблизительных оценок, чтобы точный HLTB быстрее их заменял
const HLTB_EP_TTL_MS = 6 * 60 * 60 * 1000;

let cachedHltbBase = null;
let dnrSetupDone = false;
const sharedSteamPromises = new Map();
const sharedPcgwPromises = new Map();

// Модифицируем Origin/Referer строго для /api/ на HowLongToBeat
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

async function fetchRedirectUrlOnly(url, timeoutMs = 2400) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: controller.signal });
    const finalUrl = res.url || url;
    const ok = res.ok;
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
    const roundedHalf = Math.round(h * 2) / 2;
    return Number.isInteger(roundedHalf) ? String(roundedHalf) : roundedHalf.toFixed(1);
  }
  const oneDec = Math.round(h * 10) / 10;
  return Number.isInteger(oneDec) ? String(oneDec) : oneDec.toFixed(1);
}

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

function extractYearFromDateStr(str) {
  if (!str) return null;
  const m = String(str).match(/\b(19[7-9]\d|20[0-3]\d)\b/);
  return m ? Number(m[1]) : null;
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

// Единый пакет Steam + SteamSpy + CheapShark
// Для резервной оценки длительности используем playtime_forever у ПОЛОЖИТЕЛЬНЫХ полезных обзоров (исключая <2ч возвраты и первые впечатления)
function getSharedSteamBundle(appId, country) {
  if (!appId) return Promise.resolve(null);
  const key = `${appId}_${country}`;
  if (sharedSteamPromises.has(key)) return sharedSteamPromises.get(key);

  const task = (async () => {
    const [detLocal, revSummaryRes, revPosHelpfulRes, revRecentPosRes, spyRes, csDeals, csGames] = await Promise.all([
      fetchJson(`https://store.steampowered.com/api/appdetails?appids=${appId}&cc=${country}&l=english`, {}, 3000),
      fetchJson(`https://store.steampowered.com/appreviews/${appId}?json=1&language=all&purchase_type=all&num_per_page=0`, {}, 2200),
      fetchJson(`https://store.steampowered.com/appreviews/${appId}?json=1&language=all&purchase_type=all&review_type=positive&filter=all&day_range=365&num_per_page=80`, {}, 3000),
      fetchJson(`https://store.steampowered.com/appreviews/${appId}?json=1&language=all&purchase_type=all&review_type=positive&filter=recent&num_per_page=40`, {}, 2800),
      withDeadline(fetchJson(`https://steamspy.com/api.php?request=appdetails&appid=${appId}`, {}, 2500), 2600, { ok: false, data: null }),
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

    const releaseYear = extractYearFromDateStr(appData?.release_date?.date);

    const hasSteamGfnCategory = Array.isArray(appData?.categories) &&
      appData.categories.some((c) => Number(c?.id) === 46 || /cloud gaming \(nvidia\)/i.test(c?.description || ''));

    // Оценка пользователей Steam: обязательно из общего summary (all), никогда не из review_type=positive!
    let positivePercent = null;
    let totalReviews = null;
    let reviewDesc = null;
    let ratingSource = null;

    const qs = Number(revSummaryRes.data?.query_summary?.total_reviews) > 0
      ? revSummaryRes.data.query_summary
      : null;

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

    // Калиброванный резерв времени прохождения (только если HLTB полностью заблокирован):
    // Берем положительные содержательные обзоры и их полное время playtime_forever (отсекая <1ч запуски и экстремальный гринд)
    const seenRecIds = new Set();
    const combinedPosReviews = [];
    for (const list of [revPosHelpfulRes.data?.reviews, revRecentPosRes.data?.reviews]) {
      if (!Array.isArray(list)) continue;
      for (const r of list) {
        const rid = r?.recommendationid || Math.random();
        if (!seenRecIds.has(rid)) {
          seenRecIds.add(rid);
          combinedPosReviews.push(r);
        }
      }
    }

    let approxMainHours = null;
    let approxExtraHours = null;
    let approxSource = null;

    const allPositiveForever = combinedPosReviews
      .map((r) => {
        const forever = Number(r?.author?.playtime_forever || 0);
        const atRev = Number(r?.author?.playtime_at_review || 0);
        return Math.max(forever, atRev);
      })
      .filter((m) => m >= 15 && m <= 60000)
      .sort((a, b) => a - b);

    // Если большинство игроков наиграли >= 60 минут, отсекаем короткие <60-минутные запуски
    const overOneHour = allPositiveForever.filter((m) => m >= 60);
    const workingSample = overOneHour.length >= Math.max(3, Math.floor(allPositiveForever.length * 0.4))
      ? overOneHour
      : allPositiveForever;

    if (workingSample.length >= 2) {
      const band = workingSample.length >= 8
        ? workingSample.slice(Math.floor(workingSample.length * 0.25), Math.ceil(workingSample.length * 0.80))
        : workingSample;
      const mid = band[Math.floor(band.length / 2)];
      approxMainHours = formatHoursNum(mid / 60);
      approxSource = `по прохождениям в Steam (${workingSample.length} обз.)`;

      if (workingSample.length >= 5) {
        const p78 = workingSample[Math.floor(workingSample.length * 0.78)];
        if (p78 > mid * 1.2) approxExtraHours = formatHoursNum(p78 / 60);
      }
    } else if (spy) {
      const spyMins = Number(spy.average_forever) >= 30
        ? Number(spy.average_forever)
        : (Number(spy.median_forever) >= 20 ? Number(spy.median_forever) : 0);
      if (spyMins > 0) {
        approxMainHours = formatHoursNum(spyMins / 60);
        approxSource = 'SteamSpy (среднее)';
      }
    }

    const csGame = Array.isArray(csGames.data) ? csGames.data[0] : null;
    const cheapSharkLow = csGame?.cheapestPriceEver?.price ? `$${csGame.cheapestPriceEver.price}` : null;

    return {
      englishTitle: appData?.name || spy?.name || deal?.title || null,
      releaseYear,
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

// Сверхбыстрый запрос к PCGamingWiki: сначала легкий Cargo JSON API (~200мс) -> ?action=raw (~300мс)
function getPcgwMetaByAppId(appId, fallbackTitle = '') {
  if (!appId && !fallbackTitle) return Promise.resolve(null);
  const key = appId ? `app_${appId}` : `title_${slugify(fallbackTitle)}`;
  if (sharedPcgwPromises.has(key)) return sharedPcgwPromises.get(key);

  const task = (async () => {
    try {
      let wt = '';
      let wikiUrl = '';

      // 1. Быстрый Cargo JSON запрос по Steam AppID (без тяжелого рендера HTML страницы MediaWiki)
      if (appId) {
        const cargoUrl = `https://www.pcgamingwiki.com/w/api.php?action=cargoquery&tables=Infobox_game&fields=Infobox_game._pageName=Page&where=Infobox_game.Steam_AppID%20HOLDS%20%22${encodeURIComponent(appId)}%22&limit=1&format=json`;
        const cargoRes = await fetchJson(cargoUrl, {}, 1800);
        const pageTitle = cargoRes.data?.cargoquery?.[0]?.title?.Page;
        if (pageTitle) {
          const slugPage = encodeURIComponent(pageTitle.replace(/ /g, '_'));
          wikiUrl = `https://www.pcgamingwiki.com/wiki/${slugPage}`;
          const rawRes = await fetchText(`https://www.pcgamingwiki.com/w/index.php?title=${slugPage}&action=raw`, {}, 2000);
          if (rawRes.ok) wt = rawRes.text;
        }
      }

      // 2. Резерв через редирект appid.php
      if (!wt && appId) {
        const redir = await fetchRedirectUrlOnly(`https://www.pcgamingwiki.com/api/appid.php?appid=${appId}`, 2200);
        if (redir.ok && redir.finalUrl && /\/wiki\//i.test(redir.finalUrl)) {
          wikiUrl = redir.finalUrl;
          const rawUrl = wikiUrl.includes('?') ? `${wikiUrl}&action=raw` : `${wikiUrl}?action=raw`;
          const rawRes = await fetchText(rawUrl, {}, 2200);
          if (rawRes.ok) wt = rawRes.text;
        }
      }

      // 3. Резерв по названию игры через MediaWiki API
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
    releaseYear: bundle?.releaseYear || null,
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

// 3. Точный парсер HLTB с защитой от попадания DLC (relationships) и отдельных платформ (individuality) вместо основной игры
function extractHltbHoursFromGameObj(obj, pageUrl) {
  if (!obj || typeof obj !== 'object') return null;
  const toH = (sec) => {
    const n = Number(sec);
    return n > 0 ? formatHoursNum(n / 3600) : null;
  };
  const mainH = toH(obj.comp_main) || toH(obj.comp_all);
  const extraH = toH(obj.comp_plus);
  const compH = toH(obj.comp_100);
  if (!mainH && !extraH && !compH) return null;

  return {
    found: true,
    isApproximate: false,
    source: 'HLTB',
    mainHours: mainH || extraH || compH,
    mainExtraHours: extraH,
    completionistHours: compH,
    url: obj.game_id ? `https://howlongtobeat.com/game/${obj.game_id}` : pageUrl
  };
}

function findMatchingHltbGameInTree(node, targetId, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  if (!Array.isArray(node)) {
    const hasComp = typeof node.comp_main === 'number' || typeof node.comp_all === 'number' || typeof node.comp_plus === 'number';
    if (hasComp && !node.platform) {
      if (targetId && String(node.game_id) === String(targetId)) return node;
      if (!targetId && node.game_id && node.game_type !== 'dlc') return node;
    }
  }
  for (const [k, val] of Object.entries(node)) {
    if (k === 'relationships' || k === 'individuality' || k === 'platformData') continue;
    if (val && typeof val === 'object') {
      const hit = findMatchingHltbGameInTree(val, targetId, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function extractBalancedJsonAround(text, anchorIdx) {
  let start = anchorIdx;
  while (start >= 0 && text[start] !== '{') start--;
  if (start < 0) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  const maxEnd = Math.min(text.length, start + 25000);
  for (let i = start; i < maxEnd; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function parseHltbHtmlPayload(html, pageUrl, targetHltbId = null) {
  if (!html || /Just a moment|cf-challenge/i.test(html)) return null;

  const urlIdMatch = String(pageUrl || '').match(/\/game\/(\d+)/);
  const expectedId = targetHltbId || (urlIdMatch ? urlIdMatch[1] : null);

  // 1) Точный парсинг <script id="__NEXT_DATA__"> (строго массив основной игры pageProps.game.data.game)
  const nextDataMatch = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextDataMatch) {
    try {
      const parsed = JSON.parse(nextDataMatch[1]);
      const gameArr = parsed?.props?.pageProps?.game?.data?.game;
      if (Array.isArray(gameArr) && gameArr.length > 0) {
        const mainObj = (expectedId && gameArr.find((g) => String(g?.game_id) === String(expectedId))) || gameArr[0];
        const res = extractHltbHoursFromGameObj(mainObj, pageUrl);
        if (res) return res;
      }
      const treeHit = findMatchingHltbGameInTree(parsed, expectedId);
      const treeRes = extractHltbHoursFromGameObj(treeHit, pageUrl);
      if (treeRes) return treeRes;
    } catch (_) {}
  }

  // 2) Сборка потока Next.js App Router RSC (self.__next_f.push) с привязкой к конкретному game_id
  const rscChunks = [];
  for (const m of html.matchAll(/self\.__next_f\.push\(\[\s*1\s*,\s*"((?:\\.|[^"\\])*)"\s*\]\)/g)) {
    try {
      rscChunks.push(JSON.parse(`"${m[1]}"`));
    } catch (_) {}
  }
  const searchPool = rscChunks.length > 0 ? rscChunks.join('') : html.replace(/\\"/g, '"');

  if (expectedId) {
    const idRe = new RegExp(`"game_id"\\s*:\\s*${String(expectedId).replace(/\D/g, '')}\\b`, 'g');
    for (const m of searchPool.matchAll(idRe)) {
      const rawObjStr = extractBalancedJsonAround(searchPool, m.index);
      if (!rawObjStr || (!rawObjStr.includes('"comp_main"') && !rawObjStr.includes('"comp_all"'))) continue;
      try {
        const obj = JSON.parse(rawObjStr);
        if (obj.platform) continue;
        const res = extractHltbHoursFromGameObj(obj, pageUrl);
        if (res) return res;
      } catch (_) {
        const cm = rawObjStr.match(/"comp_main"\s*:\s*(\d+)/);
        const cp = rawObjStr.match(/"comp_plus"\s*:\s*(\d+)/);
        const c1 = rawObjStr.match(/"comp_100"\s*:\s*(\d+)/);
        const ca = rawObjStr.match(/"comp_all"\s*:\s*(\d+)/);
        const res = extractHltbHoursFromGameObj({
          game_id: expectedId,
          comp_main: cm ? Number(cm[1]) : 0,
          comp_plus: cp ? Number(cp[1]) : 0,
          comp_100: c1 ? Number(c1[1]) : 0,
          comp_all: ca ? Number(ca[1]) : 0
        }, pageUrl);
        if (res) return res;
      }
    }
  }

  // 3) SEO <meta description> ("is about 25½ Hours in length ... around 105 Hours to obtain 100%")
  const metaMatch = html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]+content=["']([^"']+)["']/i);
  if (metaMatch) {
    const metaDesc = decodeEntities(metaMatch[1]);
    const mmMain = metaDesc.match(/is\s+about\s+([\d.½¼¾]+\s*(?:Hours?|Hrs?|Mins?))\s+in\s+length/i);
    const mm100 = metaDesc.match(/around\s+([\d.½¼¾]+\s*(?:Hours?|Hrs?|Mins?))\s+to\s+obtain\s+100%/i);
    const mainH = parseHltbTimeToken(mmMain?.[1]);
    const compH = parseHltbTimeToken(mm100?.[1]);
    if (mainH || compH) {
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

  // 4) Извлечение из верхних карточек статистики HTML (отсекая нижнюю таблицу Additional Content / DLC)
  let cleanHtml = html
    .replace(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, '');
  const dlcCut = cleanHtml.search(/Additional\s+Content|DLC\/Expansion/i);
  if (dlcCut > 200) cleanHtml = cleanHtml.slice(0, dlcCut);

  const plain = decodeEntities(cleanHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  const tokenRe = '([\\d.½¼¾]+\\s*(?:Hours?|Hrs?|Mins?|Minutes?)|\\d+h(?:\\s*\\d+m)?|\\d+m)';
  const mMain =
    plain.match(new RegExp(`Main\\s+Story\\s+${tokenRe}`, 'i')) ||
    plain.match(new RegExp(`All\\s+Styles\\s+${tokenRe}`, 'i')) ||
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
      3600
    );
    if (!res.ok) return null;
    return parseHltbHtmlPayload(res.text, pageUrl, hltbId);
  } catch (_) {
    return null;
  }
}

async function discoverHltbApiPaths() {
  const defaults = ['/api/find', '/api/seek', '/api/locate', '/api/finder', '/api/s', '/api/search'];
  if (cachedHltbBase) return [cachedHltbBase, ...defaults];

  try {
    const stored = await chrome.storage.local.get(['hltb_ep_v4']);
    if (stored?.hltb_ep_v4 && Date.now() - stored.hltb_ep_v4.ts < HLTB_EP_TTL_MS) {
      cachedHltbBase = stored.hltb_ep_v4.path;
      return [cachedHltbBase, ...defaults];
    }

    const home = await fetchText('https://howlongtobeat.com/', {}, 2200);
    if (home.ok) {
      const chunkUrls = [...home.text.matchAll(/\/_next\/static\/chunks\/[^"'\s>]+\.js/g)]
        .map((m) => m[0])
        .filter((u) => /_app|main|page|search|index|webpack/i.test(u))
        .slice(0, 5);
      const scripts = await Promise.all(chunkUrls.map((u) => fetchText(`https://howlongtobeat.com${u}`, {}, 1900)));
      const found = [];
      for (const s of scripts) {
        if (!s.ok) continue;
        for (const m of s.text.matchAll(/["'`](\/api\/[a-z0-9_/-]+?)(?:\/init)?["'`]/gi)) {
          const p = m[1].replace(/\/+$/, '');
          if (p && p !== '/api' && !/\/(?:user|login|logout|submit|steam)/i.test(p) && !found.includes(p)) {
            found.push(p);
          }
        }
      }
      if (found.length) return [...found, ...defaults];
    }
  } catch (_) {}
  return defaults;
}

async function probeHltbInit(basePath) {
  const { ok, data } = await fetchJson(`https://howlongtobeat.com${basePath}/init?t=${Date.now()}`, {}, 2000);
  if (!ok || !data?.token) throw new Error('No token');
  cachedHltbBase = basePath;
  chrome.storage.local.set({ hltb_ep_v4: { path: basePath, ts: Date.now() } });
  return { endpoint: `https://howlongtobeat.com${basePath}`, token: data.token, hpKey: data.hpKey, hpVal: data.hpVal };
}

function chooseBestHltbCandidate(list, title, searchTitle, releaseYear) {
  const asksDlc = /\b(?:dlc|expansion)\b/i.test(title);
  const asksDemo = /\b(?:demo|prologue|trial)\b/i.test(title);

  let bestItem = null;
  let bestScore = -Infinity;

  for (const g of list) {
    if (!g) continue;
    let score = 0;
    const gName = g.game_name || '';

    if (canonicalKey(gName) === canonicalKey(title)) score += 60;
    else if (titlesMatch(gName, title) || titlesMatch(gName, searchTitle)) score += 48;
    else if (canonicalKey(gName).includes(canonicalKey(searchTitle)) || canonicalKey(searchTitle).includes(canonicalKey(gName))) score += 18;

    if (!asksDlc && String(g.game_type || '').toLowerCase() === 'dlc') score -= 70;
    if (!asksDemo && /\b(?:demo|prologue|trial|playtest)\b/i.test(gName)) score -= 60;

    const gYear = Number(g.release_world || 0);
    if (releaseYear && gYear > 1970) {
      const diff = Math.abs(gYear - releaseYear);
      if (diff === 0) score += 38;
      else if (diff === 1) score += 26;
      else if (diff >= 4) score -= 28;
    }

    const popularity = Number(g.comp_all_count || g.count_comp || 0);
    score += Math.min(12, Math.log10(popularity + 1) * 3.5);

    if (score > bestScore) {
      bestScore = score;
      bestItem = g;
    }
  }
  return bestItem || list[0];
}

async function tryFetchHltbSearchApi(title, releaseYear = null) {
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
    size: 10,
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

  const { ok, data } = await fetchJson(auth.endpoint, { method: 'POST', headers, body: JSON.stringify(payload) }, 2600);
  const list = data?.data;
  if (!ok || !Array.isArray(list) || !list.length) return null;

  const best = chooseBestHltbCandidate(list, title, searchTitle, releaseYear);
  return extractHltbHoursFromGameObj(best, `https://howlongtobeat.com/?q=${encodeURIComponent(searchTitle)}`);
}

async function fetchPlaytime(title, steamAppId, settings) {
  const country = (settings.country || 'UA').toUpperCase();
  const resolvedAppId = steamAppId || (await withDeadline(resolveSteamAppId(title, country), 2800, null));

  const steamBundlePromise = resolvedAppId
    ? withDeadline(getSharedSteamBundle(resolvedAppId, country), 4800, null)
    : Promise.resolve(null);

  const pcgwPromise = withDeadline(getPcgwMetaByAppId(resolvedAppId, title), 3400, null);

  const exactHltbPromise = withDeadline((async () => {
    const directViaPcgw = pcgwPromise.then((pcgw) => (pcgw?.hltbId ? tryFetchHltbDirectPage(pcgw.hltbId) : null));
    const searchViaApi = (async () => {
      let queryTitle = title;
      let relYear = null;
      if (resolvedAppId) {
        const b = await withDeadline(steamBundlePromise, 2200, null);
        if (b?.englishTitle && (hasNonAscii(queryTitle) || !queryTitle)) queryTitle = b.englishTitle;
        relYear = b?.releaseYear || null;
      }
      return tryFetchHltbSearchApi(queryTitle, relYear);
    })();

    // Если прямая страница по ID из PCGamingWiki ответила первой — сразу возвращаем её точные часы
    const firstDirect = await directViaPcgw;
    if (firstDirect) return firstDirect;
    return await searchViaApi;
  })(), 5800, null);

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
      source: bundle.approxSource || 'статистика Steam',
      mainHours: `~${bundle.approxMainHours}`,
      mainExtraHours: bundle.approxExtraHours ? `~${bundle.approxExtraHours}` : null,
      completionistHours: null,
      url: bestHltbUrl
    };
  }

  return { found: false, isApproximate: false, url: bestHltbUrl };
}

// 4 & 5. Glitchwave (рейтинг + позиции в общем чарте All-Time и за год выпуска) и Backloggd
function parseJsonLdMeta(html) {
  const scripts = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const s of scripts) {
    try {
      const parsed = JSON.parse(s[1].trim());
      for (const item of (Array.isArray(parsed) ? parsed : [parsed])) {
        const agg = item?.aggregateRating;
        const pubYear = extractYearFromDateStr(item?.datePublished || item?.releaseDate);
        if (agg?.ratingValue) {
          return {
            score: String(agg.ratingValue),
            count: String(agg.ratingCount || agg.reviewCount || '0'),
            releaseYear: pubYear ? String(pubYear) : null
          };
        }
      }
    } catch (_) {}
  }
  return null;
}

// Извлечение позиций игры в чартах Glitchwave (за всё время и за год выпуска) с отсечением жанровых/платформенных подчартов
function parseGlitchwaveChartRanks(html) {
  let overallRank = null;
  let yearRank = null;
  let rankYear = null;
  let overallChartUrl = null;
  let yearChartUrl = null;

  if (!html) return { overallRank, yearRank, rankYear, overallChartUrl, yearChartUrl };

  const cleaned = html
    .replace(/<(?:script|style|header|nav|footer)[\s\S]*?<\/(?:script|style|header|nav|footer)>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const normRank = (rawNum) => {
    if (!rawNum) return null;
    const digits = String(rawNum).replace(/[^\d]/g, '');
    const n = parseInt(digits, 10);
    return (!Number.isNaN(n) && n > 0 && n <= 100000) ? `#${n}` : null;
  };

  // Проход 1: ссылки <a href=".../charts/..."> и их непосредственный контекст
  const anchorRe = /<a\b[^>]*href=["']([^"']*?\/charts\/[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(cleaned)) !== null) {
    const href = decodeEntities(m[1]);
    const inner = decodeEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

    let beforeRaw = cleaned.slice(Math.max(0, m.index - 65), m.index);
    let afterRaw = cleaned.slice(m.index + m[0].length, Math.min(cleaned.length, m.index + m[0].length + 65));

    const prevClose = beforeRaw.toLowerCase().lastIndexOf('</a>');
    if (prevClose !== -1) beforeRaw = beforeRaw.slice(prevClose + 4);
    const nextOpen = afterRaw.toLowerCase().indexOf('<a');
    if (nextOpen !== -1) afterRaw = afterRaw.slice(0, nextOpen);

    const before = decodeEntities(beforeRaw.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
    const after = decodeEntities(afterRaw.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
    const fullUrl = href.startsWith('http')
      ? href
      : `https://glitchwave.com${href.startsWith('/') ? href : '/' + href}`;

    // Пропускаем жанровые, платформенные и теговые подчарты (/g:..., /p:..., ?genre=..., "in Action RPG")
    if (/\/(?:g|p|d|ge|pl|de|t|l|s):/i.test(href)) continue;
    if (/[?&](?:g|genres?|p|platforms?|d|descriptors?|tags?)=/i.test(href)) continue;
    if (/\/charts\/(?:top\/game|game)\/(?:all-time|\d{4})\/(?!\d+\/?(?:#|$))[a-z]/i.test(href)) continue;
    if (/^\s*(?:in|for|of)\s+(?!19[7-9]\d\b|20[0-3]\d\b|all[\s-]?time\b)[a-zA-Z]{2,}/i.test(after)) continue;

    const ymHref =
      href.match(/\/charts\/(?:top\/game\/|game\/)?(19[7-9]\d|20[0-3]\d)(?:[/?#]|$)/i) ||
      href.match(/[?&](?:y|year|release_year)=(19[7-9]\d|20[0-3]\d)\b/i);
    const ymInner = inner.match(/\b(19[7-9]\d|20[0-3]\d)\b/);
    const ymAfter = after.match(/^\s*(?:for|in|of)?\s*\(?(19[7-9]\d|20[0-3]\d)\)?\b(?!\s+(?:in|for)\s+[a-zA-Z])/i);
    const yr = ymHref?.[1] || ymInner?.[1] || ymAfter?.[1] || null;

    const mHashIn = inner.match(/#\s*([\d,]+)/);
    const mOrdIn = inner.match(/\b([\d,]+)(?:st|nd|rd|th)\b/i);
    const mPlainIn = inner.match(/^#?\s*([\d,]+)$/);
    const mPosHref = href.match(/#pos(\d+)\b/i);
    const mBefore = before.match(/(?:#\s*([\d,]+)|\b([\d,]+)(?:st|nd|rd|th))\s*(?:for|in|of)?\s*$/i);

    let rankStr = null;
    if (mHashIn) rankStr = normRank(mHashIn[1]);
    else if (mOrdIn) rankStr = normRank(mOrdIn[1]);
    else if (mPlainIn && mPlainIn[1].replace(/,/g, '') !== yr) rankStr = normRank(mPlainIn[1]);
    else if (mPosHref) rankStr = normRank(mPosHref[1]);
    else if (mBefore) rankStr = normRank(mBefore[1] || mBefore[2]);

    const isAllTime =
      /\/all-time\b/i.test(href) ||
      /\b(?:overall|all[\s-]?time)\b/i.test(`${inner} ${after} ${before.slice(-20)}`);

    if (isAllTime && !yr) {
      if (rankStr && !overallRank) {
        overallRank = rankStr;
        overallChartUrl = fullUrl;
      }
      continue;
    }

    if (yr && rankStr && !yearRank) {
      yearRank = rankStr;
      rankYear = yr;
      yearChartUrl = fullUrl;
      continue;
    }

    if (!yr && rankStr && !overallRank && /\b(?:Ranked|Rank|Overall|Chart)\b/i.test(before)) {
      overallRank = rankStr;
      overallChartUrl = fullUrl;
    }
  }

  // Проход 2: текстовый резерв по очищенному тексту страницы
  const plain = decodeEntities(cleaned.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

  if (!overallRank) {
    const mOv =
      plain.match(/(?:#\s*([\d,]+)|\b([\d,]+)(?:st|nd|rd|th))\s*(?:overall|(?:\bof\s+)?all[\s-]?time)\b/i) ||
      plain.match(/\b(?:Overall|All[\s-]?time)\s*(?:rank(?:ing)?|chart)?\s*:?\s*#\s*([\d,]+)/i);
    if (mOv) overallRank = normRank(mOv[1] || mOv[2]);
  }

  if (!yearRank) {
    const mYr1 = plain.match(/(?:#\s*([\d,]+)|\b([\d,]+)(?:st|nd|rd|th))\s*(?:(?:for|in|of)\s+|\()(19[7-9]\d|20[0-3]\d)\)?\b(?!\s+(?:in|for)\s+[a-zA-Z])/i);
    const mYr2 = !mYr1 && plain.match(/#\s*([\d,]+)\s+(19[7-9]\d|20[0-3]\d)\b(?!\s+(?:in|for)\s+[a-zA-Z])/i);
    const mYr3 = !mYr1 && !mYr2 && plain.match(/\b(19[7-9]\d|20[0-3]\d)\s*(?:chart|rank(?:ing)?)\s*:?\s*#\s*([\d,]+)/i);

    if (mYr1) {
      yearRank = normRank(mYr1[1] || mYr1[2]);
      rankYear = mYr1[3];
    } else if (mYr2) {
      yearRank = normRank(mYr2[1]);
      rankYear = mYr2[2];
    } else if (mYr3) {
      rankYear = mYr3[1];
      yearRank = normRank(mYr3[2]);
    }
  }

  if (!rankYear) {
    const relMatch =
      plain.match(/\bReleased\s*:?\s*(?:[A-Za-z]+\s+\d{1,2},?\s+|\d{1,2}\s+[A-Za-z]+\s+)?(19[7-9]\d|20[0-3]\d)\b/i) ||
      html.match(/<title>[^<]*?\((19[7-9]\d|20[0-3]\d)\)[^<]*?<\/title>/i);
    if (relMatch) rankYear = relMatch[1];
  }

  return { overallRank, yearRank, rankYear, overallChartUrl, yearChartUrl };
}

async function resolveEnglishMetaIfNeeded(title, steamAppId, settings) {
  const country = (settings.country || 'UA').toUpperCase();
  const appId = steamAppId || (hasNonAscii(title) ? await resolveSteamAppId(title, country) : null);
  if (!appId) return { title, releaseYear: null };
  const b = await getSharedSteamBundle(appId, country);
  const enTitle = (b?.englishTitle && (hasNonAscii(title) || !title)) ? b.englishTitle : (title || b?.englishTitle || '');
  return { title: enTitle, releaseYear: b?.releaseYear ? String(b.releaseYear) : null };
}

async function fetchGlitchwave(title, slug, steamAppId, settings) {
  const meta = await resolveEnglishMetaIfNeeded(title, steamAppId, settings);
  const enTitle = meta.title || title || '';
  const baseTitle = stripEditionSuffix(enTitle) || enTitle;
  const enSlug = slugify(enTitle) || slug;
  const baseSlug = slugify(baseTitle);
  const searchUrl = `https://glitchwave.com/search?type=g&q=${encodeURIComponent(baseTitle || enTitle)}`;
  if (!enSlug && !baseSlug) return { status: 'not_found', score: null, count: null, url: searchUrl };

  const slugCandidates = [...new Set([enSlug, baseSlug, slug].filter(Boolean))];
  let targetUrl = `https://glitchwave.com/game/${slugCandidates[0]}/`;
  let html = '';

  try {
    for (const cand of slugCandidates) {
      const tryUrl = `https://glitchwave.com/game/${cand}/`;
      const res = await fetchText(tryUrl, { credentials: 'include' }, 3000);
      if (res.status === 403 || res.status === 503 || /Just a moment|cf-challenge/i.test(res.text)) {
        return { status: 'cloudflare', score: null, count: null, url: tryUrl };
      }
      if (res.ok) {
        targetUrl = tryUrl;
        html = res.text;
        break;
      }
    }

    // Если прямой слаг дал 404 — проверяем поиск Glitchwave
    if (!html && baseTitle) {
      const sRes = await fetchText(searchUrl, { credentials: 'include' }, 2600);
      if (sRes.status === 403 || sRes.status === 503 || /Just a moment|cf-challenge/i.test(sRes.text)) {
        return { status: 'cloudflare', score: null, count: null, url: targetUrl };
      }
      if (sRes.ok) {
        const hit = sRes.text.match(/href=["'](?:https:\/\/glitchwave\.com)?\/game\/([a-z0-9-]+)\/["']/i);
        if (hit) {
          targetUrl = `https://glitchwave.com/game/${hit[1]}/`;
          const gRes = await fetchText(targetUrl, { credentials: 'include' }, 2600);
          if (gRes.ok && !/Just a moment|cf-challenge/i.test(gRes.text)) {
            html = gRes.text;
          }
        }
      }
    }

    if (!html) return { status: 'not_found', score: null, count: null, url: searchUrl };

    const ranks = parseGlitchwaveChartRanks(html);
    const ld = parseJsonLdMeta(html);
    const finalYear = ranks.rankYear || ld?.releaseYear || meta.releaseYear || null;

    if (ld?.score) {
      return {
        status: 'ok',
        score: ld.score,
        count: ld.count,
        overallRank: ranks.overallRank,
        yearRank: ranks.yearRank,
        rankYear: finalYear,
        overallChartUrl: ranks.overallChartUrl,
        yearChartUrl: ranks.yearChartUrl,
        ranksChecked: true,
        url: targetUrl
      };
    }

    const sm =
      html.match(/itemprop=["']ratingValue["'][^>]*>\s*([0-5]\.\d{1,2})/i) ||
      html.match(/class=["'][^"']*(?:avg_rating|rating_num|game_rating)[^"']*["'][^>]*>\s*([0-5]\.\d{1,2})/i) ||
      html.match(/([0-5]\.\d{2})\s*(?:<\/span>\s*)?\/\s*(?:<span[^>]*>)?5\.0/i);
    const cm =
      html.match(/itemprop=["']ratingCount["'][^>]*content=["']([\d,]+)["']/i) ||
      html.match(/([\d,]+)\s*ratings?/i);

    if (sm || ranks.overallRank || ranks.yearRank) {
      return {
        status: 'ok',
        score: sm ? sm[1] : null,
        count: cm ? cm[1] : '—',
        overallRank: ranks.overallRank,
        yearRank: ranks.yearRank,
        rankYear: finalYear,
        overallChartUrl: ranks.overallChartUrl,
        yearChartUrl: ranks.yearChartUrl,
        ranksChecked: true,
        url: targetUrl
      };
    }
  } catch (_) {}
  return { status: 'not_found', score: null, count: null, url: searchUrl };
}

async function fetchBackloggd(title, slug, steamAppId, settings) {
  const meta = await resolveEnglishMetaIfNeeded(title, steamAppId, settings);
  const enTitle = meta.title || title || '';
  const enSlug = slugify(enTitle) || slug;
  const searchUrl = `https://backloggd.com/search/games/${encodeURIComponent(stripEditionSuffix(enTitle) || enTitle)}/`;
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
    const ld = parseJsonLdMeta(res.text);
    if (ld?.score) return { status: 'ok', score: ld.score, count: ld.count, url: targetUrl };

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
  if (source === 'glitchwave') return (data.status === 'ok' && data.score && data.ranksChecked) ? CACHE_TTL_MS : 0;
  if (source === 'backloggd') return (data.status === 'ok' && data.score) ? CACHE_TTL_MS : 0;
  return 0;
}

async function handleSingleSource({ source, title, steamAppId, forceRefresh }) {
  const stored = await chrome.storage.local.get(['settings']);
  const settings = stored.settings || { country: 'UA', itadKey: '' };
  const clean = cleanGameTitle(title);
  const slug = slugify(clean);
  const baseSlug = slugify(stripEditionSuffix(clean));
  const idPart = steamAppId ? `app_${steamAppId}` : `slug_${slug}`;
  const cacheKey = `v140_${source}_${idPart}_${settings.country}`;

  if (!forceRefresh && (steamAppId || slug)) {
    const keys = [cacheKey];
    if (slug) keys.push(`domSync_${slug}`);
    if (baseSlug && baseSlug !== slug) keys.push(`domSync_${baseSlug}`);
    const c = await chrome.storage.local.get(keys);

    const domSynced = (slug && c[`domSync_${slug}`]?.[source]) || (baseSlug && c[`domSync_${baseSlug}`]?.[source]);
    // Для glitchwave используем domSync сразу, если там уже проверены позиции в чартах
    if (domSynced && source !== 'cloudbase') {
      if (source !== 'glitchwave' || domSynced.ranksChecked || domSynced.overallRank || domSynced.yearRank) {
        return { ok: true, source, data: domSynced };
      }
    }
    const cached = c[cacheKey];
    if (cached && Date.now() - cached.timestamp < (cached.ttl || CACHE_TTL_MS)) {
      return { ok: true, source, data: cached.data };
    }
  }

  let data = null;
  if (source === 'steam') data = await withDeadline(fetchSteamData(steamAppId, clean, settings), 5500, null);
  else if (source === 'cloudbase') data = await withDeadline(fetchCloudAndGfn(clean, slug, steamAppId, settings), 6000, null);
  else if (source === 'hltb') data = await withDeadline(fetchPlaytime(clean, steamAppId, settings), 6800, null);
  else if (source === 'glitchwave') data = await withDeadline(fetchGlitchwave(clean, slug, steamAppId, settings), 5000, null);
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
