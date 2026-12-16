const CLIENT_KEY = "gyt-spotify-client";
const AUTH_KEY = "gyt-spotify-auth";
const PLAYLIST_KEY = "gyt-spotify-playlist";
const URI_KEY = "gyt-spotify-uris";
const NAME = "My KPOP Database";
const DEFAULT_CLIENT_ID = "1dab255089bd4a9fa0c4985f012cebd7";
const BROKEN_CLIENT_ID = "1dab255089bd4a9fa0c4985f012c0bd7";

type Auth = { access: string; refresh: string; expires: number };
type TrackRef = { title: string; artist: string };

export type SyncResult = {
  ok: boolean;
  url: string;
  synced: number;
  missing: string[];
  auth?: boolean;
  error?: string;
};

let generation = 0;

function plain(value: string) {
  return value.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
}

function artistName(artist: string) {
  return artist.replace(/\s*[([][^)\]]*[\])]/g, " ").replace(/\s{2,}/g, " ").trim();
}

const REDIRECT_URI = "https://favorite-music.vercel.app";

export function spotifyRedirectUri() {
  return REDIRECT_URI;
}

export function spotifyClientId() {
  if (typeof window === "undefined") return DEFAULT_CLIENT_ID;
  const saved = localStorage.getItem(CLIENT_KEY)?.trim() || "";
  if (!saved || saved === BROKEN_CLIENT_ID) return DEFAULT_CLIENT_ID;
  return saved;
}

export function saveSpotifyClientId(value: string) {
  localStorage.setItem(CLIENT_KEY, value.trim());
}

function readAuth(): Auth | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(AUTH_KEY) || "") as Auth;
    if (!parsed?.refresh) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function spotifyConnected() {
  return Boolean(readAuth()?.refresh);
}

export function spotifyPlaylistUrl() {
  if (typeof window === "undefined") return "";
  const id = localStorage.getItem(PLAYLIST_KEY) || "";
  return id ? `https://open.spotify.com/playlist/${id}` : "";
}

function randomUrl(size: number) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function codeChallenge(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let text = "";
  for (const byte of new Uint8Array(digest)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function beginSpotifyAuth() {
  const clientId = spotifyClientId();
  if (!clientId) throw new Error("Missing Spotify client ID");
  const verifier = randomUrl(64);
  const state = randomUrl(16);
  sessionStorage.setItem("gyt-spotify-verifier", verifier);
  sessionStorage.setItem("gyt-spotify-state", state);
  const url = new URL("https://accounts.spotify.com/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", spotifyRedirectUri());
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", await codeChallenge(verifier));
  url.searchParams.set("state", state);
  url.searchParams.set("scope", "playlist-modify-public playlist-modify-private");
  window.location.assign(url.toString());
}

export async function finishSpotifyAuth(code: string, state: string) {
  const expected = sessionStorage.getItem("gyt-spotify-state") || "";
  const verifier = sessionStorage.getItem("gyt-spotify-verifier") || "";
  sessionStorage.removeItem("gyt-spotify-state");
  sessionStorage.removeItem("gyt-spotify-verifier");
  if (!verifier || !state || state !== expected) throw new Error("Spotify login did not match this page");
  const body = new URLSearchParams({
    client_id: spotifyClientId(),
    grant_type: "authorization_code",
    code,
    redirect_uri: spotifyRedirectUri(),
    code_verifier: verifier,
  });
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !data.access_token || !data.refresh_token) {
    throw new Error(data.error_description || "Spotify did not connect");
  }
  const auth: Auth = { access: data.access_token, refresh: data.refresh_token, expires: Date.now() + (data.expires_in || 3600) * 1000 };
  localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
}

async function refreshAccess() {
  const current = readAuth();
  const clientId = spotifyClientId();
  if (!current?.refresh || !clientId) throw new Error("Spotify is not connected");
  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: "refresh_token",
    refresh_token: current.refresh,
  });
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!res.ok || !data.access_token) {
    localStorage.removeItem(AUTH_KEY);
    throw new Error("Spotify login expired");
  }
  const next: Auth = {
    access: data.access_token,
    refresh: data.refresh_token || current.refresh,
    expires: Date.now() + (data.expires_in || 3600) * 1000,
  };
  localStorage.setItem(AUTH_KEY, JSON.stringify(next));
  return next.access;
}

async function accessToken() {
  const current = readAuth();
  if (!current) throw new Error("Spotify is not connected");
  if (current.access && current.expires - Date.now() > 60_000) return current.access;
  return refreshAccess();
}

async function spotify(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const token = await accessToken();
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (init.body) headers.set("content-type", "application/json");
  const res = await fetch(`https://api.spotify.com/v1${path}`, { ...init, headers });
  if (res.status === 401 && retry) {
    await refreshAccess();
    return spotify(path, init, false);
  }
  return res;
}

