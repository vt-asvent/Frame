import { nativeStore } from '@/lib/safe-storage';

// ============================================================
// La 2.0.4 y la 2.0.5 podían leer su propia página en otra codificación, y lo
// que se guardaba en ese rato quedaba con las letras cambiadas: «MatemÃ¡tica».
// Es UTF-8 leído como windows-1252, y tiene vuelta atrás exacta. Solo se carga,
// una vez, para quien estrenó el almacén de Frame con ellas (main.tsx).
// ============================================================

/** Cómo enseña windows-1252 los bytes 80 a 9f; los demás, tal cual. */
const HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const NEXT = `[${HIGH}\u0080-\u00bf]`;
const LETTERS = new RegExp(`[\u00c2-\u00df]${NEXT}|[\u00e0-\u00ef]${NEXT}{2}|[\u00f0-\u00f4]${NEXT}{3}`, 'g');
/** Lo que nadie escribe a propósito: una tilde, una letra rusa, unas comillas, un emoji o dos letras japonesas así leídas. Sin nada
 *  de esto no se toca: en «voilà »», con su espacio duro, hay tres letras seguidas que también podrían ser una mal leída. */
const SIGN = new RegExp(`[ÂÃÐÑ]${NEXT}|â€${NEXT}|ðŸ|(?:[\u00e3-\u00e9]${NEXT}{2}){2}`);
const decoder = new TextDecoder();
const byteOf = (letter: string) => { const at = HIGH.indexOf(letter); return at < 0 ? letter.charCodeAt(0) : 0x80 + at; };

const mendString = (text: string): string =>
  SIGN.test(text) ? text.replace(LETTERS, (letter) => { const right = decoder.decode(Uint8Array.from(letter, byteOf)); return right.includes('\ufffd') ? letter : right; }) : text;
/** En un JSON, texto por texto: el que está mal no dice nada del de al lado. */
export const mend = (text: string): string => (/^[[{"]/.test(text) ? text.replace(/"(?:[^"\\]|\\.)*"/g, mendString) : mendString(text));

export function mendLetters(): void {
  for (const key of Object.keys(localStorage)) {
    if (/^(sync|lastSynced|aether-auth)/.test(key)) continue; // las cuentas de la sincronización dicen lo que hay en la nube
    const text = localStorage.getItem(key) ?? '';
    const right = mend(text);
    if (right !== text) localStorage.setItem(key, right);
  }
  if (nativeStore()?.confirmar()) localStorage.setItem('lettersMended', '1');
}
