// GameCross Catalog — popup.js (v1.4.0)
const STATUS_LABELS = {
  backlog: '📋 В планах',
  playing: '🎮 Играю',
  completed: '✅ Пройдено',
  wishlist: '💎 Жду скидку',
  dropped: '⛔ Брошено'
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hasVal(v) {
  return v !== null && v !== undefined && v !== '' && v !== '—' && v !== 'Нет данных';
}

function mergeCatalogItems(base, inc) {
  const out = {
    ...base,
    ...inc,
    title: hasVal(inc?.title) && inc.title !== 'Игра' ? inc.title : (base?.title || 'Игра'),
    slug: hasVal(inc?.slug) ? inc.slug : (base?.slug || ''),
    steamAppId: hasVal(inc?.steamAppId) ? String(inc.steamAppId) : (hasVal(base?.steamAppId) ? String(base.steamAppId) : null),
    userStatus: inc?.userStatus || base?.userStatus || 'backlog',
    userNote: hasVal(inc?.userNote) ? inc.userNote : (base?.userNote || ''),
    savedAt: Math.min(base?.savedAt || Date.now(), inc?.savedAt || Date.now()),
    steam: { ...(base?.steam || {}) },
    cloudbase: { ...(base?.cloudbase || {}) },
    hltb: { ...(base?.hltb || {}) },
    glitchwave: { ...(base?.glitchwave || {}) },
    backloggd: { ...(base?.backloggd || {}) }
  };

  for (const [k, v] of Object.entries(inc?.steam || {})) {
    if (hasVal(v)) out.steam[k] = v;
  }
  if (inc?.cloudbase?.verified || (inc?.cloudbase?.found && !out.cloudbase.verified)) {
    out.cloudbase = { ...out.cloudbase, ...inc.cloudbase };
  }
  const incH = inc?.hltb || {};
  const baseExact = out.hltb?.found && out.hltb?.isApproximate === false && hasVal(out.hltb?.mainHours) && !String(out.hltb.mainHours).startsWith('~');
  if (incH.found && incH.isApproximate === false && hasVal(incH.mainHours)) {
    out.hltb = { ...out.hltb, ...incH };
  } else if (hasVal(incH.mainHours) && !baseExact) {
    out.hltb = { ...out.hltb, ...incH };
  }
  for (const [k, v] of Object.entries(inc?.glitchwave || {})) {
    if (hasVal(v) || typeof v === 'boolean') out.glitchwave[k] = v;
  }
  if (hasVal(inc?.backloggd?.score)) out.backloggd = { ...out.backloggd, ...inc.backloggd };

  return out;
}

function deduplicateCatalog(rawMap) {
  const byCanonical = {};
  let changed = false;

  for (const [key, item] of Object.entries(rawMap || {})) {
    const appId = item?.steamAppId || item?.steam?.appId;
    const targetKey = appId ? `steam_${appId}` : (item?.slug ? `slug_${item.slug}` : key);
    if (targetKey !== key) changed = true;

    let matchKey = targetKey;
    if (!appId && item?.slug) {
      const existingSteamKey = Object.keys(byCanonical).find((k) => byCanonical[k]?.slug === item.slug);
      if (existingSteamKey) matchKey = existingSteamKey;
    } else if (appId && item?.slug && byCanonical[`slug_${item.slug}`]) {
      byCanonical[targetKey] = mergeCatalogItems(byCanonical[`slug_${item.slug}`], item);
      delete byCanonical[`slug_${item.slug}`];
      changed = true;
      continue;
    }

    if (byCanonical[matchKey]) {
      byCanonical[matchKey] = mergeCatalogItems(byCanonical[matchKey], item);
      changed = true;
    } else {
      byCanonical[matchKey] = item;
    }
  }

  return { map: byCanonical, changed };
}

let catalogMap = {};

function askSource(source, item) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      {
        action: 'FETCH_SOURCE',
        source,
        title: item.steam?.resolvedTitle || item.title,
        steamAppId: item.steamAppId || item.steam?.appId || null,
        forceRefresh: true
      },
      (res) => resolve(res?.ok ? res.data : null)
    );
  });
}

async function enrichSingleItem(key) {
  const item = catalogMap[key];
  if (!item) return;

  const [steam, cloudbase, hltb, glitchwave, backloggd] = await Promise.all([
    askSource('steam', item),
    askSource('cloudbase', item),
    askSource('hltb', item),
    askSource('glitchwave', item),
    askSource('backloggd', item)
  ]);

  const updated = mergeCatalogItems(item, {
    steamAppId: steam?.appId || item.steamAppId,
    steam: steam || {},
    cloudbase: cloudbase || {},
    hltb: hltb || {},
    glitchwave: glitchwave || {},
    backloggd: backloggd || {}
  });

  delete catalogMap[key];
  const newKey = updated.steamAppId ? `steam_${updated.steamAppId}` : key;
  catalogMap[newKey] = catalogMap[newKey] ? mergeCatalogItems(catalogMap[newKey], updated) : updated;

  await chrome.storage.local.set({ catalog: catalogMap });
  renderCatalog();
}

