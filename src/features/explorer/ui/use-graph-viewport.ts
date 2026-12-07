import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { RootSession } from '../model/types';

import type { GraphNode } from './presentation';
import type { ExplorerState } from '../model/store';

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const ZOOM_STEP = 1.25;

export function useGraphViewport(
  session: RootSession | null,
  mode: ExplorerState['mode'],
  anchor: GraphNode | undefined,
  positions: ReadonlyMap<string, GraphNode>,
) {
  const previous = useRef<{
    session: RootSession | null;
    mode: ExplorerState['mode'];
    anchor?: GraphNode;
    positions: ReadonlyMap<string, GraphNode>;
  } | null>(null);
  const ref = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(1);
  const [scale, setScale] = useState(1);
  const zoomAtRef = useRef<
    ((requested: number, clientX?: number, clientY?: number) => void) | null
  >(null);
  const positionsRef = useRef(positions);
  useLayoutEffect(() => {
    positionsRef.current = positions;
  }, [positions]);
  const [bounds, setBounds] = useState({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  useLayoutEffect(() => {
    const element = ref.current;
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!element || !stage || !canvas || !session) return;
    // A transform keeps text in proportion; CSS zoom in WebKit stops shrinking
    // text at its minimum font size, so small scales overflowed the nodes.
    const applyScale = (scale: number) => {
      canvas.style.transform = scale === 1 ? '' : `scale(${scale})`;
      stage.style.width = `${canvas.offsetWidth * scale}px`;
      stage.style.height = `${canvas.offsetHeight * scale}px`;
    };
    scaleRef.current = 1;
    setScale(1);
    applyScale(1);
    const update = () => {
      const scale = scaleRef.current;
      const left = element.scrollLeft / scale,
        top = element.scrollTop / scale;
      const width = element.clientWidth / scale,
        height = element.clientHeight / scale;
      setBounds((prior) =>
        prior.left === left &&
        prior.top === top &&
        prior.width === width &&
        prior.height === height
          ? prior
          : { left, top, width, height },
      );
    };
    element.scrollLeft = 0;
    element.scrollTop = 0;
    update();
    const zoomAt = (requested: number, clientX?: number, clientY?: number) => {
      if (!Number.isFinite(requested)) return;
      const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, requested));
      const ratio = scale / scaleRef.current;
      const rect = element.getBoundingClientRect();
      // Buttons and shortcuts zoom around the middle of the visible area.
      const x = (clientX ?? rect.left + element.clientWidth / 2) - rect.left;
      const y = (clientY ?? rect.top + element.clientHeight / 2) - rect.top;
      const left = (element.scrollLeft + x) * ratio - x;
      const top = (element.scrollTop + y) * ratio - y;
      applyScale(scale);
      scaleRef.current = scale;
      setScale(scale);
      element.scrollLeft = left;
      element.scrollTop = top;
      update();
    };
    zoomAtRef.current = zoomAt;
    // WebKit reports cumulative gesture scale. Chromium sends ctrl-wheel deltas.
    let gestureBase: number | undefined;
    const gestureStart = (event: Event) => {
      event.preventDefault();
      gestureBase = scaleRef.current;
    };
    const gestureChange = (event: Event) => {
      if (gestureBase === undefined) return;
      event.preventDefault();
      const pinch = event as MouseEvent & { scale: number };
      zoomAt(gestureBase * pinch.scale, pinch.clientX, pinch.clientY);
    };
    const gestureEnd = (event: Event) => {
      event.preventDefault();
      gestureBase = undefined;
    };
    // Lists inside the graph, such as a file panel, keep their own scrolling.
    const scrollsInside = (target: EventTarget | null) => {
      for (
        let node = target instanceof Element ? target : null;
        node && node !== element;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (
          (/auto|scroll/.test(style.overflowY) &&
            node.scrollHeight > node.clientHeight) ||
          (/auto|scroll/.test(style.overflowX) &&
            node.scrollWidth > node.clientWidth)
        )
          return true;
      }
      return false;
    };
    const wheel = (event: WheelEvent) => {
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? element.clientHeight
            : 1;
      if (!event.ctrlKey) {
        if (scrollsInside(event.target)) return;
        // WebKit on macOS locks a trackpad scroll to one axis; a tree spreads
        // both ways, so pan both axes from the raw deltas. Handle every event:
        // WebKit only lets the first event of a gesture cancel scrolling.
        event.preventDefault();
        element.scrollLeft += event.deltaX * unit;
        element.scrollTop += event.deltaY * unit;
        return;
      }
      event.preventDefault();
      if (gestureBase !== undefined) return;
      zoomAt(
        scaleRef.current * Math.exp((-event.deltaY * unit) / 100),
        event.clientX,
        event.clientY,
      );
    };
    const active = { passive: false };
    element.addEventListener('wheel', wheel, active);
    element.addEventListener('gesturestart', gestureStart, active);
    element.addEventListener('gesturechange', gestureChange, active);
    element.addEventListener('gestureend', gestureEnd, active);
    element.addEventListener('scroll', update, { passive: true });
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(element);
    return () => {
      zoomAtRef.current = null;
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('gesturestart', gestureStart);
      element.removeEventListener('gesturechange', gestureChange);
      element.removeEventListener('gestureend', gestureEnd);
      element.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [session]);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { session, mode, anchor, positions };
    const element = ref.current;
    if (!element || !anchor || !element.clientWidth) return;
    const scale = scaleRef.current;
    if ((old?.mode !== mode || old.session !== session) && mode === 'mindmap') {
      element.scrollLeft =
        (anchor.x + anchor.width / 2) * scale - element.clientWidth / 2;
      element.scrollTop =
        (anchor.y + anchor.height / 2) * scale - element.clientHeight / 2;
    } else if (
      old?.session === session &&
      old.mode === mode &&
      old.positions.size > positions.size
    ) {
      // Collapsing offscreen branches can move the row the user is reading.
      for (const node of old.positions.values()) {
        if (
          (node.x + node.width) * scale <= element.scrollLeft ||
          node.x * scale >= element.scrollLeft + element.clientWidth ||
          (node.y + node.height) * scale <= element.scrollTop ||
          node.y * scale >= element.scrollTop + element.clientHeight
        )
          continue;
        const next = positions.get(node.id);
        if (next) {
          element.scrollLeft += (next.x - node.x) * scale;
          element.scrollTop += (next.y - node.y) * scale;
          break;
        }
      }
    } else if (old?.session === session && old.anchor?.id === anchor.id) {
      // Keep a visible selection in place as new branches change the layout.
      const x = old.anchor.x * scale - element.scrollLeft,
        y = old.anchor.y * scale - element.scrollTop;
      if (
        x > -old.anchor.width * scale &&
        x < element.clientWidth &&
        y > -old.anchor.height * scale &&
        y < element.clientHeight
      ) {
        element.scrollLeft += (anchor.x - old.anchor.x) * scale;
        element.scrollTop += (anchor.y - old.anchor.y) * scale;
      }
    }
  }, [session, mode, anchor, positions]);
  const zoomBy = useCallback((factor: number) => {
    zoomAtRef.current?.(scaleRef.current * factor);
  }, []);
  const resetZoom = useCallback(() => zoomAtRef.current?.(1), []);
  const fit = useCallback(() => {
    const element = ref.current;
    const zoomAt = zoomAtRef.current;
    const nodes = [...positionsRef.current.values()];
    if (!element || !zoomAt || !nodes.length) return;
    const left = Math.min(...nodes.map((n) => n.x));
    const top = Math.min(...nodes.map((n) => n.y));
    const right = Math.max(...nodes.map((n) => n.x + n.width));
    const bottom = Math.max(...nodes.map((n) => n.y + n.height));
    const margin = 48;
    // Fitting only shrinks a large tree; small trees stay at their real size.
    zoomAt(
      Math.min(
        1,
        (element.clientWidth - 2 * margin) / (right - left),
        (element.clientHeight - 2 * margin) / (bottom - top),
      ),
    );
    const scale = scaleRef.current;
    element.scrollLeft = ((left + right) / 2) * scale - element.clientWidth / 2;
    element.scrollTop = ((top + bottom) / 2) * scale - element.clientHeight / 2;
  }, []);
  useEffect(() => {
    if (!session) return;
    const keydown = (event: KeyboardEvent) => {
      if (!event.metaKey || event.altKey || event.ctrlKey) return;
      if (event.key === '=' || event.key === '+') zoomBy(ZOOM_STEP);
      else if (event.key === '-' || event.key === '_') zoomBy(1 / ZOOM_STEP);
      else if (event.key === '0') fit();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [session, zoomBy, fit]);
  return {
    ref,
    stageRef,
    canvasRef,
    bounds,
    zoom: {
      scale,
      canZoomIn: scale < MAX_SCALE,
      canZoomOut: scale > MIN_SCALE,
      zoomIn: () => zoomBy(ZOOM_STEP),
      zoomOut: () => zoomBy(1 / ZOOM_STEP),
      reset: resetZoom,
      fit,
    },
  };
}
