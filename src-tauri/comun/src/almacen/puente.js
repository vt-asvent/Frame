// El almacén de Frame, con la forma de `localStorage`.
//
// Rust pone esto y los datos al principio de la página, antes que ningún otro código: desde la primera línea, todo lo que
// la app lee o escribe en `localStorage` pasa por aquí. Leer es de memoria. Escribir se junta (lo que cambia en un mismo
// instante es un solo lote: entra entero o no entra) y va al disco en el acto; lo que no se pudo guardar se dice y se
// vuelve a intentar.
(function () {
  'use strict';
  var nodo = document.getElementById('frame-almacen');
  if (!nodo) return;
  var D = JSON.parse(nodo.textContent);
  nodo.remove();
  var real = window.localStorage;
  var vivo = new Map();
  /** Lo que el disco ya tiene: de aquí salen los parches. */
  var escrito = new Map();
  /** El último lote que esta página conoce de cada nombre (o `D.n`, el de cuando se abrió). */
  var visto = new Map();
  var sucias = new Set();
  /** Lo que otra ventana cambió sin que aquí se supiera todavía: se manda entero. */
  var enteras = new Set();
  var fallo = '';
  var pendiente = 0;
  var ultima = -Infinity;
  var orden = null;

  /** De quién es cada nombre: los de una persona llevan su id (el de su cuenta, o las doce cifras de un invitado). */
  var PERSONA = /[_:]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{12})(?=$|[_:])/i;
  var LLAVE = /^aether-auth/;
  function cajaDe(clave) {
    var m = PERSONA.exec(clave);
    return m ? m[1].toLowerCase() : LLAVE.test(clave) ? 'llaves' : 'equipo';
  }

  /** Al guardar, el número del lote. Si no, por qué no se pudo. */
  function pedir(que, cuerpo) {
    try {
      if (window.FrameAlmacen) return window.FrameAlmacen.pedir(D.llave, que, cuerpo);
      var x = new XMLHttpRequest();
      x.open('POST', '/__almacen/' + que, false);
      x.setRequestHeader('x-frame-llave', D.llave);
      x.send(cuerpo);
      return x.status === 200 ? x.responseText : 'disco';
    } catch (e) {
      return 'disco';
    }
  }

  // --- Lo que pesa: un archivo cada cosa, en la carpeta de su persona ---

  /** { persona: { clase: { nombre: [bytes, cuándo] } } }, como está en el disco. */
  var archivos = D.archivos || {};
  function idDe(nombre) { return nombre.split(/[@./]/)[0]; }
  /** Lo que cambió, venga de esta ventana, de otra o del programa. `cabeza`: la de la orden que lo hizo. */
  function oye(que, cabeza) {
    var l = cabeza.split('\n');
    if (que === 'pasar-archivos') {
      var de = archivos[l[0]] || {};
      var a = (archivos[l[1]] = archivos[l[1]] || {});
      Object.keys(de).forEach(function (clase) {
        var hay = (a[clase] = a[clase] || {});
        var ids = {};
        Object.keys(hay).forEach(function (n) { ids[idDe(n)] = 1; });
        Object.keys(de[clase]).forEach(function (n) {
          if (ids[idDe(n)]) return;
          hay[n] = de[clase][n];
          delete de[clase][n];
        });
      });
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

  /** Un cambio, lo más corto posible: de una lista larga suele cambiar un trozo. */
  function cambio(clave) {
    var b = vivo.get(clave);
    var a = escrito.get(clave);
    if (b === undefined) return [clave, null];
    if (a === undefined || b.length < 512 || enteras.has(clave)) return [clave, b];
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
    return [clave, i, j, b.slice(i, b.length - j), b.length, visto.get(clave) || D.n];
  }

  /** Escribe lo que haya cambiado. Devuelve '' si está todo en el disco, o por qué no. */
  function guardar() {
    clearTimeout(pendiente);
    pendiente = 0;
    ultima = performance.now();
    for (;;) {
      var lote = {};
      var claves = [];
      sucias.forEach(function (k) {
        if (vivo.get(k) === escrito.get(k)) return sucias.delete(k);
        claves.push(k);
        var caja = cajaDe(k);
        (lote[caja] = lote[caja] || []).push(cambio(k));
      });
      if (!claves.length) return (fallo = '');
      var r = pedir('guardar', JSON.stringify(lote));
      if (r === 'viejo' && !claves.every(function (k) { return enteras.has(k); })) {
        claves.forEach(function (k) { enteras.add(k); });
        continue;
      }
      var n = Number(r);
      if (!n) {
        fallo = r || 'disco';
        pendiente = setTimeout(guardar, 5000);
        window.dispatchEvent(new CustomEvent('frame:sin-guardar', { detail: fallo }));
        return fallo;
      }
      claves.forEach(function (k) {
        sucias.delete(k);
        enteras.delete(k);
        visto.set(k, n);
        if (vivo.has(k)) escrito.set(k, vivo.get(k));
        else escrito.delete(k);
      });
      return (fallo = '');
    }
  }

  // Lo de un mismo instante, junto y al acabar la vuelta: con un temporizador, una ventana minimizada tardaría hasta un
  // minuto. Quien escribe sin parar (importar mil canciones) va cada 50 ms.
  function tocar(clave) {
    sucias.add(clave);
    orden = null;
    if (api.alCambiar) api.alCambiar(clave);
    if (pendiente && !fallo) return;
    clearTimeout(pendiente);
    pendiente = 0;
    if (document.hidden || performance.now() - ultima > 50) {
      pendiente = -1;
      queueMicrotask(function () { if (pendiente === -1) guardar(); });
    } else pendiente = setTimeout(guardar, 50);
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
      if (v.isWellFormed && !v.isWellFormed()) v = v.toWellFormed();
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
    clear: function () {
      vivo.clear();
      escrito.clear();
      sucias.clear();
      orden = null;
      real.clear();
      fallo = pedir('vaciar', '');
      archivos = api.archivos = {};
      window.dispatchEvent(new CustomEvent('frame:archivo', { detail: null }));
    },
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
      if (v.toWellFormed) v = v.toWellFormed();
      (cajas[cajaDe(k)] = cajas[cajaDe(k)] || {})[k] = v;
      vivo.set(k, v);
    }
    if (pedir('mudar', JSON.stringify(cajas)) !== '0') return; // Sigue con el de siempre, y se intenta al abrir otra vez.
    D.viejo = true;
  } else {
    Object.keys(D.mapa).forEach(function (k) { vivo.set(k, D.mapa[k]); });
    // Lo de antes de mudarse se conserva un mes por si acaso.
    if (!D.viejo && real.length) real.clear();
  }
  // La sesión, en un solo sitio.
  if (D.viejo) Object.keys(real).forEach(function (k) { if (LLAVE.test(k)) real.removeItem(k); });
  vivo.forEach(function (v, k) { escrito.set(k, v); });
  D.mapa = null;

  Object.defineProperty(window, 'localStorage', { configurable: true, enumerable: true, get: function () { return sustituto; } });
  addEventListener('pagehide', guardar);
  addEventListener('beforeunload', guardar);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') guardar();
  });

  /** Otra ventana de Frame guardó el lote `n`: aquí también cambia, y se avisa como hace el motor web. */
  function llega(n, lote) {
    Object.keys(lote).forEach(function (caja) {
      lote[caja].forEach(function (c) {
        var k = c[0];
        if (n <= (visto.get(k) || D.n)) return;
        visto.set(k, n);
        var antes = escrito.get(k);
        // Un parche sobre algo que aquí no se tiene no se puede leer: lo siguiente de esta página irá entero.
        if (c.length > 2 && (antes === undefined || c[1] + c[2] > antes.length)) return enteras.add(k);
        var ahora = c.length === 2 ? c[1] : antes.slice(0, c[1]) + c[3] + antes.slice(antes.length - c[2]);
        if (ahora === null) escrito.delete(k);
        else escrito.set(k, ahora);
        if (sucias.has(k)) return; // Lo de aquí es más nuevo: lo pisará al guardarse.
        if (ahora === null) vivo.delete(k);
        else vivo.set(k, ahora);
        orden = null;
        window.dispatchEvent(new StorageEvent('storage', { key: k, oldValue: antes === undefined ? null : antes, newValue: ahora }));
      });
    });
  }

  var api = (window.__almacen = {
    /** La app lo pone: se llama con cada nombre que cambia, lo escriba quien lo escriba. */
    alCambiar: null,
    /** Guarda ya. `true` solo si todo está en el disco. */
    confirmar: function () { return !guardar(); },
    /** '' o por qué lo último no se guardó: 'espacio' o 'disco'. */
    fallo: function () { return fallo; },
    /** Lo que hubo que rehacer al abrir. */
    avisos: D.avisos || [],
    /** La carpeta de una persona, entera, con sus copias. Después de quitar sus nombres. */
    olvidar: function (persona) {
      delete archivos[persona];
      window.dispatchEvent(new CustomEvent('frame:archivo', { detail: null }));
      return !guardar() && pedir('olvidar', persona) === '0';
    },
    llega: llega,
    archivos: archivos,
    raiz: D.raiz || '',
    ver: function (camino) { return '/__almacen/ver/' + D.llave + '/' + camino; },
    /** Un cambio en los archivos. '' si se hizo, o por qué no. */
    archivo: function (que, cabeza, base64) {
      var r = pedir(que, cabeza + '\n' + base64);
      if (r === '1') oye(que, cabeza);
      return r === '0' || r === '1' ? '' : r || 'disco';
    },
    oye: oye,
  });
})();
