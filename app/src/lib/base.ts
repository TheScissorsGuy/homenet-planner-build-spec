/**
 * Where the app is served. Normally the site root; in Home Assistant's sidebar, under the add-on's
 * ingress path (`/api/hassio_ingress/<token>`). The server writes it into the page's <base> tag, so
 * relative asset URLs follow it, and everything the app builds by hand goes through `withBase`.
 */
export const BASE_PATH = new URL(document.baseURI).pathname.replace(/\/+$/, '');

/** A server path (`/api/v1/…`, `/ws`, `/ext/…`) as the browser must request it. */
export const withBase = (path: string) => `${BASE_PATH}${path}`;

/** Inside Home Assistant's sidebar (ingress): the page's origin is Home Assistant's, not this server's. */
export const inHomeAssistant = BASE_PATH !== '';
