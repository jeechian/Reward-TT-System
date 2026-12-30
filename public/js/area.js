// Lets the user mark a box on a picture by dragging: draw a new one, move it, or resize it by its corners.
// Sizes are fractions (0 to 1) of the picture.
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const CORNERS = { nw: 'top-0 left-0 cursor-nwse-resize', ne: 'top-0 right-0 cursor-nesw-resize', sw: 'bottom-0 left-0 cursor-nesw-resize', se: 'right-0 bottom-0 cursor-nwse-resize' };
export const FULL = { x: 0, y: 0, w: 1, h: 1 };
export const isFull = (a) => a.w > 0.995 && a.h > 0.995;

export function areaPicker(stage, area, { min = 0.05 } = {}) {
  stage.insertAdjacentHTML('beforeend', `
    <div class="pointer-events-none absolute inset-0 overflow-hidden"><div data-mark class="absolute shadow-[0_0_0_9999px_#1f183099]"></div></div>
    <div data-mark data-move class="absolute cursor-move border-2 border-white outline-2 outline-acc">${Object.entries(CORNERS).map(([k, c]) =>
      `<i data-corner="${k}" class="absolute grid size-8 ${c}"><b class="pointer-events-none size-3.5 rounded-full border-2 border-white bg-acc ${k[0] === 's' ? 'self-end' : ''} ${k[1] === 'e' ? 'justify-self-end' : ''}"></b></i>`).join('')}</div>`);
  const boxes = stage.querySelectorAll('[data-mark]');
  const set = (a) => {
    area = a;
    for (const el of boxes) for (const [k, v] of [['left', a.x], ['top', a.y], ['width', a.w], ['height', a.h]]) el.style[k] = `${v * 100}%`;
  };
  set(area);

  // Drawing and resizing are the same thing: one corner stays, the other follows the pointer.
  const side = (fix, to) => { // [start, size], never smaller than min and never outside
    const size = Math.max(min, Math.abs(to - fix));
    return [clamp(to < fix ? fix - size : fix, 0, 1 - size), size];
  };
  let drag = null;
  stage.onpointerdown = (e) => {
    if (e.button) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    const at = (ev) => ({ x: clamp((ev.clientX - r.left) / r.width, 0, 1), y: clamp((ev.clientY - r.top) / r.height, 0, 1) });
    const p = at(e);
    const corner = e.target.closest('[data-corner]')?.dataset.corner;
    drag = { at, before: area };
    if (corner) drag.fix = { x: corner[1] === 'w' ? area.x + area.w : area.x, y: corner[0] === 'n' ? area.y + area.h : area.y };
    else if (e.target.closest('[data-move]') && !isFull(area)) drag.grab = { x: p.x - area.x, y: p.y - area.y };
    else drag.fix = p; // the whole picture is marked, or outside the box: draw a new one
    stage.setPointerCapture(e.pointerId);
  };
  stage.onpointermove = (e) => {
    if (!drag) return;
    const p = drag.at(e);
    if (drag.grab) return set({ ...area, x: clamp(p.x - drag.grab.x, 0, 1 - area.w), y: clamp(p.y - drag.grab.y, 0, 1 - area.h) });
    const [x, w] = side(drag.fix.x, p.x), [y, h] = side(drag.fix.y, p.y);
    set({ x, y, w, h });
  };
  stage.onpointerup = () => { drag = null; };
  stage.onpointercancel = () => {
    if (drag) set(drag.before);
    drag = null;
  };
  return { get: () => area, set };
}
