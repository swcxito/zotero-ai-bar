/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * modelSelection.ts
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

import { isConnectedNode, isUsableNode } from '../../utils/domLife';
import type { ModelSelectorBridge } from '../../ui/chat/contract';
import { setPref } from '../../utils/prefs';
import { saveV2Config } from '../../utils/providers';
import { analyzeModelName, getModelIconPath } from '../../utils/modelAnalyzer';
import { IconView } from '../../utils/iconView';
import { openDialog } from '../modelDialog';

function resolveModelDisplayName(): string {
  const active = addon.data.userProviderConfigV2?.active;
  if (!active) return '';

  const addedModels = addon.data.userProviderConfigV2?.addedModels ?? [];
  const m = addedModels.find((m) => m.providerId === active.providerId && m.id === active.modelId);
  if (m?.name) return m.name;

  return active.modelId;
}

function readModel() {
  const modelName = resolveModelDisplayName();
  const modelAnalysis = analyzeModelName(modelName);
  const iconPath = getModelIconPath(addon.data.userProviderConfigV2?.active?.providerId === 'codex-subscription' ? 'gpt' : modelAnalysis.family);

  return {
    icon: iconPath,
    name: modelName,
    version: modelAnalysis.version,
    variants: modelAnalysis.variantParts,
    types: modelAnalysis.typeParts.length ? modelAnalysis.typeParts : [modelAnalysis.type],
  };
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
  subscribe(anchor, refresh) {
    registerModelInfoAnchor(anchor);
    refreshers.set(anchor, refresh);
    return () => {
      refreshers.delete(anchor);
      addon.data.modelInfoAnchors.delete(anchor);
    };
  },
  list() {
    const config = addon.data.userProviderConfigV2;
    if (!config) return [];
    return config.addedModels
      .filter((m) => m.enabled !== false)
      .map((m) => ({
        providerId: m.providerId,
        provider: config.addedProviders[m.providerId]?.name ?? m.providerId,
        id: m.id,
        name: m.name,
        icon: getModelIconPath(m.providerId === 'codex-subscription' ? 'gpt' : m.family),
        selected: config.active?.providerId === m.providerId && config.active?.modelId === m.id,
      }));
  },
  select(providerId, modelId) {
    const config = addon.data.userProviderConfigV2;
    if (!config) return;
    config.active = { providerId, modelId };
    setPref('llm.modelId', providerId + '::' + modelId);
    void saveV2Config(config);
  },
  add: () => void openDialog(refreshAllModelInfoAnchors),
  menuIcon(target, iconMarkup) {
    ztoolkit.UI.appendElement(IconView({ iconMarkup, extraClasses: ['model-dropdown-icon'], sizeRem: 1.2 }), target);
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

export function refreshAllModelInfoAnchors() {
  const set = addon.data.modelInfoAnchors;
  for (const el of set) {
    if (isConnectedNode(el)) {
      refreshers.get(el)?.();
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
