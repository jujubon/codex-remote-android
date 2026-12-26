import { Children, isValidElement, useEffect, useId, useRef, useState } from 'react';
import type { ComponentProps, KeyboardEvent, ReactElement, ReactNode } from 'react';
import { CheckIcon, ChevronDownIcon } from './Icons';

interface AssistantSelectProps {
  id?: string;
  'aria-label': string;
  value: string | number;
  disabled?: boolean;
  onValueChange: (value: string) => void;
  children: ReactNode;
}

export function AssistantSelect({ id, 'aria-label': label, value, disabled, onValueChange, children }: AssistantSelectProps) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  const search = useRef({ text: '', time: 0 });
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const options = Children.toArray(children).filter(
    (child): child is ReactElement<ComponentProps<'option'>> => isValidElement(child) && child.type === 'option',
  );
  const selected = options.findIndex(option => String(option.props.value) === String(value));
  const current = selected < 0 ? options.findIndex(option => !option.props.disabled) : selected;

  function placeMenu() {
    const panel = menu.current;
    const anchor = trigger.current?.getBoundingClientRect();
    if (!panel || !anchor) return false;

    const root = getComputedStyle(document.documentElement);
    const safeInset = (side: string) => parseFloat(root.getPropertyValue('--app-safe-' + side)) || 0;
    const viewport = window.visualViewport;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    const viewportTop = viewport?.offsetTop ?? 0;
    // The visual viewport accounts for zoom and the keyboard. System bars can
    // still overlay the layout viewport in an edge-to-edge Android WebView.
    const left = Math.max(viewportLeft, safeInset('left')) + 8;
    const top = Math.max(viewportTop, safeInset('top')) + 8;
    const right = Math.min(viewportLeft + (viewport?.width ?? window.innerWidth), window.innerWidth - safeInset('right')) - 8;
    const bottom = Math.min(viewportTop + (viewport?.height ?? window.innerHeight), window.innerHeight - safeInset('bottom')) - 8;
    if (anchor.bottom <= top || anchor.top >= bottom || anchor.right <= left || anchor.left >= right || right <= left) return false;

    const width = Math.min(Math.max(anchor.width, 192), right - left);
    const maxHeight = 288;
    const gap = 4;
    const spaceBelow = bottom - anchor.bottom - gap;
    const spaceAbove = anchor.top - gap - top;
    const above = spaceBelow < Math.min(maxHeight, panel.childElementCount * 44 + 10) && spaceAbove > spaceBelow;
    const height = Math.min(maxHeight, above ? spaceAbove : spaceBelow);
    if (height < 54) return false;

    panel.style.width = width + 'px';
    panel.style.left = Math.max(left, Math.min(anchor.left, right - width)) + 'px';
    panel.style.maxHeight = height + 'px';
    panel.style.top = above ? 'auto' : anchor.bottom + gap + 'px';
    panel.style.bottom = above ? window.innerHeight - anchor.top + gap + 'px' : 'auto';
    panel.dataset.placement = above ? 'above' : 'below';
    return true;
  }

  useEffect(() => {
    const panel = menu.current;
    if (!open || !panel) return;
    if (disabled) {
      panel.hidePopover();
      return;
    }
    function reposition(event: Event) {
      if (event.target !== panel && panel?.matches(':popover-open') && !placeMenu()) panel.hidePopover();
    }
    const viewport = window.visualViewport;
    document.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    viewport?.addEventListener('resize', reposition);
    viewport?.addEventListener('scroll', reposition);
    return () => {
      document.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      viewport?.removeEventListener('resize', reposition);
      viewport?.removeEventListener('scroll', reposition);
    };
  }, [open, disabled]);

  useEffect(() => {
    const panel = menu.current;
    const option = panel?.children[activeIndex];
    if (!open || !panel || !(option instanceof HTMLElement)) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < panel.scrollTop) panel.scrollTop = top;
    if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight;
  }, [activeIndex, open]);

  function commit(index: number) {
    const option = options[index];
    if (!option || option.props.disabled) return;
    menu.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
    if (index !== current) onValueChange(String(option.props.value));
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (!menu.current?.matches(':popover-open')) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.currentTarget.click();
      }
      return;
    }
    if (event.key === 'Tab') {
      menu.current.hidePopover();
      return;
    }
    const enabled = options.flatMap((option, index) => option.props.disabled ? [] : [index]);
    const position = enabled.indexOf(activeIndex);
    let next: number | undefined;
    switch (event.key) {
      case 'Enter':
      case ' ':
        event.preventDefault();
        commit(activeIndex);
        return;
      case 'ArrowDown': next = enabled[Math.min(position + 1, enabled.length - 1)]; break;
      case 'ArrowUp': next = enabled[Math.max(0, position - 1)]; break;
      case 'Home': next = enabled[0]; break;
      case 'End': next = enabled.at(-1); break;
      default: {
        if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
        const now = Date.now();
        const letter = event.key.toLocaleLowerCase();
        const text = now - search.current.time < 650 ? search.current.text + letter : letter;
        search.current = { text, time: now };
        const ordered = text.length > 1 && position >= 0
          ? [...enabled.slice(position), ...enabled.slice(0, position)]
          : [...enabled.slice(position + 1), ...enabled.slice(0, position + 1)];
        next = ordered.find(index => String(options[index].props.children).toLocaleLowerCase().startsWith(text));
      }
    }
    event.preventDefault();
    if (next !== undefined) setActiveIndex(next);
  }

  if (typeof HTMLElement === 'undefined' || !('showPopover' in HTMLElement.prototype)) {
    return <span className="assistant-select">
      <select id={id} aria-label={label} value={value} disabled={disabled} onChange={event => onValueChange(event.currentTarget.value)}>
        {options.map(option => option.props.title
          ? <option key={option.key} {...option.props}>{option.props.children} · {option.props.title}</option> : option)}
      </select>
      <ChevronDownIcon aria-hidden="true" />
    </span>;
  }

  return <span className="assistant-select">
    <button ref={trigger} id={id} className="assistant-select-trigger" type="button" role="combobox"
      aria-label={label} disabled={disabled} aria-controls={menuId} aria-expanded={open}
      aria-activedescendant={open && activeIndex >= 0 ? menuId + '-' + activeIndex : undefined}
      popoverTarget={menuId} onKeyDown={handleKey}>
      <span>{options[current]?.props.children}</span>
    </button>
    <ChevronDownIcon aria-hidden="true" />
    <span ref={menu} id={menuId} className="assistant-select-menu" role="listbox" aria-label={label} popover="auto"
      onClick={event => event.preventDefault()}
      onBeforeToggle={event => {
        if (event.newState === 'open' && !placeMenu()) event.preventDefault();
      }}
      onToggle={event => {
        const expanded = event.newState === 'open';
        setOpen(expanded);
        if (expanded) {
          const initial = options[current]?.props.disabled ? options.findIndex(option => !option.props.disabled) : current;
          setActiveIndex(initial);
          search.current = { text: '', time: 0 };
          trigger.current?.focus({ preventScroll: true });
        }
      }}>
      {options.map((option, index) => <span id={menuId + '-' + index} key={option.key} className="assistant-select-option"
        role="option" aria-selected={index === current} aria-disabled={option.props.disabled || undefined}
        data-active={index === activeIndex} onClick={() => commit(index)}>
        <CheckIcon aria-hidden="true" /><span>{option.props.children}
          {option.props.title && <small>{option.props.title}</small>}
        </span>
      </span>)}
    </span>
  </span>;
}
