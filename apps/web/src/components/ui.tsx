import clsx from 'clsx';
import { AlertTriangle, Ban, Check, Loader2, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { beside } from '../lib/beside';

export const cx = clsx;

/*
 * The component kit (index.css says how things look, and why). Everything here is ink: square,
 * uncoloured, one typeface. Colour belongs to the models.
 */

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const BTN: Record<Variant, string> = {
  primary: 'bg-inv-bg text-inv-fg hover:bg-ink-2',
  secondary: 'bg-plate text-ink shadow-[inset_0_0_0_1px_var(--line-strong)] hover:shadow-[inset_0_0_0_2px_var(--ink)]',
  ghost: 'text-ink-2 hover:bg-well hover:text-ink',
  danger: 'bg-danger text-on-danger hover:opacity-90',
};
export const btn = (variant: Variant = 'secondary', size: 'sm' | 'md' = 'md') =>
  cx('inline-flex shrink-0 items-center justify-center gap-2 font-[580] whitespace-nowrap select-none disabled:opacity-40', size === 'sm' ? 'h-8 px-3 text-[14px]' : 'h-10 px-4 text-[15px]', BTN[variant]);

export function Button({ variant = 'secondary', size = 'md', loading, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; loading?: boolean }) {
  return (
    <button {...rest} disabled={rest.disabled || loading} className={cx(btn(variant, size), className)}>
      {loading && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

/**
 * For the few actions that cannot be undone (resetting a token kills the old one at once):
 * the first press arms the button and says what will happen; a second press within 4 seconds
 * does it. No dialog, no browser confirm, and your hand stays where it was.
 */
export function ArmedButton({ armedLabel, onFire, children, className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & { armedLabel: ReactNode; onFire: () => void; size?: 'sm' | 'md'; variant?: Variant }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <Button
      {...rest}
      variant={armed ? 'danger' : rest.variant}
      className={className}
      aria-live="polite"
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onFire();
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? armedLabel : children}
    </Button>
  );
}

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'ink';
const TONE: Record<Tone, string> = { neutral: 'text-ink-3', ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', ink: 'bg-inv-bg px-2 text-inv-fg' };
const TONE_ICON: Partial<Record<Tone, typeof Check>> = { ok: Check, warn: AlertTriangle, danger: Ban };

/** A word about a state. States carry an icon as well, so none rests on colour alone. */
export function Badge({ tone = 'neutral', children, className, title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  const Icon = TONE_ICON[tone];
  return (
    <span title={title} className={cx('inline-flex max-w-full shrink-0 items-center gap-1 truncate text-[14px] leading-5 font-[560]', TONE[tone], className)}>
      {Icon && <Icon className="size-3.5 shrink-0" strokeWidth={2.4} />}
      {children}
    </span>
  );
}

const field = 'w-full bg-plate px-3 text-[15px] text-ink shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none placeholder:text-ink-3 focus:shadow-[inset_0_0_0_2px_var(--ink)] disabled:opacity-50 aria-invalid:shadow-[inset_0_0_0_2px_var(--danger)]';
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(field, 'h-10', p.className)} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cx(field, 'py-2.5 leading-[22px]', p.className)} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(field, 'h-10 pr-8', p.className)} />;

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block space-y-1.5', className)}>
      <span className="caption block">{label}</span>
      {children}
      {hint && <span className="block text-[13px] leading-[18px] text-ink-3">{hint}</span>}
    </label>
  );
}

