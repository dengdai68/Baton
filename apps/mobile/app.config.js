// Remote delivery is opt-in. Foreground attention needs neither entitlement nor Firebase.
const {statSync} = require('node:fs');
const {resolve} = require('node:path');
const {expo} = require('./app.json');

module.exports = () => {
  const enabled = process.env.BATON_MOBILE_PUSH === '1';
  const file = resolve(__dirname, process.env.BATON_GOOGLE_SERVICES_FILE || 'google-services.json');
  const androidPush = enabled && statSync(file, {throwIfNoEntry:false})?.isFile() === true;
  const plugins = expo.plugins.map(entry => Array.isArray(entry) && entry[0] === 'expo-notifications'
    ? [entry[0], {...entry[1], enableRemoteNotifications:enabled}]
    : entry);
  return {...expo, plugins, android:{...expo.android, ...(androidPush ? {googleServicesFile:file} : {})},
    extra:{...expo.extra, iosPush:enabled, androidPush}};
};
