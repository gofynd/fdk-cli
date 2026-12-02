export const themeVueConfigTemplate = `const webpack = require("webpack");
const fs = require("fs");
const path = require("path");
const { chalk, error, loadModule } = require('@vue/cli-shared-utils')
const set = require.resolve("./setting-loader.js");
const FDK_CONFIG_PATH = "./fdk.config.js";

let vueConfig = {};
let fileConfigPath = null;
const context = process.cwd();


class FDKPlugin {
  apply(compiler) {
    compiler.hooks.shouldEmit.tap(
      'FDKPlugin',
      (compilation) => {
        console.log('This is an example plugin!');
        // console.log(compilation.assets)

        // Manipulate the build using the plugin API provided by webpack
        const files = compilation.getAssets(/* ... */);

        const mainFile = files.find(x => x.name.endsWith("_themeBundle.css"))
        console.log(mainFile)
        files.forEach((asset) => {
          if(asset.name.endsWith(".css") && !asset.name.endsWith("_themeBundle.css") || asset.name.endsWith(".css.map")) {
            // compilation.deleteAsset(asset.name);
            const thisFile = compilation.assets[asset.name]
            if(thisFile.children) {
              mainFile.source.add(thisFile);
              // delete compilation.assets[asset.name]
            }
          }
        })
        return true;
      }
    );
  }
}

function isObject(item) {
  return (item && typeof item === 'object' && !Array.isArray(item));
}
function mergeDeep(target, ...sources) {
  if (!sources.length) return target;
  const source = sources.shift();

  if (isObject(target) && isObject(source)) {
    for (const key in source) {
      if (isObject(source[key])) {
        if (!target[key]) Object.assign(target, { [key]: {} });
        mergeDeep(target[key], source[key]);
      } else {
        Object.assign(target, { [key]: source[key] });
      }
    }
  }

  return mergeDeep(target, ...sources);
}

try {
  fileConfigPath = path.resolve(context, FDK_CONFIG_PATH);
  if (fileConfigPath && fs.existsSync(fileConfigPath)) {
    vueConfig = loadModule(fileConfigPath, context);
    if (typeof vueConfig === 'function') {
      vueConfig = vueConfig()
    }
  }
} catch (err) {
  console.error(err)
  error(\`Error loading \${chalk.bold(fileConfigPath)}:\`)
  throw err;
}

vueConfig = mergeDeep(vueConfig, {
  publicPath: process.env.ASSET_CDN_URL,
  css: {
    extract: {
      chunkFilename: process.env.ASSET_HASH && \`\${process.env.ASSET_HASH}_[name].[contenthash].css\` ||
        \`[name].[contenthash].css\`,
      insert: function (linkTag) {
        // Do nothing
        console.log("Not loading css async chunks ")
      },
      linkType: false
    },
  }
});
const vueChainWebpack = vueConfig.chainWebpack;
const vueConfigureWebpack = vueConfig.configureWebpack;
const configureWebpack = (config) => {
  config.module.rules.push({
    resourceQuery: /blockType=settings/,
    loader:set
  }) 
  const isCommonJs = config.output.libraryTarget === "commonjs2";
  const plugins = [];
  if(process.env.BUILD_TYPE === 'sync') {
    plugins.push(new FDKPlugin())
  }
  if(isCommonJs) {
    plugins.push(
      new webpack.optimize.LimitChunkCountPlugin({
        maxChunks: 1,
      })
    )
  }
  let customConfig = {
    plugins,
  };
  if (typeof vueConfigureWebpack == "function") {
    customConfig = mergeDeep(vueConfigureWebpack(config), customConfig);
  }
  if (typeof vueConfigureWebpack == "object") {
    customConfig = mergeDeep(vueConfigureWebpack, customConfig);
  }
  return customConfig
}

// The asset bucket does not allow two files with the same name. file-loader's
// [contenthash] only depends on file content, so unchanged images/fonts would get
// the same name on every sync. Prefix the file name (not the folder) with the
// per-sync ASSET_HASH, the same way js/css bundles are already prefixed.
function prefixFileName(name, prefix) {
  if (typeof name === 'function') {
    return function () {
      return prefixFileName(name.apply(this, arguments), prefix);
    };
  }
  if (typeof name !== 'string') return name;
  const index = name.lastIndexOf('/');
  return name.slice(0, index + 1) + prefix + '_' + name.slice(index + 1);
}

function prefixLoaderOptions(options, prefix) {
  const updated = Object.assign({}, options);
  const fallbackOptions = updated.fallback && updated.fallback.options;
  if (updated.name) {
    updated.name = prefixFileName(updated.name, prefix);
  } else if (!(fallbackOptions && fallbackOptions.name)) {
    // loader default is "[hash].[ext]"
    updated.name = prefix + '_[hash].[ext]';
  }
  if (fallbackOptions && fallbackOptions.name) {
    updated.fallback = Object.assign({}, updated.fallback, {
      options: Object.assign({}, fallbackOptions, {
        name: prefixFileName(fallbackOptions.name, prefix),
      }),
    });
  }
  return updated;
}

function prefixEmittedAssetNames(config, prefix) {
  const isFileEmittingLoader = (loader) =>
    /(^|[\\\\/])(file|url)-loader([\\\\/]|$)/.test(loader || '');
  const visitRule = (rule) => {
    rule.uses.values().forEach((use) => {
      if (isFileEmittingLoader(use.get('loader'))) {
        use.tap((options) => prefixLoaderOptions(options, prefix));
      }
    });
    rule.oneOfs.values().forEach(visitRule);
  };
  config.module.rules.values().forEach(visitRule);
}

const chainWebpack = (config) => {
  config.module.rule('vue').uses.delete('cache-loader');

  if (typeof vueChainWebpack == "function") {
    vueChainWebpack(config)
  }
  if (process.env.BUILD_TYPE === 'sync' && process.env.ASSET_HASH) {
    prefixEmittedAssetNames(config, process.env.ASSET_HASH);
  }
  config
    .optimization.splitChunks({
      automaticNameDelimiter: "_"
    })
}

vueConfig.chainWebpack = chainWebpack;
vueConfig.configureWebpack = configureWebpack;

module.exports = vueConfig;`;

export const settingLoader = `
module.exports = function (source, map) {
  this.callback(null, 'module.exports = function(Component) {Component.options.__settings = ' +
  JSON.parse(JSON.stringify(source))  +
    '}', map)
}
`;
