// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { clampTerminalHeight, folderName, TERMINAL_MIN_H, TerminalPanel } from './TerminalPanel';

afterEach(() => cleanup());

describe('terminal panel helpers', () => {
  it('clamps drawer height between 140px and 60vh', () => {
    expect(clampTerminalHeight(80, 1000)).toBe(TERMINAL_MIN_H);
    expect(clampTerminalHeight(240, 1000)).toBe(240);
    expect(clampTerminalHeight(900, 1000)).toBe(600);
  });
  it('reads the last path segment as the folder name', () => {
    expect(folderName('C:\\shop')).toBe('shop');
    expect(folderName('/Users/me/blog')).toBe('blog');
  });
});

describe('terminal panel', () => {
  it('shows the folder name and hides without unmounting', () => {
    const { rerender } = render(
      <TerminalPanel cwd="C:\\shop" open height={240} onClose={() => {}} onResizeStart={() => {}} />,
    );
    expect(screen.getByTestId('terminal-folder').textContent).toBe('shop');
    expect(screen.getByTestId('terminal-panel').hidden).toBe(false);
    rerender(<TerminalPanel cwd="C:\\shop" open={false} height={240} onClose={() => {}} onResizeStart={() => {}} />);
    expect(screen.getByTestId('terminal-panel').hidden).toBe(true);
    expect(screen.getByTestId('terminal-folder').textContent).toBe('shop');
  });
  it('the close button asks the parent to hide the panel', () => {
    let closed = 0;
    render(<TerminalPanel cwd="" open height={240} onClose={() => { closed += 1; }} onResizeStart={() => {}} />);
    fireEvent.click(screen.getByTestId('terminal-close'));
    expect(closed).toBe(1);
  });
  it('adds, switches, and closes tabs; the last close hides the panel', () => {
    let closed = 0;
    const { rerender } = render(
      <TerminalPanel cwd="C:\\shop" open height={240} onClose={() => { closed += 1; }} onResizeStart={() => {}} />,
    );
    expect(screen.getAllByTestId('terminal-tab')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('terminal-add'));
    const tabs = screen.getAllByTestId('terminal-tab');
    expect(tabs).toHaveLength(2);
    expect(tabs[0]!.className).toContain('is-compact');
    expect(tabs[0]!.textContent).toContain('1');
    expect(tabs[0]!.textContent).not.toContain('shop');
    expect(tabs[0]!.getAttribute('title')).toBe('shop');
    expect(tabs[1]!.className).toContain('is-active');
    expect(screen.getByTestId('terminal-folder').textContent).toBe('shop');
    expect(tabs[1]!.textContent).toContain('2');
    expect(screen.queryByTestId('terminal-restart')).toBeNull();
    expect(screen.getAllByTestId('terminal-pane').map((el) => el.getAttribute('data-active'))).toEqual(['0', '1']);
    fireEvent.click(tabs[0]!);
    expect(screen.getAllByTestId('terminal-pane').map((el) => el.getAttribute('data-active'))).toEqual(['1', '0']);
    expect(screen.getAllByTestId('terminal-tab')[0]!.className).toContain('is-active');
    expect(screen.getByTestId('terminal-folder').textContent).toBe('shop');
    expect(screen.getAllByTestId('terminal-tab')[1]!.className).toContain('is-compact');
    expect(screen.getAllByTestId('terminal-tab')[1]!.textContent).toContain('2');
    fireEvent.click(screen.getAllByTestId('terminal-tab-close')[0]!);
    expect(screen.getAllByTestId('terminal-tab')).toHaveLength(1);
    expect(closed).toBe(0);
    fireEvent.click(screen.getByTestId('terminal-tab-close'));
    expect(closed).toBe(1);
    rerender(<TerminalPanel cwd="C:\\shop" open={false} height={240} onClose={() => { closed += 1; }} onResizeStart={() => {}} />);
    rerender(<TerminalPanel cwd="C:\\shop" open height={240} onClose={() => { closed += 1; }} onResizeStart={() => {}} />);
    expect(screen.getAllByTestId('terminal-tab')).toHaveLength(1);
    expect(screen.getByTestId('terminal-folder').textContent).toBe('shop');
  });
  it('middle-click closes that tab only', () => {
    render(<TerminalPanel cwd="C:\\shop" open height={240} onClose={() => {}} onResizeStart={() => {}} />);
    fireEvent.click(screen.getByTestId('terminal-add'));
    fireEvent.mouseDown(screen.getAllByTestId('terminal-tab')[0]!, { button: 1 });
    expect(screen.getAllByTestId('terminal-tab')).toHaveLength(1);
  });
});