/** A sheet over the page. */
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const back = document.activeElement as HTMLElement | null;
    // Fields with autoFocus have already taken the focus; otherwise the dialog itself does.
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return onClose();
      if (e.key !== 'Tab' || !ref.current) return;
      const all = [...ref.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), textarea, select, [tabindex="0"]')].filter((x) => x.offsetParent);
      if (!all.length) return;
      const edge = e.shiftKey ? all[0] : all[all.length - 1];
      if (document.activeElement === edge || !ref.current.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? all[all.length - 1] : all[0]).focus();
      }
    };
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('keydown', k);
      back?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!open) return null;
  // On the page itself: what lies over a part of the page would stay over the dialog too.
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-scrim p-4 pt-[8vh]" onMouseDown={onClose}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal aria-label={typeof title === 'string' ? title : undefined} className={cx('rise w-full bg-sheet shadow-over outline-none', wide ? 'max-w-4xl' : 'max-w-lg')} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3 px-6 pt-5">
          <h2 className="min-w-0 flex-1 text-[22px] leading-7">{title}</h2>
          <CloseButton onClick={onClose} />
        </div>
        <div className="px-6 pt-4 pb-6">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export const CloseButton = ({ onClick, label = 'Close', className }: { onClick: () => void; label?: string; className?: string }) => (
  <button onClick={onClick} className={cx('-mt-1 -mr-2 grid size-9 shrink-0 place-items-center text-ink-3 hover:bg-well hover:text-ink', className)} aria-label={label} title={label}>
    <X className="size-5" strokeWidth={1.75} />
  </button>
);

