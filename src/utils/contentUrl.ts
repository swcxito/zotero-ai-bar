import { config } from '../../package.json';

declare const __resourceRef__: string;

// Development builds register a fresh chrome package for each generation.
// This also versions relative URLs within stylesheets (e.g. KaTeX fonts).
const resourceRef = typeof __resourceRef__ === 'undefined' ? config.addonRef : __resourceRef__;
export const uiContentUrl = `chrome://${resourceRef}/content/`;
