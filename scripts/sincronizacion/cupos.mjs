// Un día de clases de 200 estudiantes, con el motor real y el reloj acelerado: cuánto gasta de cada cupo gratuito de Supabase.
//   node scripts/probar-sincronizacion.mjs --solo=cupos
//
// Es un día malo a propósito, y todos los días del mes son como él: los 200 entran, cada uno tres veces, con 40 cambios; uno de
// cada cinco (en la base real, el 18 %) tiene dos equipos, abiertos a la vez por la noche; y lo guardado pesa de media siete veces
// lo de hoy (120 KB; el 26-dic-2026, 17).
const PERSONAS = Number(process.env.PERSONAS ?? 200);
const DOS_EQUIPOS = 0.2;
const CAMBIOS = 40;
const MIN = 60_000;
/** Lo que pesa la cabecera de una respuesta de Supabase. */
const CABECERA = 1000;
/** Los cupos del plan gratis (supabase.com/docs, dic-2026) y qué parte se puede gastar. */
const CUPO = { salida: 5e9, conexiones: 200, mensajes: 2e6, base: 500e6, almacen: 1e9 };
const TOPE = 0.5;
/** Chaski Go está en la misma organización y comparte la salida. Medido el 26-dic-2026: 594 pedidos en un día. */
const CHASKI = 594 * (CABECERA + 40) * 30;

/** Un reloj que salta de un suceso al siguiente: un día entero en segundos. */
function relojRapido(inicio) {
  const real = { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, Date, performance, crypto: globalThis.crypto };
  let ahora = inicio, id = 0, ocupado = 0;
  const cola = [];
  const poner = (cuando, hacer, cada) => {
    const t = { id: ++id, cuando, hacer, cada };
    let a = 0, b = cola.length;
    while (a < b) { const m = (a + b) >> 1; if (cola[m].cuando <= cuando) a = m + 1; else b = m; }
    cola.splice(a, 0, t);
    return t.id;
  };
  const quitar = (cual) => { const i = cola.findIndex((t) => t.id === cual); if (i >= 0) cola.splice(i, 1); };
  // Lo que de verdad ocurre fuera del hilo (el cifrado del canal): el reloj espera a que acabe.
  const contado = (f) => (...a) => { ocupado++; return f(...a).finally(() => ocupado--); };
  const subtle = Object.fromEntries(['digest', 'encrypt', 'decrypt', 'importKey', 'exportKey', 'generateKey'].map((n) => [n, contado(real.crypto.subtle[n].bind(real.crypto.subtle))]));
  const poneme = {
    setTimeout: (f, ms = 0, ...a) => poner(ahora + Math.max(0, ms || 0), () => f(...a)),
    clearTimeout: quitar,
    setInterval: (f, ms, ...a) => poner(ahora + Math.max(1, ms), () => f(...a), Math.max(1, ms)),
    clearInterval: quitar,
    performance: { now: () => ahora - inicio },
  };
  Object.assign(globalThis, poneme);
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { subtle, randomUUID: () => real.crypto.randomUUID(), getRandomValues: (x) => real.crypto.getRandomValues(x) } });
  const Antes = real.Date;
  globalThis.Date = class extends Antes { constructor(...a) { if (a.length) super(...a); else super(ahora); } static now() { return ahora; } };
  const asentar = async () => { do await new Promise((r) => real.setImmediate(r)); while (ocupado > 0); };
  return {
    ahora: () => ahora,
    hasta: async (cuando) => {
      await asentar();
      while (cola.length && cola[0].cuando <= cuando) {
        const t = cola.shift();
        ahora = Math.max(ahora, t.cuando);
        if (t.cada) { const i = poner(ahora + t.cada, t.hacer, t.cada); cola.find((x) => x.id === i).id = t.id; }
        t.hacer();
        await asentar();
      }
      ahora = cuando;
    },
    devolver: () => { cola.length = 0; Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval, performance: real.performance, Date: Antes }); Object.defineProperty(globalThis, 'crypto', { configurable: true, value: real.crypto }); },
  };
}

