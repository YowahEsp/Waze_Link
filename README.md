# Maps → Waze

Recoge un punto compartido desde Google Maps (chincheta, lugar, coordenadas, dirección) y abre Waze navegando hacia él. Es una PWA: se instala en el móvil y aparece dentro del menú **Compartir** de Android, igual que una aplicación nativa.

## Por qué PWA y no APK

Android permite que una app instalada desde la web se registre como destino de "Compartir" (`share_target` del manifest). Es exactamente lo que hace falta aquí, no requiere firmar nada, no requiere Play Store y se actualiza sola al recargar. Un APK no aportaría ninguna capacidad extra para este uso.

## Archivos

| Archivo | Destino |
|---|---|
| `index.html`, `manifest.webmanifest`, `sw.js`, `icon-*.png` | GitHub Pages o Codeberg Pages |
| `worker.js` | Cloudflare Workers |

## 1. Publicar la app

Sube los cinco archivos a un repositorio, por ejemplo `yowahesp.github.io/Waze_Link/`. Todas las rutas son relativas, así que funciona en cualquier subcarpeta. Hace falta HTTPS: GitHub Pages ya lo da.

## 2. Desplegar el resolutor

Los enlaces `maps.app.goo.gl/XXXX` que genera el botón Compartir de Google Maps no contienen las coordenadas: hay que abrirlos para ver adónde redirigen, y el navegador no puede hacerlo por CORS. `worker.js` lo resuelve del lado del servidor.

```
npx wrangler deploy worker.js --name maps-waze --compatibility-date 2026-01-01
```

O pégalo en el editor de un Worker nuevo desde el panel de Cloudflare. La app ya lleva incluida la dirección `https://maps-waze.esperance.workers.dev` (constante `RESOLUTOR` de `index.html`), así que no hay que configurar nada en cada móvil. Para usar otro resolutor, escribe su URL en **Ajustes → Resolutor de enlaces cortos**; si falla, se recurre al incluido.

Comprobación rápida:

```
curl "https://maps-waze.TU-CUENTA.workers.dev/?u=https%3A%2F%2Fmaps.app.goo.gl%2FXXXX"
```

Debe devolver `{"lat":...,"lon":...,"nombre":...}`. Solo acepta dominios de Google, así que no es un proxy abierto.

## 3. Instalar en el móvil

Abre la URL en Chrome Android → menú → **Instalar aplicación**. Vivaldi también sirve; Firefox y derivados **no** implementan `share_target`, así que desde ellos la app se instala pero no aparecerá al compartir.

## Uso

En Google Maps: mantén pulsado el punto → **Compartir** → elige **A Waze**. La app extrae las coordenadas y salta a Waze con la ruta iniciada. También funciona pegando cualquier cosa a mano en el recuadro.

## Qué reconoce

- Enlaces largos `/maps/place/…/@lat,lon,17z/data=…!3d…!4d…` (usa el punto exacto del lugar, no el centro de la pantalla)
- `/maps/search/?api=1&query=…`, `?q=`, `&daddr=`, `&ll=`, `&center=`
- Enlaces cortos `maps.app.goo.gl`, `goo.gl/maps`, `g.co/kgs` (con el resolutor)
- Coordenadas decimales pegadas: `40.4169, -3.7035`
- Grados sexagesimales: `40°25'00.9"N 3°42'12.7"O`
- Plus Codes y nombres de lugar: se envían a Waze como búsqueda de texto
- Direcciones escritas a mano

## Ajustes

- **Saltar a Waze sin confirmar**: al llegar un punto compartido va directo a la navegación. Desactívalo si prefieres revisar las coordenadas antes.
- **Iniciar la ruta al llegar**: con la casilla quitada, Waze solo muestra el punto en el mapa sin arrancar la guía.

## Si Waze no se abre

La app usa `https://waze.com/ul?ll=…`, que Android redirige a la aplicación mediante App Links. Si abriera el navegador en lugar de la app, revisa en Ajustes de Android → Aplicaciones → Waze → **Abrir por defecto** que los enlaces de `waze.com` estén asociados.