function renderCatalog() {
  const query = document.getElementById('search-input').value.trim().toLowerCase();
  const statusFilter = document.getElementById('status-filter').value;
  const onlyGfn = document.getElementById('gfn-filter').checked;

  const entries = Object.entries(catalogMap)
    .map(([key, item]) => ({ key, ...item }))
    .filter((item) => {
      if (statusFilter !== 'all' && item.userStatus !== statusFilter) return false;
      if (onlyGfn && !item.cloudbase?.gfnAvailable) return false;
      if (query) {
        const hay = `${item.title} ${item.steam?.resolvedTitle || ''} ${item.userNote || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    })
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));

  document.getElementById('count-lbl').textContent = String(entries.length);
  const wrap = document.getElementById('table-wrap');

  if (entries.length === 0) {
    wrap.innerHTML = '<div class="empty">Каталог пока пуст (или нет совпадений). Откройте любую игру в Steam, на Glitchwave, Backloggd или HowLongToBeat и нажмите «Зафиксировать в каталог».</div>';
    return;
  }

  const rowsHtml = entries.map((item) => {
    const gfnHtml = item.cloudbase?.gfnAvailable
      ? '<span class="gfn-yes">GFN ✓</span>'
      : '<span class="gfn-no">Нет</span>';
    const hltb = hasVal(item.hltb?.mainHours) ? `${item.hltb.mainHours} ч.` : '—';
    const gwScore = hasVal(item.glitchwave?.score) ? `${item.glitchwave.score} (${item.glitchwave.count || '—'})` : '—';

    const gwRanks = [];
    if (hasVal(item.glitchwave?.overallRank)) {
      const ovUrl = item.glitchwave?.overallChartUrl || 'https://glitchwave.com/charts/';
      gwRanks.push(`<a href="${escapeHtml(ovUrl)}" target="_blank" style="color:#fde047;" title="Чарт за всё время">🏆 ${escapeHtml(item.glitchwave.overallRank)}</a>`);
    }
    if (hasVal(item.glitchwave?.yearRank)) {
      const yrLbl = item.glitchwave?.rankYear ? `${item.glitchwave.rankYear}: ${item.glitchwave.yearRank}` : `Год: ${item.glitchwave.yearRank}`;
      const yrUrl = item.glitchwave?.yearChartUrl || item.glitchwave?.url || '#';
      gwRanks.push(`<a href="${escapeHtml(yrUrl)}" target="_blank" style="color:#93c5fd;" title="Чарт за год выпуска">${escapeHtml(yrLbl)}</a>`);
    }
    const gwRanksHtml = gwRanks.length ? `<div style="margin-top:2px; font-size:10.5px;">${gwRanks.join(' · ')}</div>` : '';

    const bg = hasVal(item.backloggd?.score) ? `${item.backloggd.score} (${item.backloggd.count || '—'})` : '—';
    const stRev = hasVal(item.steam?.positivePercent) ? `${item.steam.positivePercent}%` : '—';

    return `
      <tr>
        <td>
          <strong>${escapeHtml(item.title)}</strong><br/>
          <span style="color:#8fa3b8;">${escapeHtml(STATUS_LABELS[item.userStatus] || item.userStatus)}</span>
          ${item.userNote ? `<br/><em style="color:#9cb1c9;">${escapeHtml(item.userNote)}</em>` : ''}
          <div style="margin-top:3px; display:flex; gap:6px;">
            <a href="${escapeHtml(item.steam?.storeUrl || '#')}" target="_blank">Steam</a>
            <a href="${escapeHtml(item.steam?.steamDbUrl || '#')}" target="_blank">DB</a>
            <a href="${escapeHtml(item.glitchwave?.url || '#')}" target="_blank">GW</a>
            <a href="${escapeHtml(item.backloggd?.url || '#')}" target="_blank">BG</a>
            <a href="${escapeHtml(item.hltb?.url || '#')}" target="_blank">HLTB</a>
          </div>
        </td>
        <td>
          ${escapeHtml(item.steam?.currentPrice || '—')}<br/>
          <span style="color:#8fa3b8;">Мин: ${escapeHtml(item.steam?.twoYearLow || '—')}</span>
        </td>
        <td><a href="${escapeHtml(item.cloudbase?.url || '#')}" target="_blank">${gfnHtml}</a></td>
        <td>${escapeHtml(hltb)}</td>
        <td>${escapeHtml(gwScore)}${gwRanksHtml}</td>
        <td>${escapeHtml(bg)}</td>
        <td>${escapeHtml(stRev)}</td>
        <td style="white-space:nowrap;">
          <button class="act-btn sync-btn" data-key="${escapeHtml(item.key)}" title="Дополнить / обновить данные этой игры">↻</button>
          <button class="act-btn del-btn" data-key="${escapeHtml(item.key)}" title="Удалить">✕</button>
        </td>
      </tr>
    `;
  }).join('');

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Игра / Ссылки</th>
          <th>Steam / Мин. 2г</th>
          <th>Облако</th>
          <th>Время</th>
          <th>Glitchwave / Чарт</th>
          <th>Backloggd</th>
          <th>Steam %</th>
          <th></th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;

  wrap.querySelectorAll('.sync-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const k = btn.getAttribute('data-key');
      btn.textContent = '⏳';
      await enrichSingleItem(k);
    });
  });

  wrap.querySelectorAll('.del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.getAttribute('data-key');
      delete catalogMap[k];
      chrome.storage.local.set({ catalog: catalogMap }, renderCatalog);
    });
  });
}

function downloadBlob(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get(['catalog', 'settings'], (res) => {
    const dedup = deduplicateCatalog(res.catalog || {});
    catalogMap = dedup.map;
    if (dedup.changed) {
      chrome.storage.local.set({ catalog: catalogMap });
    }
    const settings = res.settings || { country: 'UA', itadKey: '' };
    document.getElementById('country-input').value = settings.country || 'UA';
    document.getElementById('itad-key-input').value = settings.itadKey || '';
    renderCatalog();
  });

  document.getElementById('search-input').addEventListener('input', renderCatalog);
  document.getElementById('status-filter').addEventListener('change', renderCatalog);
  document.getElementById('gfn-filter').addEventListener('change', renderCatalog);

  document.getElementById('enrich-all-btn').addEventListener('click', async () => {
    const btn = document.getElementById('enrich-all-btn');
    const keys = Object.keys(catalogMap);
    if (!keys.length) return;
    btn.disabled = true;
    for (let i = 0; i < keys.length; i++) {
      btn.textContent = `⏳ ${i + 1}/${keys.length}`;
      if (catalogMap[keys[i]]) await enrichSingleItem(keys[i]);
    }
    btn.disabled = false;
    btn.textContent = '↻ Дополнить все';
  });

  document.getElementById('toggle-settings-btn').addEventListener('click', () => {
    document.getElementById('settings-box').classList.toggle('open');
  });

  document.getElementById('save-settings-btn').addEventListener('click', () => {
    const country = document.getElementById('country-input').value;
    const itadKey = document.getElementById('itad-key-input').value.trim();
    chrome.storage.local.set({ settings: { country, itadKey } }, () => {
      document.getElementById('settings-box').classList.remove('open');
    });
  });

  document.getElementById('export-json-btn').addEventListener('click', () => {
    downloadBlob('gamecross-catalog.json', JSON.stringify(catalogMap, null, 2), 'application/json');
  });

  document.getElementById('export-csv-btn').addEventListener('click', () => {
    const headers = [
      'Title', 'Status', 'SteamPrice', 'Steam2YearLow', 'GeForceNow',
      'OtherClouds', 'Playtime_Hours', 'Playtime_Source',
      'Glitchwave_Score', 'Glitchwave_Ratings', 'Glitchwave_AllTime_Rank', 'Glitchwave_Year_Rank',
      'Backloggd_Score', 'Backloggd_Ratings', 'Steam_Positive_Pct', 'Steam_Reviews', 'Note'
    ];
    const rows = Object.values(catalogMap).map((i) => {
      const yrRankExport = i.glitchwave?.yearRank
        ? (i.glitchwave.rankYear ? `${i.glitchwave.yearRank} (${i.glitchwave.rankYear})` : i.glitchwave.yearRank)
        : '';
      return [
        i.title,
        i.userStatus,
        i.steam?.currentPrice || '',
        i.steam?.twoYearLow || '',
        i.cloudbase?.gfnAvailable ? 'Yes' : 'No',
        (i.cloudbase?.services || []).join('; '),
        i.hltb?.mainHours || '',
        i.hltb?.source || (i.hltb?.isApproximate ? 'Approx' : 'HLTB'),
        i.glitchwave?.score || '',
        i.glitchwave?.count || '',
        i.glitchwave?.overallRank || '',
        yrRankExport,
        i.backloggd?.score || '',
        i.backloggd?.count || '',
        i.steam?.positivePercent ?? '',
        i.steam?.totalReviews ?? '',
        i.userNote || ''
      ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',');
    });

    downloadBlob('gamecross-catalog.csv', '\uFEFF' + [headers.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  });
});
