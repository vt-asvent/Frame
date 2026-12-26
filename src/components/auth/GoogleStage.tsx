import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cancelGoogleAuth, reopenGoogleAuth, type GoogleAuthStage } from '@/lib/google/auth';
import { tr } from '@/lib/i18n';

/** Qué está pasando mientras Google está en el navegador: sin esto, el círculo girando no dice si hay que esperar o volver a intentarlo. */
export const GoogleStage = ({ stage, children }: { stage: GoogleAuthStage; children: ReactNode }) => (
  <div role="status" aria-live="polite" className="space-y-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5 text-center">
    <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>
    {stage !== 'finishing' && (
      <div className="flex items-center justify-center gap-2">
        {stage === 'browser' && (
          <Button type="button" size="sm" variant="outline" className="h-9" onClick={reopenGoogleAuth}>
            {tr('Volver a abrir Google')}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" className="h-9" onClick={cancelGoogleAuth}>
          {tr('Cancelar')}
        </Button>
      </div>
    )}
  </div>
);
