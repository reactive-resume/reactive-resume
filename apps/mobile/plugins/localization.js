// The release-number job imports app.config.ts before installing dependencies.
// Resolve the shared locale list only when Expo loads its native plugins.
const { withPlugins } = require("expo/config-plugins");
const { languageTag, supportedLocales } = require("@reactive-resume/utils/locale");

module.exports = (config) =>
	withPlugins(config, [["expo-localization", { supportedLocales: supportedLocales.map(languageTag) }]]);
