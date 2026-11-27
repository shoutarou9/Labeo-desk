// Builds labeo-supervisor.exe once before the test run (integration tests spawn real processes through it).
// @ts-expect-error plain ESM script without type declarations
import { buildSupervisor } from './build-supervisor.mjs';

export default function setup() {
  buildSupervisor();
}
