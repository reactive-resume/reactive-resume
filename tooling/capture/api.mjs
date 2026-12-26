// Use Firefox's promise API and support Chromium releases with only the chrome namespace.
export const api = globalThis.browser ?? chrome;
export const needsFormConsent = api.runtime?.getURL("").startsWith("moz-extension:");
export const contactPermission = { data_collection: ["personallyIdentifyingInfo"] };
