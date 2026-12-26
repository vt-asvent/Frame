// Con el disco casi lleno: lo que cabe entra, y de lo que no, nunca se dice que está.
//   node pruebas/modulos/apretado.mjs
import { ANA, abrir, disco, equipoNuevo, espera, listas, mirar, terminar, zona } from './entorno.mjs';

globalThis.__avisos = [];
zona('Una clave grande que no cabe no deja fuera a las demás');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { tasks: [], recordings: [{ id: 'g1' }, { id: 'g2' }] }) };
  const app = await abrir();
  disco.libre = 150_000;
  mirar('antes del atasco, una tarea entra', app.guardado.edit(ANA, 'tasks', (l) => [...l, { id: 't1', name: 'Leer' }]));
  localStorage.setItem(`syncMeta_${ANA}`, 'x'.repeat(300_000)); // las cuentas de la sincronización
  await espera(10);
  mirar('las cuentas no caben', !window.__almacen.confirmar() && window.__almacen.fallo() === 'espacio');
  mirar('otra tarea, sí', app.guardado.edit(ANA, 'tasks', (l) => [...l, { id: 't2', name: 'Escribir' }]) && JSON.parse(disco.mapa[`tasks_${ANA}`]).length === 2);
  mirar('y borrar para hacer sitio, también', app.guardado.edit(ANA, 'recordings', (l) => l.filter((r) => r.id !== 'g1')) && JSON.parse(disco.mapa[`recordings_${ANA}`]).length === 1);
  localStorage.setItem(`otra_${ANA}`, '"pequeña"'); // sin que nadie la confirme
  window.__almacen.confirmar();
  mirar('lo pequeño que va con ella, entra solo', disco.mapa[`otra_${ANA}`] === '"pequeña"' && !(`syncMeta_${ANA}` in disco.mapa));
  disco.libre = Infinity;
  mirar('con sitio, todo', window.__almacen.confirmar() && disco.mapa[`syncMeta_${ANA}`].length === 300_000);
}

zona('Lo que va junto, entra junto o no entra');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}`, ...listas(ANA, { tasks: [{ id: 't1', name: 'x'.repeat(2000) }], archivedTasks: [] }) };
  const app = await abrir();
  disco.libre = 1500; // caben por separado, y juntas no
  const hecho = app.seguro.together(() => {
    app.guardado.edit(ANA, 'tasks', () => []);
    app.guardado.edit(ANA, 'archivedTasks', () => [{ id: 't1', name: 'x'.repeat(2000) }]);
  });
  const enDisco = [disco.mapa[`tasks_${ANA}`], disco.mapa[`archivedTasks_${ANA}`]].map((t) => JSON.parse(t).length).join();
  mirar('culminar no se queda a la mitad', hecho === false && enDisco === '1,0' && app.guardado.stored(ANA, 'tasks').length === 1, [hecho, enDisco]);
}

zona('Los datos que otro programa tiene cogidos');
{
  equipoNuevo();
  disco.mapa = { userProfile: `{"id":"${ANA}"}` };
  disco.sinLeer = [ANA];
  await abrir();
  mirar('se sabe de quién son, y que aún no', window.__almacen.sinLeer.join() === ANA && window.__almacen.releer() === false);
  disco.sinLeer = [];
  mirar('y cuándo se dejan', window.__almacen.releer() === true);
}
terminar();
