import { actKind } from "./acts";

export type GroupMember = {
  name: string;
  born: string;
  role: string;
  country: string;
  photo: string;
};

export type GroupPage = { company: string | null; members: GroupMember[]; solo?: boolean };

const cache = new Map<string, { at: number; value: GroupPage }>();
const DAY = 12 * 60 * 60 * 1000;
const DISTRIBUTORS =
  /republic|columbia|warner|universal|sony music|\brca\b|kakao|genie|stone music|dreamus|virgin|avex|orchard|interscope|geffen|atlantic|capitol|polydor|def jam|island records/;
const COUNTRIES = [
  "South Korea",
  "North Korea",
  "Japan",
  "Australia",
  "United States",
  "Canada",
  "China",
  "Taiwan",
  "Thailand",
  "Malaysia",
  "Indonesia",
  "Philippines",
  "Vietnam",
  "New Zealand",
  "Hong Kong",
  "Singapore",
  "United Kingdom",
];

function keyOf(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9가-힣]/g, "");
}

function topRole(positions: string) {
  const parts = positions.split(",").map((part) => part.trim()).filter(Boolean);
  const rank = ["leader", "captain", "main vocalist", "main rapper", "main dancer", "lead vocalist", "lead rapper", "lead dancer"];
  for (const role of rank) {
    const hit = parts.find((part) => part.toLowerCase() === role);
    if (hit) return hit;
  }
  return parts[0] ?? "";
}

function photoFrom(url: string) {
  const encoded = url.match(/[?&]url=([^&]+)/)?.[1];
  return encoded ? decodeURIComponent(encoded) : url;
}

export function parseGroup(markdown: string): GroupPage {
  const members: GroupMember[] = [];
  const seen = new Set<string>();
  const re = new RegExp(
    `!\\[Image \\d+: ([^\\]]+)\\]\\((https://kpopping\\.com/_next/image\\?[^)]+)\\)\\s+\\1 Born ([A-Za-z]{3,9} \\d{1,2}, \\d{4}) Age \\d+ (.+?) (${COUNTRIES.join("|")})\\]`,
    "g",
  );
  for (const match of markdown.matchAll(re)) {
    const name = match[1].trim();
    const id = keyOf(name);
    if (seen.has(id)) continue;
    seen.add(id);
    members.push({
      name,
      born: match[3],
      role: topRole(match[4]),
      country: match[5],
      photo: photoFrom(match[2]),
    });
  }
  const companies = [...markdown.matchAll(/\[([^\]]+)\]\(https:\/\/kpopping\.com\/companies\/[^)]+\)\s*Current/g)].map((match) =>
    match[1].trim(),
  );
  const company = companies.find((name) => !DISTRIBUTORS.test(name.toLowerCase())) ?? null;
  return { company, members };
}

function sourceUrl(text: string) {
  return text.slice(0, 1500).match(/URL Source:\s*(\S+)/i)?.[1] ?? "";
}

function isIdolPage(text: string) {
  return /\/profiles\/idol\//i.test(sourceUrl(text));
}

async function readKpop(kind: "group" | "idol", slug: string) {
  const res = await fetch(`https://r.jina.ai/https://kpopping.com/profiles/${kind}/${encodeURIComponent(slug)}`, {
    headers: { "user-agent": "Mozilla/5.0", accept: "text/plain" },
  });
  if (!res.ok) return "";
  return res.text();
}

function idolSlugs(artist: string) {
  const clean = artist.trim();
  return [...new Set([clean, clean.replace(/\s+/g, "-"), clean.replace(/\s+/g, "")])].filter(Boolean);
}

