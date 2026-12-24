// Run the unmodified installable script against the local, network-free fixture.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { version } = require('../package.json');
const install = read(`东南大学抢课助手修改版-${version}.user.js`);
const script = read('tests/browser/backup-preview.js') + '\n{ const localStorage = window.previewStorage, location = window.previewOrigin;\n' + install + '\n}';
const page = read('tests/browser/backup-preview.html')
  .replaceAll('{{version}}', version)
  .replace('<!-- BUNDLE -->', () => '<script>\n' + script.replace(/<\\?\/script/gi, '<\\/script') + '\n</script>');
const output = path.join(root, `备选教学班离线验收-${version}.html`);
fs.writeFileSync(output, page);
console.log('已生成离线验收页', path.basename(output));