function uriCache() {
  try {
    return JSON.parse(localStorage.getItem(URI_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

async function searchTracks(query: string) {
  const res = await spotify(`/search?type=track&limit=10&q=${encodeURIComponent(query)}`);
  const data = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
    tracks?: { items?: { uri?: string; name?: string; artists?: { name?: string }[] }[] };
  };
  if (!res.ok) throw new Error(data.error?.message || `Spotify search failed (${res.status})`);
  return data.tracks?.items ?? [];
}

function pickTrack(items: { uri?: string; name?: string; artists?: { name?: string }[] }[], title: string, artist: string) {
  const titleKey = plain(title);
  const artistKey = plain(artist);
  const hit =
    items.find((item) => plain(item.name || "") === titleKey && (item.artists ?? []).some((person) => {
      const name = plain(person.name || "");
      return name.includes(artistKey) || artistKey.includes(name);
    })) ??
    items.find((item) => {
      const name = plain(item.name || "");
      return name === titleKey || name.startsWith(titleKey);
    }) ??
    items.find((item) => plain(item.name || "").includes(titleKey));
  return hit?.uri || "";
}

async function findUri(song: TrackRef, cache: Record<string, string>) {
  const artist = artistName(song.artist);
  const key = `${plain(song.title)}|${plain(artist)}`;
  if (cache[key]) return cache[key];
  const filtered = `track:${song.title.replace(/"/g, "")} artist:${artist.replace(/"/g, "")}`;
  let items = await searchTracks(filtered);
  let uri = pickTrack(items, song.title, artist);
  if (!uri) {
    items = await searchTracks(`${song.title} ${artist}`);
    uri = pickTrack(items, song.title, artist);
  }
  if (uri) cache[key] = uri;
  return uri;
}

async function playlistId() {
  const saved = localStorage.getItem(PLAYLIST_KEY);
  if (saved) return saved;
  let url = "/me/playlists?limit=50";
  for (let page = 0; page < 4 && url; page += 1) {
    const res = await spotify(url.startsWith("http") ? url.replace("https://api.spotify.com/v1", "") : url);
    if (!res.ok) break;
    const data = (await res.json()) as { items?: { id?: string; name?: string }[]; next?: string | null };
    const found = data.items?.find((item) => item.name === NAME && item.id);
    if (found?.id) {
      localStorage.setItem(PLAYLIST_KEY, found.id);
      return found.id;
    }
    url = data.next || "";
  }
  const created = await spotify("/me/playlists", {
    method: "POST",
    body: JSON.stringify({
      name: NAME,
      public: true,
      description: "Ranked list from Garrett Jahnke. Updates automatically from the site.",
    }),
  });
  const data = (await created.json()) as { id?: string; error?: { message?: string } };
  if (!created.ok || !data.id) throw new Error(data.error?.message || "Could not create the playlist");
  localStorage.setItem(PLAYLIST_KEY, data.id);
  return data.id;
}

async function replaceTracks(id: string, uris: string[]) {
  const first = uris.slice(0, 100);
  const replaced = await spotify(`/playlists/${id}/items`, {
    method: "PUT",
    body: JSON.stringify({ uris: first }),
  });
  if (!replaced.ok) {
    const data = (await replaced.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(data.error?.message || "Could not update the playlist");
  }
  for (let index = 100; index < uris.length; index += 100) {
    const added = await spotify(`/playlists/${id}/items`, {
      method: "POST",
      body: JSON.stringify({ uris: uris.slice(index, index + 100) }),
    });
    if (!added.ok) throw new Error("Could not add the rest of the playlist");
  }
}

export async function syncSpotifyPlaylist(list: TrackRef[]): Promise<SyncResult> {
  const mine = ++generation;
  const empty = { ok: false, url: spotifyPlaylistUrl(), synced: 0, missing: [] as string[] };
  try {
    const cache = uriCache();
    const uris: string[] = [];
    const missing: string[] = [];
    for (const song of list) {
      if (mine !== generation) return empty;
      const uri = await findUri(song, cache);
      if (uri) uris.push(uri);
      else missing.push(song.title);
    }
    localStorage.setItem(URI_KEY, JSON.stringify(cache));
    if (mine !== generation) return empty;
    if (!uris.length) throw new Error(missing.length ? `Couldn't find ${missing.slice(0, 3).join(", ")} on Spotify` : "No ranked songs to add");
    const id = await playlistId();
    if (mine !== generation) return empty;
    await replaceTracks(id, uris);
    const url = `https://open.spotify.com/playlist/${id}`;
    return { ok: true, url, synced: uris.length, missing };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Spotify sync failed";
    return { ...empty, auth: /not connected|expired/i.test(message), error: message };
  }
}
