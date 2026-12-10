import { defaultProviderConfig } from '../functions/lib/provider-config.js';
import { strict as assertLive } from 'node:assert';
import { buildDeveloperPrompt, onRequestPost } from '../functions/api/analyze-core.js';
import { collectEsportsEvidence } from '../functions/lib/liquipedia-search.js';
import { readFileSync } from 'node:fs';
import { decorateInputRows, parseCompetitionRows } from '../functions/lib/input-contract.js';
let checks=0;
const rows=decorateInputRows(parseCompetitionRows('Sport\tCompetition\tCompetition ID\nTennis\tATP Challenger Example\tBG-42\nSnooker\tWorld Championship\tU-99'));
assert(rows.length===2,'Pipeline parser must keep both rows');
assert(rows[0].competitionId==='BG-42'&&rows[0].dataProvider==='Betgenius','BG ID must decorate as Betgenius');
assert(rows[1].competitionId==='U-99'&&rows[1].dataProvider==='Betradar','U ID must decorate as Betradar');
const src=readFileSync(new URL('../functions/api/analyze-core.js',import.meta.url),'utf8');
assert(src.includes("required: ['sport', 'competition', 'competitionId']"),'Extraction schema must require Competition ID');
assert(src.includes("'manualCheckType'"),'Classifier schema must carry managed review label');
assert(src.includes('rulesPayload.resultPolicies'),'Analysis must pass managed resultPolicies to policy evaluator');
assert(src.includes('resultTransforms: Array.isArray(rules.resultTransforms)'),'AI prompt must receive managed transforms');
assert(src.includes('managed JSON above is the sole sportsbook rule authority'),'AI routing contract must state JSON authority');
assert(src.includes('newAiSessionId') && src.includes('sessionId: aiSessionId'),'Analysis must pass a stable session id to every AI call');
assert(!src.includes('PROVIDER_TENNIS_RULES_PROMPT'),'Analyze core must not import hard-coded provider Tennis rules');
assert(!/Betradar: Global RC|Betgenius main draw\/non-qualification: Global RC/.test(src),'Analyze core must not embed provider Tennis RC matrix');
console.log(`event ID analysis contract smoke tests passed (${checks} checks)`);
function assert(v,m){checks++;if(!v)throw new Error(m);}

const url = 'https://liquipedia.net/dota2/PGL/Wallachia/8';
const tournament = 'PGL Wallachia Season 8';
const bundle = {
  version: 'esports-test', schemaVersion: 1,
  instructions: 'Use the managed rules and verified tournament evidence. '.repeat(35),
  knowledge: 'Managed sportsbook knowledge. '.repeat(140),
  deterministicRules: { engineVersion: 3, rules: [
    ...Array.from({ length: 156 }, (_, index) => ({
      id: `test-football-${index}`,
      sport: 'football',
      match: { any: [`World Cup ${index}`] },
      global: 'RC A', daznEs: '', daznDe: '', daznUk: '',
      basis: `Unrelated deterministic test rule ${index} ${'x'.repeat(700)}`,
    })),
    { id: 'test-dota-reference', sport: 'Dota 2', match: { any: ['The International'] }, global: 'RC B', daznEs: 'Same as Global', daznDe: 'Same as Global', daznUk: 'Same as Global', basis: 'Dota reference rule' },
  ] },
  resultPolicies: [], resultTransforms: [],
};
const promptContext = buildDeveloperPrompt(bundle, { webAvailable: false, rows: [{ sport: 'Dota 2' }] });
assert(promptContext.includes('test-dota-reference'), 'AI prompt must retain deterministic context for the represented sport');
assert(!promptContext.includes('test-football-0'), 'AI prompt must exclude deterministic rules for unrelated sports');
assert(promptContext.includes(bundle.knowledge), 'AI prompt must retain the complete approved knowledge source');
assert(promptContext.length < 20000, 'AI prompt must not include the unrelated 156-rule payload');
let searches = 0;
let classifications = 0;
let citation = url;
let searchTitle = tournament;
const env = {
  OPENAI_API_KEY: 'test-only-openai-key-placeholder', TAVILY_API_KEY: 'test-only-tavily-key-placeholder',
  RISK_RULES: { get: async key => {
    if (key === 'custom-gpt-v2') return JSON.stringify(bundle);
    if (key !== 'ai-provider-config-v1') return null;
    const config = defaultProviderConfig();
    for (const profile of config.profiles) profile.capabilities.webSearch = false;
    return JSON.stringify(config);
  } },
};
const fetchBefore = globalThis.fetch;
try {
  const unreadableWarning = 'Competition ID unreadable for World Cup 3.';
  const extractedRows = ['BG-33920', 'DB-33917', 'U-33913', ''].map((competitionId, index) => ({
    sport: 'Football', competition: 'World Cup ' + index, competitionId,
  }));
  let extractionCalls = 0;
  globalThis.fetch = async (target, options) => {
    extractionCalls++;
    const request = JSON.parse(options.body);
    assertLive.equal(request.prompt_cache_key, 'riskclasses-row-extraction-v4');
    assertLive.match(request.input[0].content[0].text, /First read the named ID column on its own/);
    assertLive.match(request.input[0].content[0].text, /Never infer the prefix/);
    assertLive.equal(request.input[1].content[1].detail, 'original');
    return Response.json({ output_text: JSON.stringify({ rows: extractedRows, warnings: [unreadableWarning] }) });
  };
  const response = await onRequestPost({
    env,
    request: new Request('https://example.test/api/analyze', {
      method: 'POST',
      body: JSON.stringify({ mode: 'image', images: ['data:image/png;base64,AA=='], routingMode: 'economy' }),
    }),
  });
  assertLive.equal(response.status, 200);
  const result = await response.json();
  assertLive.equal(extractionCalls, 1);
  assertLive.deepEqual(result.rows.map(row => row.competitionId), extractedRows.map(row => row.competitionId));
  assertLive.ok(result.warnings.includes(unreadableWarning));
} finally {
  globalThis.fetch = fetchBefore;
}

