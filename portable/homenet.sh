#!/bin/sh
# HomeNet Planner: starts HomeNet with the Node.js next to it and opens your browser.
# Leave it running while you use HomeNet; press Ctrl+C to stop.
here="$(cd "$(dirname "$0")" && pwd)"
exec "$here/node/node" "$here/app/server/dist/portable.js" "$@"
