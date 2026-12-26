import { useEffect, useState } from 'react';
import PageLoader from '@/components/layout/PageLoader';
import { tr } from '@/lib/i18n';
import type { nativeStore } from '@/lib/safe-storage';

/**
 * Otro programa (un antivirus, una copia de seguridad) tiene cogidos los datos de Frame. Abrir sin ellos parecería una Frame
 * vacía, y lo que se guardara iría encima: se espera, y en cuanto los suelte se abre sola. Sin `store`, el programa no los
 * puso en la página: se dice, y no se toca nada.
 */
export default function WaitingForData({ store }: { store: ReturnType<typeof nativeStore> }) {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const retry = window.setInterval(() => store?.releer() && window.location.reload(), 700);
    const say = window.setTimeout(() => setLong(true), 4000);
    return () => {
      window.clearInterval(retry);
      window.clearTimeout(say);
    };
  }, [store]);
  return (
    <>
      <PageLoader />
      {long && (
        <p role="status" className="fixed inset-x-0 bottom-16 mx-auto max-w-md px-6 text-center text-sm text-muted-foreground">
          {store
            ? tr('Otro programa (quizá el antivirus) está usando los datos de Frame. Se abrirá sola en cuanto termine.')
            : tr('Frame no encontró tus datos y prefirió no abrirse vacía. Siguen en su sitio: ciérrala y vuelve a abrirla.')}
        </p>
      )}
    </>
  );
}
