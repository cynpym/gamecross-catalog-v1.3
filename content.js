// GameCross Catalog — content.js (v1.4.0)
(function () {
  if (window.__gcxInitV140) return;
  window.__gcxInitV140 = true;

  const host = location.hostname.replace(/^www\./, '');
  let lastMountedSignature = null;
  let pollTimer = null;
  let lastSyncedHltbKey = '';
  let lastSyncedGwChartSig = '';

  function isExtensionAlive() {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function safeStorageGet(keys, cb) {
    if (!isExtensionAlive()) return;
    try {
      chrome.storage.local.get(keys, (res) => {
        try {
          if (!chrome.runtime.lastError) cb(res || {});
        } catch (_) {}
      });
    } catch (_) {}
  }

  function safeStorageSet(obj, cb) {
    if (!isExtensionAlive()) return;
    try {
      chrome.storage.local.set(obj, () => {
        try {
          if (!chrome.runtime.lastError && cb) cb();
        } catch (_) {}
      });
    } catch (_) {}
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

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

  function hasVal(v) {
    return v !== null && v !== undefined && v !== '' && v !== '—' && v !== 'Нет данных';
  }

  function normalizeRankToken(raw) {
    if (!hasVal(raw)) return null;
    const digits = String(raw).replace(/[^\d]/g, '');
    const n = parseInt(digits, 10);
    return (!Number.isNaN(n) && n > 0 && n <= 100000) ? `#${n}` : null;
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
    const s = String(rawStr)
      .replace(/½/g, '.5')
      .replace(/¼/g, '.25')
      .replace(/¾/g, '.75')
      .trim();
    if (!s || s === '--' || s === '-' || /^0+(?:\.0+)?\s*(?:h|m)/i.test(s)) return null;

    const hm = s.match(/(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s+(\d+)\s*m(?:ins?|inutes?)?\b/i);
    if (hm) {
      return formatHoursNum(parseFloat(hm[1]) + (parseFloat(hm[2]) / 60));
    }

    const um = s.match(/(\d+(?:\.\d+)?)\s*(Hours?|Hrs?|Mins?|Minutes?|h|m)\b/i);
    if (um) {
      const val = parseFloat(um[1]);
      if (Number.isNaN(val) || val <= 0) return null;
      const unit = um[2].toLowerCase();
      if (unit.startsWith('m')) return formatHoursNum(Math.max(0.1, val / 60));
      return formatHoursNum(val);
    }
    return null;
  }

  function extractHltbTimesFromContainer(rootEl) {
    if (!rootEl) return null;
    let mainH = null;
    let extraH = null;
    let compH = null;
    let allStylesH = null;

    const items = rootEl.querySelectorAll('li, [class*="GameStats"] > div, [class*="search_list_tidbit"]');
    if (items.length > 0) {
      for (const el of items) {
        if (el.closest('#gcx-catalog-panel')) continue;
        const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt) continue;
        if (/^(?:Main\s+Story|Single-Player|Solo)\b/i.test(txt) && !mainH) {
          mainH = parseHltbTimeToken(txt);
        } else if (/^All\s+Styles\b/i.test(txt) && !allStylesH) {
          allStylesH = parseHltbTimeToken(txt);
        } else if (/^(?:Main\s*\+\s*(?:Sides|Extras)|Co-Op)\b/i.test(txt) && !extraH) {
          extraH = parseHltbTimeToken(txt);
        } else if (/^Completionist\b/i.test(txt) && !compH) {
          compH = parseHltbTimeToken(txt);
        }
      }
    }

    if (!mainH && !allStylesH && !extraH && !compH) {
      for (const tr of rootEl.querySelectorAll('tr')) {
        if (tr.closest('#gcx-catalog-panel')) continue;
        const cells = [...tr.querySelectorAll('td, th')].map((c) => (c.innerText || '').trim());
        if (cells.length >= 3) {
          const label = cells[0];
          const avgCell = cells[2] || cells[1];
          if (/^(?:Main\s+Story|Single-Player|Solo)$/i.test(label) && !mainH) mainH = parseHltbTimeToken(avgCell);
          else if (/^All\s+Styles$/i.test(label) && !allStylesH) allStylesH = parseHltbTimeToken(avgCell);
          else if (/^(?:Main\s*\+\s*(?:Sides|Extras)|Co-Op)$/i.test(label) && !extraH) extraH = parseHltbTimeToken(avgCell);
          else if (/^Completionist$/i.test(label) && !compH) compH = parseHltbTimeToken(avgCell);
        }
      }
    }

    const rawText = (rootEl.innerText || '').replace(/\s+/g, ' ');
    const tokRe = '([\\d.½¼¾]+\\s*(?:Hours?|Hrs?|Mins?|Minutes?)|\\d+h(?:\\s*\\d+m)?|\\d+m)';
    if (!mainH) mainH = parseHltbTimeToken(rawText.match(new RegExp(`(?:Main\\s+Story|Solo)\\s+${tokRe}`, 'i'))?.[1]);
    if (!allStylesH) allStylesH = parseHltbTimeToken(rawText.match(new RegExp(`All\\s+Styles\\s+${tokRe}`, 'i'))?.[1]);
    if (!extraH) extraH = parseHltbTimeToken(rawText.match(new RegExp(`(?:Main\\s*\\+\\s*(?:Sides|Extras)|Co-Op)\\s+${tokRe}`, 'i'))?.[1]);
    if (!compH) compH = parseHltbTimeToken(rawText.match(new RegExp(`Completionist\\s+${tokRe}`, 'i'))?.[1]);

    const finalMain = mainH || allStylesH || extraH || compH;
    if (!finalMain) return null;

    return {
      found: true,
      isApproximate: false,
      source: 'HLTB',
      mainHours: finalMain,
      mainExtraHours: extraH,
      completionistHours: compH
    };
  }

  // Чтение оценки, количества голосов и позиций в чартах (All-Time и за год выпуска) прямо из DOM Glitchwave
  function scrapeLocalGlitchwaveDom() {
    let overallRank = null;
    let yearRank = null;
    let rankYear = null;
    let overallChartUrl = null;
    let yearChartUrl = null;

    // Собираем чистый текст страницы без шапки, футера и нашего собственного виджета
    const cloneRoot = (document.querySelector('main, #content, .page_object_section') || document.body).cloneNode(true);
    cloneRoot.querySelectorAll('#gcx-catalog-panel, #gcx-launcher-pill, header, nav, footer, script, style').forEach((n) => n.remove());

    const scoreEl = cloneRoot.querySelector('.avg_rating, .rating_num, [itemprop="ratingValue"]');
    const countEl = cloneRoot.querySelector('[itemprop="ratingCount"], .rating_count');
    const cleanText = (cloneRoot.innerText || cloneRoot.textContent || '').replace(/\s+/g, ' ').trim();

    const fs = cleanText.match(/([0-5]\.\d{2})\s*\/\s*5\.0/);
    const fc = cleanText.match(/([\d,]+)\s*ratings?/i);
    const score = scoreEl ? scoreEl.textContent.trim() : (fs ? fs[1] : null);
    const count = countEl ? countEl.textContent.trim() : (fc ? fc[1] : null);

    // 1. Проверяем все ссылки на /charts/ в карточке игры
    const chartLinks = cloneRoot.querySelectorAll('a[href*="/charts/"]');
    for (const a of chartLinks) {
      const href = a.getAttribute('href') || '';
      const fullUrl = a.href || (href.startsWith('http') ? href : `https://glitchwave.com${href.startsWith('/') ? href : '/' + href}`);
      const inner = (a.textContent || '').replace(/\s+/g, ' ').trim();

      // Исключаем жанровые/платформенные/теговые подчарты
      if (/\/(?:g|p|d|ge|pl|de|t|l|s):/i.test(href)) continue;
      if (/[?&](?:g|genres?|p|platforms?|d|descriptors?|tags?)=/i.test(href)) continue;
      if (/\/charts\/(?:top\/game|game)\/(?:all-time|\d{4})\/(?!\d+\/?(?:#|$))[a-z]/i.test(href)) continue;

      const prevNodeText = (a.previousSibling?.textContent || '').replace(/\s+/g, ' ');
      const nextNodeText = (a.nextSibling?.textContent || '').replace(/\s+/g, ' ');

      if (/^\s*(?:in|for|of)\s+(?!19[7-9]\d\b|20[0-3]\d\b|all[\s-]?time\b)[a-zA-Z]{2,}/i.test(nextNodeText)) continue;

      const ymHref =
        href.match(/\/charts\/(?:top\/game\/|game\/)?(19[7-9]\d|20[0-3]\d)(?:[/?#]|$)/i) ||
        href.match(/[?&](?:y|year|release_year)=(19[7-9]\d|20[0-3]\d)\b/i);
      const ymInner = inner.match(/\b(19[7-9]\d|20[0-3]\d)\b/);
      const ymNext = nextNodeText.match(/^\s*(?:for|in|of)?\s*\(?(19[7-9]\d|20[0-3]\d)\)?\b(?!\s+(?:in|for)\s+[a-zA-Z])/i);
      const yr = ymHref?.[1] || ymInner?.[1] || ymNext?.[1] || null;

      const mHashIn = inner.match(/#\s*([\d,]+)/);
      const mOrdIn = inner.match(/\b([\d,]+)(?:st|nd|rd|th)\b/i);
      const mPlainIn = inner.match(/^#?\s*([\d,]+)$/);
      const mPosHref = href.match(/#pos(\d+)\b/i);
      const mPrev = prevNodeText.match(/(?:#\s*([\d,]+)|\b([\d,]+)(?:st|nd|rd|th))\s*(?:for|in|of)?\s*$/i);

      let rankStr = null;
      if (mHashIn) rankStr = normalizeRankToken(mHashIn[1]);
      else if (mOrdIn) rankStr = normalizeRankToken(mOrdIn[1]);
      else if (mPlainIn && mPlainIn[1].replace(/,/g, '') !== yr) rankStr = normalizeRankToken(mPlainIn[1]);
      else if (mPosHref) rankStr = normalizeRankToken(mPosHref[1]);
      else if (mPrev) rankStr = normalizeRankToken(mPrev[1] || mPrev[2]);

      const isAllTime =
        /\/all-time\b/i.test(href) ||
        /\b(?:overall|all[\s-]?time)\b/i.test(`${inner} ${nextNodeText} ${prevNodeText.slice(-20)}`);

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

      const parentRowText = (a.parentElement?.textContent || '').replace(/\s+/g, ' ');
      if (!yr && rankStr && !overallRank && /\b(?:Ranked|Rank|Overall|All[\s-]?time)\b/i.test(parentRowText)) {
        overallRank = rankStr;
        overallChartUrl = fullUrl;
      }
    }

    // 2. Текстовый резерв по строкам метаданных игры
    if (!overallRank) {
      const mOv =
        cleanText.match(/(?:#\s*([\d,]+)|\b([\d,]+)(?:st|nd|rd|th))\s*(?:overall|(?:\bof\s+)?all[\s-]?time)\b/i) ||
        cleanText.match(/\b(?:Overall|All[\s-]?time)\s*(?:rank(?:ing)?|chart)?\s*:?\s*#\s*([\d,]+)/i);
      if (mOv) overallRank = normalizeRankToken(mOv[1] || mOv[2]);
    }

    if (!yearRank) {
      const mYr1 = cleanText.match(/(?:#\s*([\d,]+)|\b([\d,]+)(?:st|nd|rd|th))\s*(?:(?:for|in|of)\s+|\()(19[7-9]\d|20[0-3]\d)\)?\b(?!\s+(?:in|for)\s+[a-zA-Z])/i);
      const mYr2 = !mYr1 && cleanText.match(/#\s*([\d,]+)\s+(19[7-9]\d|20[0-3]\d)\b(?!\s+(?:in|for)\s+[a-zA-Z])/i);
      const mYr3 = !mYr1 && !mYr2 && cleanText.match(/\b(19[7-9]\d|20[0-3]\d)\s*(?:chart|rank(?:ing)?)\s*:?\s*#\s*([\d,]+)/i);

      if (mYr1) {
        yearRank = normalizeRankToken(mYr1[1] || mYr1[2]);
        rankYear = mYr1[3];
      } else if (mYr2) {
        yearRank = normalizeRankToken(mYr2[1]);
        rankYear = mYr2[2];
      } else if (mYr3) {
        rankYear = mYr3[1];
        yearRank = normalizeRankToken(mYr3[2]);
      }
    }

    if (!rankYear) {
      const headerYear =
        document.title.match(/\((19[7-9]\d|20[0-3]\d)\)/) ||
        cleanText.match(/\bReleased\s*:?\s*(?:[A-Za-z]+\s+\d{1,2},?\s+|\d{1,2}\s+[A-Za-z]+\s+)?(19[7-9]\d|20[0-3]\d)\b/i);
      if (headerYear) rankYear = headerYear[1];
    }

    return {
      status: 'ok',
      score,
      count,
      overallRank,
      yearRank,
      rankYear,
      overallChartUrl,
      yearChartUrl,
      ranksChecked: true,
      url: location.href
    };
  }

  function cleanHoursInput(val) {
    if (!hasVal(val)) return null;
    return String(val).replace(/\s*(?:ч\.?|hrs?\.?|hours?)\s*$/i, '').trim() || null;
  }

  // Неразрушающее слияние всех полей, включая позиции в чартах Glitchwave
  function mergeGameData(base, incoming) {
    const out = {
      title: hasVal(incoming?.title) && incoming.title !== 'Игра' ? incoming.title : (base?.title || 'Игра'),
      slug: hasVal(incoming?.slug) ? incoming.slug : (base?.slug || ''),
      steamAppId: hasVal(incoming?.steamAppId) ? String(incoming.steamAppId) : (hasVal(base?.steamAppId) ? String(base.steamAppId) : null),
      steam: { ...(base?.steam || {}) },
      cloudbase: { ...(base?.cloudbase || {}) },
      hltb: { ...(base?.hltb || {}) },
      glitchwave: { ...(base?.glitchwave || {}) },
      backloggd: { ...(base?.backloggd || {}) },
      updatedAt: Date.now()
    };

    const incSt = incoming?.steam || {};
    if (hasVal(incSt.appId)) out.steam.appId = String(incSt.appId);
    if (!out.steamAppId && out.steam.appId) out.steamAppId = out.steam.appId;
    if (!out.steam.appId && out.steamAppId) out.steam.appId = out.steamAppId;
    if (hasVal(incSt.resolvedTitle)) out.steam.resolvedTitle = incSt.resolvedTitle;
    if (hasVal(incSt.releaseYear)) out.steam.releaseYear = incSt.releaseYear;
    if (hasVal(incSt.currentPrice)) out.steam.currentPrice = incSt.currentPrice;
    if (hasVal(incSt.twoYearLow)) {
      const baseIsItad = out.steam.twoYearLow && /Steam 2г/i.test(out.steam.twoYearLowSource || '');
      const incIsCs = /CheapShark/i.test(incSt.twoYearLowSource || '');
      if (!baseIsItad || !incIsCs) {
        out.steam.twoYearLow = incSt.twoYearLow;
        out.steam.twoYearLowSource = incSt.twoYearLowSource || out.steam.twoYearLowSource;
      }
    }
    if (hasVal(incSt.positivePercent)) {
      out.steam.positivePercent = Number(incSt.positivePercent);
      if (hasVal(incSt.ratingSource)) out.steam.ratingSource = incSt.ratingSource;
    }
    if (hasVal(incSt.totalReviews) && Number(incSt.totalReviews) > 0) out.steam.totalReviews = Number(incSt.totalReviews);
    if (hasVal(incSt.reviewDesc)) out.steam.reviewDesc = incSt.reviewDesc;
    if (hasVal(incSt.storeUrl)) out.steam.storeUrl = incSt.storeUrl;
    if (hasVal(incSt.steamDbUrl)) out.steam.steamDbUrl = incSt.steamDbUrl;

    const incCb = incoming?.cloudbase || {};
    if (incCb.verified) {
      out.cloudbase = { ...out.cloudbase, ...incCb, found: true, verified: true };
    } else if (incCb.found && !out.cloudbase.verified) {
      out.cloudbase = { ...out.cloudbase, ...incCb, found: true };
    }
    if (hasVal(incCb.url)) out.cloudbase.url = incCb.url;

    const incH = incoming?.hltb || {};
    const incHasH = hasVal(incH.mainHours) || hasVal(incH.mainExtraHours) || hasVal(incH.completionistHours);
    const baseExact = out.hltb?.found && out.hltb?.isApproximate === false && hasVal(out.hltb?.mainHours) && !String(out.hltb.mainHours).startsWith('~');
    if (incH.found && incH.isApproximate === false && incHasH) {
      out.hltb = { ...out.hltb, ...incH, found: true, isApproximate: false };
    } else if (incHasH && !baseExact) {
      out.hltb = { ...out.hltb, ...incH, found: true };
    }
    if (hasVal(incH.url) && (!out.hltb.url || /\/game(?:\/|\?id=)\d+/.test(incH.url))) out.hltb.url = incH.url;

    const incGw = incoming?.glitchwave || {};
    if (hasVal(incGw.score)) {
      out.glitchwave.status = 'ok';
      out.glitchwave.score = incGw.score;
    } else if (!hasVal(out.glitchwave.score) && incGw.status) {
      out.glitchwave.status = incGw.status;
    }
    if (hasVal(incGw.count)) out.glitchwave.count = incGw.count;
    if (hasVal(incGw.overallRank)) out.glitchwave.overallRank = incGw.overallRank;
    if (hasVal(incGw.yearRank)) out.glitchwave.yearRank = incGw.yearRank;
    if (hasVal(incGw.rankYear)) out.glitchwave.rankYear = String(incGw.rankYear);
    if (hasVal(incGw.overallChartUrl)) out.glitchwave.overallChartUrl = incGw.overallChartUrl;
    if (hasVal(incGw.yearChartUrl)) out.glitchwave.yearChartUrl = incGw.yearChartUrl;
    if (incGw.ranksChecked) out.glitchwave.ranksChecked = true;
    if (hasVal(incGw.url) && (!out.glitchwave.url || /\/game\//.test(incGw.url))) out.glitchwave.url = incGw.url;

    const incBg = incoming?.backloggd || {};
    if (hasVal(incBg.score)) {
      out.backloggd.status = 'ok';
      out.backloggd.score = incBg.score;
      if (hasVal(incBg.count)) out.backloggd.count = incBg.count;
    }
    if (hasVal(incBg.url) && (!out.backloggd.url || /\/games\/(?!search)/.test(incBg.url))) out.backloggd.url = incBg.url;

    return out;
  }

  function findCatalogMatches(catalog, steamAppId, slug) {
    const res = [];
    if (!catalog) return res;
    const baseSlug = slugify(stripEditionSuffix(slug || ''));
    for (const [k, rec] of Object.entries(catalog)) {
      const sameApp = steamAppId && (k === `steam_${steamAppId}` || (rec?.steamAppId && String(rec.steamAppId) === String(steamAppId)));
      const recSlug = rec?.slug || '';
      const recEnSlug = slugify(rec?.steam?.resolvedTitle || '');
      const recBaseSlug = slugify(stripEditionSuffix(rec?.steam?.resolvedTitle || rec?.title || ''));
      const sameSlug = Boolean(
        slug &&
        (k === `slug_${slug}` || recSlug === slug || recEnSlug === slug || (baseSlug && recBaseSlug === baseSlug))
      );
      if (sameApp || sameSlug) res.push({ key: k, record: rec });
    }
    return res;
  }

  // Неразрушающее сохранение данных из DOM (дополняет существующий domSync вместо его затирания)
  function saveDomSyncDirect(rawTitle, siteKey, payload, explicitSlug = '') {
    const fullSlug = explicitSlug || slugify(rawTitle);
    const baseSlug = slugify(stripEditionSuffix(rawTitle)) || fullSlug;
    if (!fullSlug && !baseSlug) return;

    const syncKeys = [...new Set([fullSlug, baseSlug].filter(Boolean))].map((s) => `domSync_${s}`);
    safeStorageGet([...syncKeys, 'catalog'], (stored) => {
      const updates = {};
      for (const sk of syncKeys) {
        const existing = stored[sk] || {};
        const prevSite = existing[siteKey] || {};
        const mergedSite = { ...prevSite };
        for (const [pk, pv] of Object.entries(payload || {})) {
          if (hasVal(pv) || typeof pv === 'boolean') mergedSite[pk] = pv;
        }
        mergedSite.updatedAt = Date.now();
        existing[siteKey] = mergedSite;
        updates[sk] = existing;
      }

      const catalog = stored.catalog || {};
      const matches = findCatalogMatches(catalog, null, fullSlug || baseSlug);
      if (matches.length > 0) {
        let combined = matches[0].record;
        for (const m of matches.slice(1)) combined = mergeGameData(combined, m.record);
        catalog[matches[0].key] = { ...combined, ...mergeGameData(combined, { [siteKey]: payload }) };
        updates.catalog = catalog;
      }
      safeStorageSet(updates);
    });
  }

  // Пассивный автоподхват карточек со страницы поиска HowLongToBeat (howlongtobeat.com/?q=...)
  function scanHltbSearchCardsIfOnSearch() {
    if (!host.endsWith('howlongtobeat.com')) return;
    if (/^\/game(?:\/|$)/.test(location.pathname)) return;

    const links = document.querySelectorAll('a[href^="/game/"]');
    if (!links.length) return;

    let syncedCount = 0;
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const idMatch = href.match(/^\/game\/(\d+)/);
      if (!idMatch) continue;
      const cardTitle = cleanGameTitle(a.textContent || '');
      if (!cardTitle || cardTitle.length < 2) continue;

      let card = a.parentElement;
      for (let i = 0; i < 5 && card && card !== document.body; i++) {
        const txt = card.innerText || '';
        if (/Main\s+Story|Completionist|All\s+Styles|Solo|Co-Op/i.test(txt)) break;
        card = card.parentElement;
      }
      if (!card || card === document.body) continue;

      const times = extractHltbTimesFromContainer(card);
      if (times?.mainHours) {
        const sig = `${idMatch[1]}:${times.mainHours}`;
        const fullUrl = `https://howlongtobeat.com/game/${idMatch[1]}`;
        saveDomSyncDirect(cardTitle, 'hltb', { ...times, url: fullUrl });
        if (syncedCount === 0 && lastSyncedHltbKey !== sig) {
          lastSyncedHltbKey = sig;
          const pill = document.getElementById('gcx-launcher-pill');
          if (pill) {
            pill.textContent = `✅ HLTB: ${cardTitle} (${times.mainHours} ч.)`;
            setTimeout(() => { if (pill) pill.textContent = '🎮 GameCross'; }, 4500);
          }
        }
        syncedCount++;
        if (syncedCount >= 4) break;
      }
    }
  }

  // Пассивный автоподхват позиций на общих (нефильтрованных) страницах чартов Glitchwave (/charts/...)
  function scanGlitchwaveChartsPageIfUnfiltered() {
    if (!host.endsWith('glitchwave.com')) return;
    if (!/^\/charts(?:\/|$)/i.test(location.pathname)) return;

    const fullPathAndQuery = location.pathname + location.search;
    // Пропускаем любые фильтрованные чарты по жанрам, платформам или дескрипторам
    if (/\/(?:g|p|d|ge|pl|de|t|l|s):/i.test(fullPathAndQuery)) return;
    if (/[?&](?:g|genres?|p|platforms?|d|descriptors?|tags?)=/i.test(location.search)) return;

    let isAllTimeChart = false;
    let chartYear = null;

    if (/^\/charts\/?$/i.test(location.pathname) || /^\/charts\/(?:top\/game\/|game\/)?all-time(?:\/\d+)?\/?$/i.test(location.pathname)) {
      const qYear = new URLSearchParams(location.search).get('year') || new URLSearchParams(location.search).get('y');
      if (qYear && /^(19[7-9]\d|20[0-3]\d)$/.test(qYear)) chartYear = qYear;
      else if (!location.search || /^\?(?:page=\d+)$/i.test(location.search)) isAllTimeChart = true;
    } else {
      const ym = location.pathname.match(/^\/charts\/(?:top\/game\/|game\/)?(19[7-9]\d|20[0-3]\d)(?:\/\d+)?\/?$/i);
      if (ym) chartYear = ym[1];
    }

    if (!isAllTimeChart && !chartYear) return;

    const sig = `${location.pathname}${location.search}`;
    if (lastSyncedGwChartSig === sig) return;

    const gameLinks = document.querySelectorAll('a[href*="/game/"]');
    if (!gameLinks.length) return;

    let synced = 0;
    const seenSlugs = new Set();

    for (const a of gameLinks) {
      const href = a.getAttribute('href') || '';
      const sm = href.match(/\/game\/([a-z0-9-]+)\/?$/i);
      if (!sm || seenSlugs.has(sm[1])) continue;
      const gTitle = cleanGameTitle(a.textContent || '');
      if (!gTitle || gTitle.length < 2) continue;

      let row = a.parentElement;
      for (let i = 0; i < 6 && row && row !== document.body; i++) {
        if (row.matches?.('.chart_item, .page_charts_section_charts_item, tr, li, article') ||
            row.querySelector?.('[class*="rank"], [class*="pos"], .chart_pos')) {
          break;
        }
        row = row.parentElement;
      }
      if (!row || row === document.body) continue;

      const rankNode = row.querySelector('[class*="rank"], [class*="pos"], .chart_pos');
      const rankRaw = rankNode ? rankNode.textContent : (row.innerText || '').trim().split(/\s+/)[0];
      const rankToken = normalizeRankToken(rankRaw);
      if (!rankToken) continue;

      seenSlugs.add(sm[1]);
      const payload = {
        status: 'ok',
        url: `https://glitchwave.com/game/${sm[1]}/`
      };
      if (isAllTimeChart) {
        payload.overallRank = rankToken;
        payload.overallChartUrl = location.href;
      } else if (chartYear) {
        payload.yearRank = rankToken;
        payload.rankYear = chartYear;
        payload.yearChartUrl = location.href;
      }

      const rowText = (row.innerText || '').replace(/\s+/g, ' ');
      const scMatch = rowText.match(/\b([0-4]\.\d{2}|5\.00)\b/);
      const ctMatch = rowText.match(/\b([\d,]+)\s*ratings?\b/i);
      if (scMatch) payload.score = scMatch[1];
      if (ctMatch) payload.count = ctMatch[1];

      saveDomSyncDirect(gTitle, 'glitchwave', payload, sm[1]);
      synced++;
      if (synced >= 100) break;
    }

    if (synced > 0) {
      lastSyncedGwChartSig = sig;
      const pill = document.getElementById('gcx-launcher-pill');
      if (pill) {
        pill.textContent = `✅ Чарт GW (${isAllTimeChart ? 'All-Time' : chartYear}): синхр. ${synced}`;
        setTimeout(() => { if (pill) pill.textContent = '🎮 GameCross'; }, 4000);
      }
    }
  }

  function sendWithHardTimeout(payload, timeoutMs = 7800) {
    return new Promise((resolve) => {
      if (!isExtensionAlive()) { resolve({ ok: false }); return; }
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; resolve({ ok: false }); } }, timeoutMs);
      try {
        chrome.runtime.sendMessage(payload, (res) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          try { if (chrome.runtime.lastError) { resolve({ ok: false }); return; } } catch (_) {}
          resolve(res || { ok: false });
        });
      } catch (_) {
        if (!done) { done = true; clearTimeout(timer); resolve({ ok: false }); }
      }
    });
  }

  function scrapeLocalSteamDom() {
    let currentPrice = null;
    let positivePercent = null;
    let totalReviews = null;
    let releaseYear = null;

    const box =
      document.querySelector('#game_area_purchase .game_area_purchase_game:not(.demo_above_purchase)') ||
      document.querySelector('#game_area_purchase .game_area_purchase_game');
    if (box) {
      const dp = box.querySelector('.discount_final_price')?.textContent?.trim();
      const pct = box.querySelector('.discount_pct')?.textContent?.trim();
      const rp = box.querySelector('.game_purchase_price')?.textContent?.trim();
      currentPrice = dp ? (pct ? `${dp} (${pct})` : dp) : (rp || null);
    }

    const relDateText = document.querySelector('.release_date .date')?.textContent || '';
    const ym = relDateText.match(/\b(19[7-9]\d|20[0-3]\d)\b/);
    if (ym) releaseYear = Number(ym[1]);

    const metaCnt = document.querySelector('#userReviews meta[itemprop="reviewCount"], meta[itemprop="reviewCount"]')?.getAttribute('content');
    if (metaCnt && /^\d+$/.test(metaCnt) && Number(metaCnt) > 0) totalReviews = Number(metaCnt);

    const overallRow =
      document.querySelector('#userReviews .user_reviews_summary_row[itemprop="aggregateRating"][data-tooltip-html]') ||
      [...document.querySelectorAll('#userReviews .user_reviews_summary_row[data-tooltip-html]')].reverse().find((r) => /\d+\s*%/.test(r.getAttribute('data-tooltip-html') || ''));

    const tip = overallRow?.getAttribute('data-tooltip-html') || '';
    const pm = tip.match(/(\d{1,3})\s*%/);
    if (pm) {
      positivePercent = Number(pm[1]);
      if (!totalReviews) {
        const cleaned = tip.replace(/\d{1,3}\s*%/, ' ').replace(/(?:last|последние|останні)\s+30\b/gi, ' ');
        const nums = [...cleaned.matchAll(/\d[\d,.\s\u00A0]*/g)]
          .map((m) => parseInt(m[0].replace(/[^\d]/g, ''), 10))
          .filter((n) => !Number.isNaN(n) && n > 0);
        if (nums.length) totalReviews = Math.max(...nums);
      }
    }

    return { currentPrice, positivePercent, totalReviews, releaseYear, ratingSource: positivePercent != null ? 'Steam' : null };
  }

  function scrapeLocalHltbGamePage() {
    const docTitleRaw = document.title || '';
    let fromDocTitle = '';
    if (/How\s+long\s+is\s+/i.test(docTitleRaw)) {
      fromDocTitle = docTitleRaw
        .replace(/^How\s+long\s+is\s+/i, '')
        .replace(/\?\s*[|–-]\s*HowLongToBeat.*$/i, '')
        .replace(/\s*[|–-]\s*HowLongToBeat.*$/i, '')
        .trim();
    }

    const headerEl =
      document.querySelector('[class*="GameHeader_profile_header__"]') ||
      document.querySelector('[class*="profile_header_game"] [class*="profile_header"]') ||
      document.querySelector('main h1, h1');
    const fromHeader = headerEl ? (headerEl.childNodes[0]?.textContent?.trim() || headerEl.textContent.trim()) : '';

    const rawTitle = cleanGameTitle(fromDocTitle || fromHeader);
    if (!rawTitle || /^HowLongToBeat/i.test(rawTitle)) return { title: '', times: null };

    const statsRoot =
      document.querySelector('[class*="GameStats_game_times"]') ||
      document.querySelector('main') ||
      document.body;
    const times = extractHltbTimesFromContainer(statsRoot);
    return { title: rawTitle, times };
  }

  function detectSiteContext() {
    if (host === 'store.steampowered.com') {
      const m = location.pathname.match(/\/app\/(\d+)(?:\/([^/]+))?/);
      if (!m) return null;
      const titleEl = document.getElementById('appHubAppName') || document.querySelector('.apphub_AppName');
      const urlSlugTitle = m[2] ? decodeURIComponent(m[2]).replace(/_/g, ' ').trim() : '';
      const docTitle = document.title.replace(/\s+(on Steam|в Steam|у Steam).*$/i, '').replace(/^Save \d+% on\s+/i, '').trim();
      const uiTitle = (titleEl ? titleEl.textContent.trim() : '') || docTitle || urlSlugTitle;
      const target = document.getElementById('game_area_purchase') || document.getElementById('game_highlights') || document.querySelector('.page_content_ctn');

      return {
        signature: `steam:${m[1]}`,
        steamAppId: m[1],
        title: uiTitle,
        urlEnglishHint: urlSlugTitle,
        localSteam: scrapeLocalSteamDom(),
        mountTarget: target || document.body,
        mountPosition: target ? 'beforebegin' : 'beforeend',
        forceFloating: !target
      };
    }

    if (host.endsWith('howlongtobeat.com')) {
      const m = location.pathname.match(/^\/game\/(\d+)/) || (location.pathname === '/game' ? location.search.match(/[?&]id=(\d+)/) : null);
      if (!m) return null;

      const scraped = scrapeLocalHltbGamePage();
      if (!scraped.title) return null;

      const canonicalUrl = `https://howlongtobeat.com/game/${m[1]}`;
      const domOverride = scraped.times ? { ...scraped.times, url: canonicalUrl } : null;
      if (domOverride?.mainHours) {
        saveDomSyncDirect(scraped.title, 'hltb', domOverride);
      }

      const target =
        document.querySelector('[class*="GameStats_game_times"]') ||
        document.querySelector('[class*="GameHeader_profile_header_game"]') ||
        document.querySelector('[class*="GameHeader_"]') ||
        document.querySelector('main');

      return {
        signature: `hltb:${m[1]}`,
        hltbId: m[1],
        steamAppId: null,
        title: scraped.title,
        domOverrideSite: 'hltb',
        domOverride,
        mountTarget: target || document.body,
        mountPosition: target ? (target.tagName === 'MAIN' ? 'afterbegin' : 'afterend') : 'beforeend',
        forceFloating: !target
      };
    }

    if (host.endsWith('glitchwave.com')) {
      const m = location.pathname.match(/^\/game\/([^/]+)/);
      if (!m) return null;
      const titleEl = document.querySelector('.page_object_header .page_title, h1.game_title, h1');
      const rawTitle = titleEl
        ? (titleEl.childNodes[0]?.textContent?.trim() || titleEl.textContent.trim())
        : (document.title.split(' - ')[0].trim() || m[1].replace(/-/g, ' '));

      const domOverride = scrapeLocalGlitchwaveDom();
      if (domOverride.score || domOverride.overallRank || domOverride.yearRank) {
        saveDomSyncDirect(rawTitle, 'glitchwave', domOverride, m[1]);
      }

      const target = document.querySelector('.page_object_main_info, .game_page_main, main, #content');
      return {
        signature: `glitchwave:${m[1]}`,
        gwSlug: m[1],
        steamAppId: null,
        title: rawTitle,
        domOverrideSite: 'glitchwave',
        domOverride,
        mountTarget: target || document.body,
        mountPosition: target ? 'afterbegin' : 'beforeend',
        forceFloating: !target
      };
    }

    if (host.endsWith('backloggd.com')) {
      const m = location.pathname.match(/^\/games\/([^/]+)/);
      if (!m || m[1] === 'lib' || m[1] === 'search') return null;
      const titleEl = document.querySelector('#title h1, .game-title h1, h1');
      const rawTitle = titleEl ? titleEl.textContent.trim() : (document.title.replace(/\s*[|–-]\s*Backloggd.*$/i, '').trim() || m[1].replace(/-/g, ' '));
      const ratingEl = document.querySelector('#game-rating h1, [itemprop="ratingValue"]');
      const cm = (document.querySelector('#game-body, main')?.innerText || '').match(/([\d,.]+[KkMm]?)\s*Ratings?/i);
      const domOverride = { status: 'ok', score: ratingEl && /^[0-5](\.\d{1,2})?$/.test(ratingEl.textContent.trim()) ? ratingEl.textContent.trim() : null, count: cm ? cm[1] : null, url: location.href };
      if (domOverride.score) saveDomSyncDirect(rawTitle, 'backloggd', domOverride, m[1]);
      const target = document.querySelector('#game-body, main .container, .container, main');
      return { signature: `backloggd:${m[1]}`, steamAppId: null, title: rawTitle, domOverrideSite: 'backloggd', domOverride, mountTarget: target || document.body, mountPosition: target ? 'beforebegin' : 'beforeend', forceFloating: !target };
    }
    return null;
  }

  function ensureLauncherPill() {
    const supported =
      host === 'store.steampowered.com' ||
      host.endsWith('howlongtobeat.com') ||
      host.endsWith('glitchwave.com') ||
      host.endsWith('backloggd.com');
    if (!supported) return;
    if (document.getElementById('gcx-launcher-pill') || !document.body) return;

    const pill = document.createElement('button');
    pill.id = 'gcx-launcher-pill';
    pill.type = 'button';
    pill.textContent = '🎮 GameCross';
    pill.title = 'Показать / скрыть панель GameCross Catalog';
    pill.addEventListener('click', () => {
      const panel = document.getElementById('gcx-catalog-panel');
      if (panel) {
        const hidden = panel.style.display === 'none' || panel.offsetParent === null;
        if (hidden) {
          panel.classList.add('gcx-floating');
          panel.style.setProperty('display', 'block', 'important');
        } else {
          panel.style.setProperty('display', 'none', 'important');
        }
      } else {
        const qParam = new URLSearchParams(location.search).get('q') || '';
        const defaultName = qParam || document.title.replace(/^How long is\s+/i, '').split(/[?|–-]/)[0].trim();
        const manualTitle = prompt('Введите название игры для проверки по всем базам:', defaultName);
        if (manualTitle) {
          mountForContext({
            signature: `manual:${Date.now()}`,
            isManual: true,
            steamAppId: null,
            title: manualTitle,
            mountTarget: document.body,
            mountPosition: 'beforeend',
            forceFloating: true
          });
        }
      }
    });
    document.body.appendChild(pill);
  }

  function buildLinks(data) {
    const searchTitle = cleanGameTitle(data.steam?.resolvedTitle || data.title || '');
    const enc = encodeURIComponent(stripEditionSuffix(searchTitle) || searchTitle);
    const slug = slugify(searchTitle) || data.slug;
    const appId = data.steamAppId || data.steam?.appId;
    const knownYear = data.glitchwave?.rankYear || (data.steam?.releaseYear ? String(data.steam.releaseYear) : null);

    return {
      steamStore: appId ? `https://store.steampowered.com/app/${appId}/` : `https://store.steampowered.com/search/?term=${enc}`,
      steamReviews: appId ? `https://store.steampowered.com/app/${appId}/#app_reviews_hash` : `https://store.steampowered.com/search/?term=${enc}`,
      steamDbPrice: appId ? `https://steamdb.info/app/${appId}/#pricehistory` : `https://steamdb.info/search/?a=app&q=${enc}`,
      steamDbReviews: appId ? `https://steamdb.info/app/${appId}/#reviews` : `https://steamdb.info/search/?a=app&q=${enc}`,
      steamCharts: appId ? `https://steamcharts.com/app/${appId}` : `https://steamcharts.com/search/?q=${enc}`,
      ggDeals: appId ? `https://gg.deals/steam/app/${appId}/` : `https://gg.deals/games/?title=${enc}`,
      itad: `https://isthereanydeal.com/search/?q=${enc}`,
      cloudbase: data.cloudbase?.url || (slug ? `https://cloudbase.gg/g/${slug}/` : `https://cloudbase.gg/?s=${enc}`),
      cloudDosage: slug ? `https://clouddosage.com/games/${slug}/` : `https://clouddosage.com/?s=${enc}`,
      gfnOfficial: 'https://www.nvidia.com/en-us/geforce-now/games/',
      pcgw: appId ? `https://www.pcgamingwiki.com/api/appid.php?appid=${appId}` : `https://www.pcgamingwiki.com/w/index.php?search=${enc}`,
      hltb: data.hltb?.url || `https://howlongtobeat.com/?q=${enc}`,
      hltbSearch: `https://howlongtobeat.com/?q=${enc}`,
      rawg: `https://rawg.io/search?query=${enc}`,
      completionator: `https://completionator.com/Game?name=${enc}`,
      glitchwave: data.glitchwave?.url || (slug ? `https://glitchwave.com/game/${slug}/` : `https://glitchwave.com/search?type=g&q=${enc}`),
      glitchwaveSearch: `https://glitchwave.com/search?type=g&q=${enc}`,
      glitchwaveAllTimeChart: data.glitchwave?.overallChartUrl || 'https://glitchwave.com/charts/',
      glitchwaveYearChart: data.glitchwave?.yearChartUrl || (knownYear ? `https://glitchwave.com/charts/top/game/${knownYear}/` : null),
      knownYear,
      igdb: `https://www.igdb.com/search?type=1&q=${enc}`,
      openCritic: `https://opencritic.com/browse/all?search=${enc}`,
      backloggd: data.backloggd?.url || (slug ? `https://backloggd.com/games/${slug}/` : `https://backloggd.com/search/games/${enc}/`),
      backloggdSearch: `https://backloggd.com/search/games/${enc}/`,
      grouvee: `https://www.grouvee.com/search/?q=${enc}`,
      metacritic: `https://www.metacritic.com/search/${enc}/`
    };
  }

  function renderCards(data, loading, editMode) {
    const grid = document.getElementById('gcx-grid');
    if (!grid) return;
    const L = buildLinks(data);

    if (editMode) {
      const yrRankEditVal = data.glitchwave?.yearRank
        ? (data.glitchwave.rankYear ? `${data.glitchwave.yearRank} (${data.glitchwave.rankYear})` : data.glitchwave.yearRank)
        : '';
      grid.innerHTML = `
        <div class="gcx-card"><div class="gcx-card-title">1. Steam / Мин. 2г</div>
          <input class="gcx-edit-field" id="gcx-ed-price" value="${escapeHtml(data.steam?.currentPrice || '')}" placeholder="Текущая цена" />
          <input class="gcx-edit-field" id="gcx-ed-low" value="${escapeHtml(data.steam?.twoYearLow || '')}" placeholder="Мин. за 2 года" />
        </div>
        <div class="gcx-card"><div class="gcx-card-title">2. GeForce NOW / Облако</div>
          <label class="gcx-chk"><input type="checkbox" id="gcx-ed-gfn" ${data.cloudbase?.gfnAvailable ? 'checked' : ''}/> Есть в GFN</label>
          <input class="gcx-edit-field" id="gcx-ed-clouds" value="${escapeHtml((data.cloudbase?.services || []).join(', '))}" placeholder="Сервисы через запятую" />
        </div>
        <div class="gcx-card"><div class="gcx-card-title">3. Время прохождения (ч.)</div>
          <input class="gcx-edit-field" id="gcx-ed-hltb" value="${escapeHtml(data.hltb?.mainHours || '')}" placeholder="Сюжет / среднее (ч.)" />
          <input class="gcx-edit-field" id="gcx-ed-hltb-extra" value="${escapeHtml(data.hltb?.mainExtraHours || '')}" placeholder="Сюжет + доп. (ч.)" />
        </div>
        <div class="gcx-card"><div class="gcx-card-title">4. Glitchwave & Чарты</div>
          <div style="display:flex; gap:4px;">
            <input class="gcx-edit-field" id="gcx-ed-gw-score" value="${escapeHtml(data.glitchwave?.score || '')}" placeholder="Балл (3.85)" />
            <input class="gcx-edit-field" id="gcx-ed-gw-count" value="${escapeHtml(data.glitchwave?.count || '')}" placeholder="Оценок" />
          </div>
          <div style="display:flex; gap:4px;">
            <input class="gcx-edit-field" id="gcx-ed-gw-allrank" value="${escapeHtml(data.glitchwave?.overallRank || '')}" placeholder="All-Time (#42)" />
            <input class="gcx-edit-field" id="gcx-ed-gw-yrrank" value="${escapeHtml(yrRankEditVal)}" placeholder="Год (#3 / 2015)" />
          </div>
        </div>
        <div class="gcx-card"><div class="gcx-card-title">5. Backloggd</div>
          <input class="gcx-edit-field" id="gcx-ed-bg-score" value="${escapeHtml(data.backloggd?.score || '')}" placeholder="Балл" />
          <input class="gcx-edit-field" id="gcx-ed-bg-count" value="${escapeHtml(data.backloggd?.count || '')}" placeholder="Оценок" />
        </div>
        <div class="gcx-card"><div class="gcx-card-title">6. Отзывы Steam</div>
          <input class="gcx-edit-field" id="gcx-ed-st-pct" value="${escapeHtml(data.steam?.positivePercent ?? '')}" placeholder="% положительных" />
          <input class="gcx-edit-field" id="gcx-ed-st-cnt" value="${escapeHtml(data.steam?.totalReviews ?? '')}" placeholder="Всего обзоров" />
        </div>`;
      return;
    }

    const priceVal = hasVal(data.steam?.currentPrice)
      ? escapeHtml(data.steam.currentPrice)
      : (loading.steam ? '<span class="gcx-pending">⏳ Запрос к Steam...</span>' : `<a class="gcx-manual-link" href="${escapeHtml(L.steamStore)}" target="_blank">Открыть в Steam ↗</a>`);
    const lowMeta = hasVal(data.steam?.twoYearLow)
      ? `Мин: <strong>${escapeHtml(data.steam.twoYearLow)}</strong> (${escapeHtml(data.steam.twoYearLowSource || 'скидки')})`
      : (loading.steam ? '⏳ Поиск мин. цены...' : 'Мин. 2г: см. SteamDB / GG.deals ↓');

    let cloudVal = `<a class="gcx-manual-link" href="${escapeHtml(L.cloudbase)}" target="_blank">Проверить облако ↗</a>`;
    let cloudMeta = 'Альт.: CloudDosage / GFN ↓';
    if (data.cloudbase?.found) {
      if (data.cloudbase.gfnAvailable) {
        cloudVal = data.cloudbase.gfnSteamSupported === false && data.cloudbase.gfnStoresNote
          ? `<span class="gcx-badge gcx-badge-warn">GFN: Да (${escapeHtml(data.cloudbase.gfnStoresNote)})</span>`
          : '<span class="gcx-badge gcx-badge-ok">GeForce NOW: Доступно</span>';
      } else if (data.cloudbase.services?.length) {
        cloudVal = '<span class="gcx-badge gcx-badge-warn">GFN: Нет (есть другие)</span>';
      } else {
        cloudVal = '<span class="gcx-badge gcx-badge-muted">GFN: Нет в облаке</span>';
      }
      const srcNote = data.cloudbase.gfnSource ? `[${data.cloudbase.gfnSource}] ` : '';
      cloudMeta = data.cloudbase.services?.length
        ? escapeHtml(srcNote + data.cloudbase.services.join(', '))
        : escapeHtml(srcNote + 'Нет в облачных сервисах');
    } else if (loading.cloudbase) {
      cloudVal = '<span class="gcx-pending">⏳ Сверка GFN...</span>';
    }

    let hltbVal = `<a class="gcx-manual-link" href="${escapeHtml(L.hltb)}" target="_blank">Открыть HLTB (автоподхват) ↗</a>`;
    let hltbMeta = 'Откройте ссылку — часы подтянутся сами ↓';
    if (data.hltb?.found && (hasVal(data.hltb.mainHours) || hasVal(data.hltb.mainExtraHours))) {
      const approx = Boolean(data.hltb.isApproximate || String(data.hltb.mainHours || '').startsWith('~'));
      hltbVal = `${approx ? 'Среднее' : 'Сюжет'}: ${escapeHtml(data.hltb.mainHours || data.hltb.mainExtraHours)} ч.`;
      hltbMeta = approx
        ? `Оценка: ${escapeHtml(data.hltb.source || 'статистика Steam')}${hasVal(data.hltb.mainExtraHours) ? ` · Доп: ${escapeHtml(data.hltb.mainExtraHours)} ч.` : ''}`
        : `Сюжет+доп: ${escapeHtml(data.hltb.mainExtraHours || '—')} ч. · 100%: ${escapeHtml(data.hltb.completionistHours || '—')} ч.`;
    } else if (loading.hltb) {
      hltbVal = '<span class="gcx-pending">⏳ Расчет часов...</span>';
    }

    // 4. Glitchwave: средний балл, оценки + позиции в чартах All-Time и за год выпуска
    const gwOv = hasVal(data.glitchwave?.overallRank) ? data.glitchwave.overallRank : null;
    const gwYr = hasVal(data.glitchwave?.yearRank) ? data.glitchwave.yearRank : null;
    const gwYrNum = data.glitchwave?.rankYear || L.knownYear || '';

    let gwRankBadges = '';
    if (gwOv) {
      gwRankBadges += `<a class="gcx-rank-badge" href="${escapeHtml(L.glitchwaveAllTimeChart)}" target="_blank" title="Место в общем чарте Glitchwave за всё время">🏆 ${escapeHtml(gwOv)}</a>`;
    }
    if (gwYr) {
      const yrLabel = gwYrNum ? `${gwYrNum}: ${gwYr}` : `Год: ${gwYr}`;
      gwRankBadges += `<a class="gcx-rank-badge gcx-rank-year" href="${escapeHtml(L.glitchwaveYearChart || L.glitchwaveAllTimeChart)}" target="_blank" title="Место в чарте Glitchwave за год выпуска">${escapeHtml(yrLabel)}</a>`;
    }

    let gwVal = '';
    if (hasVal(data.glitchwave?.score)) {
      gwVal = `<span class="gcx-gw-row"><span>${escapeHtml(data.glitchwave.score)} / 5.0</span>${gwRankBadges}</span>`;
    } else if (gwRankBadges) {
      gwVal = `<span class="gcx-gw-row">${gwRankBadges}</span>`;
    } else if (loading.glitchwave) {
      gwVal = '<span class="gcx-pending">⏳ Опрос Glitchwave...</span>';
    } else {
      gwVal = `<a class="gcx-manual-link" href="${escapeHtml(L.glitchwave)}" target="_blank">Открыть Glitchwave ↗</a>`;
    }

    const gwMetaParts = [];
    if (hasVal(data.glitchwave?.count)) gwMetaParts.push(`${data.glitchwave.count} оценок`);
    if (gwOv) gwMetaParts.push(`Все время: ${gwOv}`);
    if (gwYr) gwMetaParts.push(`${gwYrNum || 'Год'}: ${gwYr}`);
    if (!gwOv && !gwYr && data.glitchwave?.ranksChecked && hasVal(data.glitchwave?.score)) {
      gwMetaParts.push('вне топ-чарта');
    }
    const gwMetaPlain = gwMetaParts.length
      ? gwMetaParts.join(' · ')
      : 'Автоподхват балла и чартов при открытии ↓';

    const bgVal = hasVal(data.backloggd?.score)
      ? `${escapeHtml(data.backloggd.score)} / 5.0`
      : (loading.backloggd ? '<span class="gcx-pending">⏳ Опрос Backloggd...</span>' : `<a class="gcx-manual-link" href="${escapeHtml(L.backloggd)}" target="_blank">Открыть Backloggd ↗</a>`);
    const bgMeta = hasVal(data.backloggd?.score) ? `${escapeHtml(data.backloggd.count || '—')} оценок` : 'Проверить вручную · Grouvee ↓';

    const stVal = hasVal(data.steam?.positivePercent)
      ? `${escapeHtml(data.steam.positivePercent)}% положит.`
      : (loading.steam ? '<span class="gcx-pending">⏳ Запрос обзоров...</span>' : `<a class="gcx-manual-link" href="${escapeHtml(L.steamReviews)}" target="_blank">Обзоры Steam ↗</a>`);
    const srcTag = data.steam?.ratingSource && data.steam.ratingSource !== 'Steam' ? ` (${data.steam.ratingSource})` : '';
    const stMeta = hasVal(data.steam?.totalReviews)
      ? `${escapeHtml(Number(data.steam.totalReviews).toLocaleString('ru-RU'))} обзоров${escapeHtml(srcTag)}`
      : (hasVal(data.steam?.reviewDesc) ? escapeHtml(data.steam.reviewDesc) : 'Альт.: SteamDB / Metacritic ↓');

    grid.innerHTML = `
      <div class="gcx-card">
        <div class="gcx-card-head"><span>1. Steam & Мин. 2г</span><a href="${escapeHtml(L.steamDbPrice)}" target="_blank">SteamDB ↗</a></div>
        <div class="gcx-val">${priceVal}</div><div class="gcx-meta">${lowMeta}</div>
        <div class="gcx-alt-row">
          <a class="gcx-pill" href="${escapeHtml(L.ggDeals)}" target="_blank">GG.deals ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.itad)}" target="_blank">ITAD ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.steamStore)}" target="_blank">Steam ↗</a>
        </div>
      </div>
      <div class="gcx-card">
        <div class="gcx-card-head"><span>2. GeForce NOW / Облако</span><a href="${escapeHtml(L.cloudbase)}" target="_blank">CloudBase ↗</a></div>
        <div class="gcx-val">${cloudVal}</div><div class="gcx-meta">${cloudMeta}</div>
        <div class="gcx-alt-row">
          <a class="gcx-pill" href="${escapeHtml(L.cloudDosage)}" target="_blank">CloudDosage ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.gfnOfficial)}" target="_blank">GFN Список ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.pcgw)}" target="_blank">PCGW ↗</a>
        </div>
      </div>
      <div class="gcx-card">
        <div class="gcx-card-head"><span>3. HowLongToBeat</span><a href="${escapeHtml(L.hltb)}" target="_blank">HLTB ↗</a></div>
        <div class="gcx-val">${hltbVal}</div><div class="gcx-meta" title="${escapeHtml(hltbMeta)}">${hltbMeta}</div>
        <div class="gcx-alt-row">
          <a class="gcx-pill" href="${escapeHtml(L.hltbSearch)}" target="_blank">Поиск HLTB ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.rawg)}" target="_blank">RAWG ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.completionator)}" target="_blank">Completionator ↗</a>
        </div>
      </div>
      <div class="gcx-card">
        <div class="gcx-card-head"><span>4. Glitchwave</span><a href="${escapeHtml(L.glitchwave)}" target="_blank">Glitchwave ↗</a></div>
        <div class="gcx-val">${gwVal}</div><div class="gcx-meta" title="${escapeHtml(gwMetaPlain)}">${escapeHtml(gwMetaPlain)}</div>
        <div class="gcx-alt-row">
          <a class="gcx-pill" href="${escapeHtml(L.glitchwaveAllTimeChart)}" target="_blank" title="Общий чарт Glitchwave за всё время">Чарт All-Time ↗</a>
          ${L.glitchwaveYearChart && L.knownYear ? `<a class="gcx-pill" href="${escapeHtml(L.glitchwaveYearChart)}" target="_blank" title="Чарт Glitchwave за ${escapeHtml(L.knownYear)} год">Чарт ${escapeHtml(L.knownYear)} ↗</a>` : `<a class="gcx-pill" href="${escapeHtml(L.glitchwaveSearch)}" target="_blank">Поиск GW ↗</a>`}
          <a class="gcx-pill" href="${escapeHtml(L.igdb)}" target="_blank">IGDB ↗</a>
        </div>
      </div>
      <div class="gcx-card">
        <div class="gcx-card-head"><span>5. Backloggd</span><a href="${escapeHtml(L.backloggd)}" target="_blank">Backloggd ↗</a></div>
        <div class="gcx-val">${bgVal}</div><div class="gcx-meta">${bgMeta}</div>
        <div class="gcx-alt-row">
          <a class="gcx-pill" href="${escapeHtml(L.backloggdSearch)}" target="_blank">Поиск BG ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.grouvee)}" target="_blank">Grouvee ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.metacritic)}" target="_blank">Metacritic ↗</a>
        </div>
      </div>
      <div class="gcx-card">
        <div class="gcx-card-head"><span>6. Оценка в Steam</span><a href="${escapeHtml(L.steamReviews)}" target="_blank">Обзоры ↗</a></div>
        <div class="gcx-val">${stVal}</div><div class="gcx-meta">${stMeta}</div>
        <div class="gcx-alt-row">
          <a class="gcx-pill" href="${escapeHtml(L.steamDbReviews)}" target="_blank">SteamDB ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.steamCharts)}" target="_blank">SteamCharts ↗</a>
          <a class="gcx-pill" href="${escapeHtml(L.metacritic)}" target="_blank">UserScore ↗</a>
        </div>
      </div>`;
  }

  // Клиентский резерв на странице Steam (по полному playtime_forever у положительных полезных обзоров)
  async function fetchClientSideSteamPlaytimeFallback(appId) {
    if (host !== 'store.steampowered.com' || !appId) return null;
    try {
      const res = await fetch(`/appreviews/${appId}?json=1&language=all&purchase_type=all&review_type=positive&filter=all&day_range=365&num_per_page=80`, {
        credentials: 'same-origin'
      });
      if (!res.ok) return null;
      const data = await res.json();
      const reviews = Array.isArray(data?.reviews) ? data.reviews : [];
      const allMins = reviews
        .map((r) => Math.max(Number(r?.author?.playtime_forever || 0), Number(r?.author?.playtime_at_review || 0)))
        .filter((m) => m >= 15 && m <= 60000)
        .sort((a, b) => a - b);
      if (!allMins.length) return null;

      const overHour = allMins.filter((m) => m >= 60);
      const sample = overHour.length >= Math.max(3, Math.floor(allMins.length * 0.4)) ? overHour : allMins;
      const band = sample.length >= 8
        ? sample.slice(Math.floor(sample.length * 0.25), Math.ceil(sample.length * 0.80))
        : sample;
      const mid = band[Math.floor(band.length / 2)];
      const mainH = formatHoursNum(mid / 60);
      if (!mainH) return null;

      let extraH = null;
      if (sample.length >= 5) {
        const p78 = sample[Math.floor(sample.length * 0.78)];
        if (p78 > mid * 1.2) extraH = formatHoursNum(p78 / 60);
      }

      return {
        found: true,
        isApproximate: true,
        source: `по прохождениям в Steam (${sample.length} обз.)`,
        mainHours: `~${mainH}`,
        mainExtraHours: extraH ? `~${extraH}` : null,
        completionistHours: null
      };
    } catch (_) {
      return null;
    }
  }

  function mountForContext(ctx) {
    lastMountedSignature = ctx.signature;
    const old = document.getElementById('gcx-catalog-panel');
    if (old) old.remove();

    const panel = document.createElement('div');
    panel.id = 'gcx-catalog-panel';
    if (ctx.forceFloating) panel.classList.add('gcx-floating');

    panel.innerHTML = `
      <div class="gcx-header">
        <div class="gcx-brand">
          <span class="gcx-dot"></span>
          <strong>GameCross Catalog</strong>
          <span class="gcx-sub" id="gcx-title-label">${escapeHtml(ctx.title)}</span>
        </div>
        <div class="gcx-actions">
          <button type="button" class="gcx-btn gcx-btn-ghost" id="gcx-edit-btn">✏️ Правка</button>
          <button type="button" class="gcx-btn gcx-btn-ghost" id="gcx-refresh-btn" title="Догрузить данные без потери старых">↻</button>
          <button type="button" class="gcx-btn gcx-btn-ghost" id="gcx-close-btn">✕</button>
        </div>
      </div>
      <div id="gcx-grid" class="gcx-grid"></div>
      <div class="gcx-footer">
        <select id="gcx-status-select" class="gcx-select">
          <option value="backlog">📋 В планах (Backlog)</option>
          <option value="playing">🎮 Играю сейчас</option>
          <option value="completed">✅ Пройдено</option>
          <option value="wishlist">💎 Жду скидку</option>
          <option value="dropped">⛔ Брошено</option>
        </select>
        <input type="text" id="gcx-note-input" class="gcx-input" placeholder="Заметка (напр. есть в GFN)..." />
        <button type="button" class="gcx-btn gcx-btn-primary" id="gcx-save-btn">📌 Зафиксировать в каталог</button>
      </div>`;

    try {
      ctx.mountTarget.insertAdjacentElement(ctx.mountPosition, panel);
    } catch (_) {
      panel.classList.add('gcx-floating');
      document.body.appendChild(panel);
    }

    setTimeout(() => {
      if (panel.isConnected && panel.offsetHeight === 0 && panel.style.display !== 'none') {
        panel.classList.add('gcx-floating');
        document.body.appendChild(panel);
      }
    }, 350);

    const clean = cleanGameTitle(ctx.title);
    const slug = ctx.gwSlug || slugify(ctx.urlEnglishHint || clean) || slugify(clean);
    let currentData = {
      title: clean || 'Игра',
      slug,
      steamAppId: ctx.steamAppId || null,
      steam: {
        appId: ctx.steamAppId || null,
        resolvedTitle: ctx.urlEnglishHint || null,
        releaseYear: ctx.localSteam?.releaseYear || null,
        currentPrice: ctx.localSteam?.currentPrice || null,
        twoYearLow: null,
        twoYearLowSource: null,
        positivePercent: ctx.localSteam?.positivePercent ?? null,
        totalReviews: ctx.localSteam?.totalReviews ?? null,
        ratingSource: ctx.localSteam?.ratingSource || null
      },
      cloudbase: { found: false, gfnAvailable: false, services: [] },
      hltb: ctx.domOverrideSite === 'hltb' && ctx.domOverride?.mainHours
        ? { ...ctx.domOverride }
        : { found: false, url: ctx.hltbId ? `https://howlongtobeat.com/game/${ctx.hltbId}` : undefined },
      glitchwave: ctx.domOverrideSite === 'glitchwave' && ctx.domOverride
        ? { ...ctx.domOverride }
        : { score: null, count: null, overallRank: null, yearRank: null, rankYear: null },
      backloggd: ctx.domOverrideSite === 'backloggd' && ctx.domOverride?.score ? { ...ctx.domOverride } : { score: null, count: null }
    };

    const loading = {
      steam: true,
      cloudbase: true,
      hltb: !(ctx.domOverrideSite === 'hltb' && hasVal(ctx.domOverride?.mainHours)),
      glitchwave: !(ctx.domOverrideSite === 'glitchwave' && (hasVal(ctx.domOverride?.score) || hasVal(ctx.domOverride?.overallRank) || hasVal(ctx.domOverride?.yearRank))),
      backloggd: !(ctx.domOverrideSite === 'backloggd' && hasVal(ctx.domOverride?.score))
    };
    let isEditMode = false;
    let isInCatalog = false;

    renderCards(currentData, loading, false);

    if (ctx.domOverrideSite === 'hltb') {
      for (const delay of [450, 1100, 2200, 3600]) {
        setTimeout(() => {
          if (lastMountedSignature !== ctx.signature) return;
          const fresh = scrapeLocalHltbGamePage();
          if (fresh.times?.mainHours) {
            const payload = { ...fresh.times, url: `https://howlongtobeat.com/game/${ctx.hltbId}` };
            currentData = mergeGameData(currentData, { hltb: payload });
            loading.hltb = false;
            saveDomSyncDirect(fresh.title || currentData.title, 'hltb', payload);
            if (!isEditMode) renderCards(currentData, loading, false);
            if (isInCatalog) upsertIntoCatalog(true);
          }
        }, delay);
      }
    }

    if (ctx.domOverrideSite === 'glitchwave') {
      for (const delay of [600, 1600]) {
        setTimeout(() => {
          if (lastMountedSignature !== ctx.signature) return;
          const freshGw = scrapeLocalGlitchwaveDom();
          if (freshGw.score || freshGw.overallRank || freshGw.yearRank) {
            currentData = mergeGameData(currentData, { glitchwave: freshGw });
            loading.glitchwave = false;
            saveDomSyncDirect(currentData.title, 'glitchwave', freshGw, ctx.gwSlug);
            if (!isEditMode) renderCards(currentData, loading, false);
            if (isInCatalog) upsertIntoCatalog(true);
          }
        }, delay);
      }
    }

    function upsertIntoCatalog(isAutoUpdate, cb) {
      safeStorageGet(['catalog'], (res) => {
        const catalog = res.catalog || {};
        const matches = findCatalogMatches(catalog, currentData.steamAppId, currentData.slug);
        if (isAutoUpdate && matches.length === 0) return;

        let mergedBase = {};
        let existingStatus = 'backlog';
        let existingNote = '';
        let earliestSavedAt = Date.now();

        for (const m of matches) {
          mergedBase = mergeGameData(mergedBase, m.record);
          if (m.record.userStatus) existingStatus = m.record.userStatus;
          if (m.record.userNote) existingNote = m.record.userNote;
          if (m.record.savedAt && m.record.savedAt < earliestSavedAt) earliestSavedAt = m.record.savedAt;
          delete catalog[m.key];
        }

        currentData = mergeGameData(mergedBase, currentData);
        const L = buildLinks(currentData);
        currentData.steam.storeUrl = L.steamStore;
        currentData.steam.steamDbUrl = L.steamDbPrice;
        currentData.cloudbase.url = L.cloudbase;
        currentData.hltb.url = L.hltb;
        currentData.glitchwave.url = L.glitchwave;
        if (!currentData.glitchwave.overallChartUrl) currentData.glitchwave.overallChartUrl = L.glitchwaveAllTimeChart;
        if (!currentData.glitchwave.yearChartUrl && L.glitchwaveYearChart) currentData.glitchwave.yearChartUrl = L.glitchwaveYearChart;
        currentData.backloggd.url = L.backloggd;

        const targetKey = currentData.steamAppId ? `steam_${currentData.steamAppId}` : `slug_${currentData.slug}`;
        const uiStatus = document.getElementById('gcx-status-select')?.value;
        const uiNote = document.getElementById('gcx-note-input')?.value?.trim();

        catalog[targetKey] = {
          ...currentData,
          userStatus: isAutoUpdate ? existingStatus : (uiStatus || existingStatus),
          userNote: isAutoUpdate ? existingNote : (uiNote !== undefined ? uiNote : existingNote),
          savedAt: matches.length > 0 ? earliestSavedAt : Date.now(),
          updatedAt: Date.now()
        };

        isInCatalog = true;
        safeStorageSet({ catalog }, () => {
          if (!isEditMode) renderCards(currentData, loading, false);
          if (cb) cb();
        });
      });
    }

    function hydrateFromCatalogAndSync() {
      const enSlug = slugify(currentData.steam?.resolvedTitle || '');
      const baseSlug = slugify(stripEditionSuffix(currentData.steam?.resolvedTitle || currentData.title || ''));
      const slugVariants = [...new Set([currentData.slug, enSlug, baseSlug].filter(Boolean))];
      const keys = ['catalog', ...slugVariants.map((s) => `domSync_${s}`)];

      safeStorageGet(keys, (res) => {
        const matches = findCatalogMatches(res.catalog || {}, currentData.steamAppId, enSlug || currentData.slug);
        if (matches.length > 0) {
          isInCatalog = true;
          let savedBase = {};
          for (const m of matches) savedBase = mergeGameData(savedBase, m.record);
          currentData = mergeGameData(savedBase, currentData);
          const primary = matches[0].record;
          const stEl = document.getElementById('gcx-status-select');
          const ntEl = document.getElementById('gcx-note-input');
          const svBtn = document.getElementById('gcx-save-btn');
          if (stEl && primary.userStatus) stEl.value = primary.userStatus;
          if (ntEl && primary.userNote && !ntEl.value) ntEl.value = primary.userNote;
          if (svBtn) svBtn.textContent = '✅ В каталоге (Обновить)';
        }
        for (const sk of slugVariants) {
          const s = res[`domSync_${sk}`];
          if (s) {
            currentData = mergeGameData(currentData, { glitchwave: s.glitchwave, backloggd: s.backloggd, hltb: s.hltb });
            if (hasVal(s.glitchwave?.score) && (s.glitchwave?.ranksChecked || s.glitchwave?.overallRank || s.glitchwave?.yearRank)) {
              loading.glitchwave = false;
            }
            if (hasVal(s.backloggd?.score)) loading.backloggd = false;
            if (s.hltb?.found && hasVal(s.hltb?.mainHours)) loading.hltb = false;
          }
        }
        if (!isEditMode) renderCards(currentData, loading, false);
      });
    }
    hydrateFromCatalogAndSync();

    try {
      if (isExtensionAlive() && chrome.storage?.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== 'local') return;
          const enSlug = slugify(currentData.steam?.resolvedTitle || '');
          const baseSlug = slugify(stripEditionSuffix(currentData.steam?.resolvedTitle || currentData.title || ''));
          const variants = [...new Set([currentData.slug, enSlug, baseSlug].filter(Boolean))];
          let foundSync = null;
          for (const v of variants) {
            if (changes[`domSync_${v}`]?.newValue) {
              foundSync = changes[`domSync_${v}`].newValue;
              break;
            }
          }
          if (!foundSync) return;
          currentData = mergeGameData(currentData, {
            glitchwave: foundSync.glitchwave,
            backloggd: foundSync.backloggd,
            hltb: foundSync.hltb
          });
          if (hasVal(foundSync.glitchwave?.score) || hasVal(foundSync.glitchwave?.overallRank) || hasVal(foundSync.glitchwave?.yearRank)) {
            loading.glitchwave = false;
          }
          if (hasVal(foundSync.backloggd?.score)) loading.backloggd = false;
          if (foundSync.hltb?.found && hasVal(foundSync.hltb?.mainHours)) loading.hltb = false;
          if (!isEditMode) renderCards(currentData, loading, false);
          if (isInCatalog) upsertIntoCatalog(true);
        });
      }
    } catch (_) {}

    async function fetchOne(source, forceRefresh) {
      loading[source] = true;
      if (!isEditMode) renderCards(currentData, loading, false);

      const queryTitle = currentData.steam?.resolvedTitle || currentData.title;
      const res = await sendWithHardTimeout({
        action: 'FETCH_SOURCE',
        source,
        title: queryTitle,
        steamAppId: currentData.steamAppId,
        forceRefresh
      }, 7800);

      loading[source] = false;

      if (res?.ok && res.data) {
        if (source === 'steam') {
          const prevSlug = currentData.slug;
          const enSlug = slugify(res.data.resolvedTitle || '');
          currentData = mergeGameData(currentData, {
            steamAppId: res.data.appId || currentData.steamAppId,
            slug: (!ctx.gwSlug && enSlug) ? enSlug : currentData.slug,
            title: (!hasVal(currentData.title) || currentData.title === 'Игра') ? res.data.resolvedTitle : currentData.title,
            steam: res.data
          });
          const lbl = document.getElementById('gcx-title-label');
          if (lbl && hasVal(currentData.title)) lbl.textContent = currentData.title;
          if (currentData.slug !== prevSlug || res.data.appId) hydrateFromCatalogAndSync();
        } else {
          currentData = mergeGameData(currentData, { [source]: res.data });
        }
      }

      if (source === 'hltb' && currentData.steamAppId && !hasVal(currentData.hltb?.mainHours)) {
        const localPlaytime = await fetchClientSideSteamPlaytimeFallback(currentData.steamAppId);
        if (localPlaytime) {
          currentData = mergeGameData(currentData, { hltb: localPlaytime });
        }
      }

      if (source === 'steam' && currentData.steamAppId && (!hasVal(currentData.steam.twoYearLow) || !hasVal(currentData.steam.positivePercent))) {
        try {
          const [csDeals, csGames] = await Promise.all([
            fetch(`https://www.cheapshark.com/api/1.0/deals?steamAppID=${currentData.steamAppId}&pageSize=1`).then((r) => r.ok ? r.json() : null),
            fetch(`https://www.cheapshark.com/api/1.0/games?steamAppID=${currentData.steamAppId}`).then((r) => r.ok ? r.json() : null)
          ]);
          const patch = {};
          if (!hasVal(currentData.steam.positivePercent) && Number(csDeals?.[0]?.steamRatingCount) > 0) {
            patch.positivePercent = Number(csDeals[0].steamRatingPercent);
            patch.totalReviews = Number(csDeals[0].steamRatingCount);
            patch.ratingSource = 'CheapShark';
          }
          if (!hasVal(currentData.steam.twoYearLow) && csGames?.[0]?.cheapestPriceEver?.price) {
            patch.twoYearLow = `$${csGames[0].cheapestPriceEver.price}`;
            patch.twoYearLowSource = 'Мин. USD (CheapShark)';
          }
          currentData = mergeGameData(currentData, { steam: patch });
        } catch (_) {}
      }

      if (!isEditMode) renderCards(currentData, loading, false);
      if (isInCatalog) upsertIntoCatalog(true);
    }

    function loadAll(force) {
      fetchOne('steam', force);
      fetchOne('cloudbase', force);
      if (ctx.domOverrideSite !== 'hltb' || !hasVal(ctx.domOverride?.mainHours) || force) {
        fetchOne('hltb', force);
      }
      if (ctx.domOverrideSite !== 'glitchwave' || (!hasVal(ctx.domOverride?.score) && !hasVal(ctx.domOverride?.overallRank)) || force) {
        fetchOne('glitchwave', force);
      }
      if (ctx.domOverrideSite !== 'backloggd' || !hasVal(ctx.domOverride?.score) || force) {
        fetchOne('backloggd', force);
      }
    }

    function applyEdits() {
      if (!isEditMode) return;
      const edPrice = document.getElementById('gcx-ed-price')?.value.trim();
      const edLow = document.getElementById('gcx-ed-low')?.value.trim();
      if (hasVal(edPrice)) currentData.steam.currentPrice = edPrice;
      if (hasVal(edLow)) currentData.steam.twoYearLow = edLow;

      currentData.cloudbase.found = true;
      currentData.cloudbase.verified = true;
      currentData.cloudbase.gfnSource = 'Вручную';
      currentData.cloudbase.gfnAvailable = Boolean(document.getElementById('gcx-ed-gfn')?.checked);
      currentData.cloudbase.gfnSteamSupported = currentData.cloudbase.gfnAvailable;
      currentData.cloudbase.services = (document.getElementById('gcx-ed-clouds')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);

      const mh = cleanHoursInput(document.getElementById('gcx-ed-hltb')?.value);
      const eh = cleanHoursInput(document.getElementById('gcx-ed-hltb-extra')?.value);
      if (mh || eh) {
        currentData.hltb.found = true;
        currentData.hltb.isApproximate = String(mh || '').startsWith('~');
        currentData.hltb.source = 'Вручную';
        if (mh) currentData.hltb.mainHours = mh;
        if (eh) currentData.hltb.mainExtraHours = eh;
      }

      const gwS = document.getElementById('gcx-ed-gw-score')?.value.trim();
      const gwC = document.getElementById('gcx-ed-gw-count')?.value.trim();
      const gwAll = document.getElementById('gcx-ed-gw-allrank')?.value.trim();
      const gwYrRaw = document.getElementById('gcx-ed-gw-yrrank')?.value.trim();
      if (hasVal(gwS)) { currentData.glitchwave.score = gwS; currentData.glitchwave.status = 'ok'; }
      if (hasVal(gwC)) currentData.glitchwave.count = gwC;
      if (gwAll !== undefined) {
        currentData.glitchwave.overallRank = gwAll ? (normalizeRankToken(gwAll) || gwAll) : null;
      }
      if (gwYrRaw !== undefined) {
        if (!gwYrRaw) {
          currentData.glitchwave.yearRank = null;
        } else {
          const ym = gwYrRaw.match(/\b(19[7-9]\d|20[0-3]\d)\b/);
          const cleanedWithoutYear = ym ? gwYrRaw.replace(ym[1], ' ') : gwYrRaw;
          const rk = normalizeRankToken(cleanedWithoutYear);
          if (rk) currentData.glitchwave.yearRank = rk;
          if (ym) currentData.glitchwave.rankYear = ym[1];
        }
      }

      const bgS = document.getElementById('gcx-ed-bg-score')?.value.trim();
      const bgC = document.getElementById('gcx-ed-bg-count')?.value.trim();
      if (hasVal(bgS)) { currentData.backloggd.score = bgS; currentData.backloggd.status = 'ok'; }
      if (hasVal(bgC)) currentData.backloggd.count = bgC;

      const pct = parseFloat(document.getElementById('gcx-ed-st-pct')?.value);
      if (!Number.isNaN(pct)) currentData.steam.positivePercent = pct;
      const cnt = parseInt(document.getElementById('gcx-ed-st-cnt')?.value, 10);
      if (!Number.isNaN(cnt)) currentData.steam.totalReviews = cnt;
    }

    document.getElementById('gcx-close-btn').addEventListener('click', () => {
      panel.style.setProperty('display', 'none', 'important');
    });

    document.getElementById('gcx-edit-btn').addEventListener('click', () => {
      if (isEditMode) {
        applyEdits();
        isEditMode = false;
        document.getElementById('gcx-edit-btn').textContent = '✏️ Правка';
      } else {
        isEditMode = true;
        document.getElementById('gcx-edit-btn').textContent = '✔️ Готово';
      }
      renderCards(currentData, loading, isEditMode);
    });

    document.getElementById('gcx-refresh-btn').addEventListener('click', () => loadAll(true));

    document.getElementById('gcx-save-btn').addEventListener('click', () => {
      if (isEditMode) {
        applyEdits();
        isEditMode = false;
        document.getElementById('gcx-edit-btn').textContent = '✏️ Правка';
        renderCards(currentData, loading, false);
      }
      upsertIntoCatalog(false, () => {
        const b = document.getElementById('gcx-save-btn');
        if (b) {
          b.textContent = '✅ Сохранено и дополнено!';
          setTimeout(() => {
            const btnNow = document.getElementById('gcx-save-btn');
            if (btnNow) btnNow.textContent = '✅ В каталоге (Обновить)';
          }, 1600);
        }
      });
    });

    loadAll(false);
  }

  function checkPage() {
    if (!isExtensionAlive()) { clearInterval(pollTimer); return; }
    if (!document.body) return;
    ensureLauncherPill();
    scanHltbSearchCardsIfOnSearch();
    scanGlitchwaveChartsPageIfUnfiltered();

    const ctx = detectSiteContext();
    const existing = document.getElementById('gcx-catalog-panel');

    if (!ctx) {
      if (existing && lastMountedSignature && !String(lastMountedSignature).startsWith('manual:')) {
        existing.remove();
        lastMountedSignature = null;
      }
      return;
    }
    if (existing && lastMountedSignature === ctx.signature) return;
    mountForContext(ctx);
  }

  checkPage();
  pollTimer = setInterval(checkPage, 1200);
})();
