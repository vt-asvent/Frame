import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { tr } from '@/lib/i18n';

/** El título de un apartado y si se mira por semana o por mes. En un teléfono en vertical el selector baja bajo el título (1.1.8): a la derecha se montaba sobre él. */
export function PeriodHeader({ title, scope, onScope }: { title: string; scope: 'week' | 'month'; onScope: (scope: 'week' | 'month') => void }) {
  return (
    <div className="relative flex flex-col items-center justify-center gap-3 sm:flex-row">
      <h3 className="text-xl font-semibold text-primary">{title}</h3>
      <div className="sm:absolute sm:right-0">
        <Tabs value={scope} onValueChange={(value) => onScope(value as 'week' | 'month')}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="week">{tr('Semana')}</TabsTrigger>
            <TabsTrigger value="month">{tr('Mes')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
    </div>
  );
}
