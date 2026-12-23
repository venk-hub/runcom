// SPDX-License-Identifier: Apache-2.0
// Before and after: keeps the "before" of result files. Owner: the keeper part. See w1/proof-contract.md.
'use strict';
const path = require('path');
const { makeKeeper } = require('./keeper');

exports.register = (api) => {
  let keeper = null;
  const k = () => keeper || (keeper = makeKeeper({ dir: path.join(api.userData(), 'features', 'proof'), onChange: (root) => api.emit('changed', { root }) }));
  for (const name of ['watch', 'mark', 'changes', 'pair', 'clear']) api.handle(name, (args) => k()[name](args));
};
