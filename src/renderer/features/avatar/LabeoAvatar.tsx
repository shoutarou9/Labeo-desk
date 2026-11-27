import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { validateAvatar, type AvatarDefinition } from '../../vendor/open-bot-avatar/dist/index.js';
import { mountAvatar, type MountedAvatar } from '../../vendor/open-bot-avatar/dist/dom/index.js';
import labeo from '../../assets/avatar/labeo.json';

/** Checks a character once against the open-bot-avatar contract. */
const define = (raw: unknown, file: string): AvatarDefinition => {
  const r = validateAvatar(raw);
  if (!r.ok) throw new Error(`${file} is not a valid avatar: ${r.errors.join('; ')}`);
  return r.value;
};
/** The Labeo character (the logo). */
const DEFINITIONS = { labeo: define(labeo, 'labeo.json') } as const;
export type AvatarVariant = keyof typeof DEFINITIONS;

const REDUCED = '(prefers-reduced-motion: reduce)';
function subscribeReduced(onChange: () => void): () => void {
  if (typeof matchMedia === 'undefined') return () => {};
  const mql = matchMedia(REDUCED);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}
const readReduced = (): boolean => typeof matchMedia !== 'undefined' && matchMedia(REDUCED).matches;

/** prefers-reduced-motion, live. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, readReduced, () => false);
}

/** Where the character can look while it thinks: open-bot-avatar's lookAt (-1..1, x right, y down) and a slight head tilt. */
export const LOOKS = {
  center: { x: 0, y: 0, roll: 0 },
  left: { x: -1, y: 0, roll: -4 },
  right: { x: 1, y: 0, roll: 4 },
  'up-left': { x: -0.75, y: -0.75, roll: -3 },
  'up-right': { x: 0.75, y: -0.75, roll: 3 },
} as const;
export type LookDirection = keyof typeof LOOKS;
const DIRECTIONS = Object.keys(LOOKS) as LookDirection[];
/** A new look every 1.5–3s, eased over ~350ms. */
export const LOOK_MIN_MS = 1500;
export const LOOK_MAX_MS = 3000;
const TURN_MS = 350;

/** Picks a new look direction at random intervals while `on`; 'center' otherwise. Timers clear on unmount. */
function useLookAround(on: boolean, random: () => number): LookDirection {
  const [dir, setDir] = useState<LookDirection>('center');
  useEffect(() => {
    if (!on) { setDir('center'); return; }
    let h: ReturnType<typeof setTimeout>;
    const next = () => {
      h = setTimeout(() => {
        setDir((cur) => {
          const others = DIRECTIONS.filter((d) => d !== cur);
          return others[Math.min(others.length - 1, Math.floor(random() * others.length))]!;
        });
        next();
      }, LOOK_MIN_MS + random() * (LOOK_MAX_MS - LOOK_MIN_MS));
    };
    next();
    return () => clearTimeout(h);
    // The random source is read through a ref-free closure; a new function identity must not restart the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on]);
  return dir;
}

/**
 * Labeo's character, drawn by open-bot-avatar as it is: its idle motion and blink while live, and under
 * prefers-reduced-motion one still pose with no animation. Decorative (the text beside it says what is going on).
 * With `lookAround` it glances about in place (eyes + body turn via lookAt, plus a small tilt from the bulb's base); never under reduced motion.
 */
export function LabeoAvatar({ size = 20, lookAround = false, random = Math.random, variant = 'labeo', className }: {
  size?: number; lookAround?: boolean;
  /** Which character to draw; same renderer, eyes and motion. Fixed for the component's life (key it to switch). */
  variant?: AvatarVariant; className?: string;
  /** Random source in [0, 1) for look timing and direction; injectable so tests are deterministic. */
  random?: () => number;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const avatar = useRef<MountedAvatar | null>(null);
  const reduced = usePrefersReducedMotion();
  const look = useLookAround(lookAround && !reduced, random);

  useEffect(() => {
    if (!host.current) return;
    const mounted = mountAvatar(host.current, {
      definition: DEFINITIONS[variant],
      state: 'idle',
      color: 'var(--accent-solid)',
      reducedMotion: reduced,
      still: reduced,
      label: '',
    });
    avatar.current = mounted;
    return () => { mounted.destroy(); avatar.current = null; };
    // Mount once; motion changes go through update() below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { avatar.current?.update({ reducedMotion: reduced, still: reduced }); }, [reduced]);
  useEffect(() => {
    if (!lookAround) return;
    const { x, y } = LOOKS[look];
    avatar.current?.update({ lookAt: look === 'center' ? null : { x, y } });
  }, [look, lookAround]);

  return (
    <span
      ref={host}
      className={`labeo-avatar${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      data-testid="labeo-avatar"
      data-variant={variant}
      data-motion={reduced ? 'still' : 'live'}
      data-look={lookAround ? look : undefined}
      style={{
        width: size,
        height: size,
        ...(lookAround && !reduced ? {
          transform: `rotate(${LOOKS[look].roll}deg)`,
          transformOrigin: '50% 100%',
          transition: `transform ${TURN_MS}ms ease-in-out`,
        } : null),
      }}
    />
  );
}
