// Run with node tools/browser-check.cjs, open the printed loopback URL, Ctrl+C to stop.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');
const page = '/xsxk/elective/grablessons';
const files = new Map([
  [page, ['text/html', path.join(__dirname, '../tests/browser/selection.html')]],
  ['/selection.js', ['text/javascript', path.join(__dirname, '../tests/browser/selection.js')]],
  ['/helper.user.js', ['text/javascript', path.join(__dirname, '../东南大学抢课助手修改版-' + version + '.user.js')]],
]);
const server = http.createServer((request, response) => {
  const file = files.get(request.url);
  if (request.method !== 'GET' || !file || request.headers.host !== '127.0.0.1:' + server.address().port) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': file[0] + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  response.end(fs.readFileSync(file[1]));
});
server.listen(0, '127.0.0.1', () => {
  console.log('http://127.0.0.1:' + server.address().port + page);
});