/** A two-to-four way choice where every option is visible. */
export function Rocker<T extends string>({ value, onChange, options, className, label }: { value: T; onChange: (v: T) => void; options: { id: T; label: ReactNode; testId?: string }[]; className?: string; label?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cx('inline-flex h-10 bg-plate shadow-[inset_0_0_0_1px_var(--line-strong)]', className)}>
      {options.map((o) => (
        <button type="button" key={o.id} role="radio" aria-checked={value === o.id} data-testid={o.testId} onClick={() => onChange(o.id)} className={cx('px-4 text-[14px] font-[560]', value === o.id ? 'bg-inv-bg text-inv-fg' : 'text-ink-2 hover:text-ink')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** An ordinary page. */
export function Page({ children }: { children: ReactNode }) {
  return (
    <div className="scrollbar-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-[1080px] px-4 pt-9 pb-20 max-sm:pt-5 md:px-8">{children}</div>
    </div>
  );
}

/** Nothing here yet: says what would be here and how it gets here. */
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="max-w-xl py-10">
      <div className="text-[20px] leading-7 font-[600]">{title}</div>
      {children && <div className="mt-1.5 text-[15px] text-ink-2">{children}</div>}
    </div>
  );
}

export const Spinner = ({ className }: { className?: string }) => <Loader2 className={cx('size-4 animate-spin text-ink-3', className)} />;

// ───────────── toasts ─────────────
/*
 * A toast is a strip of ink above the tray (--tray is its height). The latest replaces the one before
 * it, so they never pile up over what you are working on; Ctrl+Z still goes back through all of them.
 * Only an error waits beside it until you have seen it.
 * A change you can take back comes with Undo instead of a confirm dialog before it: confirming
 * is friction on every action, undo is only paid for when you need it.
 */
type ToastKind = 'ok' | 'error' | 'info';
type ToastOpts = { action?: { label: string; run: () => void }; duration?: number; /** Things worth knowing, under the message. */ detail?: string };
type Toast = { id: number; kind: ToastKind; text: string } & ToastOpts;
type Push = (kind: ToastKind, text: string, opts?: ToastOpts) => void;
const ToastCtx = createContext<Push>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const drop = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback<Push>(
    (kind, text, opts = {}) => {
      const id = Date.now() + Math.random();
      setToasts((t) => [...t.filter((x) => x.kind === 'error').slice(-1), { id, kind, text, ...opts }]);
      setTimeout(() => drop(id), opts.duration ?? (kind === 'error' ? 7000 : opts.action ? 8000 : 3500));
    },
    [drop],
  );
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-[calc(var(--tray,0px)+16px)] left-1/2 z-[110] flex w-[min(560px,calc(100vw-24px))] -translate-x-1/2 flex-col items-center gap-2" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={cx('rise pointer-events-auto flex min-h-10 max-w-full items-center gap-2 py-1 pr-1 pl-4 text-[15px] font-[540] shadow-lift', t.kind === 'error' ? 'bg-danger text-on-danger' : 'bg-inv-bg text-inv-fg')}>
            <span className="min-w-0 flex-1 py-1">
              {t.text}
              {t.detail && <span className="block text-[14px] leading-[19px] font-[440] opacity-80 [overflow-wrap:anywhere]">{t.detail}</span>}
            </span>
            {t.action && (
              <button
                className="h-8 shrink-0 px-2.5 font-[620] underline underline-offset-4 hover:no-underline focus-visible:outline-current"
                onClick={() => {
                  t.action!.run();
                  drop(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button className="grid size-8 shrink-0 place-items-center opacity-70 hover:opacity-100 focus-visible:outline-current" onClick={() => drop(t.id)} aria-label="Dismiss">
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? 'Copied' : label}
    </Button>
  );
}

/** Code to copy. */
export function CodeBlock({ code, shown = code, wrap, className }: { code: string; /** What to print, when what is copied holds a secret. */ shown?: string; /** One long line: show all of it. */ wrap?: boolean; className?: string }) {
  return (
    <div className={cx('relative', className)}>
      <pre className={cx('scrollbar-thin max-h-[inherit] overflow-auto bg-well p-4 pr-20 font-mono text-[13px] leading-[21px] text-ink', wrap && 'break-all whitespace-pre-wrap')}>{shown}</pre>
      <div className="absolute top-1.5 right-1.5 bg-well">
        <CopyButton text={code} />
      </div>
    </div>
  );
}

/** A page whose data hasn't arrived yet: says so, instead of showing nothing (which looks broken). */
export function PageLoading({ what }: { what: string }) {
  return (
    <div className="grid h-full place-items-center p-6" role="status" aria-live="polite">
      <div className="flex items-center gap-2.5 text-ink-2">
        <Spinner /> Loading {what}…
      </div>
    </div>
  );
}

/**
 * A button that opens a list to choose from. Arrow keys move, Escape closes, and focus goes back
 * to the button, so it works like a native select but can show a colour beside each name.
 */
export function Pick({ label, children, items, className, align = 'left', testId, title, up, disabled }: { /** Open above the button: for one at the bottom of the screen. */ up?: boolean; disabled?: boolean; label: string; children: ReactNode; items: (close: () => void) => ReactNode; className?: string; align?: 'left' | 'right'; testId?: string; title?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ up: !!up, right: align === 'right' });
  useLayoutEffect(() => {
    if (open) setAt(beside(button.current!.getBoundingClientRect(), { width: list.current!.offsetWidth, height: list.current!.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, { up, right: align === 'right' }));
  }, [open, up, align]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', away);
    root.current?.querySelector<HTMLElement>('[data-list] [aria-current="true"], [data-list] button, [data-list] input')?.focus();
    return () => window.removeEventListener('pointerdown', away);
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div
      ref={root}
      className="relative min-w-0"
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === 'Escape') {
          e.stopPropagation();
          return close();
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const all = [...(root.current?.querySelectorAll<HTMLElement>('[data-list] button:not(:disabled)') ?? [])];
        const i = all.indexOf(document.activeElement as HTMLElement);
        all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
      }}
    >
      <button ref={button} type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="true" aria-label={label} title={title} data-testid={testId} disabled={disabled} className={className}>
        {children}
      </button>
      {open && (
        <div ref={list} data-list className={cx('rise scrollbar-thin absolute z-40 max-h-[60vh] w-max max-w-[min(420px,90vw)] min-w-56 cursor-default overflow-y-auto bg-sheet py-2 text-[15px] leading-[22px] font-[440] text-ink shadow-over', at.up ? 'bottom-full mb-2' : 'top-full mt-2', at.right ? 'right-0' : 'left-0')}>
          {items(close)}
        </div>
      )}
    </div>
  );
}
export function PickItem({ onClick, current, children, disabled, title, testId }: { onClick: () => void; current?: boolean; children: ReactNode; disabled?: boolean; title?: string; testId?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title} aria-current={current || undefined} data-testid={testId} className={cx('flex min-h-9 w-full items-center gap-2.5 px-4 py-1 text-left hover:bg-well focus-visible:bg-well focus-visible:outline-none disabled:opacity-40', current && 'font-[620]')}>
      {children}
    </button>
  );
}
