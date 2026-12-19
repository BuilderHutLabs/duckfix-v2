import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../src/imaging/render', () => ({
  renderPage: vi.fn(() => new Promise(() => {})),
  renderNow: vi.fn(() => new Promise(() => {})),
  screenFirst: async () => {},
  releaseCanvas: vi.fn(),
  getPdf: vi.fn(),
  forgetPdf: vi.fn(async () => {}),
}));

import { App } from '../../src/ui/App';
import { createAppStore } from '../../src/ui/store';
import { strings } from '../../src/ui/strings';
import { formatSize } from '../../src/i18n';
import type { StoredSession } from '../../src/storage/session';
import { docMeta, fakeDeps, memoryLibrary, page, source } from './fixtures';

const s1: StoredSession = { doc: { pages: [page('a'), page('b')] }, sources: [source] };
const DAY = 86_400_000;
const today = new Date();
today.setHours(12, 0, 0, 0);
const t0 = today.getTime();

function setup(canShareFiles = false) {
  const { library, docs } = memoryLibrary([
    { meta: docMeta('u', 'Umowa najmu', t0, { pages: 6, size: 2_400_000 }), s: s1 },
    { meta: docMeta('f', 'Faktura VAT', t0 - DAY, { pages: 1, size: 300_000 }), s: s1 },
    { meta: docMeta('p', 'Paragon Żabka', t0 - 9 * DAY, { pages: 2, size: 900_000 }), s: s1 },
  ]);
  const store = createAppStore(fakeDeps({ library, canShareFiles, shareFirst: false }));
  render(<App store={store} />);
  return { store, docs };
}
const openList = async () => {
  fireEvent.click(await screen.findByRole('button', { name: strings.docsShort(3) }));
  return screen.getByRole('dialog', { name: strings.docsTitle });
};
const names = (list: HTMLElement) => [...list.querySelectorAll('.doc-text strong')].map((e) => e.textContent);

