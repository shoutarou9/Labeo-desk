/// <reference types="vite/client" />
import type { LabeoApi } from '../shared/ipc/contract';

declare global {
  interface Window {
    readonly labeo: LabeoApi;
  }
}
export {};
