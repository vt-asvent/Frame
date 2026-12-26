// El almacén de Frame sin Frame: el puente DE VERDAD (src-tauri/comun, puente.js) y, detrás, un disco en memoria que
// contesta como Rust. Para probar los módulos de la app sobre lo mismo que tienen debajo en el programa.
//
// Hasta la 2.0.3 la sincronización se enteraba de los cambios por un truco sobre el almacén del motor web; con el almacén
// propio dejó de enterarse, y ningún banco lo vio porque todos simulaban el de antes.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export const puente = new vm.Script(readFileSync(new URL('../src-tauri/comun/src/almacen/puente.js', import.meta.url), 'utf8'), { filename: 'puente.js' });

const huella = (texto) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i++) h = Math.imul(h ^ texto.charCodeAt(i), 0x01000193);
  return h >>> 0;
};
const idDe = (nombre) => nombre.split(/[@./]/)[0];
const partir = (camino) => { const [persona, clase, ...nombre] = camino.split('/'); return { persona, clase, nombre: nombre.join('/') }; };
const deQuien = (clave) => /[_:]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{12})(?=$|[_:])/i.exec(clave)?.[1].toLowerCase();

export function crearDisco() {
  const d = {
    /** Lo escrito y los archivos («persona/clase/nombre» → { bytes, cambio }). */
    mapa: {}, archivos: new Map(), n: 0, estrenado: true, viejo: false,
    /** Bytes libres. Lo que se escribe se resta, y si no cabe contesta «espacio». */
    libre: Infinity,
    /** De quién no se dejan leer los datos. */
    sinLeer: [],
    /** (orden, cuerpo) → lo que contesta un disco averiado, o nada. */
    falla: null,
  };
  const quitar = (camino) => {
    const uno = partir(camino);
    for (const [otro, { bytes }] of d.archivos) {
      const o = partir(otro);
      if (o.persona !== uno.persona || o.clase !== uno.clase || idDe(o.nombre) !== idDe(uno.nombre)) continue;
      d.archivos.delete(otro);
      d.libre += bytes.length;
    }
  };
  const lista = (persona) => {
    const todo = {};
    for (const [camino, { bytes, cambio }] of d.archivos) {
      const o = partir(camino);
      if (o.persona === persona) (todo[o.clase] ??= {})[o.nombre] = [bytes.length, cambio];
    }
    return todo;
  };
  const olvidar = (persona) => {
    for (const camino of [...d.archivos.keys()]) if (partir(camino).persona === persona) d.archivos.delete(camino);
    for (const clave of Object.keys(d.mapa)) if (deQuien(clave) === persona) delete d.mapa[clave];
  };
  const ordenes = {
    guardar(cuerpo) {
      const [[, cambios], otra] = Object.entries(JSON.parse(cuerpo));
      if (otra) return 'lote';
      const nuevos = [];
      for (const [clave, a, fin, medio, nueva, vieja] of cambios) {
        if (medio === undefined) {
          nuevos.push([clave, a]);
          continue;
        }
        const antes = d.mapa[clave];
        if (antes === undefined || huella(antes) !== vieja) return 'viejo';
        const texto = antes.slice(0, a) + medio + antes.slice(antes.length - fin);
        if (huella(texto) !== nueva) throw new Error(`el puente mandó un parche que no cuadra: ${clave}`);
        nuevos.push([clave, texto]);
      }
      if (cuerpo.length > d.libre) return 'espacio';
      d.libre -= cuerpo.length;
      for (const [clave, texto] of nuevos) if (texto === null) delete d.mapa[clave]; else d.mapa[clave] = texto;
      return String(++d.n);
    },
    mudar(cuerpo) {
      for (const caja of Object.values(JSON.parse(cuerpo))) Object.assign(d.mapa, caja);
      d.estrenado = d.viejo = true;
      return '0';
    },
    archivo(cuerpo) {
      const [camino, medidas, base64 = ''] = cuerpo.split('\n');
      const [desde, total, cambio] = medidas.split(' ');
      const { persona, clase, nombre } = partir(camino);
      if (!/^(\d{12}|[0-9a-f-]{36})$/i.test(persona) || !/^[a-z]{1,16}$/.test(clase) || !nombre || (clase === 'adjunto' && /^[^/]+\.enlace$/.test(nombre))) return 'lote';
      const antes = desde === '0' ? Buffer.alloc(0) : d.archivos.get(`${camino}.parte`)?.bytes;
      if (antes?.length !== Number(desde)) return 'viejo';
      const trozo = Buffer.from(base64, 'base64');
      const entero = total !== '-' && antes.length + trozo.length === Number(total);
      if (trozo.length > d.libre) {
        if (clase !== 'grabacion') { d.archivos.delete(`${camino}.parte`); d.libre += antes.length; }
        return 'espacio';
      }
      d.libre -= trozo.length;
      d.archivos.delete(`${camino}.parte`);
      if (entero) quitar(camino);
      d.archivos.set(entero ? camino : `${camino}.parte`, { bytes: Buffer.concat([antes, trozo]), cambio: entero ? Number(cambio) : Date.now() });
      return entero ? '1' : '0';
    },
    'quitar-archivo': (cuerpo) => (quitar(cuerpo.trim()), '1'),
    'pasar-archivos'(cuerpo) {
      const [de, a] = cuerpo.split('\n');
      const hay = new Set(Object.entries(lista(a)).flatMap(([clase, nombres]) => Object.keys(nombres).map((n) => `${clase}/${idDe(n)}`)));
      for (const [camino, uno] of [...d.archivos]) {
        const o = partir(camino);
        if (o.persona !== de || hay.has(`${o.clase}/${idDe(o.nombre)}`)) continue;
        d.archivos.delete(camino);
        d.archivos.set(`${a}/${o.clase}/${o.nombre}`, uno);
      }
      return '1';
    },
    releer: () => (d.sinLeer.length ? '0' : '1'),
    lista: (persona) => JSON.stringify(lista(persona)),
    libre: () => (d.libre === Infinity ? '' : String(d.libre)),
    olvidar: (persona) => (olvidar(persona), '0'),
    vaciar: () => { d.mapa = {}; d.archivos.clear(); return '0'; },
  };
  ordenes.aligerar = ordenes.guardar;

  d.pedir = (_llave, orden, cuerpo) => d.falla?.(orden, cuerpo) ?? ordenes[orden]?.(cuerpo) ?? 'lote';
  /** Lo que Rust pone en la página al abrirla. */
  d.datos = (llave = 'x') => JSON.stringify({
    tilde: 'ñ', llave, mudar: !d.estrenado, viejo: d.viejo, n: d.n, mapa: d.mapa, avisos: [], sinLeer: d.sinLeer, nombre: 74,
    archivos: Object.fromEntries([...new Set([...d.archivos.keys()].map((c) => partir(c).persona))].map((p) => [p, lista(p)])),
  });
  d.fetch = async (direccion) => {
    const { pathname, searchParams } = new URL(direccion, 'http://frame');
    const uno = d.archivos.get(pathname.split('/').slice(4).join('/'));
    if (!uno) return new Response('', { status: 404 });
    if (uno.bytes.length === 0) return new Response('', { status: 416 });
    return new Response(uno.bytes.subarray(Number(searchParams.get('de') ?? 0), Number(searchParams.get('hasta') ?? uno.bytes.length) + 1), {
      status: 206, headers: { 'x-total': String(uno.bytes.length), 'x-cambio': String(uno.cambio), 'x-nombre': pathname.split('/').at(-1) },
    });
  };
  d.de = (persona) => [...d.archivos.keys()].filter((c) => c.startsWith(`${persona}/`)).map((c) => c.slice(persona.length + 1)).sort();
  return d;
}

/** Pone el almacén en la página de `contexto`, que ya tiene documento y el almacén del motor web. */
export function entrar(contexto, disco) {
  const nodo = { textContent: disco.datos(), getAttribute: () => 'ñ', remove: () => undefined };
  contexto.document.getElementById = (id) => (id === 'frame-almacen' ? nodo : null);
  puente.runInContext(contexto);
}
