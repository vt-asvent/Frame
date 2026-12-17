// Pruebas de qué se publica en los controles del sistema (2.0.3): la elección
// entre lo que suena, el orden de los envíos, la portada y los fallos.
// Sin dependencias; Node 22.18+ ejecuta TypeScript directamente.
//
//   node scripts/probar-controles.ts
//
// Sale con código 1 si falla alguna.
import { createNowPlaying, coverKey, type NowPlayingInfo, type NowPlayingOutput, type NowPlayingState } from '../src/lib/now-playing/core.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}`);
  if (!ok) {
    failed += 1;
    if (detail !== undefined) console.log('      ', JSON.stringify(detail));
  }
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Sent = { state: NowPlayingState; cover: string | null } | 'clear';

function rig(options: { cover?: (src: string) => Promise<string | null>; slow?: number; failShows?: number; failOpens?: number } = {}) {
  const sent: Sent[] = [];
  let opens = 0;
  let inFlight = 0;
  let overlapped = false;
  let { failShows = 0, failOpens = 0 } = options;
  const output: NowPlayingOutput = {
    async show(state, cover) {
      inFlight += 1;
      overlapped ||= inFlight > 1;
      if (options.slow) await wait(options.slow);
      inFlight -= 1;
      if (failShows > 0) {
        failShows -= 1;
        throw new Error('Windows no contesta');
      }
      sent.push({ state, cover });
    },
    async clear() {
      sent.push('clear');
    },
  };
  const np = createNowPlaying({
    open: async () => {
      opens += 1;
      if (failOpens > 0) {
        failOpens -= 1;
        throw new Error('no abre');
      }
      return output;
    },
    cover: options.cover ?? (async (src) => `b64:${src}`),
    times: { beat: 120, resume: 150, cover: 60, send: 300 },
  });
  const last = () => sent.at(-1);
  const title = () => (last() === 'clear' || !last() ? last() : (last() as { state: NowPlayingState }).state.title);
  return { np, sent, last, title, opens: () => opens, overlapped: () => overlapped };
}

const info = (title: string, playing: boolean, more: Partial<NowPlayingInfo> = {}): NowPlayingInfo => ({
  id: title,
  title,
  playing,
  position: () => 10,
  duration: () => 200,
  ...more,
});
const noop = { play: () => undefined, pause: () => undefined };
const shows = (sent: Sent[]) => sent.filter((s): s is Exclude<Sent, 'clear'> => s !== 'clear');
const warn = console.warn;

console.log('Qué se enseña');
{
  const r = rig();
  r.np.publish('music', info('A', false), noop);
  await wait(30);
  check('lo que nunca ha sonado no se publica', r.sent.length === 0 && r.opens() === 0, r.sent);
  r.np.publish('music', info('A', true), noop);
  await wait(30);
  check('al sonar, sale con sus datos', r.title() === 'A' && shows(r.sent)[0].state.duration === 200);
  r.np.publish('rec', info('Grabación', true), noop);
  await wait(30);
  check('manda lo último que empezó', r.title() === 'Grabación');
  r.np.publish('rec', info('Grabación', false), noop);
  await wait(30);
  check('si se pausa, vuelve lo que sigue sonando', r.title() === 'A');
  r.np.publish('music', info('A', false), noop);
  await wait(30);
  const paused = r.last() as { state: NowPlayingState };
  check('si todo calla, se queda lo último, en pausa', paused.state.title === 'A' && !paused.state.playing, paused);
  r.np.release('music');
  await wait(30);
  check('si desaparece, queda lo que hubiera en pausa', r.title() === 'Grabación');
  r.np.release('rec');
  await wait(30);
  check('sin nada, se retira', r.last() === 'clear');
  const count = r.sent.length;
  r.np.release('rec');
  await wait(30);
  check('retirar dos veces no repite nada', r.sent.length === count);
}

console.log('Envíos');
{
  const r = rig({ slow: 20 });
  for (let i = 0; i < 40; i += 1) {
    r.np.publish('music', info(`C${i}`, true), noop);
    if (i % 8 === 0) await wait(7);
  }
  await wait(150);
  check('nunca dos a la vez', !r.overlapped());
  check('se agrupan y acaba en la última', r.title() === 'C39' && r.sent.length < 15, r.sent.length);
  const before = r.sent.length;
  await wait(300);
  check('late mientras suena', r.sent.length >= before + 2, r.sent.length - before);
  r.np.publish('music', info('C39', false), noop);
  await wait(60);
  r.np.tick('music');
  const idle = r.sent.length;
  await wait(300);
  check('en pausa, silencio', r.sent.length === idle, r.sent.length - idle);
  let position = 33;
  r.np.publish('music', info('C39', true, { position: () => position }), noop);
  await wait(60);
  position = 150;
  r.np.refresh('music');
  await wait(60);
  check('un salto publica la posición del momento', (r.last() as { state: NowPlayingState }).state.position === 150);
}

