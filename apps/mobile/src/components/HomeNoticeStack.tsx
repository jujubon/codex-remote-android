import { createContext, useContext, useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const NoticeStack = createContext<HTMLElement | null>(null);

export function HomeNoticeStack({ children, notice }: { children: ReactNode; notice?: ReactNode }) {
  const [stack, setStack] = useState<HTMLDivElement | null>(null);
  return <NoticeStack.Provider value={stack}>
    <div className="home-page">
      {children}
      <div className="home-floating" ref={setStack}>{notice}</div>
    </div>
  </NoticeStack.Provider>;
}

export function FloatingNotice({ children }: { children: ReactNode }) {
  const stack = useContext(NoticeStack);
  return stack ? createPortal(children, stack) : null;
}

export function useHomeNoticeClearance(ref: RefObject<HTMLElement | null>) {
  const stack = useContext(NoticeStack);
  useLayoutEffect(() => {
    const footer = ref.current;
    if (!stack || !footer) return;
    const measure = () => stack.style.setProperty('--home-footer-height', `${footer.offsetHeight}px`);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(footer);
    return () => { observer?.disconnect(); stack.style.removeProperty('--home-footer-height'); };
  }, [ref, stack]);
}
