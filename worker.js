/**
 * Resolutor de enlaces cortos de Google Maps.
 * Despliegue: Cloudflare Workers. Uso: GET /?u=<enlace codificado>
 * Respuesta: { lat, lon, nombre, direccion, origen, final, intentos }
 *
 * Google sirve un CAPTCHA a las IP de los centros de datos, asi que no se puede
 * confiar en leer el HTML de la ficha. La estrategia es: sacar las coordenadas
 * de la propia URL si estan, y si no, geocodificar la direccion postal que la
 * URL larga si incluye.
 */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

const NAVEGADORES = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
];

const PAGINA_ERROR = /dynamic link not found|link not found|page not found/i;
const NOMBRE_INUTIL = /^(google maps|dynamic link|link not found|page not found|error|404|not found|sign in|iniciar sesion|antes de continuar)/i;

const PERMITIDOS = [
  "maps.app.goo.gl", "goo.gl", "g.co", "maps.google.com", "www.google.com",
  "google.com", "consent.google.com"
];

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    const entrada = new URL(request.url).searchParams.get("u");
    if (!entrada) return responder({ error: "Falta el parametro u" }, 400);

    let destino;
    try { destino = new URL(entrada); } catch { return responder({ error: "Enlace no valido" }, 400); }
    if (!/^https?:$/.test(destino.protocol)) return responder({ error: "Protocolo no admitido" }, 400);
    if (!admitido(destino.hostname)) return responder({ error: "Dominio no admitido" }, 400);

    try {
      const r = await resolver(destino.toString());
      return responder(r, r.lat === null ? 404 : 200, r.lat !== null);
    } catch (e) {
      return responder({ error: "No se pudo resolver: " + e.message }, 502);
    }
  }
};

const admitido = h => PERMITIDOS.some(d => h === d || h.endsWith("." + d) || /^google\.[a-z.]+$/.test(h));

function responder(datos, estado = 200, cachear = false) {
  return new Response(JSON.stringify(datos), {
    status: estado,
    headers: {
      ...CORS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cachear ? "public, max-age=86400" : "no-store"
    }
  });
}

async function resolver(url) {
  const intentos = [];
  let mejor = null;

  for (const navegador of NAVEGADORES) {
    let r;
    try { r = await seguir(url, navegador, intentos); }
    catch (e) { intentos.push("fallo: " + e.message); continue; }

    if (r.lat !== null) return { ...r, ...partir(r.nombre), origen: "enlace", intentos };
    if (!mejor || (r.nombre && !mejor.nombre)) mejor = r;
    if (r.nombre) break;   // ya tenemos la direccion: no hace falta insistir
  }

  const base = mejor || { lat: null, lon: null, nombre: null, final: url };
  const partes = partir(base.nombre);

  // La URL larga de una ficha no lleva coordenadas, solo el identificador interno
  // del sitio. La direccion postal si viene, y con eso basta para situarlo.
  if (base.lat === null && partes.direccion) {
    for (const consulta of candidatas(partes)) {
      let g = null;
      try { g = await geocodificar(consulta, intentos); }
      catch (e) { intentos.push("nominatim error: " + e.message); }
      if (g) return { ...base, ...partes, ...g, origen: "direccion", intentos };
    }
  }
  return { ...base, ...partes, origen: null, intentos };
}

async function seguir(url, navegador, intentos) {
  let actual = url;
  const saltos = [actual];
  let ultimoLugar = null;

  for (let i = 0; i < 8; i++) {
    const res = await fetch(actual, {
      redirect: "manual",
      headers: {
        "User-Agent": navegador,
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      }
    });

    const salto = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && salto) {
      const siguiente = new URL(salto, actual).toString();

      // Verificacion antirrobot o pantalla de consentimiento: no se sigue,
      // pero lo aprendido hasta aqui se conserva.
      if (/\/sorry\/|consent\.google\./.test(siguiente)) {
        intentos.push("bloqueo antirrobot");
        break;
      }
      if (!admitido(new URL(siguiente).hostname)) break;

      actual = siguiente;
      saltos.push(actual);
      const c = deUrl(actual);
      if (c) { intentos.push("coordenadas en la URL"); return { ...c, nombre: limpiar(nombreUrl(actual)), final: actual, saltos }; }
      if (nombreUrl(actual)) ultimoLugar = actual;
      continue;
    }

    const html = await res.text();
    if (PAGINA_ERROR.test(html.slice(0, 4000))) { intentos.push("pagina de error"); break; }

    const c = deUrl(actual) || deHtml(html);
    if (c) { intentos.push("coordenadas en la pagina"); return { ...c, nombre: limpiar(nombreHtml(html) || nombreUrl(actual)), final: actual, saltos }; }

    intentos.push("pagina sin coordenadas");
    return { lat: null, lon: null, nombre: limpiar(nombreHtml(html) || nombreUrl(actual)), final: actual, saltos };
  }

  const ref = ultimoLugar || actual;
  intentos.push(ultimoLugar ? "direccion obtenida de la URL" : "sin datos");
  return { lat: null, lon: null, nombre: limpiar(nombreUrl(ref)), final: ref, saltos };
}

