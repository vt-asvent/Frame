import { useState, type Ref } from 'react';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { LegalDialog, useLegalDocs } from '@/components/settings/legal-docs';
import { acceptTerms } from '@/lib/terms-acceptance';
import { tr } from '@/lib/i18n';

/** «Acepto los Términos y la Política de Privacidad», con su casilla y el texto a un clic. */
export function TermsBox({ agreed, onAgree, disabled, box }: { agreed: boolean; onAgree: (agreed: boolean) => void; disabled?: boolean; box?: Ref<HTMLButtonElement> }) {
  const terms = useLegalDocs(undefined).find((doc) => doc.key === 'terms')!;
  const [before, after] = tr('Acepto los {link}', { link: '|' }).split('|');
  return (
    <div className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
      <Checkbox ref={box} id="terms" checked={agreed} onCheckedChange={(value) => onAgree(value === true)} disabled={disabled} className="mt-0.5" />
      <span>
        <label htmlFor="terms" className="cursor-pointer">{before}</label>
        <LegalDialog doc={terms}>
          <button type="button" className="text-primary underline-offset-2 hover:underline">{tr('Términos y la Política de Privacidad')}</button>
        </LegalDialog>
        {after}
      </span>
    </div>
  );
}

/** A quien entra en un equipo donde la casilla la marcó otra persona. */
export default function TermsGate({ uid }: { uid: string }) {
  const [open, setOpen] = useState(true);
  const [agreed, setAgreed] = useState(false);
  return (
    <AlertDialog open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr('Falta un paso')}</AlertDialogTitle>
          <AlertDialogDescription>{tr('Para continuar, marca que aceptas los Términos y la Política de Privacidad.')}</AlertDialogDescription>
        </AlertDialogHeader>
        <TermsBox agreed={agreed} onAgree={setAgreed} />
        <AlertDialogFooter>
          <Button
            disabled={!agreed}
            onClick={() => {
              void acceptTerms(uid);
              setOpen(false);
            }}
          >
            {tr('Continuar')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
