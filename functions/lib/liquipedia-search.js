const SEARCH_ENDPOINT = 'https://api.tavily.com/search';
export const LIQUIPEDIA_TEST_QUERY = 'Liquipedia Dota 2 tournament prize pool statistics';
const ESPORT = /^(?:e[- ]?sports?(?:\s*(?:[-:/]\s*.+|\(.+\)))?|dota\s*2|counter[- ]?strike(?:\s*(?:2|:\s*global offensive))?|cs2|cs:?go|league of legends|valorant|rainbow six(?: siege)?|rocket league|overwatch(?:\s*2)?|starcraft(?:\s*2)?|pubg(?: mobile)?|mobile legends(?: bang bang)?)$/i;

export function usesExternalSearch(profile) {
  return profile?.id === 'compatible-4'
    && profile.protocol === 'chat-completions'
    && profile.webSearchMode === 'native';
}

export async function searchLiquipedia(env, query, signal, maxResults = 5, includeRaw = false) {
  const key = String(env?.TAVILY_API_KEY || '').trim();
  if (!key) return { sources: [], error: 'TAVILY_API_KEY is not configured.' };
  const deadline = AbortSignal.timeout(5000);
  try {
    const response = await globalThis.fetch(SEARCH_ENDPOINT, {
      method: 'POST',
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { 'authorization': `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: String(query).trim().slice(0, 300),
        search_depth: 'basic',
        include_domains: ['liquipedia.net'],
        include_domains_mode: 'restrict',
        auto_parameters: false,
        max_results: maxResults,
        ...(includeRaw ? { include_raw_content: 'markdown' } : {}),
      }),
    });
    if (!response.ok) return { sources: [], error: `Liquipedia search returned HTTP ${response.status}.` };
    const data = await response.json().catch(() => null);
    if (!Array.isArray(data?.results)) return { sources: [], error: 'Tavily returned an invalid search response.' };
    const sources = [];
    for (const item of data.results.slice(0, maxResults)) {
      let url;
      try { url = new URL(item?.url); } catch { continue; }
      if (url.origin !== 'https://liquipedia.net' || url.username || url.password || url.pathname === '/') continue;
      if (typeof item?.content !== 'string' || !item.content.trim() || sources.some(source => source.url === url.href)) continue;
      sources.push({ url: url.href, title: String(item.title || '').slice(0, 160), snippet: item.content.trim().slice(0, 800), ...(includeRaw ? { raw: String(item.raw_content || '').slice(0, 24000) } : {}) });
    }
    return { sources, error: sources.length ? '' : 'No HTTPS Liquipedia result with source text was returned.' };
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return { sources: [], error: timedOut ? 'Tavily search timed out.' : 'Cloudflare could not complete the Tavily request.' };
  }
}

export function isEsportsSport(sport) {
  return ESPORT.test(String(sport || '').trim());
}

const GENERIC_TOURNAMENT_WORDS = new Set(['division']);

function tournamentIdentity(value) {
  return value
    .replace(/\s*[-–|]\s*Liquipedia.*$/i, '')
    .toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.filter(word => !GENERIC_TOURNAMENT_WORDS.has(word)) || [];
}

function sameTournamentIdentity(left, right) {
  const leftIdentity = tournamentIdentity(left).sort();
  const rightIdentity = tournamentIdentity(right).sort();
  return leftIdentity.length > 0
    && leftIdentity.length === rightIdentity.length
    && leftIdentity.every((word, index) => word === rightIdentity[index]);
}

function snippetNamesTournament(snippet, competition) {
  const expected = tournamentIdentity(competition).sort();
  const found = tournamentIdentity(snippet);
  if (!expected.length || found.length < expected.length) return false;

  for (let start = 0; start <= found.length - expected.length; start += 1) {
    const candidate = found.slice(start, start + expected.length).sort();
    if (expected.every((word, index) => word === candidate[index])) return true;
  }
  return false;
}

function sourceNamesTournament(source, competition) {
  return sameTournamentIdentity(source.title, competition)
    || snippetNamesTournament(source.snippet, competition)
    || snippetNamesTournament(source.url, competition);
}

function canonicalSearchQuery(sport, competition) {
  const season = competition.match(/\bSeason\s+(\d+)\b/i)?.[1];
  const division = competition.match(/\b(Open10|Intermediate|Advanced|Main|Entry|Open|ECL)\b/i)?.[1];
  const region = competition.match(/\b(North America|South America|Oceania|Asia|Europe)\b/i)?.[1];
  if (/(?:counter[- ]?strike|cs2|cs:?go)/i.test(sport) && /\bESEA\b/i.test(competition) && season && division && region) {
    return `"ESEA Season ${season}: ${division} Division - ${region}" Liquipedia Counter-Strike`;
  }
  return null;
}

function valorantTournamentTitle(value) {
  return value.split(/\s*[-–—|]\s*Liquipedia\b|\s+From Liquipedia\b/i)[0]
    .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\bqualifiers\b/g, 'qualifier').match(/[a-z0-9]+/g)?.join(' ') || '';
}

function valorantTier(content) {
  const clean = String(content || '').slice(0, 24000)
    .replace(/\[([^\]\r\n]+)\]\([^\r\n)]*\)/g, '$1')
    .replace(/[*_]/g, '').replace(/&nbsp;/gi, ' ');
  const tiers = new Set([...clean.matchAll(/\bLiquipedia\s+Tier\s*[:|\s]+\s*(?:Qualifier\s*\(\s*)?([SABCD])[-– ]Tier\b/gi)]
    .map(match => match[1].toUpperCase() + '-Tier'));
  return tiers.size === 1 ? [...tiers][0] : null;
}

function withValorantTier(source, tier, qualifier) {
  return tier ? { ...source, tierEvidence: { tier, ...(qualifier ? { kind: 'qualifier' } : {}) } } : source;
}

async function extractValorantTier(key, source, signal) {
  const deadline = AbortSignal.timeout(7000);
  try {
    const response = await globalThis.fetch('https://api.tavily.com/extract', {
      method: 'POST',
      redirect: 'manual',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ urls: [source.url], extract_depth: 'advanced', format: 'markdown', query: 'Liquipedia Tier League Information' }),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (!Array.isArray(body?.results)) return null;
    const exact = body.results.find(result => result?.url === source.url);
    return valorantTier(exact?.raw_content);
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

function valorantTournamentSources(sources, competition) {
  const title = valorantTournamentTitle(competition);
  const qualifier = /\bqualifier\b/.test(title);
  return sources.filter(source => new URL(source.url).pathname.startsWith('/valorant/')
    && valorantTournamentTitle(source.title) === title).map(({ raw, ...source }) =>
    withValorantTier(source, valorantTier(raw) || valorantTier(source.snippet), qualifier));
}

function searchQueries(sport, competition, valorant) {
  if (valorant) {
    const phrase = competition.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim();
    return [
      '"' + phrase + '" site:liquipedia.net/valorant',
      valorantTournamentTitle(competition) + ' site:liquipedia.net/valorant',
      competition + ' Valorant Liquipedia tournament tier',
    ];
  }
  const canonical = canonicalSearchQuery(sport, competition);
  return [...new Set([
    `${sport} ${competition} tournament tier`,
    `${competition} ${sport} Liquipedia tournament tier`,
    ...(canonical ? [canonical] : []),
  ])];
}

const COUNTER_STRIKE = /^(?:counter[- ]?strike(?:\s*(?:2|:\s*global offensive))?|cs2|cs:?go)$/i;

function counterStrikeTierEvidence(source, competition) {
  if (!sameTournamentIdentity(source.title, competition) && !snippetNamesTournament(source.url, competition)) return null;
  const snippet = source.snippet;
  const explicit = snippet.match(/\bLiquipedia\s+Tier\s*:\s*([SABCD])[- ]Tier\b/i);
  const description = sameTournamentIdentity(source.title, competition)
    ? snippet.match(/\bThis\s+([SABCD])[- ]Tier\s+(tournament|qualifier|event)\b/i)
    : null;
  if (explicit && description && explicit[1].toUpperCase() !== description[1].toUpperCase()) return null;
  const grade = explicit?.[1] || description?.[1];
  if (!grade) return null;
  return { tier: grade.toUpperCase() + '-Tier', ...(description ? { kind: description[2].toLowerCase() } : {}) };
}

export async function collectEsportsEvidence(env, rows, signal) {
  const key = String(env?.TAVILY_API_KEY || '').trim();
  if (!key) return { evidence: [], searches: 0 };

  const lookups = new Map();
  for (const row of rows) {
    const sport = String(row.sport || '').trim();
    const competition = String(row.competition || '').trim();
    if (!isEsportsSport(sport) || !competition) continue;
    const valorant = /^valorant$/i.test(sport);
    const queries = searchQueries(sport, competition, valorant);
    const key = queries[0].toLowerCase().replace(/\s+/g, ' ');
    if (!lookups.has(key)) lookups.set(key, { indexes: [], sport, competition, queries, valorant });
    lookups.get(key).indexes.push(row.inputIndex);
  }

  const evidence = [];
  const pending = [...lookups.values()];
  const parallelSearches = 3;
  let searches = 0;
  for (let offset = 0; offset < pending.length; offset += parallelSearches) {
    signal?.throwIfAborted();
    const batch = pending.slice(offset, offset + parallelSearches);
    const results = await Promise.all(batch.map(async lookup => {
      let titleMatches = [];
      const counterStrike = COUNTER_STRIKE.test(lookup.sport);
      for (const query of lookup.queries) {
        signal?.throwIfAborted();
        searches += 1;
        const result = await searchLiquipedia(env, query, signal, lookup.valorant ? 10 : 5, lookup.valorant);
        if (lookup.valorant) {
          const exact = valorantTournamentSources(result.sources, lookup.competition);
          if (exact.some(source => source.tierEvidence)) return exact;
          if (!titleMatches.length) titleMatches = exact;
          continue;
        }
        const exact = result.sources
          .filter(source => (!counterStrike || new URL(source.url).pathname.startsWith('/counterstrike/'))
            && sourceNamesTournament(source, lookup.competition))
          .map(source => {
            const tierEvidence = counterStrike ? counterStrikeTierEvidence(source, lookup.competition) : null;
            return tierEvidence ? { ...source, tierEvidence } : source;
          });
        if (exact.length) return exact;
      }
      if (titleMatches.length) {
        searches += 1;
        const source = titleMatches[0];
        const tier = await extractValorantTier(key, source, signal);
        if (tier) {
          const qualifier = /\bqualifier\b/.test(valorantTournamentTitle(lookup.competition));
          return [withValorantTier(source, tier, qualifier), ...titleMatches.slice(1)];
        }
      }
      return titleMatches;
    }));
    for (const [index, sources] of results.entries()) {
      if (sources.length) evidence.push({ inputIndexes: batch[index].indexes, sources });
    }
  }
  return { evidence, searches };
}
