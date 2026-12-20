import { browserUI } from './index';
import SkinPreview from './chat/SkinPreview.svelte';
import MenuTrigger from './shared/MenuTrigger.svelte';
import { mountWindow } from './shared/mountWindow';

declare const __env__: string;

browserUI.chat.mountSkinPreview = (target, props) => mountWindow(SkinPreview, { ...props, root: target }, target).destroy;
if (__env__ === 'test') {
  browserUI.chat.mountMenu = (target, { label, hover, options }) => {
    const { app, destroy } = mountWindow(MenuTrigger, { 'aria-label': label, hover, options }, target);
    return { open: app.open, destroy };
  };
}
