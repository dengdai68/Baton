// Android push is optional for local builds. Expo receives only the configured file path.
const {statSync} = require('node:fs');
const {resolve} = require('node:path');
const {expo} = require('./app.json');

module.exports = () => {
  const file = resolve(__dirname,process.env.BATON_GOOGLE_SERVICES_FILE || 'google-services.json');
  const androidPush = statSync(file,{throwIfNoEntry:false})?.isFile() === true;
  return {...expo,android:{...expo.android,...(androidPush ? {googleServicesFile:file} : {})},extra:{...expo.extra,androidPush}};
};
