import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { RootSession } from '../model/types';
import { useGraphViewport } from './use-graph-viewport';

const session = { rootEntryId: 'root' } as RootSession;

function Viewport() {
  const { ref, stageRef, canvasRef } = useGraphViewport(
    session,
    'organization',
    undefined,
    new Map(),
  );
  return (
    <section ref={ref} aria-label="graph">
      <div ref={stageRef}>
        <div ref={canvasRef}>
          <ul aria-label="files" style={{ overflowY: 'auto' }} />
        </div>
      </div>
    </section>
  );
}

describe('useGraphViewport', () => {
  it('pans both axes from one diagonal trackpad wheel event', () => {
    render(<Viewport />);
    const graph = screen.getByLabelText('graph');
    const notPrevented = fireEvent.wheel(graph, { deltaX: 30, deltaY: 40 });
    expect(notPrevented).toBe(false);
    expect(graph.scrollLeft).toBe(30);
    expect(graph.scrollTop).toBe(40);
  });

  it('leaves ctrl-wheel to pinch zoom rather than panning', () => {
    render(<Viewport />);
    const graph = screen.getByLabelText('graph');
    fireEvent.wheel(graph, { deltaX: 30, deltaY: 40, ctrlKey: true });
    expect(graph.scrollLeft).toBe(0);
  });

  it('leaves scrolling inside a scrollable panel to the panel', () => {
    render(<Viewport />);
    const graph = screen.getByLabelText('graph');
    const files = screen.getByLabelText('files');
    Object.defineProperty(files, 'scrollHeight', { value: 500 });
    Object.defineProperty(files, 'clientHeight', { value: 100 });
    expect(fireEvent.wheel(files, { deltaY: 40 })).toBe(true);
    expect(graph.scrollTop).toBe(0);
  });
});
