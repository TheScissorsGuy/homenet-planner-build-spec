/**
 * DNS hygiene: a lint rule, an Unbound generator and a map overlay. The logic is in dns.mjs; this
 * file wires it to the app (types: BackendExtension from @homenet/extension-sdk).
 */
import { findings, unbound, unnamed } from './dns.mjs';

const ignored = (host) => {
  const v = host.settings().ignoreTypes;
  return Array.isArray(v) ? v : [];
};

export default {
  lintRules: {
    names: (snapshot, host) => findings(snapshot, ignored(host)),
  },
  exporters: {
    unbound: (snapshot, options, host) => [
      {
        name: 'homenet-local-data.conf',
        mime: 'text/plain',
        content: unbound(snapshot, { ptr: options.ptr !== false, ignoreTypes: ignored(host) }),
      },
    ],
  },
  mapOverlays: {
    unnamed: ({ snapshot }, host) => unnamed(snapshot, ignored(host)),
  },
};
