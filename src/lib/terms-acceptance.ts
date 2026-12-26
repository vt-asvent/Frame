import { format, parseISO } from 'date-fns';
import { TERMS_DATE, TERMS_VERSION } from '@/lib/legal/versions';
import { dateLocale, inBothLangs, pickLang, tr } from '@/lib/i18n';
import { logNotification } from '@/lib/notification-log';
import { safeRead, safeWrite } from '@/lib/safe-storage';
import { getSupabase } from '@/lib/supabase/client';

// ============================================================
// Lo que los Términos prometen de sí mismos: se aceptan marcando una casilla la
// primera vez que se entra en un equipo (3.2), de cada persona consta qué
// versión aceptó y cuándo (3.3), y si cambian, Frame lo dice (19).
// ============================================================

interface Acceptance {
  version: string;
  at: string;
}
/** Lo que aceptó cada persona, con lo suyo. */
const keyOf = (uid: string) => `termsAccepted_${uid}`;
/** La casilla de la entrada: cuándo se marcó, hasta saber quién era; después, `true`. */
const BOX = 'termsBox';
const SEEN = 'termsSeen';

const acceptNow = (): Acceptance => ({ version: TERMS_VERSION, at: new Date().toISOString() });
const acceptedBy = (uid: string): Acceptance | null => safeRead<Acceptance | null>(keyOf(uid), null);

/** ¿Se enseña la casilla en la entrada? Solo mientras nadie los haya aceptado en este equipo. */
export const showsTermsBox = (): boolean => safeRead<unknown>(BOX, null) !== true;

/** Alguien entró por la pantalla de acceso desde que Frame está abierta. */
let entered = false;
export function enterWithTerms(ticked: boolean): void {
  entered = true;
  if (ticked) safeWrite(BOX, acceptNow());
}

/** Se abrió lo de esta persona: la casilla recién marcada es suya. `false`: entró, y la había marcado otra; falta la suya. */
export function hasAccepted(uid: string): boolean {
  const box = safeRead<Acceptance | true | null>(BOX, null);
  if (box && box !== true && safeWrite(keyOf(uid), box)) safeWrite(BOX, true);
  return !entered || acceptedBy(uid) !== null;
}

/** Con la sesión de una cuenta abierta: queda apuntado con ella. Si no se pudo, la próxima vez. */
export async function recordAcceptance(user: { id: string; user_metadata?: Record<string, unknown> }): Promise<void> {
  const theirs = user.user_metadata?.terms as Acceptance | undefined;
  hasAccepted(user.id);
  if (!acceptedBy(user.id) && theirs?.version) safeWrite(keyOf(user.id), theirs);
  const mine = acceptedBy(user.id);
  // Quien usa Windows y Android puede haber aceptado dos: queda la más nueva.
  if (mine && !(Number(theirs?.version) >= Number(mine.version))) await getSupabase()?.auth.updateUser({ data: { terms: mine } }).catch(() => undefined);
}

/** Los acepta ya dentro (TermsGate). */
export async function acceptTerms(uid: string): Promise<void> {
  safeWrite(keyOf(uid), acceptNow());
  const user = (await getSupabase()?.auth.getSession())?.data.session?.user;
  if (user?.id === uid) await recordAcceptance(user);
}

/** Una vez por cada texto nuevo, en la campana. Quien acaba de llegar no tiene nada anterior con qué compararlo. */
export function noticeNewTerms(): void {
  const seen = safeRead<string | null>(SEEN, null);
  if (seen === TERMS_VERSION) return;
  safeWrite(SEEN, TERMS_VERSION);
  if (seen === null) return;
  const texts = inBothLangs(() => ({
    title: tr('Cambiaron los Términos y la Política de Privacidad'),
    detail: tr('La versión {version} rige desde el {fecha}. Los lees al final de Ajustes, en «Términos de servicio».', { version: TERMS_VERSION, fecha: format(parseISO(TERMS_DATE), tr('d \'de\' MMMM \'de\' yyyy'), { locale: dateLocale() }) }),
  }));
  logNotification({ id: `terminos-${TERMS_VERSION}`, kind: 'aviso', ...pickLang(texts)!, texts, route: '/settings' });
}
