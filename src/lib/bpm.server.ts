type Hit = { title: string; artist: string; bpm: number };

const cache = new Map<string, { at: number; bpm: number | null }>();
const HIT_TTL = 12 * 60 * 60 * 1000;
const MISS_TTL = 60 * 60 * 1000;

function decode(value: string) {
  let next = value;
  for (let i = 0; i < 3; i += 1) {
    const decoded = next
      .replace(/&amp;/gi, "&")
      .replace(/&#38;/g, "&")
      .replace(/&nbsp;/gi, " ")
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&quot;/gi, '"');
    if (decoded === next) break;
    next = decoded;
  }
  return next;
}

function plain(value: string) {
  return decode(value).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
}

function bareTitle(value: string) {
  return value.replace(/\s*[([][^)\]]*[\])]/g, " ").replace(/\s+/g, " ").trim();
}

function titlesMatch(wanted: string, found: string) {
  const a = plain(bareTitle(wanted));
  const b = plain(bareTitle(found));
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 4 && (b.startsWith(a) || a.startsWith(b))) return true;
  return false;
}

function artistsMatch(wanted: string, found: string) {
  const a = plain(wanted);
  const b = plain(found);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function usable(title: string) {
  return !/english ver|japanese ver|instrumental|remix|sped up|slowed|karaoke|flag version/i.test(title);
}

function pick(hits: Hit[], title: string, artist: string) {
  const matches = hits.filter((hit) => titlesMatch(title, hit.title) && artistsMatch(artist, hit.artist) && hit.bpm >= 40 && hit.bpm <= 240);
  const clean = matches.filter((hit) => usable(hit.title));
  const pool = clean.length ? clean : matches;
  pool.sort((a, b) => Number(usable(b.title)) - Number(usable(a.title)) || Math.abs(plain(a.title).length - plain(title).length) - Math.abs(plain(b.title).length - plain(title).length));
  return pool[0]?.bpm ?? null;
}

async function getJson(url: string) {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "GarrettKpopDatabase/1.0" },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return null;
  return res.json();
}

async function fromReccoBeats(title: string, artist: string): Promise<Hit[]> {
  const queries: { searchText: string; artist?: string }[] = [];
  const bare = bareTitle(title);
  if (artist.trim().length >= 3) {
    queries.push({ searchText: title, artist });
    if (bare && bare !== title) queries.push({ searchText: bare, artist });
  }
  queries.push({ searchText: title });
  if (bare && bare !== title) queries.push({ searchText: bare });
  const seen = new Set<string>();
  const hits: Hit[] = [];
  for (const query of queries) {
    const params = new URLSearchParams({ searchText: query.searchText, size: "12" });
    if (query.artist) params.set("artist", query.artist);
    const data = (await getJson(`https://api.reccobeats.com/v1/track/search?${params}`)) as {
      content?: { id?: string; trackTitle?: string; artists?: { name?: string }[] }[];
    } | null;
    const tracks = data?.content ?? [];
    const match = tracks.find((track) => titlesMatch(title, track.trackTitle || "") && (track.artists ?? []).some((person) => artistsMatch(artist, person.name || "")));
    if (!match?.id || seen.has(match.id)) continue;
    seen.add(match.id);
    const features = (await getJson(`https://api.reccobeats.com/v1/track/${match.id}/audio-features`)) as { tempo?: number } | null;
    const tempo = features?.tempo;
    if (typeof tempo !== "number" || !Number.isFinite(tempo)) continue;
    hits.push({
      title: match.trackTitle || title,
      artist: (match.artists ?? []).map((person) => person.name || "").join(", ") || artist,
      bpm: Math.round(tempo),
    });
    if (hits.length) break;
  }
  return hits;
}

async function fromSongBpm(title: string, artist: string): Promise<Hit[]> {
  const res = await fetch("https://songbpm.com/searches", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": "Mozilla/5.0",
      accept: "text/html",
    },
    body: new URLSearchParams({ query: `${artist} ${title}`.trim() }),
    redirect: "follow",
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return [];
  const html = await res.text();
  const hits: Hit[] = [];
  for (const card of html.split('class="bg-card').slice(1, 8)) {
    const by = decode(card.match(/<p class="text-sm font-light uppercase[^"]*">\s*([^<]+)/)?.[1]?.trim() ?? "");
    const name = decode(card.match(/<p class="pr-2 text-lg[^"]*">\s*([^<]+)/)?.[1]?.trim() ?? "");
    const bpm = Number(card.match(/>BPM<\/span>\s*<span[^>]*>\s*(\d{2,3})/)?.[1]);
    if (!by || !name || !Number.isFinite(bpm)) continue;
    hits.push({ title: name, artist: by, bpm });
  }
  return hits;
}

export async function fetchBpm(title: string, artist: string): Promise<number | null> {
  const name = title.trim();
  const by = artist.trim();
  if (!name || !by) return null;
  const key = `${plain(by)}:${plain(name)}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < (cached.bpm ? HIT_TTL : MISS_TTL)) return cached.bpm;
  let bpm: number | null = null;
  try {
    bpm = pick(await fromReccoBeats(name, by), name, by);
  } catch {
    bpm = null;
  }
  if (!bpm) {
    try {
      bpm = pick(await fromSongBpm(name, by), name, by);
    } catch {
      bpm = null;
    }
  }
  cache.set(key, { at: Date.now(), bpm });
  return bpm;
}