async function redirectedIdol(artist: string) {
  for (const slug of idolSlugs(artist)) {
    try {
      const res = await fetch(`https://kpopping.com/profiles/group/${encodeURIComponent(slug)}`, {
        method: "HEAD",
        redirect: "manual",
        headers: { "user-agent": "Mozilla/5.0" },
      });
      const location = res.headers.get("location") ?? "";
      const fromLocation = location.match(/\/profiles\/idol\/([^/?#]+)/i)?.[1];
      if (fromLocation) return decodeURIComponent(fromLocation);
      if (/\/profiles\/idol\//i.test(res.url)) {
        return decodeURIComponent(res.url.match(/\/profiles\/idol\/([^/?#]+)/i)?.[1] ?? slug);
      }
    } catch {
      // try the next slug
    }
  }
  return "";
}

function parseIdol(markdown: string, fallbackName: string): GroupPage {
  const born =
    markdown.match(/Birth(?:day|date)?\s*[:|]?\s*([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4})/i)?.[1] ??
    markdown.match(/Born\s+([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4})/i)?.[1] ??
    "";
  const positions =
    markdown.match(/Positions?\s*[:|]?\s*([^\n|]+)/i)?.[1]?.trim() ??
    markdown.match(/\b((?:Main|Lead)\s+(?:Vocalist|Rapper|Dancer))\b/i)?.[1] ??
    "";
  const country = COUNTRIES.find((name) => markdown.includes(name)) ?? "";
  const companies = [...markdown.matchAll(/\[([^\]]+)\]\(https:\/\/kpopping\.com\/companies\/[^)]+\)\s*Current/g)].map((match) =>
    match[1].trim(),
  );
  const company = companies.find((name) => !DISTRIBUTORS.test(name.toLowerCase())) ?? null;
  const direct = markdown.match(/https:\/\/cdn\.kpopping\.com\/[^)\s"]+?\.(?:jpe?g|png|webp)/i)?.[0] ?? "";
  const proxied = markdown.match(/https:\/\/kpopping\.com\/_next\/image\?[^)\s]+/i)?.[0] ?? "";
  const heading = markdown.match(/^#\s+([^\n(]+)/m)?.[1]?.trim();
  return {
    company,
    solo: true,
    members: [
      {
        name: heading || fallbackName,
        born,
        role: topRole(positions) || "Soloist",
        country,
        photo: direct || photoFrom(proxied),
      },
    ],
  };
}

async function readPage(artist: string) {
  const clean = artist.trim();
  const slugs = [...new Set([clean, clean.replace(/\s+/g, "-"), clean.replace(/\s+/g, "")])];
  for (const slug of slugs) {
    const text = await readKpop("group", slug);
    if (!text) continue;
    if (isIdolPage(text)) return text;
    if (!/## Members/.test(text) || !/Born /.test(text)) continue;
    return text;
  }
  return "";
}

export async function fetchIdolPhoto(name: string) {
  const slug = name.trim().replace(/[,:;]+$/g, "").replace(/[.'’]/g, "").replace(/\s+/g, "-");
  if (!slug) return "";
  const text = await readKpop("idol", slug);
  if (!text) return "";
  return text.match(/https:\/\/cdn\.kpopping\.com\/[^)\s"]+?\.(?:jpe?g|png|webp)/i)?.[0] ?? "";
}

export async function fetchGroup(artist: string): Promise<GroupPage> {
  const term = artist.trim();
  if (!term) return { company: null, members: [] };
  const key = keyOf(term);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < DAY) return cached.value;
  const kind = actKind(term);
  const knownSolo = kind === "male-solo" || kind === "female-solo";
  const idol = knownSolo ? term.replace(/\s+/g, "-") : await redirectedIdol(term);
  if (idol || knownSolo) {
    const text = await readKpop("idol", idol || term);
    const value = text ? parseIdol(text, term) : parseIdol("", term);
    if (!value.members[0]?.photo) {
      const photo = await fetchIdolPhoto(value.members[0]?.name || term);
      if (photo && value.members[0]) value.members[0].photo = photo;
    }
    cache.set(key, { at: Date.now(), value });
    return value;
  }
  const text = await readPage(term);
  if (text && isIdolPage(text)) {
    const value = parseIdol(text, term);
    if (!value.members[0]?.photo) {
      const photo = await fetchIdolPhoto(value.members[0]?.name || term);
      if (photo && value.members[0]) value.members[0].photo = photo;
    }
    cache.set(key, { at: Date.now(), value });
    return value;
  }
  const value = text ? parseGroup(text) : { company: null, members: [] };
  if (value.company || value.members.length) cache.set(key, { at: Date.now(), value });
  return value;
}
