interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
const EDGE = 8;

/** Where a list goes that a button opens: where it was asked to, unless the window ends there and there is more room on the other side. */
export function beside(button: Box, list: { width: number; height: number }, window: { width: number; height: number }, want: { up?: boolean; right?: boolean }) {
  const below = window.height - button.bottom;
  const fits = (room: number) => room >= list.height + EDGE;
  const toRight = button.right - list.width >= EDGE; // it ends where the button ends
  const toLeft = button.left + list.width <= window.width - EDGE; // it starts where the button starts
  return {
    up: want.up ? fits(button.top) || button.top >= below : !fits(below) && button.top > below,
    right: want.right ? toRight || !toLeft : !toLeft && toRight,
  };
}