try {
  globalThis.fetch = async (target, options) => {
    if (target === 'https://api.tavily.com/search') {
      searches++;
      return Response.json({ results: [{ url, title: searchTitle + ' - Liquipedia Dota 2 Wiki', content: 'Liquipedia Tier: Tier 1.' }] });
    }
    classifications++;
    assertLive.equal(searches, classifications, 'Each run must search before asking for even a confident classification');
    assertLive.ok(options.body.includes('Liquipedia Tier: Tier 1.'));
    assertLive.ok(options.body.includes('test-dota-reference'), 'Classification prompt should retain relevant same-sport rules');
    assertLive.ok(!options.body.includes('test-football-0'), 'Classification prompt should omit off-sport deterministic rules');
    return Response.json({ output_text: JSON.stringify({ rows: [{
      inputIndex: 0, sport: 'Dota 2', competition: tournament, global: 'RC C',
      daznEs: 'RC C', daznDe: 'RC C', daznUk: 'RC C', basis: 'Tier 1',
      confidence: 'High', sources: [citation], manualCheck: false, manualCheckType: 'No',
      manualCheckReason: '', needsEscalation: false, escalationReason: '',
    }], warnings: [] }) });
  };
  const analyze = async () => {
    const response = await onRequestPost({
      env, request: new Request('https://example.test/api/analyze', {
        method: 'POST', body: JSON.stringify({ mode: 'text', routingMode: 'economy', text: 'Dota 2\t' + tournament }),
      }),
    });
    assertLive.equal(response.status, 200, JSON.stringify(await response.clone().json()));
    return response.json();
  };
  let result = await analyze();
  assertLive.equal(result.telemetry.webSearchCalls, 1);
  assertLive.deepEqual(result.rows[0].sources, [url]);
  assertLive.deepEqual(['daznEs', 'daznDe', 'daznUk'].map(key => result.rows[0][key]), ['RC C', 'RC C', 'RC C']);

  citation = url + ' — Liquipedia Tier: Tier 1';
  result = await analyze();
  assertLive.deepEqual(result.rows[0].sources, [url], 'A decorated citation must preserve the verified bare URL');
  assertLive.equal(result.rows[0].manualCheck, false);

  citation = 'https://liquipedia.net/dota2/PGL/Wallachia/9';
  result = await analyze();
  assertLive.equal(result.rows[0].manualCheck, true);
  assertLive.match(result.rows[0].daznEs, /Manual check/);

  searchTitle = 'PGL Wallachia Season 9';
  result = await analyze();
  assertLive.equal(result.rows[0].manualCheck, true);
  assertLive.equal(classifications, 3, 'A wrong tournament from search must not reach classification');
  assertLive.equal(searches, 5, 'A mismatched search result should consume exactly one fallback search');
} finally {
  globalThis.fetch = fetchBefore;
}
console.log('esports source enforcement passed');

assertLive.equal(parseCompetitionRows('Feed\tRocket League\tRLCS 2026\tDB123')[0].sport, 'Rocket League');
let batchSearches = 0;
try {
  globalThis.fetch = async (target, options) => {
    assertLive.equal(target, 'https://api.tavily.com/search');
    const request = JSON.parse(options.body);
    const { query } = request;
    assertLive.equal(request.max_results, 5);
    const edition = query.match(/Season (\d+)/)[1];
    batchSearches++;
    return Response.json({ results: [{
      url: 'https://liquipedia.net/dota2/PGL/Wallachia/' + edition,
      title: 'PGL Wallachia Season ' + edition + ' - Liquipedia Dota 2 Wiki',
      content: 'Liquipedia Tier: Tier 1.',
    }] });
  };
  const tournaments = [8, 9, 10, 11, 12, 8].map((edition, inputIndex) => ({
    sport: 'Dota 2', competition: 'PGL Wallachia Season ' + edition, inputIndex,
  }));
  const batch = await collectEsportsEvidence(env, tournaments);
  assertLive.equal(batchSearches, 5, 'Search every unique tournament, even beyond the first three');
  assertLive.equal(batch.searches, 5);
  assertLive.equal(batch.evidence.length, 5);
  assertLive.deepEqual(batch.evidence[0].inputIndexes, [0, 5], 'Share one lookup for duplicate rows');
} finally {
  globalThis.fetch = fetchBefore;
}

