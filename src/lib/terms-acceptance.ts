import { format, parseISO } from 'date-fns';
import { TERMS_DATE, TERMS_VERSION } from '@/lib/legal/versions';
import { dateLocale, inBothLangs, pickLang, tr } from '@/lib/i18n';
import { logNotification } from '@/lib/notification-log';
import { safeRead, safeWrite } from '@/lib/safe-storage';
import { getSupabase } from '@/lib/supabase/client';

// ============================================================
// Lo que los Términos prometen de sí mismos: se aceptan marcando una casilla la
// primera vez que se entra en un equipo (3.2), de cada cuenta consta qué
// versión aceptó y cuándo (3.3), y si cambian, Frame lo dice (19).
// ============================================================

interface Acceptance {
  version: string;
  at: string;
}
const ACCEPTED = 'termsAccepted';
const SEEN = 'termsSeen';

/** La de este equipo, si ya se aceptaron en él. */
export const termsAccepted = (): Acceptance | null => safeRead<Acceptance | null>(ACCEPTED, null);

export function acceptTerms(): void {
  if (!termsAccepted()) safeWrite(ACCEPTED, { version: TERMS_VERSION, at: new Date().toISOString() } satisfies Acceptance);
}

/** Con la sesión de una cuenta abierta: queda apuntado con ella. Si no se pudo, la próxima vez. */
export async function recordAcceptance(user: { user_metadata?: Record<string, unknown> }): Promise<void> {
  const mine = termsAccepted();
  if (!mine || (user.user_metadata?.terms as Acceptance | undefined)?.version === mine.version) return;
  await getSupabase()?.auth.updateUser({ data: { terms: mine } }).catch(() => undefined);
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