console.log('Frame oculto');
{
  // Con los temporizadores frenados, quien late es el audio al avanzar.
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, Math.max(ms ?? 0, 60_000))) as typeof setTimeout;
  const r = rig();
  r.np.publish('music', info('A', true), noop);
  await new Promise((resolve) => real(resolve, 40));
  const slow = r.sent.length;
  for (let i = 0; i < 40; i += 1) {
    r.np.tick('music');
    await new Promise((resolve) => real(resolve, 10));
  }
  check('y con Frame oculto también, sin pasarse', r.sent.length - slow >= 2 && r.sent.length - slow <= 5, r.sent.length - slow);
  r.np.publish('music', info('Oculta', true), noop);
  await new Promise((resolve) => real(resolve, 40));
  check('oculto, un cambio sale al momento', r.title() === 'Oculta', r.title());
  globalThis.setTimeout = real;
}

console.log('Portada');
{
  const r = rig();
  r.np.publish('music', info('A', true, { cover: 'uno' }), noop);
  await wait(30);
  const first = r.last() as { state: NowPlayingState; cover: string | null };
  check('viaja con la canción', first.cover === 'b64:uno' && first.state.coverKey === coverKey('uno', false));
  r.np.publish('music', info('A', false, { cover: 'uno' }), noop);
  await wait(30);
  const second = r.last() as { state: NowPlayingState; cover: string | null };
  check('no se reenvía si es la misma', second.cover === null && second.state.coverKey === first.state.coverKey);
  r.np.publish('music', info('B', true), noop);
  await wait(30);
  check('una canción sin portada no hereda la anterior', (r.last() as { state: NowPlayingState }).state.coverKey === null);
}
{
  const r = rig({ cover: async (src) => (await wait(src === 'lenta' ? 110 : 0), src === 'rota' ? null : src) });
  r.np.publish('music', info('A', true, { cover: 'lenta' }), noop);
  await wait(85);
  check('si tarda, la canción sale sin esperar', r.title() === 'A' && (r.last() as { state: NowPlayingState }).state.coverKey === null);
  await wait(80);
  check('y la portada llega después', (r.last() as { cover: string | null }).cover === 'lenta');
  r.np.publish('music', info('B', true, { cover: 'rota' }), noop);
  await wait(40);
  check('una ilegible no impide publicar', r.title() === 'B' && (r.last() as { state: NowPlayingState }).state.coverKey === null);
  r.np.publish('music', info('C', true, { cover: 'lenta-2' }), noop);
  await wait(2);
  r.np.publish('music', info('D', true, { cover: 'otra' }), noop);
  await wait(60);
  const end = r.last() as { state: NowPlayingState; cover: string | null };
  check('cambiar deprisa no cruza portadas', end.state.title === 'D' && end.cover === 'otra', end);
}

console.log('Fallos');
console.warn = () => undefined;
{
  const r = rig({ failShows: 1 });
  r.np.publish('music', info('A', true, { cover: 'uno' }), noop);
  await wait(200);
  const now = r.last() as { state: NowPlayingState; cover: string | null };
  check('un envío fallido se rehace, con su portada', now?.state?.title === 'A' && shows(r.sent)[0].cover === 'b64:uno' && r.opens() === 2, r.sent);
}
{
  const r = rig({ failOpens: 2 });
  r.np.publish('music', info('A', true), noop);
  await wait(60);
  check('si no abre, no insiste sin parar', r.opens() === 1, r.opens());
  await wait(320);
  check('lo reintenta en el latido', r.title() === 'A' && r.opens() === 3, r.opens());
}
{
  const r = rig({ slow: 400 });
  r.np.publish('music', info('A', true), noop);
  await wait(900);
  check('un envío colgado no bloquea los siguientes', r.opens() >= 2, r.opens());
}
{
  const r = rig();
  r.np.publish('music', info('A', true, { position: () => NaN, duration: () => Infinity, rate: 0 }), noop);
  await wait(30);
  const { state } = r.last() as { state: NowPlayingState };
  check('valores imposibles llegan como 0 (y velocidad 1)', state.position === 0 && state.duration === 0 && state.rate === 1, state);
}
console.warn = warn;

