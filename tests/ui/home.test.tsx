import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../../src/ui/App';
import { createAppStore } from '../../src/ui/store';
import { strings } from '../../src/ui/strings';
import { fakeDeps } from './fixtures';

describe('Home screen', () => {
  it('shows the duck, title, tagline and the panel with scan and open', () => {
    render(<App store={createAppStore(fakeDeps())} />);
    expect(screen.getByRole('heading', { name: strings.appName })).toBeTruthy();
    expect(screen.getByText('Skaner i edytor PDF w telefonie')).toBeTruthy();
    const panel = document.querySelector('.home-panel') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.querySelectorAll('button.home-action')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Skanuj aparatem' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Otwórz PDF lub zdjęcia' })).toBeTruthy();
    expect(document.querySelector('.home-steps')).toBeNull();
    // the duck logo (animated SVG) replaces the static icon image
    expect(document.querySelector('.home .duck svg')).not.toBeNull();
  });

  it('says that several files are merged into one PDF, and the picker takes several files', () => {
    render(<App store={createAppStore(fakeDeps())} />);
    expect(screen.getByRole('button', { name: strings.homeOpen })).toBeTruthy();
    expect(screen.getByText(strings.mergeHint)).toBeTruthy();
    const picker = document.querySelector('.home input[type=file]:not([capture])') as HTMLInputElement;
    expect(picker.multiple).toBe(true);
  });

  it('the settings button shows a cog (teeth around a ring), not a sun (rays)', () => {
    render(<App store={createAppStore(fakeDeps())} />);
    const svg = screen.getByRole('button', { name: strings.settings }).querySelector('svg')!;
    const d = [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d') ?? '').join(' ');
    expect(d).not.toContain('M12 2.5v3M12 18.5v3'); // the sun's rays
    expect(d).toMatch(/[Aa]/); // a cog's outline has arcs
  });

  it('settings open as a sheet; it closes with Gotowe, a tap beside it and Escape', () => {
    render(<App store={createAppStore(fakeDeps())} />);
    const gear = () => screen.getByRole('button', { name: strings.settings });
    fireEvent.click(gear());
    expect(screen.getByRole('dialog', { name: strings.settings })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: strings.deskew })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: strings.settingsDone }));
    expect(screen.queryByRole('checkbox', { name: strings.deskew })).toBeNull();
    fireEvent.click(gear());
    const backdrop = document.querySelector('.sheet-backdrop')!;
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(screen.queryByRole('checkbox', { name: strings.deskew })).toBeNull();
    fireEvent.click(gear());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('checkbox', { name: strings.deskew })).toBeNull();
  });
});

describe('privacy note', () => {
  it('the home screen says the files stay on the device: a bold title and a quiet line under it', () => {
    const { container } = render(<App store={createAppStore(fakeDeps())} />);
    expect(screen.getByText(strings.privacyTitle).tagName).toBe('STRONG');
    expect(screen.getByText(strings.privacyNote)).toBeTruthy();
    expect(container.querySelector('.home-privacy svg')).toBeTruthy(); // a shield, not an emoji
    expect(container.querySelector('.home-privacy')?.textContent).not.toContain('🔒');
  });
});

it('can open the document library before any documents have been added', () => {
  render(<App store={createAppStore(fakeDeps())} />);
  fireEvent.click(screen.getByRole('button', { name: strings.docsButton }));
  expect(screen.getByRole('dialog', { name: strings.docsTitle })).toBeTruthy();
});

