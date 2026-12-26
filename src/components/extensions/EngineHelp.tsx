import { useState } from 'react';
import { Download, LoaderCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { downloadEngineInstaller, engineError } from '@/lib/extensions/engine-app';
import { errorText, tr } from '@/lib/i18n';

/** En «Añadir música», qué le falta al programa de las descargas y qué se puede hacer. (Android tiene el suyo: allí es otra app.) */
export default function EngineHelp({ id, name, down, check, note }: { id: string; name: string; down: boolean; check: () => void; note: (text: string) => void }) {
  const error = engineError(id);
  /** «Descargar»: Frame baja el instalador oficial (firma comprobada) a Descargas; al instalarlo, se conecta solo. */
  const [fetching, setFetching] = useState(false);
  const fetchProgram = async () => {
    setFetching(true);
    note(tr('Descargando {name}…', { name }));
    try {
      await downloadEngineInstaller(id, name);
      note(tr('{name} quedó en Descargas: ábrelo, instálalo y Frame se conectará solo.', { name }));
    } catch (e) {
      note(tr('No se pudo descargar {name}: {error}', { name, error: errorText(e).slice(0, 140) }));
    } finally {
      setFetching(false);
    }
  };
  return (
    <>
      <span className="min-w-0 flex-1">
        {error === 'store'
          ? tr('Pulsa «Descargar», instala {name} y Frame se conectará solo. (La versión de la Microsoft Store no instala programas por su cuenta.)', { name })
          : error
            ? `${tr('{name} no se pudo instalar solo. Pulsa «Descargar», instálalo y Frame se conectará solo.', { name })} ${tr('Último intento: {error}', { error: errorText(error) })}`
            : down
              ? tr('{name} no responde en este equipo. Frame lo vuelve a intentar solo; la cola sigue donde iba.', { name })
              : tr('{name} necesita ponerse al día y aún no se pudo. Frame lo vuelve a intentar solo; la cola sigue donde iba.', { name })}
      </span>
      {error && (
        <Button size="sm" className="h-7 shrink-0 px-2.5 text-[11px]" onClick={() => void fetchProgram()} disabled={fetching}>
          {fetching ? <LoaderCircle className="mr-1 h-3 w-3 animate-spin" /> : <Download className="mr-1 h-3 w-3" />}
          {tr('Descargar')}
        </Button>
      )}
      {error !== 'store' && (
        <Button size="sm" variant="ghost" className="h-6 shrink-0 px-2 text-[11px]" onClick={check}>
          <RefreshCw className="mr-1 h-3 w-3" />
          {tr('Reintentar')}
        </Button>
      )}
    </>
  );
}