let eseaTitle = 'ESEA Season 59: Intermediate Division - Oceania';
let eseaSnippet = 'ESEA Season 59: Intermediate Division - Oceania. Liquipedia Tier: C-Tier.';
let eseaUrl = 'https://liquipedia.net/counterstrike/ESEA/Season_59/Intermediate/Oceania';
const eseaCanonicalQuery = '"ESEA Season 59: Intermediate Division - Oceania" Liquipedia Counter-Strike';
let eseaSearches = 0;
try {
  globalThis.fetch = async (target, options) => {
    assertLive.equal(target, 'https://api.tavily.com/search');
    const { query } = JSON.parse(options.body);
    assertLive.ok([
      'Counter Strike ESEA Intermediate Season 59 Oceania tournament tier',
      'ESEA Intermediate Season 59 Oceania Counter Strike Liquipedia tournament tier',
      eseaCanonicalQuery,
    ].includes(query));
    eseaSearches += 1;
    return Response.json({ results: [{
      url: eseaUrl,
      title: eseaTitle + ' - Liquipedia Counter-Strike Wiki',
      content: eseaSnippet,
    }] });
  };

  const row = { sport: 'Counter Strike', competition: 'ESEA Intermediate Season 59 Oceania', inputIndex: 0 };
  let match = await collectEsportsEvidence(env, [row]);
  assertLive.equal(match.searches, 1);
  assertLive.equal(match.evidence.length, 1, 'Liquipedia canonical title should match the entered ESEA alias');
  assertLive.equal(match.evidence[0].sources[0].url, 'https://liquipedia.net/counterstrike/ESEA/Season_59/Intermediate/Oceania');

  eseaTitle = 'C-Tier Tournaments: 2026 Q4 - Liquipedia Counter-Strike Wiki';
  eseaSnippet = 'ESEA Season 59: Intermediate Division - Oceania. Liquipedia Tier: C-Tier.';
  match = await collectEsportsEvidence(env, [row]);
  assertLive.equal(match.evidence.length, 1, 'A Liquipedia listing snippet naming the exact tournament should be accepted');

  for (const title of [
    'ESEA Season 58: Intermediate Division - Oceania',
    'ESEA 59: Intermediate Division - Oceania',
    'ESEA Season 59: Intermediate Division - Asia',
    'ESEA Season 59: Advanced Division - Oceania',
  ]) {
    eseaTitle = title;
    eseaUrl = 'https://liquipedia.net/counterstrike/ESEA';
    eseaSnippet = 'Liquipedia Tier: C-Tier.';
    match = await collectEsportsEvidence(env, [row]);
    assertLive.equal(match.evidence.length, 0, `A different ESEA event must not match ${title}`);
    assertLive.equal(match.searches, 3, 'An unmatched event should use the third canonical search query');
  }
  assertLive.equal(eseaSearches, 14);

  eseaUrl = 'https://liquipedia.net/counterstrike/ESEA/Season_59/Intermediate/Oceania';
  eseaTitle = 'Liquipedia Counter-Strike Wiki';
  eseaSnippet = 'C-Tier event listing.';
  match = await collectEsportsEvidence(env, [row]);
  assertLive.equal(match.searches, 1, 'The exact Liquipedia event path should identify the competition when title/snippet omit it');
  assertLive.equal(match.evidence.length, 1);
  assertLive.equal(match.evidence[0].sources[0].url, eseaUrl);

  eseaTitle = 'ESEA Season 59: Intermediate Division - Oceania - Liquipedia Counter-Strike Wiki';
  eseaSnippet = 'ESEA Season 59: Intermediate Division - Oceania. Liquipedia Tier: C-Tier.';
  let analysisSearches = 0;
  globalThis.fetch = async (target, options) => {
    if (target === 'https://api.tavily.com/search') {
      const { query } = JSON.parse(options.body);
      analysisSearches += 1;
      assertLive.ok([
        'Counter Strike ESEA Intermediate Season 59 Oceania tournament tier',
        'ESEA Intermediate Season 59 Oceania Counter Strike Liquipedia tournament tier',
        eseaCanonicalQuery,
      ].includes(query));
      return Response.json({ results: [{
        url: query.startsWith('Counter Strike')
          ? 'https://liquipedia.net/counterstrike/ESEA/Season_58/Intermediate/Oceania'
          : 'https://liquipedia.net/counterstrike/ESEA/Season_59/Intermediate/Oceania',
        title: query.startsWith('Counter Strike')
          ? 'ESEA Season 58: Intermediate Division - Oceania - Liquipedia Counter-Strike Wiki'
          : 'C-Tier Tournaments: 2026 Q4 - Liquipedia Counter-Strike Wiki',
        content: query.startsWith('Counter Strike')
          ? 'Liquipedia Tier: C-Tier.'
          : eseaSnippet,
      }] });
    }
    assertLive.ok(options.body.includes('ESEA Season 59: Intermediate Division - Oceania'));
    assertLive.ok(options.body.includes('https://liquipedia.net/counterstrike/ESEA/Season_59/Intermediate/Oceania'));
    return Response.json({ output_text: JSON.stringify({ rows: [{
      inputIndex: 0, sport: 'Counter Strike', competition: row.competition, global: 'RC C',
      daznEs: 'RC C', daznDe: 'RC C', daznUk: 'RC C', basis: 'C-Tier competition',
      confidence: 'Medium', sources: ['https://liquipedia.net/counterstrike/ESEA/Season_59/Intermediate/Oceania'],
      manualCheck: true, manualCheckType: 'Yes', manualCheckReason: 'Review per rules',
      needsEscalation: false, escalationReason: '',
    }], warnings: [] }) });
  };
  const response = await onRequestPost({
    env,
    request: new Request('https://example.test/api/analyze', {
      method: 'POST', body: JSON.stringify({ mode: 'text', routingMode: 'economy', text: `Counter Strike\t${row.competition}` }),
    }),
  });
  assertLive.equal(response.status, 200);
  const analyzed = await response.json();
  assertLive.equal(analyzed.telemetry.webSearchCalls, 2);
  assertLive.equal(analysisSearches, 2);
  assertLive.equal(analyzed.rows[0].competition, row.competition);
  assertLive.equal(analyzed.rows[0].manualCheck, true);
  assertLive.deepEqual(analyzed.rows[0].sources, ['https://liquipedia.net/counterstrike/ESEA/Season_59/Intermediate/Oceania']);
  assertLive.deepEqual(['daznEs', 'daznDe', 'daznUk'].map(key => analyzed.rows[0][key]), ['RC C', 'RC C', 'RC C']);
} finally {
  globalThis.fetch = fetchBefore;
}
console.log('Counter-Strike Liquipedia title and alias matching passed');