/** Separa "Nombre del sitio, calle, numero, distrito, CP ciudad". */
function partir(completo) {
  if (!completo) return { nombre: null, direccion: null };
  const trozos = completo.split(",").map(t => t.trim()).filter(Boolean);
  if (trozos.length < 2) return { nombre: completo, direccion: null };
  // Si el primer trozo ya parece una via, todo el texto es direccion.
  if (/^(c\.|calle|av|avda|avenida|pl|plaza|ctra|carretera|camino|paseo|ps|ronda|via)\b/i.test(trozos[0]))
    return { nombre: completo, direccion: completo };
  return { nombre: completo, direccion: trozos.slice(1).join(", ") };
}

/** Variantes de consulta, de la mas precisa a la mas tolerante. */
function candidatas({ nombre, direccion }) {
  const d = desabreviar(direccion);
  const t = d.split(",").map(x => x.trim()).filter(Boolean);
  const salida = [d];
  // Calle + numero + codigo postal y ciudad, saltando el distrito.
  if (t.length > 2) salida.push([t[0], t[1], t[t.length - 1]].join(", "));
  if (t.length > 1) salida.push([t[0], t[t.length - 1]].join(", "));
  if (nombre) salida.push(desabreviar(nombre.split(",")[0]) + ", " + t[t.length - 1]);
  return [...new Set(salida)].filter(s => s && s.length > 5).slice(0, 4);
}

const ABREVIATURAS = [
  [/\bC\.\s/gi, "Calle "], [/\bAv\.?\s/gi, "Avenida "], [/\bAvda\.?\s/gi, "Avenida "],
  [/\bPl\.\s/gi, "Plaza "], [/\bCtra\.\s/gi, "Carretera "], [/\bPº?\s/g, "Paseo "],
  [/\bPza\.?\s/gi, "Plaza "], [/\bGta\.?\s/gi, "Glorieta "]
];
const desabreviar = s => ABREVIATURAS.reduce((a, [re, x]) => a.replace(re, x), String(s || "")).replace(/\s+/g, " ").trim();

async function geocodificar(consulta, intentos) {
  const texto = String(consulta).slice(0, 250);
  const r = await fetch(
    "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=es&q=" + encodeURIComponent(texto),
    { headers: { "User-Agent": "MapsWaze/1.0 (resolutor personal)", "Accept": "application/json" } }
  );
  if (!r.ok) { intentos.push("nominatim HTTP " + r.status); return null; }
  const d = await r.json();
  if (!Array.isArray(d) || !d.length) { intentos.push("sin resultado: " + texto); return null; }
  const lat = parseFloat(d[0].lat), lon = parseFloat(d[0].lon);
  if (!valido(lat, lon)) { intentos.push("coordenadas invalidas"); return null; }
  intentos.push("geocodificado: " + texto);
  return { lat, lon };
}

const limpiar = n => (n && n.trim().length > 2 && !NOMBRE_INUTIL.test(n.trim())) ? n.trim() : null;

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
  let m = /staticmap\?[^"']*?center=(-?\d{1,3}\.\d+)(?:,|%2C|%2c)(-?\d{1,3}\.\d+)/i.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  m = /!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  m = /\/@(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  m = /APP_INITIALIZATION_STATE=\[\[\[[\d.]+,(-?\d{1,3}\.\d{4,}),(-?\d{1,3}\.\d{4,})\]/.exec(h);
  if (m && valido(+m[2], +m[1])) return { lat: +m[2], lon: +m[1] };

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
  return /^-?\d+\.\d+/.test(n) ? null : n;
}

function nombreHtml(h) {
  const m = /<meta[^>]+itemprop=["']name["'][^>]+content=["']([^"']+)["']/i.exec(h) ||
            /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(h) ||
            /<title>([^<]+)<\/title>/i.exec(h);
  if (!m) return null;
  const n = m[1].replace(/\s*[-\u2013]\s*Google Maps\s*$/i, "").trim();
  return /^https?:/i.test(n) ? null : n;
}

function descodificar(s) { try { return decodeURIComponent(s); } catch { return s; } }
