// Un reloj que salta de un suceso al siguiente: un día entero en segundos, y lo de fuera del hilo (el cifrado) espera a que acabe.

export function relojRapido(inicio) {
  const real = { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, Date, performance, crypto: globalThis.crypto };
  let ahora = inicio, id = 0, ocupado = 0;
  const cola = [];
  const poner = (cuando, hacer, cada, suyo = ++id) => {
    let a = 0, b = cola.length;
    while (a < b) { const m = (a + b) >> 1; if (cola[m].cuando <= cuando) a = m + 1; else b = m; }
    cola.splice(a, 0, { id: suyo, cuando, hacer, cada });
    return suyo;
  };
  const quitar = (cual) => { const i = cola.findIndex((t) => t.id === cual); if (i >= 0) cola.splice(i, 1); };
  const contado = (f) => (...a) => { ocupado++; return f(...a).finally(() => ocupado--); };
  const subtle = Object.fromEntries(['digest', 'encrypt', 'decrypt', 'importKey', 'exportKey', 'generateKey'].map((n) => [n, contado(real.crypto.subtle[n].bind(real.crypto.subtle))]));
  Object.assign(globalThis, {
    setTimeout: (f, ms = 0, ...a) => poner(ahora + Math.max(0, ms || 0), () => f(...a)),
    clearTimeout: quitar,
    setInterval: (f, ms, ...a) => poner(ahora + Math.max(1, ms), () => f(...a), Math.max(1, ms)),
    clearInterval: quitar,
    performance: { now: () => ahora - inicio },
  });
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { subtle, randomUUID: () => real.crypto.randomUUID(), getRandomValues: (x) => real.crypto.getRandomValues(x) } });
  globalThis.Date = class extends real.Date { constructor(...a) { if (a.length) super(...a); else super(ahora); } static now() { return ahora; } };
  const asentar = async () => { do await new Promise((r) => real.setImmediate(r)); while (ocupado > 0); };
  /** Lo siguiente que toque, si es antes de `tope`. */
  const paso = async (tope = Infinity) => {
    if (!cola.length || cola[0].cuando > tope) return false;
    const t = cola.shift();
    ahora = Math.max(ahora, t.cuando);
    if (t.cada) poner(ahora + t.cada, t.hacer, t.cada, t.id);
    t.hacer();
    await asentar();
    return true;
  };
  return {
    ahora: () => ahora,
    hasta: async (cuando) => {
      await asentar();
      while (await paso(cuando));
      ahora = cuando;
    },
    /** Lo que dure `hacer`: el reloj corre solo mientras tanto. */
    mientras: async (hacer) => {
      let listo = false;
      const fin = hacer().finally(() => { listo = true; });
      fin.catch(() => undefined);
      await asentar();
      while (!listo) if (!(await paso())) await asentar();
      return fin;
    },
    devolver: () => {
      cola.length = 0;
      const { crypto, setImmediate: _igual, ...lo } = real;
      Object.assign(globalThis, lo);
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: crypto });
    },
  };
}
