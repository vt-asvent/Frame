import { isTauri } from '@tauri-apps/api/core';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { DriveLogo } from '@/components/integrations/DriveIcon';
import GoogleEmbed from '@/components/integrations/GoogleEmbed';
import { navigate } from '@/lib/navigation';
import { tr } from '@/lib/i18n';
import { useSyncFiles } from '@/lib/sync-files';

// Interfaz "Drive" (1.8.0): el Google Drive REAL incrustado, a sangre, igual
// que Classroom y Gmail, con la cuenta por la que se sincronizan los archivos.
// Sale en el menú (bajo Classroom) con «Sincronizar datos» encendido.
export default function DrivePage() {
  const files = useSyncFiles();

  const notice = (text: string, action?: { label: string; href: string }) => (
    <Card className="mx-4 my-auto flex flex-wrap items-center gap-3 p-4 md:mx-8">
      <DriveLogo className="h-7 w-7 shrink-0" />
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">{text}</p>
      {action && (
        <Button size="sm" variant="outline" onClick={() => navigate(action.href)}>
          {action.label}
        </Button>
      )}
    </Card>
  );

  return (
    <div className="flex h-full min-h-0 flex-col py-4">
      {!isTauri()
        ? notice(tr('El recuadro de Drive integrado está disponible en la app de escritorio Frame.'))
        : !files?.on
          ? notice(tr('Tu Drive aparece aquí con «Sincronizar datos» activado.'), { label: tr('Abrir Ajustes'), href: '/settings' })
          : (
            <Card className="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-none border-x-0">
              <GoogleEmbed kind="drive" account={files.email} heightClass="min-h-0 flex-1" />
            </Card>
          )}
    </div>
  );
}
