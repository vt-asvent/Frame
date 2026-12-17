// ============================================================
// Qué está sonando en Frame y quién lo controla (2.0.3).
//
// Varias piezas suenan por su cuenta: la música, una grabación, un vídeo de la
// Biblioteca o uno de estudio. Cada una se apunta aquí con sus datos y sus
// mandos; este módulo decide cuál enseña el sistema y le devuelve a ella lo que
// se pulse fuera de Frame (teclas multimedia, auriculares, panel de Windows).
//
// Manda lo último que empezó a sonar. Si se pausa y otra cosa sigue sonando,
// vuelve esa; si nada suena, se queda lo último, en pausa. Lo que nunca ha
// sonado no se enseña.
//
// La pausa de fuera lo calla TODO (quien la pulsa quiere silencio) y reproducir
// reanuda lo mismo que calló.
//
// Nada urgente espera a un temporizador: con Frame minimizado y en silencio, el
// motor web los retrasa hasta un minuto, y es justo cuando se usan las teclas.
//
// Sin dependencias a propósito: `scripts/probar-controles.ts` lo prueba en Node.
// ============================================================

export interface NowPlayingInfo {
  /** Identifica la pieza: otra canción, otro id. */
  id: string;
  video?: boolean;
  title: string;
  artist?: string;
  album?: string;
  /** Imagen que el navegador pueda cargar (data:, blob:). */
  cover?: string;
  playing: boolean;
  /** Se leen al publicar, no al apuntarse: siempre el dato del momento. En segundos. */
  position: () => number;
  duration: () => number;
  rate?: number;
  shuffle?: boolean;
  repeat?: boolean;
  /** El motor web ya publica esto por su cuenta (un vídeo de YouTube incrustado). */
  foreign?: boolean;
}

export interface NowPlayingActions {
  play: () => void;
  pause: () => void;
  next?: () => void;
  previous?: () => void;
  seek?: (seconds: number) => void;
  shuffle?: (on: boolean) => void;
  repeat?: (on: boolean) => void;
}

/** Lo que viaja a Windows (`NowPlaying` en media_controls.rs). */
export interface NowPlayingState {
  id: string;
  video: boolean;
  title: string;
  artist: string;
  album: string;
  coverKey: string | null;
  playing: boolean;
  position: number;
  duration: number;
  rate: number;
  canNext: boolean;
  canPrevious: boolean;
  canSeek: boolean;
  shuffle: boolean | null;
  repeat: boolean | null;
}

export interface MediaControl {
  action: 'play' | 'pause' | 'stop' | 'next' | 'previous' | 'seek' | 'shuffle' | 'repeat';
  position?: number;
  on?: boolean;
}

export interface NowPlayingOutput {
  /** `cover` (base64) solo viene cuando es nueva; si no, vale la última enviada. */
  show: (state: NowPlayingState, cover: string | null, info: NowPlayingInfo) => Promise<void>;
  clear: () => Promise<void>;
}

export interface NowPlayingEnv {
  open: () => Promise<NowPlayingOutput>;
  /** La portada lista para el sistema, en base64; null si no se puede leer. */
  cover: (src: string, video: boolean) => Promise<string | null>;
  /** Solo para las pruebas. */
  times?: Partial<typeof TIMES>;
}

const TIMES = {
  /** Latido mientras suena: corrige la posición y avisa de que la página vive. */
  beat: 5_000,
  /** Lo que se espera a que algo reanudado vuelva a sonar antes de dar paso a otro. */
  resume: 4_000,
  /** Cuánto se espera a la portada antes de publicar sin ella. */
  cover: 400,
  /** Un envío que no contesta se da por perdido. */
  send: 8_000,
};
const KEPT_COVERS = 6;

interface Source {
  info: NowPlayingInfo;
  actions: NowPlayingActions;
  /** Orden en que empezó a sonar; 0 si nunca lo ha hecho. */
  turn: number;
}

const LATE = Symbol('late');
const within = <T>(promise: Promise<T>, ms: number): Promise<T | typeof LATE> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

