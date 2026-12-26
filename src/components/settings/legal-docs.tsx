import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { format, parseISO } from 'date-fns';
import { LoaderCircle } from 'lucide-react';
import LegalDocument from '@/components/settings/LegalDocument';
import EchoWord from '@/components/shared/EchoWord';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { accountCode } from '@/lib/account-code';
import { dateLocale, isClassicLang, tr, useLang } from '@/lib/i18n';
import { INFO_VERSION, SUPPORT_DATE, SUPPORT_VERSION, TERMS_DATE, TERMS_VERSION } from '@/lib/legal/versions';
import { APP_VERSION, BUILD_DATE } from '@/lib/version';

// ============================================================
// Los tres documentos de la app, con los datos de esta instalación ya puestos.
// El texto vive en src/lib/legal/* como Markdown y lo pinta <LegalDocument />.
//
// Están en español, que es el que manda (cláusula 29), y en inglés. En los
// demás idiomas se abre el inglés, y se dice.
// ============================================================

export interface LegalDoc {
  key: 'info' | 'terms' | 'support';
  label: string;
  title: string;
  subtitle: string;
  load: () => Promise<string>;
}

export function useLegalDocs(profileId: string | undefined): LegalDoc[] {
  // El idioma también: al cambiarlo en Ajustes, los documentos cambian con él.
  const lang = useLang();
  return useMemo(() => {
    const english = lang !== 'es';
    const appVersion = APP_VERSION;
    const installId = accountCode(profileId) ?? tr('sin identificador');
    const stamp = (date: string) => format(parseISO(date), tr('d \'de\' MMMM \'de\' yyyy'), { locale: dateLocale() });
    return [
      {
        key: 'info',
        label: tr('Información del sistema'),
        title: tr('Información y novedades'),
        subtitle: tr('Frame {appVersion} · documento versión {INFO_VERSION}', { appVersion, INFO_VERSION }),
        load: async () => {
          const data = { appVersion, installId, releaseDate: stamp(BUILD_DATE), termsDate: stamp(TERMS_DATE) };
          return english ? (await import('@/lib/legal/info-en')).infoDocumentEn(data) : (await import('@/lib/legal/info')).infoDocument(data);
        },
      },
      {
        key: 'terms',
        label: tr('Términos de servicio'),
        title: tr('Términos, condiciones y privacidad'),
        subtitle: tr('Versión {TERMS_VERSION} · Legislación peruana · Ley N.º 29733 y Ley N.º 29571', { TERMS_VERSION }),
        load: async () => {
          const data = { appVersion, effectiveDate: stamp(TERMS_DATE) };
          return english ? (await import('@/lib/legal/terms-en')).termsDocumentEn(data) : (await import('@/lib/legal/terms')).termsDocument(data);
        },
      },
      {
        key: 'support',
        label: tr('Reportar un error'),
        title: tr('Soporte y reporte de errores'),
        subtitle: tr('Versión {SUPPORT_VERSION} · Incluye el puerto seguro para vulnerabilidades', { SUPPORT_VERSION }),
        load: async () => {
          const data = { appVersion, installId, effectiveDate: stamp(SUPPORT_DATE) };
          return english ? (await import('@/lib/legal/support-en')).supportDocumentEn(data) : (await import('@/lib/legal/support')).supportDocument(data);
        },
      },
    ];
  }, [profileId, lang]);
}

function LegalBody({ load }: { load: () => Promise<string> }) {
  const [markdown, setMarkdown] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void load()
      .then((text) => alive && setMarkdown(text))
      .catch(() => alive && setMarkdown(tr('No se pudo abrir el documento.')));
    return () => {
      alive = false;
    };
  }, [load]);
  if (markdown === null) {
    return (
      <div className="flex h-40 items-center justify-center">
        <LoaderCircle className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }
  return <LegalDocument markdown={markdown} />;
}

/** El recuadro de un documento. `children`: lo que lo abre. */
export function LegalDialog({ doc, children }: { doc: LegalDoc; children: ReactNode }) {
  const lang = useLang();
  return (
    <Dialog>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="shrink-0 px-6 pb-4 pt-6 relative overflow-hidden">
          <EchoWord word={doc.title.split(' ')[0].replace(',', '')} />
          <DialogTitle className="text-center text-xl font-bold text-primary">{doc.title}</DialogTitle>
          <p className="text-center text-[11px] text-muted-foreground">{doc.subtitle}</p>
          {!isClassicLang(lang) && <p className="text-center text-[11px] text-muted-foreground">{tr('Este documento solo está en español y en inglés; manda el español.')}</p>}
        </DialogHeader>
        <div aria-hidden className="mx-6 h-px shrink-0 bg-border" />
        {/* Scroll nativo, no ScrollArea: son documentos de decenas de páginas y aquí hace falta una barra VISIBLE que
            diga cuánto queda por leer. */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <LegalBody load={doc.load} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