console.log('Mandos');
{
  const r = rig();
  const calls: string[] = [];
  const actions = (who: string) => ({
    play: () => calls.push(`${who}:play`),
    pause: () => calls.push(`${who}:pause`),
    seek: (s: number) => calls.push(`${who}:seek:${s}`),
    shuffle: (on: boolean) => calls.push(`${who}:shuffle:${on}`),
  });
  r.np.control({ action: 'play' });
  r.np.publish('music', info('A', true), actions('music'));
  await wait(30);
  const { state } = r.last() as { state: NowPlayingState };
  check('solo ofrece lo que hay', state.canSeek && !state.canNext && !state.canPrevious && state.shuffle === false && state.repeat === null, state);
  r.np.control({ action: 'stop' });
  r.np.control({ action: 'next' });
  r.np.control({ action: 'seek', position: 42 });
  r.np.control({ action: 'seek' });
  r.np.control({ action: 'shuffle', on: true });
  r.np.publish('rec', info('R', true), actions('rec'));
  await wait(30);
  r.np.control({ action: 'seek', position: 7 });
  check('cada pulsación llega a quien se enseña', calls.join() === 'music:pause,music:seek:42,music:shuffle:true,rec:seek:7', calls);
}
{
  // Dos cosas sonando a la vez; el vídeo tarda en obedecer, como YouTube.
  const r = rig();
  const calls: string[] = [];
  const put = (id: string, title: string, playing: boolean, delay: number) =>
    r.np.publish(id, info(title, playing), {
      play: () => (calls.push(`${id}:play`), setTimeout(() => put(id, title, true, delay), delay)),
      pause: () => (calls.push(`${id}:pause`), setTimeout(() => put(id, title, false, delay), delay)),
    });
  put('video', 'Vídeo', true, 40);
  await wait(20);
  put('music', 'Música', true, 0);
  await wait(30);
  r.np.control({ action: 'pause' });
  await wait(20);
  const during = r.title();
  await wait(60);
  const { state } = r.last() as { state: NowPlayingState };
  check('la pausa de fuera lo calla todo, sin saltar de una a otra', calls.sort().join() === 'music:pause,video:pause' && during === 'Música' && state.title === 'Música' && !state.playing, { calls, during, state });
  calls.length = 0;
  r.np.control({ action: 'play' });
  await wait(100);
  check('reproducir reanuda lo mismo y sigue mandando la misma', calls.sort().join() === 'music:play,video:play' && r.title() === 'Música', { calls, t: r.title() });
  r.np.control({ action: 'pause' });
  await wait(100);
  calls.length = 0;
  put('rec', 'Grabación', true, 0);
  await wait(30);
  put('rec', 'Grabación', false, 0);
  await wait(30);
  r.np.control({ action: 'play' });
  await wait(20);
  check('si entremedias se puso otra cosa, reproducir es para ella', calls.join() === 'rec:play', calls);
}

{
  // Al reanudar, el vídeo tarda: los mandos siguen siendo suyos, pero no para siempre.
  const r = rig();
  const calls: string[] = [];
  let obeys = true;
  const video = (playing: boolean): void =>
    r.np.publish('video', info('Vídeo', playing), {
      play: () => void (obeys && setTimeout(() => video(true), 80)),
      pause: () => void video(false),
      seek: () => void calls.push('video:seek'),
    });
  const music = (playing: boolean): void =>
    r.np.publish('music', info('Música', playing), { play: () => music(true), pause: () => music(false), seek: () => void calls.push('music:seek') });
  music(true);
  await wait(10);
  video(true);
  await wait(20);
  r.np.control({ action: 'pause' });
  await wait(20);
  r.np.control({ action: 'play' });
  await wait(30);
  r.np.control({ action: 'seek', position: 3 });
  check('mientras vuelve a sonar, los mandos siguen siendo suyos', calls.join() === 'video:seek' && r.title() === 'Vídeo', { calls, t: r.title() });
  await wait(120);
  check('y cuando suena, sigue mandando', r.title() === 'Vídeo' && (r.last() as { state: NowPlayingState }).state.playing);
  obeys = false;
  r.np.control({ action: 'pause' });
  await wait(20);
  r.np.control({ action: 'play' });
  await wait(250);
  check('si no vuelve, deja paso a lo que suena', r.title() === 'Música', r.title());
}

console.log(failed ? `\n${failed} fallos` : '\nTodo bien');
process.exit(failed ? 1 : 0);
