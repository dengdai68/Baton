// Remote delivery is opt-in. Foreground attention needs neither entitlement nor Firebase.
const {statSync} = require('node:fs');
const {resolve} = require('node:path');
const {expo} = require('./app.json');

// Keep Expo's artwork and launcher masks. Inset both B layers by 2% per edge.
function withAndroidIconPadding(config) {
  const {withFinalizedMod} = require('expo/config-plugins');
  return withFinalizedMod(config, ['android', async mod => {
    const {readFile, writeFile} = require('node:fs/promises');
    const res = resolve(mod.modRequest.platformProjectRoot, 'app/src/main/res/mipmap-anydpi-v26');
    for (const name of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
      const file = resolve(res, name);
      let xml = await readFile(file, 'utf8');
      for (const layer of ['foreground', 'monochrome']) {
        const drawable = `android:drawable="@mipmap/ic_launcher_${layer}"`;
        const source = `<${layer} ${drawable}/>`;
        if (!xml.includes(source)) throw new Error(`Unexpected Android icon layer: ${name} / ${layer}`);
        xml = xml.replace(source, `<${layer}><inset android:inset="2%" ${drawable}/></${layer}>`);
      }
      await writeFile(file, xml);
    }
    return mod;
  }]);
}

module.exports = () => {
  const enabled = process.env.BATON_MOBILE_PUSH === '1';
  const file = resolve(__dirname, process.env.BATON_GOOGLE_SERVICES_FILE || 'google-services.json');
  const androidPush = enabled && statSync(file, {throwIfNoEntry:false})?.isFile() === true;
  const plugins = expo.plugins.map(entry => Array.isArray(entry) && entry[0] === 'expo-notifications'
    ? [entry[0], {...entry[1], enableRemoteNotifications:enabled}]
    : entry);
  return {...expo, plugins:[...plugins, withAndroidIconPadding], android:{...expo.android, ...(androidPush ? {googleServicesFile:file} : {})},
    extra:{...expo.extra, iosPush:enabled, androidPush}};
};