const csCases = [
  {
    competition: 'UESF Ukrainian Championship 2026: Stage 5',
    url: 'https://liquipedia.net/counterstrike/UESF/Ukrainian_Championship/2026/Stage_5',
    kind: 'tournament',
  },
  {
    competition: 'European Pro League Series 11 Play-In',
    url: 'https://liquipedia.net/counterstrike/European_Pro_League/Series_11/Play-In',
    kind: 'qualifier',
  },
];
for (const cs of csCases) {
  try {
    globalThis.fetch = async () => Response.json({ results: [
      { url: cs.url.replace('/counterstrike/', '/dota2/'), title: cs.competition, content: 'Liquipedia Tier: A-Tier.' },
      { url: cs.url, title: cs.competition, content: cs.competition + ' is a CS2 event. This C-Tier ' + cs.kind + ' is a Valve Tier 2.' },
    ] });
    const result = await collectEsportsEvidence(env, [{ sport: 'Counter Strike', competition: cs.competition, inputIndex: 0 }]);
    assertLive.equal(result.searches, 1);
    assertLive.deepEqual(result.evidence[0].sources.map(s => s.url), [cs.url], 'The same title on the Dota 2 wiki must not qualify');
    assertLive.deepEqual(result.evidence[0].sources[0].tierEvidence, { tier: 'C-Tier', kind: cs.kind });
  } finally {
    globalThis.fetch = fetchBefore;
  }
}

const savedSetTimeout = globalThis.setTimeout;
try {
  globalThis.setTimeout = (callback, ms, ...args) =>
    savedSetTimeout(callback, ms === 115_000 ? 0 : ms, ...args);
  const stalledKv = { get: () => new Promise(() => {}) };
  const timeout = await onRequestPost({
    env: { RISK_RULES: stalledKv },
    request: new Request('https://example.test/api/analyze', {
      method: 'POST', body: JSON.stringify({ mode: 'text', text: 'Dota 2\t' + tournament }),
    }),
  });
  assertLive.equal(timeout.status, 504, 'A stalled KV read must still hit the overall deadline');
  assertLive.match((await timeout.json()).error, /reached its 115-second time limit/);
} finally {
  globalThis.setTimeout = savedSetTimeout;
}



