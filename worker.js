/**
 * Resolutor de enlaces cortos de Google Maps.
 * Despliegue: Cloudflare Workers. Uso: GET /?u=<enlace codificado>
 * Respuesta: { lat, lon, nombre, final }
 */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "public, max-age=86400"
};

const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
           "(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

// Solo se siguen enlaces de estos dominios.
const PERMITIDOS = [
  "maps.app.goo.gl", "goo.gl", "g.co", "maps.google.com", "www.google.com",
  "google.com", "consent.google.com"
];

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    const entrada = new URL(request.url).searchParams.get("u");
    if (!entrada) return responder({ error: "Falta el parámetro u" }, 400);

    let destino;
    try { destino = new URL(entrada); } catch { return responder({ error: "Enlace no válido" }, 400); }
    if (!/^https?:$/.test(destino.protocol)) return responder({ error: "Protocolo no admitido" }, 400);
    if (!admitido(destino.hostname)) return responder({ error: "Dominio no admitido" }, 400);

    try {
      const r = await seguir(destino.toString());
      return responder(r, r.lat === null && !r.nombre ? 404 : 200);
    } catch (e) {
      return responder({ error: "No se pudo resolver: " + e.message }, 502);
    }
  }
};

const admitido = h => PERMITIDOS.some(d => h === d || h.endsWith("." + d) || /^google\.[a-z.]+$/.test(h));

function responder(datos, estado = 200) {
  return new Response(JSON.stringify(datos), {
    status: estado,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" }
  });
}

async function seguir(url) {
  let actual = url;
  const saltos = [actual];

  for (let i = 0; i < 8; i++) {
    const res = await fetch(actual, {
      redirect: "manual",
      headers: { "User-Agent": UA, "Accept-Language": "es-ES,es;q=0.9", "Accept": "text/html,*/*" }
    });

    const salto = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && salto) {
      actual = new URL(salto, actual).toString();
      if (!admitido(new URL(actual).hostname)) break;
      saltos.push(actual);
      const c = deUrl(actual);
      if (c) return { ...c, nombre: nombreUrl(actual), final: actual, saltos };
      continue;
    }

    const html = await res.text();
    const c = deUrl(actual) || deHtml(html);
    return { lat: c ? c.lat : null, lon: c ? c.lon : null,
             nombre: nombreHtml(html) || nombreUrl(actual), final: actual, saltos };
  }

  const c = deUrl(actual);
  return { lat: c ? c.lat : null, lon: c ? c.lon : null,
           nombre: nombreUrl(actual), final: actual, saltos };
}

const valido = (a, b) => Number.isFinite(a) && Number.isFinite(b) &&
                         Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);

function deUrl(u) {
  const plano = descodificar(u);
  const patrones = [
    /!3d(-?\d{1,3}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/,
    /[?&](?:q|query|ll|sll|center|daddr|destination|viewpoint)=(-?\d{1,3}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)/i,
    /[\/@](-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/
  ];
  for (const re of patrones) {
    const m = re.exec(plano) || re.exec(u);
    if (m) { const lat = +m[1], lon = +m[2]; if (valido(lat, lon)) return { lat, lon }; }
  }
  return null;
}

function deHtml(h) {
  // 1. Miniatura estática incrustada: el centro es el punto exacto.
  let m = /staticmap\?[^"']*?center=(-?\d{1,3}\.\d+)(?:,|%2C|%2c)(-?\d{1,3}\.\d+)/i.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  // 2. Enlace canónico dentro de la página.
  m = /!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  m = /\/@(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  // 3. Estado inicial de la aplicación: el par va en orden longitud, latitud.
  m = /\[null,null,(-?\d{1,3}\.\d{4,}),(-?\d{1,3}\.\d{4,})\]/.exec(h);
  if (m) {
    const a = +m[1], b = +m[2];
    if (valido(b, a)) return { lat: b, lon: a };
    if (valido(a, b)) return { lat: a, lon: b };
  }
  return null;
}

function nombreUrl(u) {
  const m = /\/maps\/place\/([^\/@?]+)/.exec(u);
  if (!m) return null;
  const n = descodificar(m[1]).replace(/\+/g, " ").trim();
  return /^-?\d/.test(n) ? null : n;
}

function nombreHtml(h) {
  let m = /<meta[^>]+itemprop=["']name["'][^>]+content=["']([^"']+)["']/i.exec(h) ||
          /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(h) ||
          /<title>([^<]+)<\/title>/i.exec(h);
  if (!m) return null;
  const n = m[1].replace(/\s*[-–]\s*Google Maps\s*$/i, "").trim();
  return n && !/^google maps$/i.test(n) ? n : null;
}

function descodificar(s) { try { return decodeURIComponent(s); } catch { return s; } }
