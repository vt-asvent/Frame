import type { NativeEvent, NativeSound } from '@/lib/sound-engine';

// En Windows la música la pone el <audio> de la página. En Android, un motor del sistema: su versión de este archivo.
export const nativeAudio: NativeSound | null = null;
/** Lo que cuenta el motor. */
export const onNativePlayback = (_listener: (event: NativeEvent) => void) => (): void => undefined;
