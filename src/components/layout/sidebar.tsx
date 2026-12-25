import { IS_ANDROID } from '@/lib/platform';
import type { UserProfile } from '@/types';
import { SidebarContent } from './SidebarContent';
import { useCourse } from '@/context/CourseContext';
import { cn } from '@/lib/utils';

export default function Sidebar({ userProfile }: { userProfile: UserProfile | null }) {
  const { isSidebarCollapsed } = useCourse();

  return (
    <aside
      className={cn(
        // En Android, `lg` y no `md`: la Tab S10 FE en vertical ronda los 960 px, y ahí la barra fija se comía un cuarto del
        // ancho. En vertical se abre como panel; en horizontal vuelve a estar siempre a la vista.
        IS_ANDROID ? 'hidden lg:flex lg:flex-col border-r transition-[width] duration-300 ease-in-out' : 'hidden md:flex md:flex-col border-r transition-[width] duration-300 ease-in-out',
        isSidebarCollapsed ? (IS_ANDROID ? 'lg:w-[68px]' : 'md:w-[68px]') : IS_ANDROID ? 'lg:w-[250px]' : 'md:w-[250px]'
      )}
    >
      <SidebarContent userProfile={userProfile} collapsed={isSidebarCollapsed} />
    </aside>
  );
}
