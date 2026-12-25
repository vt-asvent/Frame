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
  var sucias = new Set();
  var fallo = '';
  var pendiente = 0;
  var orden = null;

  /** De quién es una clave: las de una persona llevan su id detrás de «_» o de «:». Lo demás es del equipo. */
  var PERSONA = /[_:]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-f-])/i;
  function cajaDe(clave) {
    var m = PERSONA.exec(clave);
    return m ? m[1].toLowerCase() : 'equipo';
  }

  function pedir(que, cuerpo) {
    try {
      if (window.FrameAlmacen) return window.FrameAlmacen.pedir(D.llave, que, cuerpo);
      var x = new XMLHttpRequest();
      x.open('POST', '/__almacen/' + que, false);
      x.setRequestHeader('x-frame-llave', D.llave);
      x.send(cuerpo);
      return x.status === 200 ? '' : x.responseText || 'disco';
    } catch (e) {
      return 'disco';
    }
  }

  /** Un cambio, lo más corto posible: de una lista larga suele cambiar un trozo. */
  function cambio(clave) {
    var b = vivo.get(clave);
    var a = escrito.get(clave);
    if (b === undefined) return [clave, null];
    if (a === undefined || b.length < 512 || !D.principal) return [clave, b];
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
    return b.length - i - j > b.length * 0.7 ? [clave, b] : [clave, i, j, b.slice(i, b.length - j), b.length];
  }

  /** Escribe lo que haya cambiado. Devuelve '' si está todo en el disco, o por qué no. */
  function guardar() {
    clearTimeout(pendiente);
    pendiente = 0;
    var lote = {};
    var claves = [];
    sucias.forEach(function (k) {
      if (vivo.get(k) === escrito.get(k)) return sucias.delete(k);
      claves.push(k);
      var caja = cajaDe(k);
      (lote[caja] = lote[caja] || []).push(cambio(k));
    });
    if (!claves.length) return (fallo = '');
    fallo = pedir('guardar', JSON.stringify(lote));
    if (fallo) {
      pendiente = setTimeout(guardar, 5000);
      window.dispatchEvent(new CustomEvent('frame:sin-guardar', { detail: fallo }));
      return fallo;
    }
    claves.forEach(function (k) {
      sucias.delete(k);
      if (vivo.has(k)) escrito.set(k, vivo.get(k));
      else escrito.delete(k);
    });
    return '';
  }

  function tocar(clave) {
    sucias.add(clave);
    orden = null;
    if (!pendiente || fallo) {
      clearTimeout(pendiente);
      pendiente = setTimeout(guardar, 0);
    }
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
      if (vivo.delete(k)) tocar(k);
    },
    clear: function () {
      Array.from(vivo.keys()).forEach(forma.removeItem);
    },
    key: function (i) {
      orden = orden || Array.from(vivo.keys());
      return i < orden.length ? orden[i] : null;
    },
  };
  Object.defineProperty(forma, 'length', { get: function () { return vivo.size; } });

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

  if (D.mudar) {
    // La primera vez: lo que había en el motor web pasa entero, y solo si quedó comprobado en el disco se usa lo nuevo.
    var cajas = { equipo: {} };
    for (var i = 0; i < real.length; i++) {
      var k = real.key(i);
      var v = real.getItem(k);
      if (v.toWellFormed) v = v.toWellFormed();
      (cajas[cajaDe(k)] = cajas[cajaDe(k)] || {})[k] = v;
      vivo.set(k, v);
    }
    if (pedir('mudar', JSON.stringify(cajas))) return; // Sigue con el de siempre, y se intenta al abrir otra vez.
    try {
      real.setItem('frameAlmacen', String(Date.now()));
    } catch (e) {
      /* lleno: justo por eso se muda; lo viejo se quedará donde está */
    }
  } else {
    Object.keys(D.mapa).forEach(function (k) { vivo.set(k, D.mapa[k]); });
    // Lo viejo se conserva un mes por si acaso.
    var desde = Number(real.getItem('frameAlmacen'));
    if (desde && Date.now() - desde > 30 * 86400000) real.clear();
  }
  vivo.forEach(function (v, k) { escrito.set(k, v); });
  D.mapa = null;

  Object.defineProperty(window, 'localStorage', { configurable: true, enumerable: true, get: function () { return sustituto; } });
  addEventListener('pagehide', guardar);
  addEventListener('beforeunload', guardar);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') guardar();
  });

  /** Otra ventana de Frame guardó algo: aquí también cambia, y se avisa como hace el motor web. */
  function llega(lote) {
    Object.keys(lote).forEach(function (caja) {
      lote[caja].forEach(function (c) {
        var k = c[0];
        var antes = escrito.get(k);
        var ahora = c.length === 2 ? c[1] : antes === undefined ? null : antes.slice(0, c[1]) + c[3] + antes.slice(antes.length - c[2]);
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

  window.__almacen = {
    /** Guarda ya. `true` solo si todo está en el disco. */
    confirmar: function () { return !guardar(); },
    /** '' o por qué lo último no se guardó: 'espacio' o 'disco'. */
    fallo: function () { return fallo; },
    /** Lo que hubo que rehacer al abrir. */
    avisos: D.avisos || [],
    /** La carpeta de una persona, entera. Después de quitar sus claves. */
    olvidar: function (persona) { return !guardar() && !pedir('olvidar', persona); },
    llega: llega,
  };
})();
