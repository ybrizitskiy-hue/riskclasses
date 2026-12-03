const SEARCH_URL = 'https://api.tavily.com/search';
export const GOLF_CATCH_ALL = 'golf-all-others';

const PGA_TOURS = {
  'pgatour-champions': { name: 'PGA Tour Champions', match: 'PGA Tour Champions' },
  'korn-ferry-tour': { name: 'Korn Ferry Tour', match: 'Korn Ferry Tour' },
  'pgatour-americas': { name: 'PGA Tour Americas' },
};
const EUROPEAN_TOURS = {
  'dpworld-tour': { name: 'DP World Tour', match: 'DP World Tour' },
  'hotelplanner-tour': { name: 'HotelPlanner Tour' },
  'legends-tour': { name: 'Legends Tour' },
};
const OFFICIAL_DOMAINS = ['pgatour.com', 'europeantour.com', 'lpga.com', 'livgolf.com'];

function normalize(value) {
  return String(value || '').normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function eventIdentity(value) {
  const clean = normalize(value).replace(/\s+(?:round|r)\s*[1-4]$/, '');
  const years = [...new Set(clean.match(/\b20\d{2}\b/g) || [])];
  const name = clean.replace(/\b20\d{2}\b/g, '').replace(/\s+/g, ' ').trim().replace(/^the /, '');
  return { name, year: years[0] || '', ambiguousYear: years.length > 1 };
}

function officialPage(url) {
  const host = url.hostname.replace(/^(?:www|beta)\./, '');
  const path = url.pathname.toLowerCase().split('/').filter(Boolean);
  if (/^[a-z]{2}$/.test(path[0])) path.shift();
  if (host === 'pgatour.com') {
    const tour = Object.hasOwn(PGA_TOURS, path[0]) ? PGA_TOURS[path.shift()] : { name: 'PGA Tour', match: 'PGA Tour' };
    const idPattern = tour.match === 'PGA Tour' ? /^r\d{7}$/ : /^[a-z]\d{7}$/;
    if (path[0] === 'tournaments' && /^20\d{2}$/.test(path[1]) && idPattern.test(path[3])) {
      return { tour, event: path[2], year: path[1] };
    }
    if (path[0] === 'schedule' && /^20\d{2}$/.test(path[1])) return { tour, year: path[1], schedule: true };
  } else if (host === 'europeantour.com' && Object.hasOwn(EUROPEAN_TOURS, path[0])) {
    const tour = EUROPEAN_TOURS[path[0]];
    if (path[1] === 'schedule' && /^20\d{2}$/.test(path[2])) return { tour, year: path[2], schedule: true };
    if (/-20\d{2}$/.test(path[1])) return { tour, event: path[1], year: path[1].slice(-4) };
  } else if (host === 'lpga.com' && path[0] === 'tournaments' && /^[a-z][a-z0-9-]+$/.test(path[1])) {
    return { tour: { name: 'LPGA Tour', match: 'LPGA' }, event: path[1] };
  } else if (host === 'livgolf.com' && path[0] === 'events' && /^[a-z][a-z0-9-]+$/.test(path[1])) {
    return { tour: { name: 'LIV Golf', match: 'LIV Golf' }, event: path[1] };
  }
  return null;
}

function scheduleNamesEvent(content, name) {
  return String(content || '').split(/\r?\n/).some(line => eventIdentity(line).name === name);
}

function verifiedSource(result, event) {
  if (!result || typeof result.url !== 'string') return null;
  let url;
  try {
    url = new URL(result.url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const page = officialPage(url);
  if (!page) return null;
  if (event.year && event.year !== (page.year || eventIdentity(result.title).year)) return null;
  if (page.schedule ? !scheduleNamesEvent(result.content, event.name) : eventIdentity(page.event).name !== event.name) return null;
  url.search = '';
  url.hash = '';
  return { url: url.href, ...page.tour };
}

async function searchEvent(key, event, signal) {
  const timeout = AbortSignal.timeout(6000);
  try {
    const response = await globalThis.fetch(SEARCH_URL, {
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: '"' + event.name + '"' + (event.year ? ' ' + event.year : '') + ' golf tournament schedule',
        include_domains: OFFICIAL_DOMAINS,
        search_depth: 'basic',
        max_results: 12,
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return { sources: [], unavailable: true };
    const body = await response.json();
    if (!Array.isArray(body?.results)) return { sources: [], unavailable: true };
    return { sources: body.results.map(result => verifiedSource(result, event)).filter(Boolean) };
  } catch {
    signal?.throwIfAborted();
    return { sources: [], unavailable: true };
  }
}

export async function collectGolfEvidence(env, rows, signal) {
  const key = String(env?.TAVILY_API_KEY || '').trim();
  const evidence = new Map();
  const grouped = new Map();
  for (const row of rows) {
    const event = eventIdentity(row.competition);
    if (!key || !event.name || event.ambiguousYear) {
      evidence.set(row.inputIndex, { sources: [], unavailable: !key });
      continue;
    }
    const groupKey = event.year + ':' + event.name;
    if (!grouped.has(groupKey)) grouped.set(groupKey, { event, indexes: [] });
    grouped.get(groupKey).indexes.push(row.inputIndex);
  }

  const pending = [...grouped.values()];
  const parallelSearches = 3;
  for (let offset = 0; offset < pending.length; offset += parallelSearches) {
    signal?.throwIfAborted();
    await Promise.all(pending.slice(offset, offset + parallelSearches).map(async ({ event, indexes }) => {
      const result = await searchEvent(key, event, signal);
      for (const index of indexes) evidence.set(index, result);
    }));
  }
  return { evidence, searches: pending.length };
}