const qualifierBase = 'https://liquipedia.net/valorant/VCT/2027/Pacific/Kickoff/Indonesia';
const closedTitle = 'VCT 2027: Pacific Kickoff: Indonesia Closed Qualifier';
const openTitle = 'VCT 2027: Pacific Kickoff: Indonesia Open Qualifier';
const openPage = { url: qualifierBase + '/Open_Qualifier', title: openTitle + ' - Liquipedia VALORANT Wiki' };
const closedPage = { url: qualifierBase, title: closedTitle + ' - Liquipedia VALORANT Wiki' };
let qualifierReplies = [];
const qualifierQueries = [];
try {
  globalThis.fetch = async (target, options) => {
    assertLive.equal(target, 'https://api.tavily.com/search');
    const body = JSON.parse(options.body);
    assertLive.equal(body.max_results, 10);
    assertLive.deepEqual(body.include_domains, ['liquipedia.net']);
    qualifierQueries.push(body.query);
    return Response.json({ results: qualifierReplies.shift() || [] });
  };
  const lookup = (competition) => collectEsportsEvidence(env, [{ sport: 'Valorant', competition, inputIndex: 9 }]);
  qualifierReplies = [
    [
      { ...closedPage, content: openTitle + '\nLiquipedia Tier: B-Tier' },
      { title: openTitle, url: 'https://liquipedia.net/counterstrike/Wrong_Wiki', content: 'Liquipedia Tier: S-Tier' },
      { title: 'VCT 2027: Pacific Kickoff', url: qualifierBase.replace('/Indonesia', ''), content: openTitle + '\nLiquipedia Tier: S-Tier' },
    ],
    [{ ...openPage, content: 'Open Qualifier overview without tier information.' }],
    [{ ...openPage, content: 'Liquipedia Tier:\nQualifier (B-Tier)' }],
  ];
  let match = await lookup(openTitle);
  assertLive.equal(match.searches, 3);
  assertLive.equal(qualifierQueries[0], '"' + openTitle + '" site:liquipedia.net/valorant');
  assertLive.deepEqual(match.evidence[0].inputIndexes, [9]);
  assertLive.deepEqual(match.evidence[0].sources.map(({ url, tierEvidence }) => ({ url, tierEvidence })), [
    { url: openPage.url, tierEvidence: { tier: 'B-Tier', kind: 'qualifier' } },
  ]);

  qualifierReplies = [[{ ...closedPage, content: 'Liquipedia Tier: B-Tier' }]];
  match = await lookup(closedTitle);
  assertLive.equal(match.searches, 1);
  assertLive.equal(match.evidence[0].sources[0].url, closedPage.url);

  qualifierReplies = [[
    { ...openPage, title: openTitle.replace('Indonesia', 'Vietnam'), content: 'Liquipedia Tier: B-Tier' },
    { ...openPage, title: openTitle.replace('2027', '2026'), content: 'Liquipedia Tier: B-Tier' },
    { ...openPage, title: openTitle + ' 2', content: 'Liquipedia Tier: B-Tier' },
  ]];
  match = await lookup(openTitle);
  assertLive.equal(match.evidence.length, 0);

  const turkeyTitle = 'VCT 2027: EMEA Kickoff: Türkiye - Qualifier Playoffs';
  const turkeyUrl = 'https://liquipedia.net/valorant/VCT/2027/EMEA/Kickoff/T%C3%BCrkiye';
  qualifierReplies = [[{ title: turkeyTitle.replace('Qualifier Playoffs', 'Qualifiers Playoffs'), url: turkeyUrl, content: 'Liquipedia Tier:\nA-Tier' }]];
  match = await lookup(turkeyTitle.replace('Türkiye', 'Turkiye'));
  assertLive.equal(match.searches, 1);
  assertLive.equal(match.evidence[0].sources[0].url, turkeyUrl);

  qualifierReplies = [[{ ...closedPage, content: 'Event overview without tier information.' }]];
  match = await lookup(closedTitle);
  assertLive.equal(match.searches, 6);
  assertLive.equal(match.evidence[0].sources[0].url, closedPage.url);
  assertLive.equal(match.evidence[0].sources[0].tierEvidence, undefined);
} finally {
  globalThis.fetch = fetchBefore;
}
console.log('Valorant qualifier page and tier matching passed.');