const seconds = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/** Huella de una portada: distingue dos imágenes sin guardar ninguna. */
export function coverKey(src: string, video: boolean): string {
  let hash = 0x811c9dc5;
  const step = Math.max(1, Math.floor(src.length / 200_000));
  for (let i = 0; i < src.length; i += step) hash = Math.imul(hash ^ src.charCodeAt(i), 0x01000193);
  return `${video ? 'v' : 'm'}${src.length}-${(hash >>> 0).toString(36)}`;
}

export function createNowPlaying(env: NowPlayingEnv) {
  const times = { ...TIMES, ...env.times };
  const sources = new Map<string, Source>();
  const covers = new Map<string, Promise<string | null>>();
  let turns = 0;
  let activeId: string | null = null;
  /** Lo que calló la última pausa de fuera, para reanudarlo junto. */
  const hushed = new Set<string>();
  /** Se está reanudando: vuelve a su puesto, no cuenta como recién empezado. */
  const resuming = new Set<string>();
  let output: NowPlayingOutput | null = null;
  let shown = false;
  /** La portada que el sistema ya tiene. */
  let sentCover: string | null = null;

  /** El próximo latido, por si nadie llama a `tick`. */
  let timer: ReturnType<typeof setTimeout> | null = null;
  let queued = false;
  let sentAt = 0;
  let busy = false;
  let again = false;
  /** Cambia con cada novedad: un envío que esperaba su portada sabe si ya es viejo. */
  let version = 0;

  /** El último que empezó a sonar, entre los que cumplen. */
  const latest = (wanted: (source: Source) => boolean): string | null => {
    let best: string | null = null;
    let turn = 0;
    for (const [id, source] of sources) {
      if (source.turn > turn && wanted(source)) [best, turn] = [id, source.turn];
    }
    return best;
  };

  const pick = (): string | null => {
    const current = activeId && sources.has(activeId) ? activeId : null;
    // Al callar o reanudar varios, unos tardan más que otros: lo enseñado no
    // salta entre ellos (ni el siguiente mando le llega a quien no era).
    if (current && (hushed.size > 0 || resuming.has(current))) return current;
    return latest((source) => source.info.playing) ?? current ?? latest(() => true);
  };

  const hush = () => {
    const playing = [...sources].filter(([, source]) => source.info.playing);
    if (playing.length === 0) return;
    hushed.clear();
    resuming.clear();
    for (const [id] of playing) hushed.add(id);
    for (const [, source] of playing) source.actions.pause();
  };

  const resume = (actions: NowPlayingActions) => {
    const waiting = [...hushed].filter((id) => sources.has(id));
    hushed.clear();
    if (waiting.length === 0) return actions.play();
    for (const id of waiting) {
      resuming.add(id);
      sources.get(id)?.actions.play();
    }
    setTimeout(() => {
      if (resuming.size === 0) return;
      resuming.clear();
      changed();
    }, times.resume);
  };

  /** Al terminar lo que se está haciendo: varios cambios seguidos, un envío. */
  const soon = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      void pump();
    });
  };

  const changed = () => {
    version += 1;
    if (busy) again = true;
    else soon();
  };

  const readyCover = (src: string, video: boolean, key: string): Promise<string | null> => {
    let ready = covers.get(key);
    if (!ready) {
      ready = env.cover(src, video).catch(() => null);
      covers.set(key, ready);
      for (const old of covers.keys()) {
        if (covers.size <= KEPT_COVERS) break;
        covers.delete(old);
      }
    }
    return ready;
  };

  /** Publica lo que suena AHORA. Devuelve si sigue sonando (hace falta latido). */
  const send = async (): Promise<boolean> => {
    activeId = pick();
    if (!activeId) {
      if (shown) {
        shown = false;
        await output?.clear();
      }
      return false;
    }
    output ??= await env.open();

    const seen = version;
    const source = sources.get(activeId);
    if (!source) return true;
    const { info, actions } = source;
    let key: string | null = null;
    let data: string | null = null;
    if (info.cover) {
      key = coverKey(info.cover, !!info.video);
      if (key !== sentCover) {
        const pending = readyCover(info.cover, !!info.video, key);
        const ready = await within(pending, times.cover);
        if (ready === LATE) void pending.then(changed);
        data = ready === LATE ? null : ready;
        if (!data) key = null;
        // Mientras se preparaba cambió algo: este envío ya no vale.
        if (seen !== version) {
          again = true;
          return true;
        }
      }
    }
    const duration = seconds(info.duration());
    const position = seconds(info.position());
    const state: NowPlayingState = {
      id: info.id,
      video: !!info.video,
      title: info.title,
      artist: info.artist ?? '',
      album: info.album ?? '',
      coverKey: key,
      playing: info.playing,
      position: duration ? Math.min(position, duration) : position,
      duration,
      rate: seconds(info.rate ?? 1) || 1,
      canNext: !!actions.next,
      canPrevious: !!actions.previous,
      canSeek: !!actions.seek,
      shuffle: actions.shuffle ? !!info.shuffle : null,
      repeat: actions.repeat ? !!info.repeat : null,
    };
    if ((await within(output.show(state, data, info), times.send)) === LATE) throw new Error('sin respuesta');
    if (data) sentCover = key;
    shown = true;
    return info.playing;
  };

  /** Un envío cada vez y en orden; lo que cambie mientras tanto, en el siguiente. */
  const pump = async (): Promise<void> => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    if (timer) clearTimeout(timer);
    timer = null;
    let alive = false;
    try {
      do {
        again = false;
        alive = await send();
      } while (again);
    } catch (error) {
      // Se rehace todo en el próximo latido: la salida y la portada.
      console.warn('[controles] no se pudo publicar lo que suena', error);
      output = null;
      sentCover = null;
      alive = sources.size > 0;
    } finally {
      busy = false;
      sentAt = Date.now();
    }
    if (again) soon();
    else if (alive) timer = setTimeout(() => void pump(), times.beat);
  };

  return {
    /** Apunta algo que suena (o puede sonar) o actualiza sus datos. */
    publish(id: string, info: NowPlayingInfo, actions: NowPlayingActions): void {
      const before = sources.get(id);
      const starts = info.playing && !before?.info.playing;
      const returns = starts && resuming.delete(id);
      if (starts && !returns) {
        hushed.clear();
        resuming.clear();
      }
      sources.set(id, { info, actions, turn: starts && !returns ? ++turns : (before?.turn ?? 0) });
      changed();
    },

    /** Sus datos son los mismos, pero la posición saltó. */
    refresh(id: string): void {
      if (id === activeId) changed();
    },

    /** Avanza: el latido lo marca lo que suena, que no se frena con Frame oculto. */
    tick(id: string): void {
      if (id === activeId && !busy && Date.now() - sentAt >= times.beat) soon();
    },

    /** Ya no está: otra cosa ocupa su sitio, o nada. */
    release(id: string): void {
      hushed.delete(id);
      resuming.delete(id);
      if (sources.delete(id)) changed();
    },

    /** Lo que se pulsó fuera de Frame, para quien se está enseñando. */
    control(control: MediaControl): void {
      const actions = activeId ? sources.get(activeId)?.actions : undefined;
      if (!actions) return;
      switch (control.action) {
        case 'play':
          resume(actions);
          break;
        case 'pause':
        case 'stop':
          hush();
          break;
        case 'next':
          actions.next?.();
          break;
        case 'previous':
          actions.previous?.();
          break;
        case 'seek':
          if (typeof control.position === 'number') actions.seek?.(control.position);
          break;
        case 'shuffle':
          if (typeof control.on === 'boolean') actions.shuffle?.(control.on);
          break;
        case 'repeat':
          if (typeof control.on === 'boolean') actions.repeat?.(control.on);
          break;
      }
      // Aunque no cambie nada en Frame, el sistema espera la confirmación.
      changed();
    },
  };
}
