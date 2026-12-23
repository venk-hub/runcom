// SPDX-License-Identifier: Apache-2.0
// The views of the file viewer. Each file in views/ calls filesViews.add({...}) once (files-contract.md).
'use strict';
(function () {
  const views = new Map();
  window.filesViews = {
    add(view) { views.set(view.id, view); },
    get: (id) => views.get(id) || null,
    can(id, file) { const v = views.get(id); try { return !!v && !!v.canShow(file); } catch (e) { console.error(`files: ${id}:`, e); return false; } },
  };
})();