describe('Dokumenty', () => {
  it('the start screen button says "Dokumenty" with how many', async () => {
    setup();
    const btn = await screen.findByRole('button', { name: strings.docsShort(3) });
    expect(btn.textContent).toContain(strings.docsButton);
    expect(btn.textContent).toContain('3');
  });

  it('with no documents the button is there too, with no number, and opens the empty list', async () => {
    const { library } = memoryLibrary([]);
    render(<App store={createAppStore(fakeDeps({ library }))} />);
    const btn = await screen.findByRole('button', { name: strings.docsButton });
    expect(btn.querySelector('.home-docs-count')).toBeNull();
    fireEvent.click(btn);
    const list = screen.getByRole('dialog', { name: strings.docsTitle });
    expect(within(list).getByText(strings.emptyDocsTitle)).toBeTruthy();
    expect(within(list).getByRole('button', { name: strings.emptyDocsGo })).toBeTruthy();
  });

  it('the list: grouped Dziś / Wczoraj / Wcześniej, with size and pages', async () => {
    setup();
    const list = await openList();
    const groups = [...list.querySelectorAll('.docs-list:not(.docs-folders) .docs-group')].map((g) => g.textContent);
    expect(groups).toEqual([strings.docGroupToday, strings.docGroupYesterday, strings.docGroupEarlier]);
    expect(list.textContent).toContain(formatSize(2_400_000));
    expect(list.textContent).toContain(strings.docPages(6));
  });

  it('search finds by name, also without Polish letters; nothing found says so', async () => {
    setup();
    const list = await openList();
    fireEvent.change(within(list).getByRole('searchbox', { name: strings.docsSearch }), { target: { value: 'zabka' } });
    expect(names(list)).toEqual(['Paragon Żabka']);
    fireEvent.change(within(list).getByRole('searchbox', { name: strings.docsSearch }), { target: { value: 'xyz' } });
    expect(within(list).getByText(strings.docsNoMatch('xyz'))).toBeTruthy();
    // the duck offers to clear the search
    fireEvent.click(within(list).getByRole('button', { name: strings.emptySearchGo }));
    expect(names(list)).toHaveLength(3);
  });

  it('sorting by name and by size (no date groups then)', async () => {
    setup();
    const list = await openList();
    fireEvent.click(within(list).getByRole('button', { name: strings.docsSortName }));
    expect(names(list)).toEqual(['Faktura VAT', 'Paragon Żabka', 'Umowa najmu']);
    expect(list.querySelector('.docs-list:not(.docs-folders) .docs-group')).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: strings.docsSortSize }));
    expect(names(list)).toEqual(['Umowa najmu', 'Paragon Żabka', 'Faktura VAT']);
  });

  it('⋯ opens the actions for that document: open, save, compress, rename, duplicate, delete', async () => {
    setup();
    await openList();
    fireEvent.click(screen.getByRole('button', { name: strings.docMore('Faktura VAT') }));
    const menu = screen.getByRole('menu', { name: 'Faktura VAT' });
    for (const n of [strings.docOpen, strings.save, strings.toolCompress, strings.docRename, strings.docDuplicate, strings.docRemove])
      expect(within(menu).getByRole('menuitem', { name: n })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: strings.docShare })).toBeNull(); // this phone cannot share files
  });

  it('Zapisz PDF from the list: the document opens with the save sheet', async () => {
    const { store } = setup();
    await openList();
    fireEvent.click(screen.getByRole('button', { name: strings.docMore('Faktura VAT') }));
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: strings.save })));
    await waitFor(() => expect(store.getState().saveSheetOpen).toBe(true));
    expect(store.getState().phase).not.toBe('home');
  });

  it('Kompresuj from the list: the document opens with the Kompresuj sheet', async () => {
    setup();
    await openList();
    fireEvent.click(screen.getByRole('button', { name: strings.docMore('Faktura VAT') }));
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: strings.toolCompress })));
    expect(await screen.findByRole('dialog', { name: strings.compressTitle })).toBeTruthy();
  });

  it('Duplikuj: a copy is kept beside it', async () => {
    const { docs } = setup();
    const list = await openList();
    fireEvent.click(screen.getByRole('button', { name: strings.docMore('Faktura VAT') }));
    await act(async () => fireEvent.click(screen.getByRole('menuitem', { name: strings.docDuplicate })));
    expect([...docs.values()].map((d) => d.meta.name)).toContain(strings.docCopyName('Faktura VAT'));
    await waitFor(() => expect(names(list)).toContain(strings.docCopyName('Faktura VAT')));
  });

  it('Udostępnij is there where the phone can share files', async () => {
    setup(true);
    await openList();
    fireEvent.click(screen.getByRole('button', { name: strings.docMore('Umowa najmu') }));
    expect(screen.getByRole('menuitem', { name: strings.docShare })).toBeTruthy();
  });
});

