// liga-push: verschickt die Erinnerungen der Liegestütz-Liga als Web-Push.
//   GET                          → { publicKey }  (legt beim ersten Aufruf die Schlüssel an)
//   POST { test: endpoint }      → Test-Benachrichtigung an genau dieses Gerät
//   POST + Header x-liga-secret  → fällige Erinnerungen verschicken (stündlich per pg_cron)
// Wer wann was bekommt, entscheidet die Datenbank-Funktion liga_push_due().
// In Supabase mit ausgeschalteter "Verify JWT"-Prüfung bereitstellen.
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const SUBJECT = "https://liegestuetz-advent.github.io/liegestuetz-liga/";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// --- Web Push (RFC 8291 Verschlüsselung, RFC 8292 VAPID) ---
const te = new TextEncoder();
function b64u(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64u(s: string): Uint8Array {
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
async function encryptPayload(payload: Uint8Array, p256dh: string, authSecret: string): Promise<Uint8Array> {
  const uaPub = unb64u(p256dh), auth = unb64u(authSecret);
  const as = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const prkKey = await hmac(auth, ecdh);
  const ikm = await hmac(prkKey, concat(te.encode("WebPush: info\0"), uaPub, asPub, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPub.length;
  return concat(header, asPub, ct);
}
async function vapidHeader(endpoint: string, publicKey: string, privateJwk: JsonWebKey): Promise<string> {
  const head = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(te.encode(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT,
  })));
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(head + "." + claims));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${publicKey}`;
}
// --- Ende Web Push ---

type Config = { vapid_public: string; vapid_private: JsonWebKey; cron_secret: string };
type Sub = { endpoint: string; p256dh: string; auth: string };

async function config(): Promise<Config> {
  const read = async () => (await sql`select vapid_public, vapid_private, cron_secret from public.liga_push_config where id = 1`)[0];
  let c = await read();
  if (!c.vapid_public) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pub = b64u(await crypto.subtle.exportKey("raw", kp.publicKey));
    const priv = await crypto.subtle.exportKey("jwk", kp.privateKey);
    await sql`update public.liga_push_config set vapid_public = ${pub}, vapid_private = ${sql.json(priv)}
              where id = 1 and vapid_public is null`;
    c = await read();
  }
  return c as Config;
}

async function send(c: Config, sub: Sub, msg: Record<string, unknown>, ttl: number): Promise<number> {
  const body = await encryptPayload(te.encode(JSON.stringify(msg)), sub.p256dh, sub.auth);
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidHeader(sub.endpoint, c.vapid_public, c.vapid_private),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(ttl),
      Urgency: "normal",
    },
    body,
  });
  await res.body?.cancel();
  if (res.status === 404 || res.status === 410) {   // Abo gibt es nicht mehr
    await sql`delete from public.liga_push_subs where endpoint = ${sub.endpoint}`;
  }
  return res.status;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const c = await config();
    if (req.method === "GET") return json({ publicKey: c.vapid_public });

    const input = await req.json().catch(() => ({}));
    if (typeof input.test === "string") {
      const [s] = await sql`update public.liga_push_subs set last_test = now()
        where endpoint = ${input.test} and (last_test is null or last_test < now() - interval '20 seconds')
        returning endpoint, p256dh, auth`;
      if (!s) return json({ error: "Gerät unbekannt oder zu viele Tests" }, 429);
      const status = await send(c, s as Sub,
        { title: "Erinnerung ist an", body: "So sehen die Erinnerungen der Liga aus.", tag: "liga-test" }, 600);
      return json({ status });
    }

    if (req.headers.get("x-liga-secret") !== c.cron_secret) return json({ error: "nicht erlaubt" }, 401);
    const due = await sql`select * from public.liga_push_due()`;
    const out = { due: due.length, sent: 0, failed: 0 };
    await Promise.all(due.map(async (d) => {
      try {
        const status = await send(c, { endpoint: d.ep, p256dh: d.key_p256dh, auth: d.key_auth },
          { title: d.title, body: d.body, tag: "liga-" + d.mode }, d.mode === "mvp" ? 86400 : 4 * 3600);
        if (status >= 200 && status < 300) out.sent++; else out.failed++;
      } catch (e) { console.error(e); out.failed++; }
    }));
    return json(out);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
