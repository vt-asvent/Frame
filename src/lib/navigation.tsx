import * as React from 'react';

// ============================================================
// Las pantallas de Frame. La ruta va detrás de la almohadilla
// (`#/tareas?highlightTaskId=…`): la página es siempre la misma, y atrás y
// adelante funcionan como en cualquier sitio.
// ============================================================

interface Place {
  pathname: string;
  search: string;
  /** Lo que se le deja dicho a la pantalla a la que se va. */
  state: unknown;
}

/** Con o sin barra al final es la misma pantalla: la llevan los avisos y las listas que guardaron versiones viejas. */
const read = (): Place => {
  const [path, query] = window.location.hash.slice(1).split(/\?(.*)/s);
  return { pathname: path.replace(/\/+$/, '') || '/', search: query ? `?${query}` : '', state: window.history.state };
};

const PlaceContext = React.createContext<Place>({ pathname: '/', search: '', state: null });
let changed = (): void => undefined;

export function Router({ children }: { children: React.ReactNode }) {
  const [place, setPlace] = React.useState(read);
  React.useLayoutEffect(() => {
    // Sin prisa: la pantalla de antes sigue ahí hasta que la nueva está lista, y no un hueco.
    changed = () => React.startTransition(() => setPlace(read()));
    window.addEventListener('popstate', changed);
    return () => window.removeEventListener('popstate', changed);
  }, []);
  return <PlaceContext.Provider value={place}>{children}</PlaceContext.Provider>;
}

/** Va a una pantalla. `replace`: sin dejar la de ahora detrás. */
export function navigate(href: string, { replace = false, state = null }: { replace?: boolean; state?: unknown } = {}): void {
  window.history[replace ? 'replaceState' : 'pushState'](state, '', `#${href}`);
  changed();
}

export const useLocation = (): Place => React.useContext(PlaceContext);
export const usePathname = (): string => useLocation().pathname;

export function useSearchParams(): URLSearchParams {
  const { search } = useLocation();
  return React.useMemo(() => new URLSearchParams(search), [search]);
}

/** Ir a otra pantalla en cuanto se pinta, sin que se pueda volver a esta. */
export function Navigate({ to }: { to: string }) {
  React.useEffect(() => navigate(to, { replace: true }), [to]);
  return null;
}

const Link = React.forwardRef<HTMLAnchorElement, React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }>(({ href, onClick, ...props }, ref) => (
  <a
    {...props}
    ref={ref}
    href={`#${href}`}
    onClick={(event) => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault(); // También con Ctrl o Mayús: Frame no tiene otras pestañas.
      const { pathname, search } = read();
      navigate(href, { replace: pathname + search === href });
    }}
  />
));
Link.displayName = 'Link';
export default Link;