/** Lo que hay guardado: con `veces` 1, unos 165 KB. */
function curso(ahora, veces) {
  const n = (x) => Math.round(x * veces);
  const dia = (n) => new Date(ahora - n * 86_400_000).toISOString();
  const cursos = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, name: `Asignatura ${i}` }));
  const tarea = (i, mas) => ({ id: `t${i}`, name: `Tarea número ${i} del curso`, courseId: `c${i % 10}`, courseName: `Asignatura ${i % 10}`, description: 'Páginas 40 a 52, con los ejercicios pares.', dueDate: dia(i % 90), priority: 'Media', kind: 'Tarea', difficulty: 'Media', progress: 0, order: i, ...mas });
  return {
    courses: cursos,
    tasks: Array.from({ length: 20 }, (_, i) => tarea(i)),
    archivedTasks: Array.from({ length: n(180) }, (_, i) => tarea(100 + i, { progress: 100, archivedAt: dia(i) })),
    habits: Array.from({ length: 5 }, (_, h) => ({ id: `h${h}`, name: `Hábito ${h}`, completedOn: Array.from({ length: n(200) }, (_, d) => dia(d + 1).slice(0, 10)) })),
    studySessions: Array.from({ length: n(220) }, (_, i) => ({ id: `s${i}`, startTime: dia(i), endTime: dia(i), duration: 45, durationSec: 2700, sessionType: 'Temporizador', perception: 14, subjects: [`Asignatura ${i % 10}`], subjectIds: [`c${i % 10}`], mode: 'rendimiento' })),
    notes: Array.from({ length: n(60) }, (_, i) => ({ id: `n${i}`, courseId: `c${i % 10}`, content: `Apunte ${i}. `.repeat(12), createdAt: dia(i), kind: 'text' })),
    localEvents: Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, title: `Evento ${i}`, date: dia(-i).slice(0, 10), kind: 'evento', color: 'azul' })),
    playlists: [], appSettings: { lang: 'es' }, advancedMode: true,
  };
}

