import type { ReactNode } from 'react';

/** Una cifra con su nombre encima. `main`: la que importa, en el color de Frame. */
export const Stat = ({ label, main, children }: { label: string; main?: boolean; children: ReactNode }) => (
  <div>
    <p className="text-[10px] text-muted-foreground">{label}</p>
    <p className={`font-headline text-2xl font-bold tabular-nums ${main ? 'text-primary' : 'text-foreground'}`}>{children}</p>
  </div>
);
