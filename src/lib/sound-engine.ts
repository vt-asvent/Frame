// ============================================================
// Quién pone el sonido de la música: el <audio> de la página o, en Android, un motor del sistema que sigue con la pantalla
// apagada y con Frame cerrada (native-player.ts). Aquí, lo que los dos se dicen.
// ============================================================

/** Lo que el reproductor usa de quien suena: el <audio> de la página o el motor de Android. */
export type Engine = Pick<HTMLAudioElement, 'currentTime' | 'duration' | 'paused' | 'playbackRate' | 'play' | 'pause'>;

export interface NativeTrack {
  id: string;
  /** Dónde está su archivo. */
  path: string;
  title: string;
  artist: string;
}

export interface NativeEvent {
  /**
   * `state`: cómo va · `ended`: terminó · `error`: no se pudo abrir · `next`/`previous`: lo pidió el aviso ·
   * `idle`: el motor está apagado · `heard`: lo que sonó sin que la página mirase.
   */
  t: 'state' | 'ended' | 'error' | 'next' | 'previous' | 'idle' | 'heard';
  seq?: number;
  /** El motor ya siguió solo: a la página solo le queda enterarse. */
  alone?: boolean;
  id?: string;
  /** Milisegundos. */
  pos?: number;
  dur?: number;
  playing?: boolean;
  /** Cuántas veces más se repite la canción en curso (-1: siempre). */
  rep?: number;
  /** Solo en la respuesta a `query`: lo que la página dejó dicho y los ids de la cola, desde la que suena. */
  ui?: string;
  queue?: string[];
  /** Con `heard`: la tanda y, por escucha, id, segundos, duración, lo que la página había dejado dicho y si terminó. */
  batch?: string;
  list?: [id: string, seconds: number, duration: number, ui: string, done: boolean][];
}

export interface NativeSound extends Engine {
  track: NativeTrack | null;
  paused: boolean;
  volume: number;
  /** Carga una canción y la deja sonando o en pausa. `cover`: la ruta de su portada, o ''. */
  load(track: NativeTrack, options: { play: boolean; cover: string }): Promise<void>;
  /** La página se pone al día con lo que el motor ya tiene (siguió sin ella): no se le manda nada. */
  adopt(track: NativeTrack, event: NativeEvent): void;
  /** Pone al día el avance con lo que cuenta el motor. */
  apply(event: NativeEvent): void;
  /** Las que seguirían si la página no está para decidir, cuántas veces se repite esta y lo que quiere recordar al volver. */
  setUpcoming(list: NativeTrack[], repeat: number, ui: string): void;
  /** ¿Qué suena? Contesta por donde todo lo demás. */
  query(): void;
  /** Esa tanda de escuchas ya está apuntada. */
  took(batch: string): void;
  stop(): void;
}
