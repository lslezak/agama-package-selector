// Where the extension's REST API is on Agama's web server (SPECIFICATION.md §4.2, §6a.4). The
// gateway serves it, the page and the UI extension use it.

export const API_URL = "/api/extensions/package-selector/api/";

/** The daemon's data files (§5). */
export const DATA_URL = `${API_URL}data/`;