describe('Home: PDF tools', () => {
  const picker = () => document.querySelector('.home input[type=file]:not([capture])') as HTMLInputElement;
  const tile = (name: string) => screen.getByRole('button', { name });

  it('shows the tools under the two big buttons', () => {
    render(<App store={createAppStore(fakeDeps())} />);
    expect(screen.getByRole('heading', { name: strings.toolsTitle })).toBeTruthy();
    for (const name of [
      strings.toolCompress,
      strings.toolEncrypt,
      strings.toolMerge,
      strings.toolSplit,
      strings.toolDelete,
      strings.toolReorder,
      strings.toolConvert,
      strings.toolFix,
    ])
      expect(tile(name)).toBeTruthy();
    expect(tile(strings.toolUnlock)).toBeTruthy();
  });

  it('the tools sit in one row that scrolls sideways, the most used first', () => {
    render(<App store={createAppStore(fakeDeps())} />);
    const row = document.querySelector('.home-panel .tool-row') as HTMLElement;
    expect(row).not.toBeNull();
    const names = [...row.querySelectorAll('.tool-tile')].map((b) => b.getAttribute('aria-label'));
    expect(names.slice(0, 6)).toEqual([
      strings.toolFix,
      strings.toolSign,
      strings.toolFixText,
      strings.toolRedact,
      strings.toolCompress,
      strings.toolMerge,
    ]);
  });

  it('"Wszystkie" opens every tool in a sheet; a tool from it asks for the file and the sheet closes', () => {
    render(<App store={createAppStore(fakeDeps())} />);
    fireEvent.click(screen.getByRole('button', { name: strings.toolsAll }));
    const sheet = screen.getByRole('dialog', { name: strings.toolsTitle });
    expect(sheet.querySelectorAll('.tool-grid .tool-tile').length).toBeGreaterThanOrEqual(6);
    const click = vi.spyOn(picker(), 'click');
    fireEvent.click(within(sheet).getByRole('button', { name: strings.toolSplit }));
    expect(click).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: strings.toolsTitle })).toBeNull();
  });

  it('"Wszystkie" closes with Escape', () => {
    render(<App store={createAppStore(fakeDeps())} />);
    fireEvent.click(screen.getByRole('button', { name: strings.toolsAll }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: strings.toolsTitle })).toBeNull();
  });

  it('Kompresuj: a file is picked, then the editor opens with the Kompresuj sheet', async () => {
    const store = createAppStore(fakeDeps());
    render(<App store={store} />);
    const click = vi.spyOn(picker(), 'click');
    fireEvent.click(tile(strings.toolCompress));
    expect(click).toHaveBeenCalled();
    await act(async () => fireEvent.change(picker(), { target: { files: [new File(['x'], 'a.pdf')] } }));
    expect(await screen.findByRole('dialog', { name: strings.compressTitle })).toBeTruthy();
  });

  it('Kompresuj with one photo: the photo is framed first, then the editor opens with the Kompresuj sheet', async () => {
    const store = createAppStore(fakeDeps());
    render(<App store={store} />);
    fireEvent.click(tile(strings.toolCompress));
    const photo = new File(['x'], 'zdjecie.jpg', { type: 'image/jpeg' });
    await act(async () => fireEvent.change(picker(), { target: { files: [photo] } }));
    await act(() => store.addScan(new Blob(['jpg'], { type: 'image/jpeg' })));
    await waitFor(() => expect(store.getState().tool).toBe('compress'));
    expect(await screen.findByRole('dialog', { name: strings.compressTitle })).toBeTruthy();
  });

  it('one photo from "Otwórz PDF lub zdjęcia" starts no tool, even after a tool tile was used before', async () => {
    const store = createAppStore(fakeDeps());
    render(<App store={store} />);
    fireEvent.click(tile(strings.toolCompress));
    await act(async () => fireEvent.change(picker(), { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } }));
    act(() => store.setScanPhoto(null)); // the framing was cancelled
    fireEvent.click(tile(strings.homeOpen));
    await act(async () => fireEvent.change(picker(), { target: { files: [new File(['x'], 'b.jpg', { type: 'image/jpeg' })] } }));
    await act(() => store.addScan(new Blob(['jpg'], { type: 'image/jpeg' })));
    await waitFor(() => expect(store.getState().phase).not.toBe('home'));
    expect(store.getState().tool).toBeNull();
    expect(store.getState().saveSheetOpen).toBe(false);
  });

  it('Usuń strony: the editor opens picking pages', async () => {
    const store = createAppStore(fakeDeps());
    render(<App store={store} />);
    fireEvent.click(tile(strings.toolDelete));
    await act(async () => fireEvent.change(picker(), { target: { files: [new File(['x'], 'a.pdf')] } }));
    await waitFor(() => expect(store.getState().selecting).toBe(true));
    expect(store.getState().tool).toBe('delete');
  });

  it('the file chooser closed without a file: the tool does not wait for a later file', async () => {
    const store = createAppStore(fakeDeps());
    render(<App store={store} />);
    fireEvent.click(tile(strings.toolCompress));
    fireEvent(picker(), new Event('cancel'));
    fireEvent.click(tile(strings.homeOpen));
    await act(async () => fireEvent.change(picker(), { target: { files: [new File(['x'], 'a.pdf')] } }));
    expect(store.getState().tool).toBeNull();
    expect(store.getState().saveSheetOpen).toBe(false);
  });

  it('the usual "Otwórz PDF lub zdjęcia" starts no tool', async () => {
    const store = createAppStore(fakeDeps());
    render(<App store={store} />);
    fireEvent.click(tile(strings.homeOpen));
    await act(async () => fireEvent.change(picker(), { target: { files: [new File(['x'], 'a.pdf')] } }));
    expect(store.getState().tool).toBeNull();
    expect(store.getState().saveSheetOpen).toBe(false);
  });
});
