// El almacén de Frame, con la forma de `localStorage`.
//
// Rust pone esto y los datos al principio de la página, antes que ningún otro código: desde la primera línea, todo lo que
// la app lee o escribe en `localStorage` pasa por aquí. Leer es de memoria. Escribir se junta (lo que cambia en un mismo
// instante es un solo lote por persona: entra entero o no entra) y va al disco en el acto; lo que no se pudo guardar se
// dice y se vuelve a intentar.
(function () {
  'use strict';
  var nodo = document.getElementById('frame-almacen');
  if (!nodo) return;
  var D = JSON.parse(nodo.textContent);
  nodo.remove();
  // Si el motor leyó la página en otra codificación, aunque sea solo un trozo, aquí cada tilde es otra cosa, y usarla sería
  // guardarla y subirla así. Se pide otra vez; y si no hay manera, Frame no se abre (main.tsx): los datos siguen bien en el disco.
  if (nodo.getAttribute('data-tilde') !== '\u00f1' || D.tilde !== '\u00f1') {
    var veces = Number(sessionStorage.getItem('leida-mal'));
    sessionStorage.setItem('leida-mal', veces + 1);
    if (veces < 9) location.reload();
    return;
  }
  var real = window.localStorage;
  var vivo = new Map();
  /** Lo que el disco ya tiene, y su huella si ya se calculó: de aquí salen los parches. */
  var escrito = new Map();
  var huellas = new Map();
  /** El último lote que esta página conoce de cada nombre (o `D.n`, el de cuando se abrió). */
  var visto = new Map();
  var sucias = new Set();
  /** Lo que ya no se sabe cómo está en el disco (lo cambió otra ventana, o no se supo si llegó): se manda entero. */
  var enteras = new Set();
  var fallo = '';
  var pendiente = 0;
  var ultima = -Infinity;
  var orden = null;
  var VIEJA = 'deviceDataScoped';
  var vuelta = false;

  /** De quién es cada nombre: los de una persona llevan su id (el de su cuenta, o las doce cifras de un invitado). */
  var PERSONA = /[_:]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{12})(?=$|[_:])/i;
  var LLAVE = /^aether-auth/;
  function cajaDe(clave) {
    var m = PERSONA.exec(clave);
    return m ? m[1].toLowerCase() : LLAVE.test(clave) ? 'llaves' : 'equipo';
  }

  /** La huella de un texto (FNV-1a sobre sus unidades UTF-16): la misma que calcula Rust. */
  function huella(texto) {
    var h = 0x811c9dc5;
    for (var i = 0; i < texto.length; i++) h = Math.imul(h ^ texto.charCodeAt(i), 0x01000193);
    return h >>> 0;
  }
  function huellaDe(k) {
    if (!huellas.has(k)) huellas.set(k, huella(escrito.get(k)));
    return huellas.get(k);
  }
  /** Esto es lo que el disco tiene ahora. */
  function quedo(k, texto, n, suHuella) {
    visto.set(k, n);
    if (texto === undefined) escrito.delete(k);
    else escrito.set(k, texto);
    if (suHuella === undefined) huellas.delete(k);
    else huellas.set(k, suHuella);
  }

  /** Lo que contesta el programa: si salió bien, un número. Si no contestó, nada: no se sabe si se hizo. */
  function pedir(que, cuerpo) {
    try {
      if (window.FrameAlmacen) return window.FrameAlmacen.pedir(D.llave, que, cuerpo);
      var x = new XMLHttpRequest();
      x.open('POST', '/__almacen/' + que, false);
      x.setRequestHeader('x-frame-llave', D.llave);
      x.send(cuerpo);
      return x.status === 200 ? x.responseText : '';
    } catch (e) {
      return '';
    }
  }

  // --- Lo que pesa: un archivo cada cosa, en la carpeta de su persona ---

  /** { persona: { clase: { nombre: [bytes, cuándo] } } }, como está en el disco. */
  var archivos = D.archivos || {};
  function idDe(nombre) { return nombre.split(/[@./]/)[0]; }
  /** Lo que hay de una persona, otra vez del disco. */
  function releer(persona) {
    try {
      archivos[persona] = JSON.parse(pedir('lista', persona));
    } catch (e) {
      // sigue valiendo lo que se sabía
    }
  }
  /** Lo que cambió, venga de esta ventana, de otra o del programa. `cabeza`: la de la orden que lo hizo. */
  function oye(que, cabeza) {
    var l = cabeza.split('\n');
    if (que === 'pasar-archivos' || que === 'adoptar-canciones') {
      releer(l[0]);
      if (que === 'pasar-archivos') releer(l[1]);
      return window.dispatchEvent(new CustomEvent('frame:archivo', { detail: null }));
    }
    var p = l[0].split('/');
    var clase = ((archivos[p[0]] = archivos[p[0]] || {})[p[1]] = archivos[p[0]][p[1]] || {});
    var nombre = p.slice(2).join('/');
    Object.keys(clase).forEach(function (n) { if (idDe(n) === idDe(nombre)) delete clase[n]; });
    if (que !== 'quitar-archivo') {
      var n = l[1].split(' ');
      clase[nombre] = [Number(n[1]), Number(n[2])];
    }
    window.dispatchEvent(new CustomEvent('frame:archivo', { detail: { persona: p[0], clase: p[1], id: idDe(nombre) } }));
  }

  /** Un cambio, lo más corto posible: de una lista larga suele cambiar un trozo. (La sesión, entera: su caja no lleva diario.) */
  function cambio(clave, caja) {
    var b = vivo.get(clave);
    var a = escrito.get(clave);
    if (b === undefined) return [clave, null];
    if (a === undefined || b.length < 512 || enteras.has(clave) || caja === 'llaves') return [clave, b];
    var n = Math.min(a.length, b.length);
    var PASO = 4096;
    var i = 0;
    while (i + PASO <= n && a.slice(i, i + PASO) === b.slice(i, i + PASO)) i += PASO;
    while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    var m = n - i;
    var j = 0;
    while (j + PASO <= m && a.slice(a.length - j - PASO, a.length - j) === b.slice(b.length - j - PASO, b.length - j)) j += PASO;
    while (j < m && a.charCodeAt(a.length - 1 - j) === b.charCodeAt(b.length - 1 - j)) j++;
    // Ningún corte parte en dos un emoji.
    if (i && (b.charCodeAt(i - 1) & 0xfc00) === 0xd800) i--;
    if (j && (b.charCodeAt(b.length - j) & 0xfc00) === 0xdc00) j--;
    if (b.length - i - j > b.length * 0.7) return [clave, b];
    return [clave, i, j, b.slice(i, b.length - j), huella(b), huellaDe(clave)];
  }

  /** Lo de una caja. Devuelve '' si está en el disco, o por qué no: entonces no entró nada. */
  function guardarCaja(caja, claves) {
    for (;;) {
      var mas = 0;
      var cambios = claves.map(function (k) {
        mas += (vivo.get(k) || '').length - (escrito.get(k) || '').length;
        return cambio(k, caja);
      });
      var lote = {};
      lote[caja] = cambios;
      // Lo que solo quita entra aunque el disco esté lleno: es la manera de hacer sitio.
      var r = pedir(mas < 0 ? 'aligerar' : 'guardar', JSON.stringify(lote));
      if (r !== 'viejo' || claves.every(function (k) { return enteras.has(k); })) break;
      claves.forEach(function (k) { enteras.add(k); });
    }
    var n = Number(r);
    if (!n) {
      if (!r) claves.forEach(function (k) { enteras.add(k); });
      return r || 'disco';
    }
    claves.forEach(function (k, i) {
      sucias.delete(k);
      enteras.delete(k);
      quedo(k, vivo.get(k), n, cambios[i][4]);
    });
    return '';
  }

  /** Las de `claves` que cambiaron, por cajas. */
  function porCajas(claves) {
    var cajas = {};
    claves.forEach(function (k) {
      if (!sucias.has(k)) return;
      if (vivo.get(k) === escrito.get(k) && !enteras.has(k)) return sucias.delete(k);
      var caja = cajaDe(k);
      (cajas[caja] = cajas[caja] || []).push(k);
    });
    return cajas;
  }

  /** Escribe lo que haya cambiado, menos `salvo`. Cada caja, por su cuenta: que no quepa la sesión no puede dejar sin
   *  guardar una tarea. */
  function guardar(salvo) {
    clearTimeout(pendiente);
    pendiente = 0;
    ultima = performance.now();
    var cajas = porCajas(salvo ? Array.from(sucias).filter(function (k) { return salvo.indexOf(k) < 0; }) : sucias);
    fallo = '';
    Object.keys(cajas).forEach(function (caja) {
      var claves = cajas[caja];
      var r = guardarCaja(caja, claves);
      if (r === 'espacio' && claves.length > 1) {
        // Juntas no caben. Una a una, la que menos crece primero: que una grande no deje sin guardar a las demás.
        r = '';
        var crece = function (k) { return (vivo.get(k) || '').length - (escrito.get(k) || '').length; };
        claves.sort(function (a, b) { return crece(a) - crece(b); }).forEach(function (k) { r = guardarCaja(caja, [k]) || r; });
      }
      fallo = r || fallo;
    });
    if (!fallo) return;
    pendiente = setTimeout(function () { guardar(); }, 5000);
    window.dispatchEvent(new CustomEvent('frame:sin-guardar', { detail: fallo }));
  }

  // Lo de un mismo instante, junto y al acabar la vuelta: con un temporizador, una ventana minimizada tardaría hasta un
  // minuto. Quien escribe sin parar (importar mil canciones) va cada 50 ms.
  function tocar(clave) {
    sucias.add(clave);
    orden = null;
    window.dispatchEvent(new CustomEvent('frame:cambio', { detail: clave }));
    if (pendiente && !fallo) return;
    clearTimeout(pendiente);
    pendiente = 0;
    if (document.hidden || performance.now() - ultima > 50) {
      pendiente = -1;
      queueMicrotask(function () { if (pendiente === -1) guardar(); });
    } else pendiente = setTimeout(function () { guardar(); }, 50);
  }

  /** Sin medios emojis. (Los motores de antes de 2023 no saben hacerlo solos.) */
  function entero(v) {
    return v.toWellFormed ? (v.isWellFormed() ? v : v.toWellFormed()) : v.replace(/\p{Surrogate}/gu, '\ufffd');
  }

  var forma = {
    getItem: function (k) {
      var v = vivo.get(String(k));
      return v === undefined ? null : v;
    },
    setItem: function (k, v) {
      k = String(k);
      v = String(v);
      // Medio emoji suelto no se puede escribir en ningún archivo de texto.
      v = entero(v);
      if (vivo.get(k) === v) return;
      vivo.set(k, v);
      tocar(k);
    },
    removeItem: function (k) {
      k = String(k);
      if (!vivo.delete(k)) return;
      if (D.viejo) real.removeItem(k); // lo borrado, borrado: tampoco en lo que se guarda de antes de mudarse
      tocar(k);
    },
    clear: function () { api.vaciar(); },
    key: function (i) {
      orden = orden || Array.from(vivo.keys());
      return i < orden.length ? orden[i] : null;
    },
  };
  Object.defineProperty(forma, 'length', { configurable: true, get: function () { return vivo.size; } });

  // `Object.keys(localStorage)` y `localStorage.x`, como el de verdad.
  var sustituto = new Proxy(forma, {
    get: function (f, k) { return k in f ? f[k] : typeof k === 'string' && vivo.has(k) ? vivo.get(k) : undefined; },
    set: function (f, k, v) { f.setItem(k, v); return true; },
    deleteProperty: function (f, k) { f.removeItem(k); return true; },
    has: function (f, k) { return k in f || vivo.has(k); },
    ownKeys: function () { return Array.from(vivo.keys()); },
    getOwnPropertyDescriptor: function (f, k) {
      return vivo.has(k) ? { value: vivo.get(k), writable: true, enumerable: true, configurable: true } : undefined;
    },
  });

  function legible(texto) {
    try {
      return texto !== null && JSON.parse(texto) !== null;
    } catch (e) {
      return false;
    }
  }

  if (D.mudar) {
    // La primera vez: lo que había en el motor web pasa entero, y solo si quedó comprobado en el disco se usa lo nuevo.
    var cajas = { equipo: {} };
    for (var i = 0; i < real.length; i++) {
      var k = real.key(i);
      var v = real.getItem(k);
      // Cada lista llevaba al lado su última versión buena: si la lista está rota, vale esa. Ya no hace falta más.
      if (/__bak$/.test(k) && real.getItem(k.slice(0, -5)) !== null) continue;
      var copia = legible(v) ? null : real.getItem(k + '__bak');
      if (legible(copia)) v = copia;
      v = entero(v);
      (cajas[cajaDe(k)] = cajas[cajaDe(k)] || {})[k] = v;
      vivo.set(k, v);
    }
    if (pedir('mudar', JSON.stringify(cajas)) !== '0') return; // Sigue con el de siempre, y se intenta al abrir otra vez.
    D.viejo = true;
    // Lo de antes se conserva un mes por si acaso, sin sus copias. Y sin una marca que las versiones de antes ponen siempre
    // al abrirse: si vuelve a estar, alguien trabajó con una de ellas después de mudarse (lib/old-version.ts).
    Object.keys(real).forEach(function (k) { if (/__bak$/.test(k)) real.removeItem(k); });
    real.removeItem(VIEJA);
  } else {
    Object.keys(D.mapa).forEach(function (k) { vivo.set(k, D.mapa[k]); });
    vuelta = real.getItem(VIEJA) !== null;
    if (!D.viejo && !vuelta && real.length) real.clear();
  }
  // La sesión, en un solo sitio.
  if (!vuelta) Object.keys(real).forEach(function (k) { if (LLAVE.test(k)) real.removeItem(k); });
  vivo.forEach(function (v, k) { escrito.set(k, v); });
  D.mapa = null;

  Object.defineProperty(window, 'localStorage', { configurable: true, enumerable: true, get: function () { return sustituto; } });
  addEventListener('pagehide', function () { guardar(); });
  addEventListener('beforeunload', function () { guardar(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') guardar();
  });

  /** Otra ventana de Frame guardó el lote `n`: aquí también cambia, y se avisa como hace el motor web. */
  function llega(n, lote) {
    Object.keys(lote).forEach(function (caja) {
      lote[caja].forEach(function (c) {
        var k = c[0];
        if (n <= (visto.get(k) || D.n)) return;
        var antes = escrito.get(k);
        // Un parche para un texto que aquí no se tiene no se puede leer: lo siguiente de esta página irá entero.
        if (c.length > 2 && (antes === undefined || huellaDe(k) !== c[5])) return enteras.add(k);
        var ahora = c.length === 2 ? c[1] : antes.slice(0, c[1]) + c[3] + antes.slice(antes.length - c[2]);
        quedo(k, ahora === null ? undefined : ahora, n, c[4]);
        if (sucias.has(k)) return; // Lo de aquí es más nuevo: lo pisará al guardarse.
        if (ahora === null) vivo.delete(k);
        else vivo.set(k, ahora);
        orden = null;
        window.dispatchEvent(new StorageEvent('storage', { key: k, oldValue: antes === undefined ? null : antes, newValue: ahora }));
      });
    });
  }

  var api = (window.__almacen = {
    /** Guarda ya. `true` solo si estas claves (o todas) están en el disco. Van primero y juntas: lo que otra cosa tenga a
     *  medias (la sincronización, con sus cuentas) no puede dejarlas fuera. */
    confirmar: function (claves) {
      var r = '';
      if (claves) {
        var cajas = porCajas(claves);
        Object.keys(cajas).forEach(function (caja) { r = guardarCaja(caja, cajas[caja]) || r; });
      }
      // Las que iban juntas y no cupieron no se prueban por separado: media tarea culminada es una tarea perdida.
      guardar(r ? claves : null);
      if (r) {
        fallo = r;
        if (!pendiente) pendiente = setTimeout(function () { guardar(); }, 5000); // si quien las pidió no las deshace
      }
      return claves ? claves.every(function (k) { return !sucias.has(k); }) : !sucias.size;
    },
    /** '' o por qué lo último no se guardó: 'espacio' o 'disco'. */
    fallo: function () { return fallo; },
    /** Lo que hubo que rehacer al abrir. */
    avisos: D.avisos || [],
    /** De quién no se dejaron leer los datos (otro programa los tiene). Sin ellos no se empieza; `releer`: ¿ya se dejan? */
    sinLeer: D.sinLeer || [],
    releer: function () { return pedir('releer', '') === '1'; },
    /** La carpeta de una persona, entera, con sus copias. Después de quitar sus nombres. '' si no queda nada, o por qué. */
    olvidar: function (persona) {
      guardar();
      Object.keys(real).forEach(function (k) { if (k.indexOf(persona) >= 0) real.removeItem(k); });
      var r = pedir('olvidar', persona);
      delete archivos[persona];
      window.dispatchEvent(new CustomEvent('frame:archivo', { detail: null }));
      return r === '0' ? '' : r || 'disco';
    },
    /** Todo, de todos. '' si no queda nada, o por qué. */
    vaciar: function () {
      [vivo, escrito, huellas, sucias, enteras].forEach(function (x) { x.clear(); });
      orden = null;
      real.clear();
      var r = pedir('vaciar', '');
      archivos = api.archivos = {};
      window.dispatchEvent(new CustomEvent('frame:archivo', { detail: null }));
      return r === '0' ? '' : r || 'disco';
    },
    /** Cuándo se estrenó este almacén (ms), si se sabe. */
    desde: D.desde,
    /** Lo que guardaba el motor web, el mes que se conserva. */
    viejo: D.viejo ? real : null,
    /** Y si después de mudarse se trabajó con una versión anterior. `yaEsta`, al recogerlo. */
    deAntes: vuelta ? real : null,
    yaEsta: function () {
      api.deAntes = null;
      real.removeItem(VIEJA);
    },
    llega: llega,
    archivos: archivos,
    raiz: D.raiz || '',
    /** Lo largo que puede ser el nombre de un documento. */
    nombre: D.nombre || 150,
    /** Los bytes que quedan libres en el disco. */
    libre: function () { return Number(pedir('libre', '') || Infinity); },
    ver: function (camino) { return '/__almacen/ver/' + D.llave + '/' + camino; },
    /** Un cambio en los archivos. '' si se hizo, o por qué no. */
    archivo: function (que, cabeza, base64) {
      var r = pedir(que, cabeza + '\n' + base64);
      // De varios a la vez, puede haber pasado una parte.
      if (r === '1' || que === 'pasar-archivos' || que === 'adoptar-canciones') oye(que, cabeza);
      return r === '0' || r === '1' ? '' : r || 'disco';
    },
    oye: oye,
  });
  /** Un trozo de un archivo grande sin parar la página mientras se escribe: lo que hace `archivo`, en una promesa. En Android
   *  no está: su motor no enseña al programa el cuerpo de las peticiones. */
  if (!window.FrameAlmacen) api.trozo = function (cabeza, bytes) {
    var c = new TextEncoder().encode(cabeza + '\n');
    var cuerpo = new Uint8Array(c.length + bytes.byteLength);
    cuerpo.set(c);
    cuerpo.set(new Uint8Array(bytes), c.length);
    return fetch('/__almacen/trozo', { method: 'POST', headers: { 'x-frame-llave': D.llave }, body: cuerpo })
      .then(function (x) { return x.ok ? x.text() : ''; })
      .catch(function () { return ''; })
      .then(function (r) {
        if (r === '1') oye('archivo', cabeza);
        return r === '0' || r === '1' ? '' : r || 'disco';
      });
  };
})();
