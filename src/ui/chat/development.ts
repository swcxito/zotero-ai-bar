import { chatUI } from './index';
import SkinPreview from './SkinPreview.svelte';
import MenuTrigger from '../shared/MenuTrigger.svelte';
import { mountWindow } from '../shared/mountWindow';

declare const __env__: string;

chatUI.mountSkinPreview = (target, props) => mountWindow(SkinPreview, { ...props, root: target }, target).destroy;
if (__env__ === 'test') {
  chatUI.mountMenu = (target, { label, hover, options }) => {
    const { app, destroy } = mountWindow(MenuTrigger, { 'aria-label': label, hover, options }, target);
    return { open: app.open, destroy };
  };
}
