// Side-effect module: imported first by index.ts so the userData override runs before any other module is evaluated.
import { app } from 'electron';
import { applyUserDataPath } from './user-data';

applyUserDataPath(app);
