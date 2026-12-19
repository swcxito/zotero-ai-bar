import { isConnectedNode, isUsableNode } from '../utils/domLife';
/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * modelInfo.ts
 *
 * This file is part of Zotero AI Bar.
 * Zotero AI Bar - A handy AI assistant integration for Zotero
 *
 * Copyright (c) 2026. swcxito <120201848+swcxito@users.noreply.github.com>
 *
 * Zotero AI Bar is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 * Zotero AI Bar is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with Foobar. If not, see <https://www.gnu.org/licenses/>.
 *
 * Repository: https://github.com/swcxito/zotero-ai-bar
 */

import { bindMenu } from './menuController';
import type { ModelSelectorBridge } from '../ui/chat/contract';
import { setPref } from '../utils/prefs';
import { saveV2Config } from '../utils/providers';
import { analyzeModelName, getModelIconPath } from '../utils/modelAnalyzer';
import { getString } from '../utils/locale';
import { IconView } from './iconView';
import { DropdownMenuGroup, openDropdownMenu } from './dropdownMenu';
import { openDialog } from '../modules/modelDialog';
import type { AddedModel, ProviderId } from '../utils/providers';

function resolveModelDisplayName(): string {
  const active = addon.data.userProviderConfigV2?.active;
  if (!active) return '';

  const addedModels = addon.data.userProviderConfigV2?.addedModels ?? [];
  const m = addedModels.find((m) => m.providerId === active.providerId && m.id === active.modelId);
  if (m?.name) return m.name;

  return active.modelId;
}

function formatModelInfoPart(part: string): string {
  const value = part.trim();
  if (!value) return '';

  // Preserve source tokens that are written as acronyms, such as ASR, VL, or MT.
  if (/^[A-Z0-9]+$/.test(value) && /[A-Z]/.test(value)) return value;
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

function readModel() {
  const modelName = resolveModelDisplayName();
  const modelAnalysis = analyzeModelName(modelName);
  const iconPath = getModelIconPath(addon.data.userProviderConfigV2?.active?.providerId === 'codex-subscription' ? 'gpt' : modelAnalysis.family);

  const displayVersion = [formatModelInfoPart(modelAnalysis.version), ...modelAnalysis.variantParts.map(formatModelInfoPart)]
    .filter(Boolean)
    .join(' ');
  const displayType = (modelAnalysis.typeParts.length > 0 ? modelAnalysis.typeParts : [modelAnalysis.type])
    .map(formatModelInfoPart)
    .filter(Boolean)
    .join(' ');

  return { icon: iconPath, version: displayVersion, type: displayType, name: modelName || getString('model-dialog-add-model') };
}

const refreshers = new WeakMap<HTMLElement, () => void>();
export const modelSelector: ModelSelectorBridge = {
  read: readModel,
  draw(target, iconMarkup, label) {
    ztoolkit.UI.appendElement(
      IconView({ iconMarkup, extraClasses: [label ? 'model-info-label-icon' : 'model-info-icon'], sizeRem: label ? 0.875 : 1.5 }),
      target
    );
  },
  bind(anchor, dropUp, refresh) {
    registerModelInfoAnchor(anchor);
    refreshers.set(anchor, refresh);
    const menu = bindMenu(anchor, () => buildModelDropdown(anchor, dropUp), 'click');
    return () => {
      menu.dispose();
      refreshers.delete(anchor);
      addon.data.modelInfoAnchors.delete(anchor);
    };
  },
};

/**
 * Track every ModelInfo anchor across windows (sidebar, reader popup) so we
 * can refresh them all when the active model changes elsewhere (settings
 * dialog, model dialog, reader popup, etc.).
 */
export function registerModelInfoAnchor(el: HTMLElement) {
  ensureRefreshHookWired();
  addon.data.modelInfoAnchors.add(el);
}

export function unregisterModelInfoAnchors(root: HTMLElement) {
  for (const anchor of addon.data.modelInfoAnchors) {
    if (!isConnectedNode(anchor) || anchor === root || (isUsableNode(root) && root.contains(anchor))) addon.data.modelInfoAnchors.delete(anchor);
  }
}

/** Fired on each anchor after a model change, for controls that depend on the model. */
export const MODEL_CHANGE_EVENT = 'zaibar-model-change';

export function refreshAllModelInfoAnchors() {
  const set = addon.data.modelInfoAnchors;
  for (const el of set) {
    if (isConnectedNode(el)) {
      refreshers.get(el)?.();
      const view = el.ownerDocument.defaultView;
      if (view) el.dispatchEvent(new view.Event(MODEL_CHANGE_EVENT));
    } else {
      set.delete(el);
    }
  }
}

/**
 * Wire the global refresh hook. Called lazily from registerModelInfoAnchor
 * (which only runs after `addon` exists) rather than at module load —
 * referencing `addon` at import time fails because the bundle is loaded
 * before `addon` is assigned in src/index.ts.
 */
let _refreshHookWired = false;
function ensureRefreshHookWired() {
  if (_refreshHookWired) return;
  _refreshHookWired = true;
  if (addon?.data && !addon.data.refreshModelInfoAnchors) {
    addon.data.refreshModelInfoAnchors = refreshAllModelInfoAnchors;
  }
}

function buildModelDropdown(anchor: HTMLElement, dropUp = false) {
  const container = (anchor.closest('.ai-bar-container') || anchor.closest('[data-model-dropdown-container]')) as HTMLElement | null;
  if (!container) return;

  const active = addon.data.userProviderConfigV2?.active;
  const groups: DropdownMenuGroup[] = [];

  // v2 models: grouped by provider, only enabled
  const addedModels = addon.data.userProviderConfigV2?.addedModels ?? [];
  const addedProviders = addon.data.userProviderConfigV2?.addedProviders ?? {};
  const grouped = new Map<ProviderId, AddedModel[]>();
  for (const m of addedModels) {
    if (m.enabled === false) continue;
    const list = grouped.get(m.providerId) || [];
    list.push(m);
    grouped.set(m.providerId, list);
  }
  for (const [providerId, models] of grouped) {
    const provider = addedProviders[providerId];
    const items = models.map((m) => ({
      id: `${providerId}::${m.id}`,
      label: m.name,
      selected: active?.providerId === providerId && active?.modelId === m.id,
      modelIcon: getModelIconPath(providerId === 'codex-subscription' ? 'gpt' : m.family),
      onClick: () => {
        addon.data.userProviderConfigV2!.active = {
          providerId,
          modelId: m.id,
        };
        setPref('llm.modelId', `${providerId}::${m.id}`);
        void saveV2Config(addon.data.userProviderConfigV2!);
      },
    }));
    groups.push({ title: provider?.name ?? providerId, items });
  }

  return openDropdownMenu({
    menuId: 'ai-bar-model-dropdown',
    anchor,
    container,
    groups,
    emptyText: getString('no-models-available' as any) || 'No models available',
    dropUp,
    footer: { label: getString('model-dialog-add-model'), action: () => void openDialog(refreshAllModelInfoAnchors) },
  });
}
