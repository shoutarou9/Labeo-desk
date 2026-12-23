// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizePreviewUrl, PreviewPanel, PREVIEW_DEFAULT_URL, PREVIEW_MOBILE_W } from './PreviewPanel';

afterEach(() => { cleanup(); localStorage.clear(); });

function Host({ projectId = 'p1' }: { projectId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="preview-toggle" onClick={() => setOpen((v) => !v)}>toggle</button>
      {open ? <PreviewPanel projectId={projectId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

describe('normalizePreviewUrl', () => {
  it('fills a missing scheme: a bare port is localhost, a host gets http://', () => {
    expect(normalizePreviewUrl('localhost:3000')).toBe('http://localhost:3000');
    expect(normalizePreviewUrl('5173')).toBe('http://localhost:5173');
    expect(normalizePreviewUrl('example.com')).toBe('http://example.com');
    expect(normalizePreviewUrl('https://example.com')).toBe('https://example.com');
    expect(normalizePreviewUrl('')).toBe(PREVIEW_DEFAULT_URL);
  });
});

describe('PreviewPanel', () => {
  it('opens and closes from the toggle and the close button', () => {
    render(<Host />);
    expect(screen.queryByTestId('preview-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('preview-toggle'));
    expect(screen.getByTestId('preview-panel')).toBeTruthy();
    expect((screen.getByTestId('preview-url') as HTMLInputElement).value).toBe(PREVIEW_DEFAULT_URL);
    expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe(PREVIEW_DEFAULT_URL);
    fireEvent.click(screen.getByTestId('preview-close'));
    expect(screen.queryByTestId('preview-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('preview-toggle'));
    fireEvent.click(screen.getByTestId('preview-toggle'));
    expect(screen.queryByTestId('preview-panel')).toBeNull();
  });

  it('loads a completed URL on Enter and remembers it per project', () => {
    render(<Host projectId="p1" />);
    fireEvent.click(screen.getByTestId('preview-toggle'));
    const url = screen.getByTestId('preview-url');
    fireEvent.change(url, { target: { value: 'localhost:5173' } });
    fireEvent.keyDown(url, { key: 'Enter' });
    expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe('http://localhost:5173');
    expect(localStorage.getItem('labeo.preview.url:p1')).toBe('http://localhost:5173');

    cleanup();
    render(<Host projectId="p1" />);
    fireEvent.click(screen.getByTestId('preview-toggle'));
    expect((screen.getByTestId('preview-url') as HTMLInputElement).value).toBe('http://localhost:5173');

    cleanup();
    render(<Host projectId="p2" />);
    fireEvent.click(screen.getByTestId('preview-toggle'));
    expect((screen.getByTestId('preview-url') as HTMLInputElement).value).toBe(PREVIEW_DEFAULT_URL);
  });

  it('reloads the iframe', () => {
    render(<PreviewPanel projectId="p1" onClose={() => {}} />);
    const before = screen.getByTestId('preview-frame');
    expect(before.getAttribute('data-reload')).toBe('0');
    fireEvent.click(screen.getByTestId('preview-reload'));
    const after = screen.getByTestId('preview-frame');
    expect(after.getAttribute('data-reload')).toBe('1');
    expect(after.getAttribute('src')).toBe(PREVIEW_DEFAULT_URL);
  });

  it('toggles a centred 390px mobile frame', () => {
    render(<PreviewPanel projectId="p1" onClose={() => {}} />);
    const stage = screen.getByTestId('preview-stage');
    const frame = screen.getByTestId('preview-frame') as HTMLIFrameElement;
    expect(stage.classList.contains('is-mobile')).toBe(false);
    fireEvent.click(screen.getByTestId('preview-viewport'));
    expect(stage.classList.contains('is-mobile')).toBe(true);
    expect(frame.style.width).toBe(`${PREVIEW_MOBILE_W}px`);
    fireEvent.click(screen.getByTestId('preview-viewport'));
    expect(screen.getByTestId('preview-stage').classList.contains('is-mobile')).toBe(false);
  });
});
