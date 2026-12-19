import * as tavern from '/script.js';
import { mountPanel } from './panel.js';

const mount = () => mountPanel(tavern, () => window.SillyTavern.getContext());
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once:true});
else mount();