const blender = 'Project Blender 2026: Phase 3';
const blenderUrl = 'https://liquipedia.net/valorant/Project_Blender/2026/Phase_3';
const siblingUrl = blenderUrl.replace('Phase_3', 'Phase_2');
const blenderTitle = blender + ' - Liquipedia VALORANT Wiki';
const blenderText = 'Sport\tCompetition\tCompetition ID\nValorant\t' + blender + '\tDB-34443\nFootball\tWorld Cup 3\tU-42';
try {
  let searches = 0;
  let calls = 0;
  let repairSucceeds = true;
  globalThis.fetch = async (target, options) => {
    const body = JSON.parse(options.body);
    if (target === 'https://api.tavily.com/extract') return Response.json({ results: [] });
    if (target === 'https://api.tavily.com/search') {
      if (/site:liquipedia\.net\/valorant\/(?:Statistics|Portal:Statistics)/.test(body.query)) return Response.json({ results: [] });
      searches += 1;
      if (searches % 2 === 1) return Response.json({ results: [
        { url: siblingUrl, title: blenderTitle.replace('Phase 3', 'Phase 2'), content: blender + '\nLiquipedia Tier: B-Tier' },
        { url: blenderUrl, title: blenderTitle, content: 'Tournament overview.' },
      ] });
      return Response.json({ results: [{ url: blenderUrl, title: blenderTitle, content: 'Liquipedia Tier:\nA-Tier' }] });
    }
    calls += 1;
    const isRepair = calls % 2 === 0;
    assertLive.ok(options.body.includes('"inputIndexes":[0]') || options.body.includes('\\"inputIndexes\\":[0]'));
    assertLive.ok(options.body.includes('A-Tier'));
    assertLive.ok(!options.body.includes(siblingUrl));
    assertLive.equal(options.body.includes('This is a citation correction'), isRepair);
    if (isRepair) assertLive.ok(!body.tools?.length, 'Retry must use the supplied evidence without a second web search');
    return Response.json({ output_text: JSON.stringify({ rows: [{
      inputIndex: 0, sport: 'Valorant', competition: blender, global: 'RC D',
      daznEs: 'RC D', daznDe: 'RC D', daznUk: 'RC D', basis: 'Verified A-Tier.',
      confidence: 'High', sources: [isRepair && repairSucceeds ? '[Liquipedia](' + blenderUrl + '#About)' : siblingUrl],
      manualCheck: false, manualCheckType: 'No', manualCheckReason: '', needsEscalation: false, escalationReason: '',
    }], warnings: [] }) });
  };
  const analyzeBlender = async () => {
    const response = await onRequestPost({
      env, request: new Request('https://example.test/api/analyze', {
        method: 'POST', body: JSON.stringify({ mode: 'text', routingMode: 'economy', text: blenderText }),
      }),
    });
    assertLive.equal(response.status, 200);
    return response.json();
  };
  let result = await analyzeBlender();
  assertLive.equal(calls, 2);
  assertLive.equal(searches, 2);
  assertLive.equal(result.rows[0].competitionId, 'DB-34443');
  assertLive.deepEqual([result.rows[0].daznEs, result.rows[0].daznDe, result.rows[0].daznUk], ['RC D', 'RC D', 'RC D']);
  assertLive.deepEqual(result.rows[0].sources, [blenderUrl]);
  assertLive.equal(result.rows[0].manualCheck, false);
  assertLive.equal(result.rows[1].competition, 'World Cup 3');
  assertLive.equal(result.rows[1].daznEs, 'RC A');

  repairSucceeds = false;
  result = await analyzeBlender();
  assertLive.equal(calls, 4);
  assertLive.equal(result.rows[0].manualCheck, true);
  assertLive.match(result.rows[0].daznEs, /Manual check/);
  assertLive.deepEqual(result.rows[0].sources, [blenderUrl], 'Manual review must retain the verified event page');
} finally {
  globalThis.fetch = fetchBefore;
}
console.log('Project Blender exact phase and citation retry passed.');


try {
  let searchCalls = 0;
  let extracts = 0;
  let returnRaw = true;
  let extractedUrl = blenderUrl;
  globalThis.fetch = async (target, options) => {
    const body = JSON.parse(options.body);
    const tierMarkup = '**Liquipedia Tier:**\n\n[A-Tier](/valorant/A-Tier_Tournaments)';
    if (target === 'https://api.tavily.com/search') {
      if (/site:liquipedia\.net\/valorant\/(?:Statistics|Portal:Statistics)/.test(body.query)) return Response.json({ results: [] });
      searchCalls += 1;
      assertLive.equal(body.include_raw_content, 'markdown');
      return Response.json({ results: [{
        url: blenderUrl, title: blenderTitle, content: 'Overview, format and prize pool.',
        ...(returnRaw ? { raw_content: 'Overview '.repeat(130) + '\n' + tierMarkup } : {}),
      }] });
    }
    assertLive.equal(target, 'https://api.tavily.com/extract');
    if (body.urls[0].includes('/Statistics/')) return Response.json({ results: [] });
    assertLive.deepEqual(body.urls, [blenderUrl]);
    assertLive.equal(options.redirect, 'manual');
    extracts += 1;
    return Response.json({ results: [{ url: extractedUrl, raw_content: tierMarkup }] });
  };
  const lookup = () => collectEsportsEvidence(env, [{ sport: 'Valorant', competition: blender, inputIndex: 0 }]);
  let result = await lookup();
  assertLive.equal(searchCalls, 1);
  assertLive.equal(extracts, 0);
  assertLive.deepEqual(result.evidence[0].sources[0].tierEvidence, { tier: 'A-Tier' });
  assertLive.equal(result.evidence[0].sources[0].raw, undefined);

  returnRaw = false;
  result = await lookup();
  assertLive.equal(searchCalls, 4);
  assertLive.equal(extracts, 1);
  assertLive.deepEqual(result.evidence[0].sources[0].tierEvidence, { tier: 'A-Tier' });

  extractedUrl = siblingUrl;
  result = await lookup();
  assertLive.equal(extracts, 2);
  assertLive.equal(result.evidence[0].sources[0].tierEvidence, undefined);
} finally {
  globalThis.fetch = fetchBefore;
}
console.log('Exact Valorant tier recovery passed.');


