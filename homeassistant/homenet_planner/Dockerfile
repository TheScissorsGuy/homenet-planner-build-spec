# HomeNet Planner as a Home Assistant add-on: the normal image, started through the add-on entry.
# It reads the options from /data/options.json, trusts the Supervisor's ingress proxy, hands /data to
# the unprivileged node user and drops root before starting the server (server/src/addon.ts).
ARG BUILD_FROM
FROM ${BUILD_FROM}
USER root
ENV DATA_DIR=/data
CMD ["node", "server/dist/addon.js"]
