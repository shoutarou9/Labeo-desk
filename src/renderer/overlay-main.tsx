// Entry of the overlay layer (src/main/overlay-view.ts): draws copies of the main UI's overlays above the browser
// panel with the same design-system CSS, and reports what the user does on them. Nothing else runs here.
import { createRoot } from 'react-dom/client';
import './design-system/tokens.css';
import './design-system/base.css';
import { OverlayStage, type OverlayBridge } from './design-system/MirroredOverlay';

const bridge = (window as unknown as { labeoOverlay?: OverlayBridge }).labeoOverlay;
const root = document.getElementById('root');
if (root && bridge) createRoot(root).render(<OverlayStage bridge={bridge} />);