try {
  let statsSearches = 0;
  let aiCalls = 0;
  const statsUrl = 'https://liquipedia.net/valorant/Statistics/2026';
  globalThis.fetch = async (target, options) => {
    const body = JSON.parse(options.body);
    if (target === 'https://api.tavily.com/search') {
      if (body.query.includes('site:liquipedia.net/valorant/Statistics/2026')) {
        statsSearches += 1;
        return Response.json({ results: [{
          title: 'Statistics 2026',
          url: statsUrl,
          content: 'Top Valorant tournaments',
          raw_content: '| 12 | B-Tier | [Project Blender 2026: Phase 2](/valorant/Project_Blender/2026/Phase_2) |\n'
            + '| 13 | **A-Tier** | | [Project Blender 2026: Phase 3](/valorant/Project_Blender/2026/Phase_3) | Riot Games |',
        }] });
      }
      return Response.json({ results: [{ url: blenderUrl, title: blenderTitle, content: 'Event overview with no explicit tier.' }] });
    }
    aiCalls += 1;
    assertLive.ok(options.body.includes(statsUrl));
    assertLive.ok(options.body.includes('A-Tier'));
    return Response.json({ output_text: JSON.stringify({ rows: [{
      inputIndex: 0, sport: 'Valorant', competition: blender, global: 'RC D',
      daznEs: 'RC D', daznDe: 'RC D', daznUk: 'RC D', basis: 'Statistics lists the exact event as A-Tier.',
      confidence: 'High', sources: [statsUrl], manualCheck: false, manualCheckType: 'No',
      manualCheckReason: '', needsEscalation: false, escalationReason: '',
    }], warnings: [] }) });
  };
  const response = await onRequestPost({
    env, request: new Request('https://example.test/api/analyze', {
      method: 'POST', body: JSON.stringify({ mode: 'text', routingMode: 'economy', text: blenderText }),
    }),
  });
  assertLive.equal(response.status, 200);
  const result = await response.json();
  assertLive.equal(statsSearches, 1);
  assertLive.equal(aiCalls, 1);
  assertLive.deepEqual(result.rows[0].sources, [blenderUrl, statsUrl]);
  assertLive.deepEqual([result.rows[0].daznEs, result.rows[0].daznDe, result.rows[0].daznUk], ['RC D', 'RC D', 'RC D']);
} finally {
  globalThis.fetch = fetchBefore;
}
console.log('Valorant tier and event citation from exact statistics row passed.');


try {
  assertLive.equal(typeof defaultProviderConfig, 'function');
  const nativeEnv = { ...env, RISK_RULES: { get: async key => key === 'custom-gpt-v2' ? JSON.stringify(bundle) : null } };
  const statsUrl = 'https://liquipedia.net/valorant/Statistics/2026';
  let lookupCalls = 0;
  let classificationCalls = 0;
  let returnSibling = false;
  globalThis.fetch = async (target, options) => {
    assertLive.notEqual(target, 'https://api.tavily.com/search', 'A provider with usable web search must bypass Tavily');
    const body = JSON.parse(options.body);
    if (body.text?.format?.name === 'liquipedia_tournament_evidence') {
      lookupCalls += 1;
      assertLive.deepEqual(body.tools[0].filters?.allowed_domains, ['liquipedia.net']);
      assertLive.deepEqual(body.include, ['web_search_call.action.sources']);
      const eventUrl = returnSibling ? siblingUrl : blenderUrl;
      return Response.json({
        output_text: JSON.stringify({ items: [{
          inputIndex: 0, eventTitle: blender, eventUrl, sourceUrl: statsUrl, evidence: 'A-Tier | ' + blender,
        }] }),
        output: [{ type: 'web_search_call', status: 'completed', action: { sources: [{ url: eventUrl }, { url: statsUrl }] } }],
      });
    }
    classificationCalls += 1;
    assertLive.ok(options.body.includes('"tier"') || options.body.includes('\\"tier\\"'));
    assertLive.ok(options.body.includes('A-Tier'));
    assertLive.ok(options.body.includes(blenderUrl));
    return Response.json({ output_text: JSON.stringify({ rows: [{
      inputIndex: 0, sport: 'Valorant', competition: blender, global: 'RC D',
      daznEs: 'RC D', daznDe: 'RC D', daznUk: 'RC D', basis: 'Verified A-Tier.',
      confidence: 'High', sources: [statsUrl], manualCheck: false, manualCheckType: 'No',
      manualCheckReason: '', needsEscalation: false, escalationReason: '',
    }], warnings: [] }) });
  };
  const run = async () => {
    const response = await onRequestPost({
      env: nativeEnv, request: new Request('https://example.test/api/analyze', {
        method: 'POST', body: JSON.stringify({ mode: 'text', routingMode: 'economy', text: blenderText }),
      }),
    });
    assertLive.equal(response.status, 200);
    return response.json();
  };
  let result = await run();
  assertLive.equal(lookupCalls, 1);
  assertLive.equal(classificationCalls, 1);
  assertLive.deepEqual(result.rows[0].sources, [blenderUrl, statsUrl]);
  assertLive.deepEqual([result.rows[0].daznEs, result.rows[0].daznDe, result.rows[0].daznUk], ['RC D', 'RC D', 'RC D']);
  returnSibling = true;
  result = await run();
  assertLive.equal(lookupCalls, 2);
  assertLive.equal(classificationCalls, 1);
  assertLive.equal(result.rows[0].manualCheck, true);
} finally {
  globalThis.fetch = fetchBefore;
}
console.log('Native search bypasses Tavily and verifies the exact Valorant phase.');