describe('Dokumenty: lista / siatka', () => {
  beforeEach(() => localStorage.clear());
  const viewBtn = (list: HTMLElement, name: string) => within(list).getByRole('button', { name });

  it('starts as the list; the switch shows the grid of big thumbnails and back', async () => {
    setup();
    const list = await openList();
    expect(viewBtn(list, strings.docsViewList).getAttribute('aria-pressed')).toBe('true');
    expect(viewBtn(list, strings.docsViewGrid).getAttribute('aria-pressed')).toBe('false');
    expect(list.querySelector('.docs-list')).not.toBeNull();
    expect(list.querySelector('.docs-grid')).toBeNull();
    fireEvent.click(viewBtn(list, strings.docsViewGrid));
    expect(viewBtn(list, strings.docsViewGrid).getAttribute('aria-pressed')).toBe('true');
    const grid = list.querySelector('.docs-grid') as HTMLElement;
    expect(grid).not.toBeNull();
    expect(list.querySelector('.docs-list:not(.docs-folders)')).toBeNull();
    expect([...grid.querySelectorAll('.doc-card-name')].map((e) => e.textContent)).toEqual(['Umowa najmu', 'Faktura VAT', 'Paragon Żabka']);
    // "N str." only on a document with more than one page
    expect([...grid.querySelectorAll('.doc-card-pages')].map((e) => e.textContent)).toEqual([
      strings.docPagesShort(6),
      strings.docPagesShort(2),
    ]);
    expect(grid.textContent).toContain(formatSize(2_400_000));
    fireEvent.click(viewBtn(list, strings.docsViewList));
    expect(list.querySelector('.docs-list')).not.toBeNull();
  });

  it('the choice is remembered the next time the documents open', async () => {
    const { store } = setup();
    let list = await openList();
    fireEvent.click(viewBtn(list, strings.docsViewGrid));
    act(() => store.closeDocs());
    list = await openList();
    expect(list.querySelector('.docs-grid')).not.toBeNull();
    expect(viewBtn(list, strings.docsViewGrid).getAttribute('aria-pressed')).toBe('true');
  });

  it('the grid has the date groups when sorted by newest, none by name', async () => {
    setup();
    const list = await openList();
    fireEvent.click(viewBtn(list, strings.docsViewGrid));
    const groups = [...list.querySelectorAll('.docs-grid .docs-group')].map((g) => g.textContent);
    expect(groups).toEqual([strings.docGroupToday, strings.docGroupYesterday, strings.docGroupEarlier]);
    fireEvent.click(within(list).getByRole('button', { name: strings.docsSortName }));
    expect(list.querySelector('.docs-grid .docs-group')).toBeNull();
  });

  it('in the grid a tap opens the document and ⋯ opens its actions', async () => {
    const { store } = setup();
    const list = await openList();
    fireEvent.click(viewBtn(list, strings.docsViewGrid));
    fireEvent.click(within(list).getByRole('button', { name: strings.docMore('Faktura VAT') }));
    expect(screen.getByRole('menu', { name: 'Faktura VAT' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await act(async () => fireEvent.click(within(list).getByRole('button', { name: 'Faktura VAT' })));
    await waitFor(() => expect(store.getState().phase).not.toBe('home'));
  });
});

describe('Dokumenty: odwrotna kolejność', () => {
  beforeEach(() => localStorage.clear());

  it('a second tap on Najnowsze shows the oldest first (Najstarsze), groups turned too', async () => {
    setup();
    const list = await openList();
    fireEvent.click(within(list).getByRole('button', { name: strings.docsSortNew }));
    expect(names(list)).toEqual(['Paragon Żabka', 'Faktura VAT', 'Umowa najmu']);
    const btn = within(list).getByRole('button', { name: strings.docsSortOld });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect([...list.querySelectorAll('.docs-list:not(.docs-folders) .docs-group')].map((g) => g.textContent)).toEqual([
      strings.docGroupEarlier,
      strings.docGroupYesterday,
      strings.docGroupToday,
    ]);
    fireEvent.click(btn);
    expect(names(list)).toEqual(['Umowa najmu', 'Faktura VAT', 'Paragon Żabka']);
  });

  it('a second tap on Nazwa gives Z–A, on Rozmiar the smallest first; a new sort starts the usual way', async () => {
    setup();
    const list = await openList();
    const name = () => within(list).getByRole('button', { name: strings.docsSortName });
    const size = () => within(list).getByRole('button', { name: strings.docsSortSize });
    fireEvent.click(name());
    fireEvent.click(name());
    expect(names(list)).toEqual(['Umowa najmu', 'Paragon Żabka', 'Faktura VAT']);
    fireEvent.click(size());
    expect(names(list)).toEqual(['Umowa najmu', 'Paragon Żabka', 'Faktura VAT']);
    fireEvent.click(size());
    expect(names(list)).toEqual(['Faktura VAT', 'Paragon Żabka', 'Umowa najmu']);
  });

  it('the turned order is remembered', async () => {
    const { store } = setup();
    let list = await openList();
    fireEvent.click(within(list).getByRole('button', { name: strings.docsSortName }));
    fireEvent.click(within(list).getByRole('button', { name: strings.docsSortName }));
    act(() => store.closeDocs());
    list = await openList();
    expect(names(list)).toEqual(['Umowa najmu', 'Paragon Żabka', 'Faktura VAT']);
  });
});
