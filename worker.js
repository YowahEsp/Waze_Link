/**
 * Resolutor de enlaces cortos de Google Maps.
 * Despliegue: Cloudflare Workers. Uso: GET /?u=<enlace codificado>
 * Respuesta: { lat, lon, nombre, final }
 */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

// Google responde distinto segun quien pregunte. Se prueban varias identidades:
// el escritorio suele obtener una redireccion limpia, el movil a veces recibe
// la pagina de error de los enlaces dinamicos.
const NAVEGADORES = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
];

const PAGINA_ERROR = /dynamic link not found|link not found|page not found|no se ha encontrado/i;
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
      // Solo se guarda en cache lo que salio bien: un fallo puntual no debe quedarse pegado.
      "Cache-Control": cachear ? "public, max-age=86400" : "no-store"
    }
  });
}

/** Prueba combinaciones de navegador y enlace hasta dar con las coordenadas. */
async function resolver(url) {
  const variantes = [url];
  const sinConsulta = url.split("?")[0];
  if (sinConsulta !== url) variantes.push(sinConsulta);

  let mejor = null;
  const intentos = [];

  for (const navegador of NAVEGADORES) {
    for (const variante of variantes) {
      let r;
      try { r = await seguir(variante, navegador); }
      catch (e) { intentos.push("fallo: " + e.message); continue; }

      intentos.push(r.nota || (r.lat !== null ? "ok" : "sin coordenadas"));
      if (r.lat !== null) return { ...r, intentos };
      if (!mejor || (r.nombre && !mejor.nombre)) mejor = r;
    }
  }
  return { ...(mejor || { lat: null, lon: null, nombre: null, final: url }), intentos };
}

async function seguir(url, navegador) {
  let actual = url;
  const saltos = [actual];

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
      actual = new URL(salto, actual).toString();
      if (!admitido(new URL(actual).hostname)) break;
      saltos.push(actual);
      const c = deUrl(actual);
      if (c) return { ...c, nombre: limpiar(nombreUrl(actual)), final: actual, saltos };
      continue;
    }

    const html = await res.text();

    // Pagina de error de los enlaces dinamicos: no sirve, que se pruebe otra identidad.
    if (PAGINA_ERROR.test(html.slice(0, 4000)) && !deHtml(html)) {
      return { lat: null, lon: null, nombre: null, final: actual, saltos, nota: "pagina de error" };
    }

    // Algunas paginas redirigen por meta refresh en vez de por cabecera.
    const meta = /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"']+)["']/i.exec(html);
    if (meta && i < 7) {
      const siguiente = new URL(meta[1].replace(/&amp;/g, "&"), actual).toString();
      if (admitido(new URL(siguiente).hostname)) { actual = siguiente; saltos.push(actual); continue; }
    }

    const c = deUrl(actual) || deHtml(html);
    return {
      lat: c ? c.lat : null,
      lon: c ? c.lon : null,
      nombre: limpiar(nombreHtml(html) || nombreUrl(actual)),
      final: actual,
      saltos
    };
  }

  const c = deUrl(actual);
  return { lat: c ? c.lat : null, lon: c ? c.lon : null,
           nombre: limpiar(nombreUrl(actual)), final: actual, saltos };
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
  // 1. Miniatura estatica incrustada: el centro es el punto exacto.
  let m = /staticmap\?[^"']*?center=(-?\d{1,3}\.\d+)(?:,|%2C|%2c)(-?\d{1,3}\.\d+)/i.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  m = /!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  m = /\/@(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  m = /[?&](?:ll|center|q)=(-?\d{1,3}\.\d+)(?:,|%2C|%2c)(-?\d{1,3}\.\d+)/i.exec(h);
  if (m && valido(+m[1], +m[2])) return { lat: +m[1], lon: +m[2] };

  // 2. Estado inicial de la aplicacion: el par va en orden longitud, latitud.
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
  const m = /<meta[^>]+itemprop=["']name["'][^>]+content=["']([^"']+)["']/i.exec(h) ||
            /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(h) ||
            /<title>([^<]+)<\/title>/i.exec(h);
  if (!m) return null;
  return m[1].replace(/\s*[-\u2013]\s*Google Maps\s*$/i, "").trim();
}

function descodificar(s) { try { return decodeURIComponent(s); } catch { return s; } }