export async function cupos({ device, cloud, bus, resetWorld, load, shutdown, check }) {
  console.log(`\n▶ Un día de ${PERSONAS} estudiantes, contra los cupos gratuitos`);
  let semilla = 17;
  const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
  const total = { pedidos: 0, salida: 0, mensajes: 0, fila: 0, sondas: 0, lecturas: 0, subidas: 0, latidos: 0 };
  /** Cuándo empieza y acaba cada conexión en vivo, en la hora de todos. */
  const conexiones = [];
  const HOY = Date.UTC(2026, 9, 14, 11);
  for (let p = 0; p < PERSONAS; p++) {
    const reloj = relojRapido(HOY - 40 * MIN);
    try {
      resetWorld();
      const dos = p < PERSONAS * DOS_EQUIPOS;
      const equipos = [device('laptop', 'actual', { alone: !dos }), ...(dos ? [device('celular', 'actual')] : [])];
      load(equipos[0], curso(HOY, p % 10 === 0 ? 2 : p % 10 < 4 ? 1 : 0.35));
      // La cuenta ya estaba en marcha: la primera vez no cuenta.
      for (const e of equipos) { e.frame.start(); e.frame.devices.start(); await reloj.hasta(reloj.ahora() + 4 * MIN); }
      for (const e of equipos) e.frame.stop();
      const tramos = [];
      const abiertos = new Map();
      const abrir = bus.open, cerrar = bus.close;
      bus.open = (dev, topic) => { const c = abrir(dev, topic); abiertos.set(c, reloj.ahora()); return c; };
      bus.close = (c) => { if (abiertos.has(c)) { tramos.push([abiertos.get(c), reloj.ahora()]); abiertos.delete(c); } cerrar(c); };
      const antes = { probes: cloud.probes, reads: cloud.reads, writes: cloud.writes + cloud.lost, down: cloud.down, calls: cloud.calls.length, sent: Object.values(bus.sent).reduce((a, b) => a + b, 0) };
      const movido = Math.floor(azar() * 60) * MIN; // no todos entran a la misma hora
      // Tres ratos de 80 minutos (6, 15 y 20 h en Perú): la primera media hora a la vista; el resto, detrás de otra ventana.
      for (const [n, h] of [0, 9, 14].entries()) {
        const empieza = HOY + h * 60 * MIN + movido;
        await reloj.hasta(empieza);
        const ahora2 = n === 2 ? equipos : equipos.slice(0, 1);
        for (const e of ahora2) { e.frame.start(); e.frame.devices.start(); e.frame.setVisible(true); }
        const cambios = Math.round(CAMBIOS / 3);
        for (let k = 0; k < cambios; k++) {
          await reloj.hasta(empieza + 1 * MIN + (k * 29 * MIN) / cambios + azar() * MIN);
          const e = ahora2[k % ahora2.length];
          const lista = e.frame.get('tasks');
          if (k % 3 === 0) e.frame.put('tasks', [...lista, { ...lista[0], id: `x${n}-${k}`, name: `Nueva ${n}-${k}` }]);
          else if (k % 3 === 1) e.frame.put('habits', e.frame.get('habits').map((x, i) => (i === k % 5 ? { ...x, completedOn: [...x.completedOn, `2026-10-${10 + k}`] } : x)));
          else e.frame.put('tasks', lista.map((t, i) => (i === k ? { ...t, progress: k } : t)));
        }
        await reloj.hasta(empieza + 31 * MIN);
        for (const e of ahora2) e.frame.setVisible(false);
        await reloj.hasta(empieza + 80 * MIN);
        for (const e of ahora2) e.frame.stop();
        await reloj.hasta(reloj.ahora() + MIN);
      }
      const latidos = cloud.calls.length - antes.calls;
      const enviados = Object.values(bus.sent).reduce((a, b) => a + b, 0) - antes.sent;
      const sondas = cloud.probes - antes.probes, lecturas = cloud.reads - antes.reads, subidas = cloud.writes + cloud.lost - antes.writes;
      // Lo que no pasa por el motor de la prueba: renovar la llave cada hora (3 KB) y mandar el diagnóstico tres veces.
      const otros = 4 + 3 + 1;
      total.sondas += sondas; total.lecturas += lecturas; total.subidas += subidas; total.latidos += latidos;
      total.pedidos += sondas + lecturas + subidas + latidos + otros;
      total.salida += (sondas + lecturas + subidas + latidos + otros) * CABECERA + sondas * 60 + (cloud.down - antes.down) + latidos * 700 * equipos.length + 4 * 3000;
      total.mensajes += enviados * equipos.length;
      total.fila += JSON.stringify(cloud.row.data).length;
      for (const c of abiertos.values()) tramos.push([c, reloj.ahora()]);
      conexiones.push(...tramos);
      Object.assign(bus, { open: abrir, close: cerrar });
      shutdown();
    } finally { reloj.devolver(); }
  }
  let aLaVez = 0, pico = 0;
  for (const [, d] of conexiones.flatMap(([a, b]) => [[a, 1], [b, -1]]).sort((x, y) => x[0] - y[0] || x[1] - y[1])) pico = Math.max(pico, (aLaVez += d));
  const mes = (x) => x * 30;
  const MB = (b) => `${(b / 1e6).toFixed(0)} MB`;
  console.log(`    por persona y día: ${(total.pedidos / PERSONAS).toFixed(0)} pedidos (${(total.sondas / PERSONAS).toFixed(0)} sondas, ${(total.lecturas / PERSONAS).toFixed(1)} bajadas enteras, ${(total.subidas / PERSONAS).toFixed(0)} subidas, ${(total.latidos / PERSONAS).toFixed(0)} latidos) y ${(total.salida / PERSONAS / 1024).toFixed(0)} KB de salida; su respaldo pesa ${(total.fila / PERSONAS / 1024).toFixed(0)} KB`);
  const linea = (que, gasto, cupo, dice) => check(gasto < cupo * TOPE, `${que}: ${((100 * gasto) / cupo).toFixed(0)} % del cupo (${dice})`);
  // La copia de cada noche baja los respaldos y lo demás de cada cuenta (5 KB); las métricas de un año (180 KB por persona), los domingos.
  const copia = mes(total.fila + PERSONAS * 5e3) + 4.4 * PERSONAS * 180e3;
  linea('salida de datos al mes', mes(total.salida) + copia + CHASKI, CUPO.salida, `${MB(mes(total.salida))} las apps, ${MB(copia)} la copia diaria y ${MB(CHASKI)} Chaski Go, de 5 GB`);
  linea('conexiones en vivo a la vez', pico, CUPO.conexiones, `${pico} de 200`);
  linea('mensajes en vivo al mes', mes(total.mensajes), CUPO.mensajes, `${mes(total.mensajes)} de 2 000 000`);
  // En la base, el respaldo va comprimido (en la real ocupa el 45 %) y con su copia de 30 días; el diagnóstico tiene un tope de 180 MB en total.
  linea('base de datos', 20e6 + total.fila * 0.45 * 2 + 180e6, CUPO.base, `${MB(20e6 + total.fila * 0.45 * 2 + 180e6)} de 500, con el diagnóstico en su tope`);
  // Medido en la base real el 26-dic-2026: la mediana de fotos por cuenta es 156 KB y, desde la 2.0.5, se suben a menos de la mitad.
  linea('fotos', PERSONAS * 1.2e6, CUPO.almacen, `${MB(PERSONAS * 1.2e6)} de 1 GB, con doce horarios y una foto de perfil cada uno`);
}
