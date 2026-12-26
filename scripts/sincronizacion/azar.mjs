// Uso al azar de uno, dos o tres equipos, con el motor real: se escribe, se corrige, se quita, se culmina, se deshace, se elimina,
// se va la red, se pierde una respuesta de la nube, se duerme el equipo, se cierra Frame, con los relojes mal puestos. Cada cosa
// escrita lleva una marca única: al final está, una sola vez y en todos, y lo quitado no vuelve.
//   node scripts/probar-sincronizacion.mjs --solo=azar
//   AZAR=125-125 EQUIPOS=actual,actual HABLA=1 MIRA=t4 node scripts/probar-sincronizacion.mjs --solo=azar
//     (una historia, contada, con lo que dice t4 en cada sitio)
const PASOS = 40;
const NOMBRES = ['laptop', 'tablet', 'celular'];
const campoDe = (lista) => (/otes$/.test(lista) ? 'content' : 'description');

export async function azar({ device, cloud, resetWorld, reopen, setOffline, putToSleep, wakeUp, load, edit, add, drop, find, differences, shutdown, check, sleep }) {
  async function historia(semilla, versiones) {
    let s = (semilla * 7919) >>> 0;
    const r = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const n = (tope) => Math.floor(r() * tope);
    const uno = (lista) => lista[n(lista.length)];
    resetWorld();
    // Un reloj de cada cinco, mal puesto: de medio minuto a dos días.
    const equipos = versiones.map((v, i) => device(NOMBRES[i], v, { clockOffset: r() < 0.8 ? 0 : (r() < 0.5 ? -1 : 1) * uno([30_000, 45 * 60_000, 2 * 86_400_000]) }));
    const cuento = [], empieza = Date.now();
    const cuenta = (d, que) => cuento.push(`${((Date.now() - empieza) / 1000).toFixed(1)}s ${d.name}: ${que}`);
    const tarea = (id, order) => ({ id, name: id, courseId: 'c1', courseName: 'Matemática', description: 'inicio', dueDate: null, progress: 0, order });
    load(equipos[0], {
      courses: [{ id: 'c1', name: 'Matemática' }], notes: ['n1', 'n2'].map((id) => ({ id, courseId: 'c1', content: 'inicio' })), archivedNotes: [],
      tasks: ['t1', 't2', 't3', 't4'].map(tarea), archivedTasks: [], incompleteTasks: [], completedTasks: 10,
      habits: [{ id: 'h1', name: 'Leer', completedOn: [] }], studyGoals: { monday: 0, tuesday: 0, wednesday: 0 },
    });
    for (const d of equipos) { d.frame.start(); await sleep(400); }
    await sleep(15_000);
    // Y algo de una versión que ninguno de estos conoce (muy vieja o más nueva), que debe seguir en la nube pase lo que pase.
    Object.assign(cloud.row.data.data, { deOtra: 37 });
    cloud.row.data.meta.scalars.deOtra = cloud.row.updated_at = new Date().toISOString();
    cloud.forgotten = [];

    /** Cada renglón escrito: dónde, quién (solo él lo cambia), qué dice ahora, o si lo quitó. */
    const renglones = new Map();
    const creadas = new Set(['t1', 't2', 't3', 't4']), eliminadas = new Set(), cerradas = new Set(), abiertas = new Set(), tocadas = new Set(), dias = new Set();
    const metas = {};
    let suma = 10, marcas = 0, perder = 0;
    cloud.loseAnswer = () => perder > 0 && perder-- > 0;
    const listas = (id) => (id[0] === 'n' ? ['notes', 'archivedNotes'] : ['tasks', 'archivedTasks', 'incompleteTasks']);
    const donde = (d, id) => listas(id).find((lista) => find(d, lista, id));
    const pendiente = (d) => uno(d.frame.get('tasks') ?? []);
    const cambiarTexto = (d, lista, id, hacer) => edit(d, lista, id, { [campoDe(lista)]: hacer(find(d, lista, id)[campoDe(lista)].split('\n')).join('\n') });
    const escribir = (d, lista, id) => {
      const dice = `L${++marcas}x`;
      cambiarTexto(d, lista, id, (t) => { const donde = r() < 0.6 ? t.length : n(t.length + 1); return [...t.slice(0, donde), dice, ...t.slice(donde)]; });
      renglones.set(dice, { id, de: d.name, dice });
      tocadas.add(id);
      cuenta(d, `escribe ${dice} en ${id}`);
    };
    const mover = (d, id, de, a, mas) => {
      const { archivedAt: _a, outcome: _o, ...ficha } = find(d, de, id);
      d.frame.put(a, [{ ...ficha, ...mas }, ...(d.frame.get(a) ?? []).filter((x) => x.id !== id)]);
      drop(d, de, id);
    };
    const cerrar = async (d, id, abierta, cerrada, mas) => {
      const antes = find(d, abierta, id);
      mover(d, id, abierta, cerrada, { archivedAt: new Date().toISOString(), ...mas });
      cerradas.add(id);
      cuenta(d, `${id} pasa a ${cerrada}`);
      if (r() > 0.4) return;
      await sleep(n(4000));
      if (!find(d, cerrada, id) || find(d, abierta, id)) return;
      // Desde la 2.0.5, deshacer lo devuelve como está ahora; antes, como estaba.
      if (d.version === 'actual') mover(d, id, cerrada, abierta);
      else { add(d, abierta, antes); drop(d, cerrada, id); }
      abiertas.add(id);
      cuenta(d, `${id} vuelve a ${abierta}`);
    };
    // Cómo va una ficha en cada equipo y en la nube, cada vez que cambia.
    const visto = new Map();
    const mira = process.env.MIRA && setInterval(() => {
      const en = (que) => listas(process.env.MIRA).flatMap((lista) => (que(lista) ?? []).filter((x) => x.id === process.env.MIRA).map((x) => `${lista}: ${x[campoDe(lista)].split('\n').join(' ')}`)).join(' + ') || '—';
      for (const [quien, dice] of [...equipos.map((d) => [d.name, en((lista) => d.frame.get(lista))]), ['la nube', en((lista) => cloud.row?.data.data[lista])]])
        if (visto.get(quien) !== dice) { visto.set(quien, dice); cuento.push(`${((Date.now() - empieza) / 1000).toFixed(1)}s      ${quien} → ${dice}`); }
    }, 10);
    /** [cuántas veces de cada cien, si hace falta tener Frame delante, qué]. */
    const actos = [
      [16, true, (d) => { const id = uno(['n1', 'n2']), lista = donde(d, id); if (lista) escribir(d, lista, id); }],
      [11, true, (d) => {
        const mio = uno([...renglones.values()].filter((x) => x.de === d.name && x.dice)), lista = mio && donde(d, mio.id);
        if (!lista || !find(d, lista, mio.id)[campoDe(lista)].split('\n').includes(mio.dice)) return;
        const nuevo = r() < 0.65 ? `${mio.dice}y` : null;
        cambiarTexto(d, lista, mio.id, (t) => t.flatMap((x) => (x !== mio.dice ? [x] : nuevo ? [nuevo] : [])));
        cuenta(d, nuevo ? `sigue ${nuevo} en ${mio.id}` : `quita ${mio.dice} de ${mio.id}`);
        mio.dice = nuevo;
      }],
      [7, true, (d) => { d.frame.put('completedTasks', (d.frame.get('completedTasks') ?? 0) + 1); suma++; cuenta(d, `suma una: ${d.frame.get('completedTasks')}`); }],
      [7, true, (d) => { const id = `t${100 + ++marcas}`; add(d, 'tasks', tarea(id, marcas)); creadas.add(id); cuenta(d, `crea ${id}`); }],
      [9, true, (d) => { const t = pendiente(d); if (t) escribir(d, 'tasks', t.id); }],
      [6, true, async (d) => { const t = pendiente(d); if (!t) return; const culmina = cerrar(d, t.id, 'tasks', 'archivedTasks', { progress: 100 }); await culmina; }],
      [4, true, async (d) => { const t = pendiente(d); if (t) await cerrar(d, t.id, 'tasks', 'incompleteTasks', { outcome: 'incomplete' }); }],
      [2, true, async (d) => { const id = uno(['n1', 'n2']); if (find(d, 'notes', id)) await cerrar(d, id, 'notes', 'archivedNotes'); }],
      [4, true, (d) => { const t = pendiente(d); 
        if (!t) return;
        // Con ella se va lo que se está viendo. Lo que otro escribió sin que aquí se viera, no.
        for (const x of renglones.values()) if (x.id === t.id && (!x.dice || t.description.split('\n').includes(x.dice))) x.conElla = true;
        drop(d, 'tasks', t.id);
        eliminadas.add(t.id);
        cuenta(d, `elimina ${t.id}`);
      }],
      [3, true, (d) => { const t = pendiente(d); if (t) { edit(d, 'tasks', t.id, uno([{ name: `Nombre ${++marcas}` }, { dueDate: `2027-01-${10 + n(20)}` }, { order: n(50) }])); tocadas.add(t.id); cuenta(d, `cambia un campo de ${t.id}`); } }],
      [6, true, (d) => {
        const dia = `2026-12-${String(1 + n(28)).padStart(2, '0')}`, h = find(d, 'habits', 'h1');
        if (!h || dias.has(dia)) return;
        dias.add(dia);
        edit(d, 'habits', 'h1', { completedOn: [...h.completedOn, dia], ...(d.version < '2' ? {} : { dayAt: { ...h.dayAt, [dia]: Math.floor(Date.now() / 1000) } }) });
        cuenta(d, `marca ${dia}`);
      }],
      [2, true, (d) => { const dia = ['monday', 'tuesday', 'wednesday'][NOMBRES.indexOf(d.name)]; metas[dia] = 10 * ++marcas; d.frame.put('studyGoals', { ...d.frame.get('studyGoals'), [dia]: metas[dia] }); cuenta(d, `su meta: ${metas[dia]}`); }],
      [9, false, (d) => { setOffline(d, !d.offline); cuenta(d, d.offline ? 'sin red' : 'con red'); }],
      [4, false, (d) => { if (d.asleep) wakeUp(d); else putToSleep(d); cuenta(d, d.asleep ? 'se duerme' : 'despierta'); }],
      [4, true, (d) => { if (!d.disk) return; equipos[equipos.indexOf(d)] = reopen(d, d.offline); cuenta(d, 'cierra Frame y la abre'); }],
      [6, false, (d) => { perder = 1; cuenta(d, '(la próxima respuesta de la nube se pierde)'); }],
    ];
    for (let paso = 0; paso < PASOS; paso++) {
      const d = uno(equipos);
      let toca = r() * 100;
      const acto = actos.find(([veces]) => (toca -= veces) < 0);
      if (acto && !(acto[1] && d.asleep)) await acto[2](d);
      await sleep(r() < 0.5 ? n(900) : r() < 0.7 ? n(8000) : n(120_000));
    }
    // Y al final todos vuelven.
    perder = 0;
    cloud.loseAnswer = null;
    for (const d of equipos) { if (d.asleep) wakeUp(d); if (d.offline) setOffline(d, false); }
    await sleep(30 * 60_000);
    const escrito = cloud.writes;
    await sleep(20 * 60_000);

    clearInterval(mira);
    const mal = [];
    if (cloud.forgotten.length) mal.push(`subidas que se dejaron algo: ${cloud.forgotten.slice(0, 3).join('; ')}`);
    if (cloud.row.data.data.deOtra !== 37) mal.push('se perdió lo de otra versión');
    if (cloud.writes !== escrito) mal.push(`no se calma: ${cloud.writes - escrito} escrituras en veinte minutos`);
    const d = equipos[0];
    for (const otro of equipos.slice(1)) { const en = differences(d, otro).filter((x) => x !== 'syncKey'); if (en.length) mal.push(`${otro.name} tiene distinto ${en}`); }
    for (const [marca, { id, dice, conElla }] of renglones) {
      const lista = donde(d, id);
      if (!lista || conElla) { if (!lista && dice && !conElla) mal.push(`PERDIDO ${dice}, con toda ${id}`); continue; }
      const suyos = find(d, lista, id)[campoDe(lista)].split('\n').filter((x) => x.replace(/y*$/, '') === marca);
      if (dice && !suyos.length) mal.push(`PERDIDO ${dice} de ${id}`);
      else if (suyos.length > 1) mal.push(`repetido ${suyos} en ${id}`);
      else if (dice && suyos[0] !== dice) mal.push(`${suyos[0]} en vez de ${dice} en ${id}`);
      else if (!dice && suyos.length) mal.push(`vuelve ${suyos[0]} a ${id}, que se había quitado`);
    }
    for (const id of creadas) {
      const en = listas(id).filter((lista) => find(d, lista, id));
      if (en.length > 1) mal.push(`${id} en ${en}`);
      if (!en.length && !eliminadas.has(id)) mal.push(`PERDIDA ${id}`);
      if (en[0] === 'tasks' && cerradas.has(id) && !abiertas.has(id)) mal.push(`${id} se abrió sola`);
      if (en[0] === 'tasks' && eliminadas.has(id) && !tocadas.has(id) && !cerradas.has(id)) mal.push(`${id} vuelve, que se había eliminado`);
    }
    if (d.frame.get('completedTasks') !== suma) mal.push(`cuenta ${d.frame.get('completedTasks')} y son ${suma}`);
    for (const dia of dias) if (!find(d, 'habits', 'h1')?.completedOn.includes(dia)) mal.push(`PERDIDO el ${dia}`);
    for (const [dia, meta] of Object.entries(metas)) if (d.frame.get('studyGoals')?.[dia] !== meta) mal.push(`la meta del ${dia} es ${d.frame.get('studyGoals')?.[dia]} y se puso ${meta}`);
    shutdown();
    if (process.env.HABLA === '1') console.log(cuento.map((x) => `      ${x}`).join('\n'));
    return mal;
  }

  console.log('\n▶ Al azar: lo que pasa cuando nadie sigue un guion');
  const [desde, hasta] = (process.env.AZAR ?? '').split('-').map(Number);
  const tandas = process.env.EQUIPOS
    ? [[process.env.EQUIPOS.split(','), desde || 1, hasta || 200]]
    : [[['actual'], 1, 30], [['actual', 'actual'], 1, 120], [['actual', 'actual', 'actual'], 1, 70], [['actual', '2.0.4'], 1, 30], [['actual', '1.7.3'], 60, 85]];
  for (const [versiones, de, a] of tandas) {
    // Una versión anterior elige la ficha entera más reciente, y puede perder un cambio que no vio: con ella solo se pide acabar igual y en calma.
    const conVieja = versiones.some((v) => v !== 'actual');
    let malas = 0;
    for (let semilla = de; semilla <= a; semilla++) {
      const mal = (await historia(semilla, versiones)).filter((que) => !conVieja || process.env.EQUIPOS || /^no se calma|tiene distinto/.test(que));
      if (mal.length && ++malas <= 40) console.log(`    semilla ${semilla}: ${mal.join(' · ')}`);
    }
    check(malas === 0, `${a - de + 1} historias con ${versiones.join(', ')}: ${conVieja ? '' : 'nada se pierde, nada se repite, nada vuelve y '}todos acaban igual y en calma${malas ? ` (${malas} mal)` : ''}`);
  }
}