const golfRules = [
  { id: 'golf-major-ryder', sport: 'Golf', match: { any: ['The Masters'] }, global: 'RC A', basis: 'Golf major' },
  { id: 'golf-korn-ferry-lpga', sport: 'Golf', match: { any: ['Korn Ferry', 'LPGA'] }, global: 'RC C', basis: 'Korn Ferry / LPGA' },
  { id: 'golf-pga-dp-liv', sport: 'Golf', match: { any: ['PGA Tour', 'DP World Tour', 'LIV Golf'] }, global: 'RC B', basis: 'Top tours' },
  { id: 'golf-all-others', sport: 'Golf', match: { any: ['.*'] }, global: 'RC C', basis: 'Other tours' },
];
const golfBundle = { ...bundle, deterministicRules: { engineVersion: 3, rules: [...bundle.deterministicRules.rules, ...golfRules.map(rule => ({ ...rule, daznEs: '', daznDe: '', daznUk: '' }))] } };
const golfEnv = { ...env, RISK_RULES: { get: async key => key === 'custom-gpt-v2' ? JSON.stringify(golfBundle) : null } };
const dubai = 'https://www.europeantour.com/dpworld-tour/hero-dubai-desert-classic-2026/';
const panama = 'https://www.pgatour.com/korn-ferry-tour/tournaments/2026/the-panama-championship/H2026084';
const hotelPlanner = 'https://www.europeantour.com/hotelplanner-tour/other-open-2026/';
const schedule = 'https://www.europeantour.com/dpworld-tour/schedule/2026/';
const golfRequests = [];
try {
  globalThis.fetch = async (target, options) => {
    assertLive.equal(target, 'https://api.tavily.com/search', 'Golf lookup must bypass model-native search');
    assertLive.equal(options.redirect, 'manual', 'Pages must explicitly reject Tavily redirects on its current runtime');
    const { query, include_domains } = JSON.parse(options.body);
    assertLive.ok(include_domains.includes('europeantour.com'));
    golfRequests.push(query);
    if (query.includes('network invitational')) return Response.redirect('https://example.test/');
    const results = [
      { url: dubai, title: 'Hero Dubai Desert Classic 2026' },
      { url: panama, title: 'The Panama Championship 2026' },
      { url: hotelPlanner, title: 'Other Open 2026' },
      { url: schedule, title: '2026 Schedule', content: 'Scheduled Championship\nUnrelated Open Qualifying' },
      { url: 'https://pgatour.com.invalid/tournaments/2026/unknown-open/R2026012', title: 'Unknown Open' },
      { url: 'https://www.pgatour.com/tournaments/2026/unknown-open/H2026012', title: 'Unknown Open' },
      { url: 'https://www.europeantour.com/dpworld-tour/unknown-open-womens-2026/', title: 'Unknown Open Women' },
      { url: 'https://www.europeantour.com/hotelplanner-tour/hero-dubai-desert-classic-2025/', title: 'Hero Dubai Desert Classic 2025' },
    ];
    return Response.json({ results });
  };
  const names = [
    'Hero Dubai Desert Classic 2026 - Round 1',
    '2026 Hero Dubai Desert Classic - Round 3',
    'The Panama Championship 2026',
    'Other Open 2026',
    'Scheduled Championship 2026',
    'Unknown Open 2026',
    'Unrelated Open 2026',
    'Network Invitational',
    'Hero Dubai Desert Classic 2027',
    'Hero Dubai Desert Classic',
    'The Masters',
    'PGA Tour - Other Invitational',
  ];
  const payload = names.map(name => ['Golf', name].join('\t')).join('\n');
  const response = await onRequestPost({
    env: golfEnv,
    request: new Request('https://example.test/api/analyze', {
      method: 'POST',
      body: JSON.stringify({ mode: 'text', text: payload, routingMode: 'economy' }),
    }),
  });
  assertLive.equal(response.status, 200);
  const result = await response.json();
  assertLive.deepEqual(result.rows.map(row => row.competition), names);
  assertLive.equal(golfRequests.length, 9);
  assertLive.equal(result.telemetry.webSearchCalls, 9);
  const expected = ['RC B', 'RC B', 'RC C', 'RC C', 'RC B', '', '', '', '', '', 'RC A', 'RC B'];
  result.rows.forEach((row, index) => {
    const assigned = expected[index] || 'Manual check / missing rule';
    assertLive.deepEqual([row.daznEs, row.daznDe, row.daznUk], [assigned, assigned, assigned]);
    assertLive.equal(row.manualCheck, !expected[index]);
  });
  assertLive.deepEqual(result.rows.slice(0, 5).map(row => row.sources[0]), [dubai, dubai, panama, hotelPlanner, schedule]);
  assertLive.match(result.rows[7].basis, /unavailable/);
  assertLive.match(result.rows[9].basis, /different risk classes/);
  assertLive.equal(result.rows[9].sources.length, 2);
} finally {
  globalThis.fetch = fetchBefore;
}
console.log('Official golf schedule analysis tests passed.');
