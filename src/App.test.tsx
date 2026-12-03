import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { InternalApp } from './InternalApp';
import { SessionClient } from './features/explorer/client/session-client';
import {
  FixtureAdapter,
  fixtureEntry,
} from './features/explorer/adapters/fixture';

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { resolve, promise };
}

describe('App', () => {
  it('limits discovery and usage to the viewport when folding below 200 graph nodes', async () => {
    const width = vi
      .spyOn(Element.prototype, 'clientWidth', 'get')
      .mockReturnValue(900);
    const height = vi
      .spyOn(Element.prototype, 'clientHeight', 'get')
      .mockReturnValue(600);
    const adapter = new FixtureAdapter({
      entries: [
        fixtureEntry('root', null),
        ...Array.from({ length: 160 }, (_, i) =>
          fixtureEntry('folder-' + i, 'root'),
        ),
        ...Array.from({ length: 60 }, (_, i) =>
          fixtureEntry('child-' + i, 'folder-0'),
        ),
      ],
    });
    const client = new SessionClient(adapter);
    const discovery = vi.spyOn(client, 'startTreeListing');
    const viewport = vi.spyOn(client, 'setUsageViewport');
    const view = render(<App client={client} />);
    try {
      fireEvent.click(screen.getByRole('button', { name: '폴더 열기' }));
      const branch = await screen.findByRole('button', { name: 'folder-0' });
      await screen.findByRole('button', { name: 'child-0' });
      fireEvent.click(branch);
      await waitFor(() =>
        expect(branch).toHaveAttribute('aria-expanded', 'false'),
      );
      // Small graphs keep their cards in the DOM. A fold must not turn
      // offscreen cards into disk reads when the graph crosses that threshold.
      expect(
        screen.getByRole('button', { name: 'folder-159' }),
      ).toBeInTheDocument();
      expect(viewport.mock.lastCall?.[1]).not.toContain('folder-159');
      fireEvent.click(branch);
      await screen.findByRole('button', { name: 'child-0' });
      expect(discovery.mock.calls.some(([, id]) => id === 'folder-159')).toBe(
        false,
      );
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      view.unmount();
      width.mockRestore();
      height.mockRestore();
    }
  });
  it('reports a synchronous page admission failure without losing the current view', async () => {
    const client = new SessionClient(
      new FixtureAdapter({
        entries: [
          fixtureEntry('A', null),
          ...Array.from({ length: 201 }, (_, i) =>
            fixtureEntry(`child-${i}`, 'A'),
          ),
        ],
      }),
    );
    await client.chooseRoot();
    const view = render(<InternalApp client={client} />);
    vi.spyOn(client, 'nextPage').mockImplementation(() => {
      throw new Error('RESOURCE_LIMIT');
    });
    fireEvent.click(screen.getByRole('button', { name: '폴더 다음 페이지' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'RESOURCE_LIMIT',
    );
    expect(screen.getByRole('button', { name: 'child-0' })).toBeInTheDocument();
    view.unmount();
  });
  it('requests files only from the file button, including a root with no directories', async () => {
    const client = new SessionClient(
      new FixtureAdapter({
        entries: [
          fixtureEntry('root', null),
          fixtureEntry('leaf.txt', 'root', 'regularFile'),
        ],
      }),
    );
    render(<App client={client} />);
    fireEvent.click(screen.getByRole('button', { name: '폴더 열기' }));
    const root = await screen.findByRole('button', { name: 'root' });
    fireEvent.click(root);
    expect(client.store.getListing('root', 'files').loadState).toBe(
      'notRequested',
    );
    fireEvent.click(screen.getByRole('button', { name: 'root 파일 목록' }));
    expect(await screen.findByRole('cell', { name: 'leaf.txt' })).toBeVisible();
    const panel = screen.getByRole('region', { name: 'root 파일 목록' });
    expect(panel).toHaveTextContent('직계 파일 1');
    expect(within(panel).queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '파일 목록 닫기' }));
    await waitFor(() =>
      expect(screen.queryByRole('cell', { name: 'leaf.txt' })).toBeNull(),
    );
  });
  it('keeps readable rows and marks a partially read file list as incomplete', async () => {
    const client = new SessionClient(
      new FixtureAdapter({
        entries: [
          fixtureEntry('root', null),
          fixtureEntry('readable.txt', 'root', 'regularFile'),
        ],
        partialFileIds: ['root'],
      }),
    );
    const view = render(<App client={client} />);
    try {
      fireEvent.click(screen.getByRole('button', { name: '폴더 열기' }));
      await screen.findByRole('button', { name: 'root' });
      fireEvent.click(screen.getByRole('button', { name: 'root 파일 목록' }));
      expect(
        await screen.findByRole('cell', { name: 'readable.txt' }),
      ).toBeVisible();
      const panel = screen.getByRole('region', { name: 'root 파일 목록' });
      await waitFor(() => expect(panel).toHaveTextContent('확인한 파일 1'));
      expect(within(panel).getByRole('status')).toHaveTextContent(
        '일부 파일을 읽지 못해 목록이 완전하지 않습니다 (읽지 못한 항목 2개)',
      );
      expect(panel).not.toHaveTextContent('표시할 파일이 없습니다');
    } finally {
      view.unmount();
    }
  });
  it('opens the clicked panel while directory discovery and the size scan are pending, then gives the file read priority', async () => {
    const adapter = new FixtureAdapter({
      entries: [
        fixtureEntry('root', null),
        fixtureEntry('one', 'root'),
        fixtureEntry('two', 'root'),
        fixtureEntry('child', 'one'),
        fixtureEntry('direct.txt', 'one', 'regularFile'),
      ],
    });
    const directory = gate();
    const file = gate();
    const usage = gate();
    const read = adapter.startListing.bind(adapter);
    const start = vi
      .spyOn(adapter, 'startListing')
      .mockImplementation(async (request) => {
        const response = await read(request);
        if (request.directoryId === 'one')
          await (request.category === 'files'
            ? file.promise
            : directory.promise);
        return response;
      });
    const scan = adapter.startUsageScan.bind(adapter);
    vi.spyOn(adapter, 'startUsageScan').mockImplementation(async (request) => {
      const response = await scan(request);
      await usage.promise;
      return response;
    });
    const client = new SessionClient(adapter);
    const view = render(<App client={client} />);
    try {
      fireEvent.click(screen.getByRole('button', { name: '폴더 열기' }));
      await waitFor(() =>
        expect(start).toHaveBeenCalledWith(
          expect.objectContaining({
            directoryId: 'one',
            category: 'directories',
          }),
        ),
      );
      fireEvent.click(screen.getByRole('button', { name: 'one 파일 목록' }));
      const panel = await screen.findByRole('region', {
        name: 'one 파일 목록',
      });
      expect(panel).toHaveTextContent('읽는 중');
      await act(async () => directory.resolve());
      expect(screen.queryByRole('button', { name: 'child' })).toBeNull();
      expect(start).not.toHaveBeenCalledWith(
        expect.objectContaining({
          directoryId: 'two',
          category: 'directories',
        }),
      );
      await act(async () => file.resolve());
      expect(
        await screen.findByRole('cell', { name: 'direct.txt' }),
      ).toBeVisible();
      await waitFor(() =>
        expect(start).toHaveBeenCalledWith(
          expect.objectContaining({
            directoryId: 'two',
            category: 'directories',
          }),
        ),
      );
      fireEvent.click(screen.getByRole('button', { name: 'two 파일 목록' }));
      expect(
        await screen.findByRole('region', { name: 'two 파일 목록' }),
      ).toBeVisible();
      expect(
        screen.queryByRole('region', { name: 'one 파일 목록' }),
      ).toBeNull();
    } finally {
      await act(async () => {
        directory.resolve();
        file.resolve();
        usage.resolve();
      });
      view.unmount();
    }
  });
  it('identifies the application', () => {
    render(<App />);

    expect(
      screen.getByRole('heading', { name: 'Directory UI Viewer' }),
    ).toBeInTheDocument();
  });
});
