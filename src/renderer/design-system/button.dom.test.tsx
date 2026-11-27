// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Plus } from 'lucide-react';
import { Button, type ButtonVariant } from './Button';

afterEach(cleanup);

describe('Button', () => {
  it.each<ButtonVariant>(['primary', 'secondary', 'ghost', 'danger', 'link'])('renders the %s variant', (v) => {
    render(<Button variant={v}>Go</Button>);
    const b = screen.getByRole('button', { name: 'Go' });
    expect(b.className).toContain(`ui-btn--${v}`);
    expect(b.getAttribute('type')).toBe('button');
  });

  it('defaults to secondary / md and applies sizes', () => {
    render(<><Button>A</Button><Button size="sm">B</Button><Button size="icon" icon={Plus} aria-label="C" /></>);
    expect(screen.getByText('A').className).toContain('ui-btn--secondary');
    expect(screen.getByText('A').className).toContain('ui-btn--md');
    expect(screen.getByText('B').className).toContain('ui-btn--sm');
    expect(screen.getByLabelText('C').className).toContain('ui-btn--icon');
  });

  it('keeps extra classes and passes through attributes', () => {
    render(<Button className="extra" data-testid="x" type="submit">S</Button>);
    const b = screen.getByTestId('x');
    expect(b.className).toContain('extra');
    expect(b.getAttribute('type')).toBe('submit');
  });

  it('does not fire onClick when disabled', () => {
    const onClick = vi.fn();
    render(<Button disabled onClick={onClick}>D</Button>);
    const b = screen.getByRole('button', { name: 'D' }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('shows a spinner, keeps the label and disables while loading', () => {
    const onClick = vi.fn();
    render(<Button loading icon={Plus} onClick={onClick}>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByTestId('button-spinner')).toBeTruthy();
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders a trailing kbd hint', () => {
    render(<Button kbd="Enter">Allow</Button>);
    expect(screen.getByRole('button').querySelector('kbd.ui-btn-kbd')?.textContent).toBe('Enter');
  });
});
