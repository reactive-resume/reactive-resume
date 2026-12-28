const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// Delay evaluating feature dependencies until first use. The polyfills in index.ts
// are explicit side-effect imports and still run before the router.
const getTransformOptions = config.transformer.getTransformOptions;
config.transformer.getTransformOptions = async (...args) => {
	const options = await getTransformOptions(...args);
	return { ...options, transform: { ...options.transform, inlineRequires: true } };
};

config.transformer.babelTransformerPath = require.resolve("@lingui/metro-transformer/expo");
config.resolver.sourceExts.push("po");

module.exports = config;
